var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.4.0: tipus de columna (§5.6). Funcions pures, sense DOM: les fa servir el worker.
  //
  //   Tipus: 'text' | 'integer' | 'decimal' | 'datetime' | 'boolean'. Format (fmt) de cada tipus:
  //     text      null
  //     integer   {thou: '' | '.' | ',' | ' '}                 (separador de milers; ' ' accepta també NBSP i NNBSP)
  //     decimal   {dec: '.' | ',', thou: '' | '.' | ',' | ' '}  (thou !== dec)
  //     datetime  {date: 'dmy/' | 'ymd-' | 'dmy-' | 'mdy/'}      (dd/mm/aaaa, aaaa-mm-dd i ISO 8601, dd-mm-aaaa,
  //               mm/dd/aaaa; hora opcional «hh:mm[:ss[.fff]]»; 'ymd-' admet «T» i zona horària Z/±hh:mm)
  //     boolean   {pair: clau de BOOL_PAIRS}
  //   El tipus és metadada de sessió: mai no reescriu el text. Només normalize() (Columna › Normalitza el format)
  //   dona el text nou d'un valor vàlid en un format de destinació.
  //
  //   GCSV.checkType(type, fmt) -> fmt normalitzat (llança si no és vàlid)
  //   GCSV.validator(type, fmt) -> null (text: tot és vàlid) | function (s) -> true si s és vàlid
  //     Els valors buits o només d'espais no són mai invàlids (són buits). Els espais del voltant s'ignoren.
  //   GCSV.parseNumber(s, fmt, integer) -> null | {neg, int, frac, exp, lead0, digits, value}
  //   GCSV.parseDate(s, date) -> null | {y, m, d, time, hh, mi, ss, frac, tz, value (ms UTC, zona aplicada)}
  //   GCSV.parseBool(s, pair) -> null | true | false
  //   GCSV.inferColumn(table, c, max?) -> {type, fmt, sample}       inferència (§5.6): mostra de fins a 5.000 valors
  //     no buits; el tipus més estricte que encaixa amb >= 98 %; zeros inicials o més de 15 dígits -> text.
  //   GCSV.inferFormat(table, c, type) -> fmt   el format que més valors encaixa per a un tipus triat per l'usuari
  //   GCSV.normalizer(type, fmt, target) -> function (s) -> {k: 'same'|'change'|'invalid'|'skip'|'empty', out?}
  //     target: el format de destinació del mateix tipus; per a datetime també {date: 'iso'} (aaaa-mm-ddThh:mm…).
  //     'skip': vàlid però no es pot reescriure sense perdre res (exponent; data amb zona horària cap a un format
  //     sense zona): es deixa igual i es compta.
  //   GCSV.fmtAfter(type, target) -> fmt de la columna després de normalitzar (iso -> 'ymd-').
  //   GCSV.typeReadings(table, c, type) -> {n, readings: [{type, fmt, fits}]}  lectures de l'origen (revisió I2)

  var TYPES = ['text', 'integer', 'decimal', 'datetime', 'boolean'];
  var THOU = ['', '.', ',', ' '];
  var DATES = ['dmy/', 'ymd-', 'dmy-', 'mdy/'];
  // Parelles de booleans: [cert, fals] tal com s'escriuen en normalitzar; es reconeixen sense distingir
  // majúscules ni accents (sí = si).
  var BOOL_PAIRS = {
    tf: ['true', 'false'], sino: ['sí', 'no'], yesno: ['yes', 'no'], '10': ['1', '0'], SN: ['S', 'N'], YN: ['Y', 'N'],
    VF: ['V', 'F'], TF: ['T', 'F'], vf: ['vertader', 'fals'], vfes: ['verdadero', 'falso'],
  };
  var PAIR_KEYS = Object.keys(BOOL_PAIRS);
  var SAMPLE = 5000, SHARE = 0.98, MAX_DIGITS = 15;

  function fold(s) { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
  var PAIR_FOLD = {};
  PAIR_KEYS.forEach(function (k) { PAIR_FOLD[k] = [fold(BOOL_PAIRS[k][0]), fold(BOOL_PAIRS[k][1])]; });

  function checkType(type, fmt) {
    if (TYPES.indexOf(type) < 0) throw new Error('type must be one of ' + TYPES.join(', '));
    if (type === 'text') return null;
    if (!fmt || typeof fmt !== 'object') throw new Error('fmt required for ' + type);
    if (type === 'integer') {
      if (THOU.indexOf(fmt.thou) < 0) throw new Error('integer: bad thou');
      return { thou: fmt.thou };
    }
    if (type === 'decimal') {
      if ((fmt.dec !== '.' && fmt.dec !== ',') || THOU.indexOf(fmt.thou) < 0 || fmt.thou === fmt.dec) throw new Error('decimal: bad dec/thou');
      return { dec: fmt.dec, thou: fmt.thou };
    }
    if (type === 'datetime') {
      if (DATES.indexOf(fmt.date) < 0) throw new Error('datetime: bad date');
      return { date: fmt.date };
    }
    if (!Object.prototype.hasOwnProperty.call(BOOL_PAIRS, fmt.pair)) throw new Error('boolean: bad pair');
    return { pair: fmt.pair };
  }
  function checkTarget(type, target) {
    if (type === 'datetime' && target && target.date === 'iso') return { date: 'iso' };
    return checkType(type, target);
  }

  function isDigit(ch) { return ch >= 48 && ch <= 57; }
  function isSpaceSep(ch) { return ch === 32 || ch === 0xA0 || ch === 0x202F; }

  // Nombre amb separador decimal dec ('.' | ',' | null = enter) i de milers thou. Els grups de milers han de ser
  // d'1 a 3 xifres el primer (sense zero inicial) i de 3 la resta; sense cap separador de milers, qualsevol nombre de xifres.
  // Exponent (e/E, fins a 3 xifres) només si allowExp (decimal amb '.') i sense milers al valor.
  function parseNumber(s, fmt, integer) {
    s = s.trim();
    var n = s.length, i = 0, neg = false, plus = false;
    if (!n) return null;
    var ch = s.charCodeAt(0);
    if (ch === 43) { plus = true; i++; } else if (ch === 45 || ch === 0x2212) { neg = true; i++; }
    var thou = fmt.thou || '', dec = integer ? null : fmt.dec;
    var thouCh = thou ? thou.charCodeAt(0) : -1, decCh = dec ? dec.charCodeAt(0) : -1;
    var groups = [], cur = '', grouped = false;
    for (; i < n; i++) {
      ch = s.charCodeAt(i);
      if (isDigit(ch)) cur += s[i];
      else if (thouCh >= 0 && (thou === ' ' ? isSpaceSep(ch) : ch === thouCh)) {
        if (!cur) return null;
        groups.push(cur); cur = ''; grouped = true;
      } else break;
    }
    if (grouped) {
      if (!cur) return null;
      groups.push(cur);
      if (groups[0].length > 3 || groups[0].charCodeAt(0) === 48) return null; // «0.143» no és 143 amb milers
      for (var g = 1; g < groups.length; g++) if (groups[g].length !== 3) return null;
      cur = groups.join('');
    }
    var intPart = cur, frac = null, exp = null;
    if (i < n && decCh >= 0 && s.charCodeAt(i) === decCh) {
      i++; frac = '';
      while (i < n && isDigit(s.charCodeAt(i))) frac += s[i++];
      if (!frac) return null; // «12,» no és un nombre
    }
    if (!intPart && frac === null) return null;
    if (i < n && !integer && dec === '.' && !grouped && (s[i] === 'e' || s[i] === 'E') && (intPart || frac)) {
      var j = i + 1, es = '';
      if (j < n && (s[j] === '+' || s[j] === '-')) es = s[j++];
      var ed = '';
      while (j < n && isDigit(s.charCodeAt(j)) && ed.length <= 3) ed += s[j++];
      if (!ed || ed.length > 3) return null;
      exp = es + ed; i = j;
    }
    if (i !== n) return null;
    var lead0 = intPart.length > 1 && intPart.charCodeAt(0) === 48;
    var sig = intPart.replace(/^0+/, '');
    var digits = sig.length + (frac ? frac.length : 0);
    var value = Number((neg ? '-' : '') + (intPart || '0') + (frac ? '.' + frac : '') + (exp !== null ? 'e' + exp : ''));
    return { neg: neg, plus: plus, int: intPart, frac: frac, exp: exp, lead0: lead0, digits: digits, value: value };
  }

  var TIME = '(\\d{1,2}):(\\d{2})(?::(\\d{2})(?:[.,](\\d{1,9}))?)?';
  var DATE_RE = {
    'dmy/': new RegExp('^(\\d{1,2})/(\\d{1,2})/(\\d{4})(?: ' + TIME + ')?$'),
    'mdy/': new RegExp('^(\\d{1,2})/(\\d{1,2})/(\\d{4})(?: ' + TIME + ')?$'),
    'dmy-': new RegExp('^(\\d{1,2})-(\\d{1,2})-(\\d{4})(?: ' + TIME + ')?$'),
    'ymd-': new RegExp('^(\\d{4})-(\\d{1,2})-(\\d{1,2})(?:[ T]' + TIME + '(Z|[+-]\\d{2}(?::?\\d{2})?)?)?$'),
  };
  function daysIn(y, m) { return m === 2 ? ((y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28) : [31, 0, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]; }

  function parseDate(s, date) {
    var re = DATE_RE[date];
    if (!re) return null;
    var x = re.exec(s.trim());
    if (!x) return null;
    var y, m, d;
    if (date === 'ymd-') { y = +x[1]; m = +x[2]; d = +x[3]; }
    else if (date === 'mdy/') { m = +x[1]; d = +x[2]; y = +x[3]; }
    else { d = +x[1]; m = +x[2]; y = +x[3]; }
    if (m < 1 || m > 12 || d < 1 || d > daysIn(y, m)) return null;
    var time = x[4] !== undefined, hh = 0, mi = 0, ss = 0, frac = null, tz = null;
    if (time) {
      hh = +x[4]; mi = +x[5];
      if (x[6] !== undefined) ss = +x[6];
      if (x[7] !== undefined) frac = x[7];
      if (hh > 23 || mi > 59 || ss > 59) return null;
      if (date === 'ymd-' && x[8] !== undefined) tz = x[8];
    }
    var off = 0;
    if (tz && tz !== 'Z') {
      var tm = /^([+-])(\d{2}):?(\d{2})?$/.exec(tz);
      var oh = +tm[2], om = tm[3] ? +tm[3] : 0;
      if (oh > 23 || om > 59) return null;
      off = (tm[1] === '-' ? -1 : 1) * (oh * 60 + om);
    }
    var ms = frac ? Math.floor(+('0.' + frac) * 1000) : 0;
    var dt = new Date(Date.UTC(2000, m - 1, d, hh, mi, ss, ms));
    dt.setUTCFullYear(y); // Date.UTC tractaria els anys 0-99 com a 1900+
    var value = dt.getTime() - off * 60000;
    return { y: y, m: m, d: d, time: time, hh: hh, mi: mi, ss: ss, hasSec: time && x[6] !== undefined, frac: frac, tz: tz, value: value };
  }

  function parseBool(s, pair) {
    var p = PAIR_FOLD[pair];
    if (!p) return null;
    var f = fold(s.trim());
    return f === p[0] ? true : f === p[1] ? false : null;
  }

  function blank(s) { return !s || !s.trim(); }

  function validator(type, fmt) {
    if (type === 'text') return null;
    if (type === 'integer') return function (s) { return blank(s) || parseNumber(s, fmt, true) !== null; };
    if (type === 'decimal') return function (s) { return blank(s) || parseNumber(s, fmt, false) !== null; };
    if (type === 'datetime') return function (s) { return blank(s) || parseDate(s, fmt.date) !== null; };
    return function (s) { return blank(s) || parseBool(s, fmt.pair) !== null; };
  }

  // --- inferència ---
  // Candidats, en ordre de preferència dins de cada tipus (els empats es resolen pel primer).
  var CAND = [];
  THOU.forEach(function (th) { CAND.push({ type: 'integer', fmt: { thou: th } }); });
  [['.', ''], ['.', ','], ['.', ' '], [',', ''], [',', '.'], [',', ' ']].forEach(function (p) { CAND.push({ type: 'decimal', fmt: { dec: p[0], thou: p[1] } }); });
  DATES.forEach(function (d) { CAND.push({ type: 'datetime', fmt: { date: d } }); });
  PAIR_KEYS.forEach(function (k) { CAND.push({ type: 'boolean', fmt: { pair: k } }); });

  // Comptes de cada candidat sobre la mostra; flags: zeros inicials o més de MAX_DIGITS dígits en algun número.
  // only: si es dona, només es puntuen els candidats d'aquests tipus (canvi de tipus triat per l'usuari).
  function sampleCounts(table, c, max, only) {
    var col = table.columns[c], idx = col.idx, dict = col.dict, rows = table.rowCount;
    max = max || SAMPLE;
    var stride = Math.max(1, Math.floor(rows / max)), freq = new Map(), n = 0;
    for (var r = 0; r < rows && n < max; r += stride) {
      var id = idx[r];
      if (id === 0 || blank(dict[id])) continue;
      freq.set(id, (freq.get(id) || 0) + 1); n++;
    }
    if (n < max && stride > 1) { // poques mostres per salts: es completa des del principi
      for (r = 0; r < rows && n < max; r++) {
        if (r % stride === 0) continue;
        id = idx[r];
        if (id === 0 || blank(dict[id])) continue;
        freq.set(id, (freq.get(id) || 0) + 1); n++;
      }
    }
    var counts = new Array(CAND.length).fill(0), flags = new Array(CAND.length).fill(false);
    freq.forEach(function (w, id2) {
      var s = dict[id2].trim(), ch = s.charCodeAt(0), k;
      var numeric = isDigit(ch) || ch === 43 || ch === 45 || ch === 0x2212 || ch === 46 || ch === 44;
      for (k = 0; k < CAND.length; k++) {
        var cd = CAND[k], ok;
        if (only && !only[cd.type]) continue;
        if (cd.type === 'boolean') ok = s.length <= 9 && parseBool(s, cd.fmt.pair) !== null;
        else if (!numeric) ok = false;
        else if (cd.type === 'datetime') ok = parseDate(s, cd.fmt.date) !== null;
        else {
          var p = parseNumber(s, cd.fmt, cd.type === 'integer');
          ok = p !== null;
          if (ok && (p.lead0 || p.digits > MAX_DIGITS)) flags[k] = true;
        }
        if (ok) counts[k] += w;
      }
    });
    return { n: n, counts: counts, flags: flags };
  }

  function best(sc, type, skip) {
    var b = -1, bc = -1;
    for (var k = 0; k < CAND.length; k++) {
      if (CAND[k].type !== type || (skip && skip(CAND[k]))) continue;
      if (sc.counts[k] > bc) { bc = sc.counts[k]; b = k; }
    }
    return b < 0 ? null : { k: b, count: bc, fmt: CAND[b].fmt };
  }

  // Ordre d'estrictesa: booleà (sense 1/0, que s'infereix com a enter), enter, decimal, data/hora, text. L'enter
  // només guanya si explica almenys tants valors com el millor decimal (si no, «57.143» i «0.143» farien enter
  // de milers una columna de decimals amb punt). Zeros inicials o més de 15 dígits en la lectura guanyadora -> text.
  function inferColumn(table, c, max) {
    var sc = sampleCounts(table, c, max), need = sc.n * SHARE;
    if (!sc.n) return { type: 'text', fmt: null, sample: 0 };
    function fits(b) { return b && b.count > 0 && b.count >= need; }
    function num(type, b) { return sc.flags[b.k] ? { type: 'text', fmt: null, sample: sc.n, numText: true } : { type: type, fmt: copy(b.fmt), sample: sc.n }; }
    var b = best(sc, 'boolean', function (cd) { return cd.fmt.pair === '10'; });
    if (fits(b)) return { type: 'boolean', fmt: copy(b.fmt), sample: sc.n };
    var bi = best(sc, 'integer'), bd = best(sc, 'decimal');
    if (fits(bi) && bi.count >= bd.count) return num('integer', bi);
    if (fits(bd)) return num('decimal', bd);
    b = best(sc, 'datetime');
    if (fits(b)) return { type: 'datetime', fmt: copy(b.fmt), sample: sc.n };
    return { type: 'text', fmt: null, sample: sc.n };
  }
  function copy(o) { var r = {}; for (var k in o) r[k] = o[k]; return r; }

  var DEFAULT_FMT = { integer: { thou: '' }, decimal: { dec: '.', thou: '' }, datetime: { date: 'dmy/' }, boolean: { pair: 'tf' } };
  function inferFormat(table, c, type) {
    if (type === 'text') return null;
    var only = {}; only[type] = 1;
    var sc = sampleCounts(table, c, SAMPLE, only), b = best(sc, type);
    return copy(b && b.count > 0 ? b.fmt : DEFAULT_FMT[type]);
  }

  // Revisió 0.4.0 (I2): lectures possibles de l'origen d'una columna per a Normalitza el format, amb quants
  // valors de la mostra hi encaixen. Família: enter i decimal juntes (un «1.500» pot ser 1500 o 1,5); la resta,
  // el mateix tipus. -> {n, readings: [{type, fmt, fits}]}
  var FAMILY = { integer: ['integer', 'decimal'], decimal: ['integer', 'decimal'], datetime: ['datetime'], boolean: ['boolean'] };
  function readings(table, c, type) {
    var fam = FAMILY[type];
    if (!fam) throw new Error('readings: text columns have no reading');
    var only = {};
    fam.forEach(function (t) { only[t] = 1; });
    var sc = sampleCounts(table, c, SAMPLE, only), out = [];
    for (var k = 0; k < CAND.length; k++) if (only[CAND[k].type]) out.push({ type: CAND[k].type, fmt: copy(CAND[k].fmt), fits: sc.counts[k] });
    return { n: sc.n, readings: out };
  }
  function sameFamily(a, b) { return a === b || (FAMILY[a] && FAMILY[a].indexOf(b) >= 0); }

  // --- normalitzar ---
  function group(intDigits, thou) {
    if (!thou || intDigits.length <= 3) return intDigits;
    var out = '', k = intDigits.length % 3 || 3;
    out = intDigits.slice(0, k);
    for (; k < intDigits.length; k += 3) out += thou + intDigits.slice(k, k + 3);
    return out;
  }
  function pad2(n) { return n < 10 ? '0' + n : String(n); }
  function pad4(n) { var s = String(n); while (s.length < 4) s = '0' + s; return s; }

  function formatDate(p, target) {
    var dd = pad2(p.d), mm = pad2(p.m), yy = pad4(p.y), out;
    if (target === 'dmy/') out = dd + '/' + mm + '/' + yy;
    else if (target === 'mdy/') out = mm + '/' + dd + '/' + yy;
    else if (target === 'dmy-') out = dd + '-' + mm + '-' + yy;
    else out = yy + '-' + mm + '-' + dd;
    if (p.time) {
      out += (target === 'iso' ? 'T' : ' ') + pad2(p.hh) + ':' + pad2(p.mi);
      if (p.hasSec || p.frac !== null) out += ':' + pad2(p.ss) + (p.frac !== null ? '.' + p.frac : '');
      if (p.tz) out += p.tz;
    }
    return out;
  }

  // Revisió 0.4.0 (I1): els zeros inicials d'un número (00012) són informació: per defecte el valor es deixa igual
  // i es compta com a {k: 'skip', lead0: true}; només amb target.stripZeros es treuen. El signe «+» es conserva.
  function normalizer(type, fmt, target) {
    if (type === 'text') throw new Error('normalize: text columns have no format');
    var strip = !!(target && target.stripZeros);
    target = checkTarget(type, target);
    return function (s) {
      if (blank(s)) return { k: 'empty' };
      var out;
      if (type === 'integer' || type === 'decimal') {
        var p = parseNumber(s, fmt, type === 'integer');
        if (!p) return { k: 'invalid' };
        if (p.exp !== null) return { k: 'skip' };
        if (p.lead0 && !strip) return { k: 'skip', lead0: true };
        var ip = p.int.replace(/^0+(?=\d)/, '') || '0';
        out = (p.neg ? '-' : p.plus ? '+' : '') + group(ip, target.thou) + (p.frac !== null && type === 'decimal' ? target.dec + p.frac : '');
      } else if (type === 'datetime') {
        var d = parseDate(s, fmt.date);
        if (!d) return { k: 'invalid' };
        if (d.tz && target.date !== 'iso' && target.date !== 'ymd-') return { k: 'skip' };
        out = formatDate(d, target.date);
      } else {
        var b = parseBool(s, fmt.pair);
        if (b === null) return { k: 'invalid' };
        out = BOOL_PAIRS[target.pair][b ? 0 : 1];
      }
      return out === s ? { k: 'same' } : { k: 'change', out: out };
    };
  }
  function fmtAfter(type, target) {
    target = checkTarget(type, target);
    if (type === 'datetime' && target.date === 'iso') return { date: 'ymd-' };
    return target;
  }

  GCSV.TYPES = TYPES;
  GCSV.THOU_SEPS = THOU;
  GCSV.DATE_FORMATS = DATES;
  GCSV.BOOL_PAIRS = BOOL_PAIRS;
  GCSV.TYPE_SAMPLE = SAMPLE;
  GCSV.TYPE_LABEL = { text: 'text', integer: 'int', decimal: 'dec', datetime: 'date', boolean: 'bool' };
  GCSV.checkType = checkType;
  GCSV.checkTarget = checkTarget;
  GCSV.parseNumber = parseNumber;
  GCSV.parseDate = parseDate;
  GCSV.formatDate = formatDate;
  GCSV.parseBool = parseBool;
  GCSV.validator = validator;
  GCSV.inferColumn = inferColumn;
  GCSV.inferFormat = inferFormat;
  GCSV.typeReadings = readings;
  GCSV.sameTypeFamily = sameFamily;
  GCSV.normalizer = normalizer;
  GCSV.fmtAfter = fmtAfter;
  GCSV.defaultFormat = function (type) { return DEFAULT_FMT[type] ? copy(DEFAULT_FMT[type]) : null; };
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
