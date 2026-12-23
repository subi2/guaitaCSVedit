var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.6.0: operacions sobre el text d'una cel·la (cercar i substituir). Funcions pures: es calculen una vegada per
  // valor del diccionari de cada columna, no per cel·la.
  //   GCSV.compileSearch({text, regex, matchCase, word, whole}) -> RegExp (global); llança si l'expressió no és vàlida
  //   GCSV.finder(spec)  -> function (text) -> boolean
  //   GCSV.mapper(spec)  -> function (text) -> text nou.  spec.op: 'replace' {find: spec de cerca, by}
  //     0.7.0 (Neteja): 'case' {mode: upper|lower|title|first}, 'spaces' {nbsp, breaks, collapse, trim}, 'punct' {mode:
  //     remove {keep} | swap {from, to} | quotes | dashes}, 'accents', 'blanks' {mode: fill {value} | clear {value}}
  //   GCSV.splitter({text, regex, at: 'all'|'first'|'last', trim}) -> function (text) -> [parts]
  //   GCSV.series({kind: 'value'|'number'|'date'|'text', start, step, unit, date}) -> function (k) -> text k-èsim
  //   GCSV.evalText(kind: 'find'|'map'|'split', spec, llistes de textos) -> per a cada llista: Uint8Array (find) o
  //     [text nou | null si no canvia] (map).
  // Una expressió regular de l'usuari pot tenir retrocés catastròfic: l'app executa evalText en un worker a part, que
  // es pot aturar sense perdre el document, i passa el resultat (pre) al worker de la taula.

  var WORD = '\\p{L}\\p{M}\\p{N}_', WORD_OLD = '0-9A-Za-z_\\u00AA-\\u02FF\\u0370-\\u1FFF';

  function escapeRe(s) { return s.replace(/[\\^$.*+?()[\]{}|\/]/g, '\\$&'); }

  function compileSearch(o) {
    if (!o || typeof o.text !== 'string' || !o.text) throw new Error('search: empty text');
    var src = o.regex ? o.text : escapeRe(o.text), flags = 'g' + (o.matchCase ? '' : 'i');
    if (o.regex) new RegExp(src); // una expressió no vàlida no ho ha de semblar per l'embolcall
    function wrap(w) {
      var s = src;
      if (o.word) s = '(?<![' + w + '])(?:' + s + ')(?![' + w + '])';
      if (o.whole) s = '^(?:' + s + ')$';
      return s;
    }
    // el mode Unicode és més estricte amb les barres invertides: si l'expressió no hi és vàlida, es fa servir el clàssic
    try { return new RegExp(wrap(WORD), flags + 'u'); } catch (e) { return new RegExp(wrap(WORD_OLD), flags); }
  }

  function finder(o) {
    var re = compileSearch(o);
    return function (s) { re.lastIndex = 0; return re.test(s); };
  }

  function replacer(spec) {
    var re = compileSearch(spec.find), by = String(spec.by === undefined ? '' : spec.by);
    // en mode literal, «$» no té cap significat especial
    return spec.find.regex ? function (s) { return s.replace(re, by); } : function (s) { return s.replace(re, function () { return by; }); };
  }

  // --- 0.7.0: neteja ---
  var FIRST_LETTER = /\p{L}/u, WORDS = /[\p{L}\p{M}\p{N}·'’]+/gu;
  function capital(w) { return w.toLowerCase().replace(FIRST_LETTER, function (x) { return x.toUpperCase(); }); }
  function caser(o) {
    if (o.mode === 'upper') return function (s) { return s.toUpperCase(); };
    if (o.mode === 'lower') return function (s) { return s.toLowerCase(); };
    if (o.mode === 'title') return function (s) { return s.replace(WORDS, capital); };
    if (o.mode === 'first') return capital;
    throw new Error('case: unknown mode');
  }
  function spacer(o) {
    return function (s) {
      if (o.nbsp) s = s.replace(/[\t\u00A0\u2007\u202F]/g, ' ');
      if (o.breaks) s = s.replace(/\r\n|\r|\n/g, ' ');
      if (o.collapse) s = s.replace(/ {2,}/g, ' ');
      return o.trim ? s.trim() : s;
    };
  }
  function punctuator(o) {
    if (o.mode === 'quotes') return function (s) { return s.replace(/[“”„‟«»″]/g, '"').replace(/[‘’‚‛′]/g, "'"); };
    if (o.mode === 'dashes') return function (s) { return s.replace(/[‐‑‒–—―−]/g, '-'); };
    if (o.mode === 'remove') {
      var keep = new Set(Array.from(o.keep || ''));
      return function (s) { return s.replace(/\p{P}/gu, function (x) { return keep.has(x) ? x : ''; }); };
    }
    if (o.mode === 'swap') {
      var from = new Set(Array.from(o.from || '')), to = String(o.to || '');
      return function (s) { return Array.from(s, function (x) { return from.has(x) ? to : x; }).join(''); };
    }
    throw new Error('punct: unknown mode');
  }
  function unaccent() { return function (s) { return s.normalize('NFD').replace(/\p{Mn}/gu, '').normalize('NFC'); }; }
  function blanker(o) {
    var v = String(o.value === undefined ? '' : o.value);
    if (o.mode === 'fill') return function (s) { return s.trim() ? s : v; };
    if (o.mode === 'clear') return function (s) { return s === v ? '' : s; };
    throw new Error('blanks: unknown mode');
  }

  function splitter(o) {
    var re = compileSearch({ text: o.text, regex: o.regex, matchCase: true });
    return function (s) {
      var cuts = [], x;
      re.lastIndex = 0;
      while ((x = re.exec(s))) {
        if (!x[0]) { re.lastIndex += s.codePointAt(re.lastIndex) > 0xffff ? 2 : 1; continue; } // un tall buit no parteix res
        cuts.push([x.index, x.index + x[0].length]);
        if (o.at === 'first') break;
      }
      if (o.at === 'last') cuts = cuts.slice(-1);
      var out = [], from = 0;
      cuts.forEach(function (c) { out.push(s.slice(from, c[0])); from = c[1]; });
      out.push(s.slice(from));
      return o.trim ? out.map(function (p) { return p.trim(); }) : out;
    };
  }

  function padInt(n, w) { var s = String(n); while (s.length < w) s = '0' + s; return s; }
  function series(o) {
    var start = String(o.start === undefined ? '' : o.start), x, y;
    if (o.kind === 'value') return function () { return start; };
    if (o.kind === 'number') {
      x = /^\s*(-?)(\d+)(?:([.,])(\d+))?\s*$/.exec(start); y = /^\s*(-?)(\d+)(?:([.,])(\d+))?\s*$/.exec(String(o.step));
      if (!x) throw new Error('series: start');
      if (!y) throw new Error('series: step');
      // aritmètica exacta amb enters: 0,1 + 0,2 no ha de fer 0,30000000000000004
      var dec = Math.max((x[4] || '').length, (y[4] || '').length), sep = x[3] || y[3] || '.', width = x[2].charAt(0) === '0' ? x[2].length : 1;
      var big = function (p) { var b = BigInt(p[2] + (p[4] || '') + '0'.repeat(dec - (p[4] || '').length)); return p[1] ? -b : b; };
      var a = big(x), st = big(y);
      return function (k) {
        var v = a + st * BigInt(k), neg = v < 0n, d = padInt(neg ? -v : v, dec + 1), cut = d.length - dec;
        return (neg ? '-' : '') + padInt(d.slice(0, cut), width) + (dec ? sep + d.slice(cut) : '');
      };
    }
    if (!/^\s*-?\d+\s*$/.test(String(o.step))) throw new Error('series: step');
    var step = parseInt(o.step, 10);
    if (o.kind === 'text') {
      x = /^([\s\S]*?)(\d+)(\D*)$/.exec(start);
      if (!x) throw new Error('series: start');
      var n0 = BigInt(x[2]), w = x[2].length;
      return function (k) {
        var v = n0 + BigInt(step) * BigInt(k);
        if (v < 0n) throw new Error('series: negative');
        return x[1] + padInt(v, w) + x[3];
      };
    }
    if (o.kind === 'date') {
      var p = GCSV.parseDate(start, o.date);
      if (!p) throw new Error('series: start');
      return function (k) {
        var n = step * k, y2 = p.y, m2 = p.m, d2 = p.d;
        if (o.unit === 'month' || o.unit === 'year') {
          var mm = p.y * 12 + p.m - 1 + n * (o.unit === 'year' ? 12 : 1);
          y2 = Math.floor(mm / 12); m2 = mm - y2 * 12 + 1;
          d2 = Math.min(p.d, new Date(Date.UTC(2000 + (y2 % 400), m2, 0)).getUTCDate()); // 31 de gener + 1 mes = 28 o 29 de febrer
        } else {
          var dt = new Date(Date.UTC(2000, p.m - 1, p.d));
          dt.setUTCFullYear(p.y); dt.setUTCMonth(p.m - 1, p.d + n);
          y2 = dt.getUTCFullYear(); m2 = dt.getUTCMonth() + 1; d2 = dt.getUTCDate();
        }
        if (!(y2 >= 1 && y2 <= 9999)) throw new Error('series: year');
        return GCSV.formatDate(Object.assign({}, p, { y: y2, m: m2, d: d2 }), o.date);
      };
    }
    throw new Error('series: unknown kind');
  }

  var MAPPERS = { replace: replacer, case: caser, spaces: spacer, punct: punctuator, accents: unaccent, blanks: blanker };
  function mapper(spec) {
    if (!spec || !Object.prototype.hasOwnProperty.call(MAPPERS, spec.op)) throw new Error('mapper: unknown op');
    return MAPPERS[spec.op](spec);
  }

  function evalText(kind, spec, lists) {
    if (kind === 'find') {
      var f = finder(spec);
      return lists.map(function (l) { return Uint8Array.from(l, function (s) { return f(s) ? 1 : 0; }); });
    }
    if (kind === 'map') {
      var m = mapper(spec);
      return lists.map(function (l) { return l.map(function (s) { var x = m(s); return x === s ? null : x; }); });
    }
    if (kind === 'split') { var sp = splitter(spec); return lists.map(function (l) { return l.map(sp); }); }
    throw new Error('evalText: unknown kind');
  }

  GCSV.escapeRe = escapeRe;
  GCSV.compileSearch = compileSearch;
  GCSV.finder = finder;
  GCSV.MAPPERS = MAPPERS;
  GCSV.splitter = splitter;
  GCSV.series = series;
  GCSV.mapper = mapper;
  GCSV.evalText = evalText;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
