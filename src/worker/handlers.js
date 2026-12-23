var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Protocol del worker com a funció pura: createHandler(post) -> handle(msg).
  //   msg      = {id, type, ...payload}   (dades planes, aptes per a structured clone)
  //   resposta = {id, ok:true, result} | {id, ok:false, error} | {id, progress: fracció 0..1}
  //   post(msg, transfer?)                (transfer: llista de buffers a transferir)
  // handle() és síncron (retorna undefined) i no llança mai: els errors es converteixen en
  // {ok:false}. Un import en curs no es pot cancel·lar des de dins (el worker no processa
  // missatges mentre analitza): ho fa WorkerClient.cancel acabant el worker.
  //
  // 0.3.0 (T4): `region` (operació en bloc sobre rectangles) respon més tard: avança per passos de STEP_MS
  // amb setTimeout, envia progrés i es pot cancel·lar amb `cancelRegion` (la taula queda igual). Mentre dura,
  // les lectures (DURING_JOB) es responen i la resta de missatges esperen a la cua, en ordre.
  //
  // Estat: bytes de referència (els de load o, des de la 0.2.0, els de l'últim desat confirmat, perquè
  // reinterpretar —import amb una altra codificació o separador— parteixi del que hi ha al disc), text descodificat en memòria cau (una sola codificació,
  // s'esborra en acabar l'import), taula, pila de desfer i posició «neta» (l'últim desat).
  var COL_WIDTH_ROWS = 1000, COL_WIDTH_CAP = 60;
  var MEASURE_BUDGET = 4000000, MEASURE_MAX_CHARS = 400; // cel·les per mesura; amplada màxima en caràcters
  var VIEW_BUDGET = 64 * 1048576, VIEW_PAIR_BYTES = 80; // pressupost propi dels passos de mides; cost real d'un parell
  var CELL_MAX = 1048576, ROW_VALUES_MAX = 100000; // caràcters per valor (cell, rowValues); columnes per petició
  function capOf(m) { return typeof m.max === 'number' && isFinite(m.max) && m.max > 0 ? Math.min(CELL_MAX, Math.floor(m.max)) : CELL_MAX; }
  // 0.3.0 (T4): operacions en bloc sobre la selecció (region), porta-retalls (copy, clipPrepare)
  var RECTS_MAX = 200000, COPY_MAX_CELLS = 2000000, COPY_MAX_CHARS = 32 * 1048576, BLOCK_MAX = 5000000;
  var STEP_MS = 40; // durada màxima d'un pas d'una operació en bloc abans de deixar passar missatges
  // Mentre una operació en bloc avança per passos, aquests missatges (només lectura) es responen
  // de seguida; la resta esperen a la cua i s'executen en ordre quan acaba.
  var DURING_JOB = { encSamples: 1, window: 1, density: 1, columnInfo: 1, cell: 1, rowValues: 1, edge: 1, measure: 1, cancelRegion: 1, rawLines: 1, preview: 1,
    suggestFormat: 1, checkType: 1, sourceReadings: 1, cancelScan: 1, searchNext: 1, searchList: 1 };
  // 0.4.0: tipus de columna. Cel·les invàlides que es poden seleccionar d'un cop (parts de la selecció) i exemples
  // de la previsualització de Normalitza el format.
  var INVALID_PARTS_MAX = 20000, NORM_EXAMPLES = 3, MAP_EXAMPLES = 100, DUP_EXAMPLES = 50, TYPE_REC_BYTES = 64;
  var START = {}, DROPPED = {};
  function isView(r) { return !!(r && r.view); }
  function okSize(v) { return typeof v === 'number' && isFinite(v) && v > 0 && v <= 1e6; } // marques per a la posició de desfer sense registre

  function createHandler(post) {
    var bytes = null, detected = null;
    var cache = null;                 // {encoding, text, starts: Uint32Array|null}
    var table = null, undo = null, importEncoding = null, cleanMark = START, everDropped = false;
    var pendingMark = null;           // posició desada per un save {deferClean} encara no confirmat
    var viewBytes = 0, viewBudget = VIEW_BUDGET; // bytes dels passos de mides vius a la pila
    var pendingBytes = null;          // còpia dels bytes d'aquell save: en confirmar-lo, passen a ser els de referència
    var job = null, queue = [];       // operació en bloc en curs (region) i missatges en espera
    var clip = null;                  // bloc del porta-retalls preparat (clipPrepare) per a region {clip: true}
    var lastDropped = 0;              // passos de desfer descartats pel pressupost en l'últim push
    // 0.3.0: format adoptat per un «Desa com…» confirmat ({out, encoding, bom}): els desats següents el fan
    // servir i els bytes de referència ja hi són escrits. pendingFormat: el d'un save {adopt} no confirmat.
    var fileFormat = null, pendingFormat = null;
    // 0.4.0: tipus de columna (metadada de sessió, mai al CSV). types[c] = {type, fmt, set (triat per l'usuari),
    // inferred}; valid[c] = null (text) | {check, bits: Uint8Array per entrada del diccionari: 0 per calcular,
    // 1 vàlida, 2 invàlida} (la validesa depèn només del text, així que una edició no la invalida: una entrada
    // nova del diccionari es calcula quan es demana); invCount[c] = recompte d'invàlides en memòria cau (null
    // = per calcular; es buida quan canvia la columna). inferGen atura una inferència anterior.
    var types = [], valid = [], invCount = [], inferGen = 0;
    // 0.6.0: coincidències de l'última cerca: {bits: {c: mapa de bits per fila}, any: mapa de bits de files amb alguna
    // coincidència, cols: columnes ordenades, cells, rows, cc}. Es buida quan canvia l'estructura de la taula.
    var search = null;
    // 0.8.0: files duplicades marcades: {dup: Uint8Array per fila, cols: {c: 1} (clau), rows, cc}
    var dups = null;
    var structSeq = 0; // 0.5.0: identificador de cada canvi d'estructura (l'app hi lliga mides i ocultes)

    function reply(id, result, transfer) { post({ id: id, ok: true, result: result }, transfer); }

    function textFor(encoding) {
      if (!bytes) throw new Error('no file loaded');
      if (!encoding) throw new Error('missing encoding');
      if (!cache || cache.encoding !== encoding) cache = { encoding: encoding, text: GCSV.decode(bytes, encoding), starts: null };
      return cache;
    }

    // Índex d'inici de línia física (\r\n, \n, \r), una vegada per text descodificat.
    function lineStarts(c) {
      if (c.starts) return c.starts;
      var t = c.text, n = t.length, count = 0, i, ch;
      for (i = 0; i < n; i++) {
        ch = t.charCodeAt(i);
        if (ch === 13 && t.charCodeAt(i + 1) === 10) i++;
        if (ch === 10 || ch === 13) { if (i + 1 < n) count++; }
      }
      var total = n ? count + 1 : 0, starts = new Uint32Array(total), k = 0;
      if (n) starts[k++] = 0;
      for (i = 0; i < n; i++) {
        ch = t.charCodeAt(i);
        if (ch === 13 && t.charCodeAt(i + 1) === 10) i++;
        if ((ch === 10 || ch === 13) && i + 1 < n) starts[k++] = i + 1;
      }
      c.starts = starts;
      return starts;
    }

    // Enter obligatori (sense coaccions silencioses) / nombre finit (es retalla a l'interval).
    function int(m, k) {
      if (!Number.isInteger(m[k])) throw new Error(m.type + ': ' + k + ' must be an integer');
      return m[k];
    }
    function num(m, k) {
      if (typeof m[k] !== 'number' || !isFinite(m[k])) throw new Error(m.type + ': ' + k + ' must be a finite number');
      return m[k];
    }

    // Els bytes desats passen a ser els de referència; la taula i la pila de desfer no canvien.
    // El BOM detectat es manté si el desat el conserva (mateixa codificació), si no, ja no hi és.
    function setSavedBytes(b, fmt) {
      bytes = b;
      cache = null;
      if (fmt) { // «Desa com…»: el fitxer ja és en el format triat
        fileFormat = fmt; importEncoding = fmt.encoding;
        detected = Object.assign({}, detected || {}, { encoding: fmt.encoding, bom: fmt.bom });
        return;
      }
      if (detected && detected.bom && importEncoding !== detected.encoding) detected = { encoding: importEncoding, bom: false };
    }

    function requireTable() { if (!table) throw new Error('no table imported'); return table; }

    // --- 0.4.0: tipus de columna ---
    function resetTypes(t) {
      types = new Array(t.colCount); valid = new Array(t.colCount); invCount = new Array(t.colCount);
      for (var c = 0; c < t.colCount; c++) { types[c] = { type: 'text', fmt: null, set: false, inferred: false }; valid[c] = null; invCount[c] = null; }
    }
    function setColType(c, type, fmt, set) {
      types[c] = { type: type, fmt: fmt, set: !!set, inferred: true };
      valid[c] = type === 'text' ? null : { check: GCSV.validator(type, fmt), bits: new Uint8Array(table.columns[c].dict.length) };
      invCount[c] = null;
    }
    function typeState(c) { var x = types[c]; return { type: x.type, fmt: x.fmt, set: x.set }; }
    function typeOut(c) { var x = types[c]; return { c: c, type: x.type, fmt: x.fmt, inferred: x.inferred }; }
    function sameType(a, b) { return a.type === b.type && JSON.stringify(a.fmt) === JSON.stringify(b.fmt); }
    // null si la columna no té tipus (text); si no, function (id) -> true si l'entrada id és invàlida.
    function badFn(c) {
      var v = valid[c];
      if (!v) return null;
      var dict = table.columns[c].dict;
      return function (id) {
        if (id === 0) return false;
        var b = v.bits;
        if (id >= b.length) { var nb = new Uint8Array(Math.max(dict.length, b.length * 2)); nb.set(b); v.bits = b = nb; }
        var x = b[id];
        if (!x) { x = v.check(dict[id]) ? 1 : 2; b[id] = x; }
        return x === 2;
      };
    }
    function invalidCount(c) {
      if (!valid[c]) return 0;
      if (invCount[c] !== null) return invCount[c];
      var bad = badFn(c), idx = table.columns[c].idx, n = 0;
      for (var r = 0; r < table.rowCount; r++) if (bad(idx[r])) n++;
      invCount[c] = n;
      return n;
    }
    // Les cel·les d'aquestes columnes han canviat: els recomptes d'invàlides es tornen a fer.
    function touch(changed) {
      if (!changed) return;
      for (var i = 0; i < changed.length; i++) {
        var q = changed[i], c1 = q.c1 === undefined ? q.c : q.c1;
        for (var c = q.c; c <= c1 && c < invCount.length; c++) invCount[c] = null;
      }
    }
    function applyTypeStates(list, which) {
      for (var i = 0; i < list.length; i++) { var x = list[i][which]; setColType(list[i].c, x.type, x.fmt, x.set); }
    }
    // Registre de desfer d'un canvi de tipus: com els de mides (view), no embruta el fitxer ni fa sortir edicions.
    function typeRecord(list) {
      return { view: {}, types: list, bytes: 128 + TYPE_REC_BYTES * list.length,
        undo: function () { applyTypeStates(list, 'before'); return null; },
        redo: function () { applyTypeStates(list, 'after'); return null; } };
    }
    function pushViewRecord(rec) {
      viewBytes += rec.bytes;
      undo.push(rec);
      if (viewBytes > viewBudget) undo.removeOldest(isView, function () { return viewBytes <= viewBudget; });
    }
    function colsOf(t, m, k) {
      var cs = m[k];
      if (!Array.isArray(cs) || !cs.length || cs.length > t.colCount) throw new Error(m.type + ': ' + k + ' must be a non-empty array of columns');
      var seen = {};
      return cs.filter(function (c) {
        if (!Number.isInteger(c) || c < 0 || c >= t.colCount) throw new Error(m.type + ': column out of range');
        if (seen[c]) return false;
        seen[c] = 1; return true;
      });
    }
    // Revisió 0.4.0 (I2): com es llegeix l'origen en normalitzar. spec = {ctype?, source?, target}: per defecte, el
    // tipus i el format de la columna; l'usuari pot triar una altra lectura de la mateixa família (enter i decimal
    // són intercanviables: «1.500» com a 1500 o com a 1,5). -> {type, fmt}
    function normSource(c, spec, who) {
      var ty = types[c];
      if (!ty || ty.type === 'text') throw new Error(who + ': column ' + (c + 1) + ' has no type to normalize');
      var ct = spec.ctype || ty.type;
      if (!GCSV.sameTypeFamily(ty.type, ct)) throw new Error(who + ': ' + ct + ' is not a reading of a ' + ty.type + ' column');
      var fmt = spec.source ? GCSV.checkType(ct, spec.source) : ct === ty.type ? ty.fmt : null;
      if (!fmt) throw new Error(who + ': source format required');
      return { type: ct, fmt: fmt };
    }

    // Operació de lectura llarga per columnes (previsualitzar, cercar invàlides), com a `job`: passos de
    // STEP_MS amb progrés, cancel·lable amb cancelRegion; la resta de missatges esperen. perCol(c) fa una
    // columna sencera; done() -> resultat.
    // scan: true: cancelable amb cancelScan (cerques i previsualitzacions que una petició nova deixa antigues)
    function scanJob(id, cols, perCol, done, scan) {
      job = { id: id, cancel: false, scan: !!scan };
      var my = job, k = 0;
      function step() {
        if (job !== my) return;
        try {
          if (my.cancel) { finishJob({ cancelled: true }); return; }
          var t0 = Date.now();
          while (k < cols.length) {
            perCol(cols[k++]);
            if (Date.now() - t0 >= STEP_MS) break;
          }
          if (k < cols.length) { post({ id: id, progress: k / cols.length }); setTimeout(step, 0); return; }
          finishJob(done());
        } catch (e) {
          if (job === my) finishJob(null, e && e.message ? e.message : String(e));
        }
      }
      setTimeout(step, 0);
      return { async: true };
    }

    // --- 0.5.0: estructura ---
    function structOut(rec, state) {
      var t = table;
      return { id: rec.struct, state: state, header: rec.header ? rec.header[state] : undefined, rowCount: t.rowCount, colCount: t.colCount, columns: columnsInfo(t),
        types: types.map(function (x, c) { return typeOut(c); }) };
    }
    // Aplica una reordenació com UN pas de desfer (dades: embruta). Els tipus segueixen les seves columnes.
    // base: canvi ja fet (0.7.0: dividir una columna); si no, es fa aquí
    function structural(rowOrder, colOrder, base) {
      var t = table, tb = types, vb = valid;
      if (!base) base = GCSV.restructure(t, rowOrder, colOrder);
      var ta = tb, va = vb;
      if (colOrder) {
        var seen = {};
        ta = []; va = [];
        Array.prototype.forEach.call(colOrder, function (s) {
          if (s < 0) { ta.push({ type: 'text', fmt: null, set: false, inferred: true }); va.push(null); return; }
          var x = tb[s];
          ta.push({ type: x.type, fmt: x.fmt, set: x.set, inferred: x.inferred });
          va.push(!vb[s] ? null : seen[s] ? { check: vb[s].check, bits: vb[s].bits.slice() } : vb[s]);
          seen[s] = 1;
        });
      }
      function use(which) {
        types = which === 'before' ? tb : ta;
        valid = which === 'before' ? vb : va;
        invCount = new Array(table.colCount).fill(null);
      }
      var rec = { struct: ++structSeq, bytes: base.bytes,
        undo: function (tt) { base.apply(tt, 'before'); use('before'); return null; },
        redo: function (tt) { base.apply(tt, 'after'); use('after'); return null; } };
      use('after');
      lastDropped = 0;
      undo.push(rec);
      return rec;
    }
    function structReply(rec, rowOrder, colOrder) {
      search = null; dups = null;
      var out = undoState(null);
      out.structure = structOut(rec, 'after');
      out.dropped = lastDropped;
      var transfer = [];
      if (rowOrder) { out.rowOrder = rowOrder; transfer.push(rowOrder.buffer); }
      if (colOrder) { out.colOrder = colOrder; transfer.push(colOrder.buffer); }
      return { result: out, transfer: transfer };
    }
    function intervalsOf(m, n) {
      var iv = m.iv;
      if (!Array.isArray(iv) || !iv.length) throw new Error(m.type + ': iv must be a non-empty array of intervals');
      var last = -1;
      iv.forEach(function (p) {
        if (!Array.isArray(p) || !Number.isInteger(p[0]) || !Number.isInteger(p[1]) || p[0] <= last || p[1] < p[0] || p[1] >= n) throw new Error(m.type + ': interval out of range');
        last = p[1];
      });
      return iv;
    }

    function cleanNow() {
      // Els registres de mides (view) no toquen les dades: la posició és l'últim registre de dades.
      // Si s'ha descartat mai algun registre de dades, el fons de la pila ja no és l'estat inicial.
      for (var i = undo.pos - 1; i >= undo.head; i--) if (!undo.recs[i].view) return undo.recs[i];
      return everDropped ? DROPPED : START;
    }
    function isDirty() { var m = cleanNow(); return m === DROPPED || m !== cleanMark; }
    function undoState(changed) {
      return { changed: changed, canUndo: undo.canUndo, canRedo: undo.canRedo, dirty: isDirty() };
    }

    function viewResult(view, state) {
      var out = { state: state };
      if (view.rows) out.rows = view.rows;
      if (view.cols) out.cols = view.cols;
      return out;
    }

    function columnsInfo(t) {
      var out = [], rows = Math.min(t.rowCount, COL_WIDTH_ROWS);
      for (var c = 0; c < t.colCount; c++) {
        var name = t.columns[c].name, w = name ? name.length : 0;
        for (var r = 0; r < rows; r++) {
          var v = t.getCell(r, c);
          var nl = v.search(/[\r\n]/);
          var len = nl < 0 ? v.length : nl;
          if (len > w) w = len;
        }
        out.push({ name: name, width: Math.min(w, COL_WIDTH_CAP) });
      }
      return out;
    }

    // Rectangles {r0, r1, c0, c1} enters, inclusius i dins la taula.
    function rectsOf(t, m) {
      var rs = m.rects;
      if (!Array.isArray(rs) || !rs.length) throw new Error(m.type + ': rects must be a non-empty array');
      if (rs.length > RECTS_MAX) throw new Error(m.type + ': too many rects (' + rs.length + ' > ' + RECTS_MAX + ')');
      return rs.map(function (q) {
        if (!q || ![q.r0, q.r1, q.c0, q.c1].every(Number.isInteger) || q.r0 < 0 || q.c0 < 0 || q.r0 > q.r1 || q.c0 > q.c1 ||
          q.r1 >= t.rowCount || q.c1 >= t.colCount) throw new Error(m.type + ': rect out of range');
        return { r0: q.r0, r1: q.r1, c0: q.c0, c1: q.c1 };
      });
    }
    function blockOf(m) {
      var b = m.block;
      if (!Array.isArray(b) || !b.length || !Array.isArray(b[0]) || !b[0].length) throw new Error('region: block must be [[string]]');
      var w = b[0].length;
      if (b.length * w > BLOCK_MAX) throw new Error('region: block too big');
      for (var i = 0; i < b.length; i++) {
        if (!Array.isArray(b[i]) || b[i].length !== w) throw new Error('region: block must be rectangular');
        for (var j = 0; j < w; j++) if (typeof b[i][j] !== 'string') throw new Error('region: block values must be strings');
      }
      return b;
    }
    // Intervals fusionats [[a, b]] d'una llista de parells.
    function merged(list) {
      list.sort(function (x, y) { return x[0] - y[0]; });
      var out = [];
      for (var i = 0; i < list.length; i++) {
        var p = out[out.length - 1];
        if (p && list[i][0] <= p[1] + 1) p[1] = Math.max(p[1], list[i][1]); else out.push([list[i][0], list[i][1]]);
      }
      return out;
    }
    function finishJob(result, error) {
      var j = job;
      job = null;
      if (error) post({ id: j.id, ok: false, error: error });
      else reply(j.id, result);
      while (queue.length && !job) handle(queue.shift());
    }

    // --- 0.6.0: cerca i operacions de text ---
    // Rectangles agrupats per columna: {cols: [columnes ordenades], each(c, fn(r0, r1))}
    function colsRects(rects) {
      var set = {};
      rects.forEach(function (q) { for (var c = q.c0; c <= q.c1; c++) set[c] = 1; });
      return { cols: Object.keys(set).map(Number).sort(function (a, b) { return a - b; }),
        each: function (c, fn) { for (var i = 0; i < rects.length; i++) if (rects[i].c0 <= c && c <= rects[i].c1) fn(rects[i].r0, rects[i].r1); } };
    }
    function preOf(list) { // resultats avaluats a part: per columna, id del diccionari -> resultat
      var by = {};
      list.forEach(function (p) { var mp = new Map(); for (var i = 0; i < p.ids.length; i++) mp.set(p.ids[i], p.out[i]); by[p.c] = mp; });
      return by;
    }
    function findFns(t, m) {
      if (m.pre) { var by = preOf(m.pre); return function (c) { return function (s, id) { return !!(by[c] && by[c].get(id)); }; }; }
      var f = GCSV.finder(m.find);
      return function () { return f; };
    }
    var SAME = { k: 'same' };
    function mapFns(t, map) {
      if (map.pre) {
        var by = preOf(map.pre);
        return function (c) { return function (s, id) { var o = by[c] && by[c].get(id); return o === undefined || o === null ? SAME : { k: 'change', out: o }; }; };
      }
      var f = GCSV.mapper(map.spec);
      return function () { return function (s) { var o = f(s); return o === s ? SAME : { k: 'change', out: o }; }; };
    }
    // {fill: {series: spec} | {above: true}, hiddenRows?}
    function fillOf(t, m) {
      if (m.fill.series) return { series: GCSV.series(m.fill.series) };
      if (!m.fill.above) throw new Error('fill: unknown fill');
      return { above: true, hidden: hiddenFlags(t, m) };
    }
    function hiddenFlags(t, m) {
      if (!m.hiddenRows || !m.hiddenRows.length) return null;
      var hid = new Uint8Array(t.rowCount);
      for (var i = 0; i < m.hiddenRows.length; i++) hid[m.hiddenRows[i]] = 1;
      return hid;
    }
    function dupSpec(t, s, who) {
      if (!s || !Array.isArray(s.cols) || !s.cols.length || s.cols.some(function (c) { return !Number.isInteger(c) || c < 0 || c >= t.colCount; })) throw new Error(who + ': bad columns');
      return s;
    }
    function partsFn(t, m) { // {split: {spec} | {pre}, c} -> function (id) -> parts
      var dict = t.columns[m.c].dict;
      if (m.split.pre) { var by = preOf(m.split.pre)[m.c]; return function (id) { return (by && by.get(id)) || [dict[id]]; }; }
      var f = GCSV.splitter(m.split.spec);
      return function (id) { return f(dict[id]); };
    }
    function liveSearch() { return search && search.rows === table.rowCount && search.cc === table.colCount ? search : null; }
    function markFn(c) {
      var s = liveSearch(), b = s && s.bits[c];
      var dp = dups && dups.cols[c] && dups.rows === table.rowCount && dups.cc === table.colCount ? dups.dup : null;
      if (!b && !dp) return null;
      return function (r) { return b && b[r >> 3] >> (r & 7) & 1 ? 3 : dp && dp[r] ? 4 : 0; };
    }
    function popcount(bits, n) { // bits a 1 de les n primeres posicions
      var k = 0, full = n >> 3;
      for (var i = 0; i < full; i++) { var x = bits[i]; while (x) { x &= x - 1; k++; } }
      if (n & 7) { x = bits[full] & ((1 << (n & 7)) - 1); while (x) { x &= x - 1; k++; } }
      return k;
    }
    function indexOf(s, r, c) {
      var n = 0;
      s.cols.forEach(function (cc) { n += popcount(s.bits[cc], cc <= c ? r + 1 : r); });
      return n;
    }
    // Trams verticals de cel·les (r creixent dins de cada columna), com a molt max; compta-ho tot.
    function Runs(max) { this.max = max > 0 ? Math.min(max, RECTS_MAX) : INVALID_PARTS_MAX; this.rects = []; this.parts = 0; this.cells = 0; this.last = null; }
    Runs.prototype.add = function (r, c) {
      var l = this.last;
      this.cells++;
      if (l && l.c0 === c && l.r1 === r - 1) { l.r1 = r; return; }
      this.last = { r0: r, r1: r, c0: c, c1: c };
      this.parts++;
      if (this.rects.length < this.max) this.rects.push(this.last);
    };
    Runs.prototype.result = function () { return { rects: this.rects, cells: this.cells, parts: this.parts, truncated: this.parts > this.rects.length }; };

    var ops = {
      load: function (m) {
        if (!(m.bytes instanceof ArrayBuffer)) throw new Error('load: bytes must be an ArrayBuffer');
        bytes = new Uint8Array(m.bytes);
        search = null; dups = null;
        table = null; undo = null; cache = null; importEncoding = null; cleanMark = START; pendingMark = null; pendingBytes = null;
        fileFormat = null; pendingFormat = null; inferGen++; types = []; valid = []; invCount = [];
        detected = GCSV.detectEncoding(bytes);
        var c = textFor(detected.encoding);
        return { result: {
          encoding: detected.encoding, bom: detected.bom,
          lineEnding: GCSV.detectLineEnding(c.text), separator: GCSV.detectSeparator(c.text),
          size: bytes.length,
        } };
      },
      // Línies físiques sense final de línia; total = nombre de línies (un final de línia
      // darrer no crea una línia buida addicional; text buit = 0 línies).
      rawLines: function (m) {
        var c = textFor(m.encoding), starts = lineStarts(c), total = starts.length;
        var from = Math.max(0, Math.floor(num(m, 'from'))), to = Math.min(total, from + Math.max(0, Math.floor(num(m, 'count'))));
        var lines = [];
        for (var i = from; i < to; i++) {
          var end = i + 1 < total ? starts[i + 1] : c.text.length;
          lines.push(c.text.slice(starts[i], end).replace(/\r\n$|\n$|\r$/, ''));
        }
        return { result: { lines: lines, total: total } };
      },
      preview: function (m) {
        return { result: GCSV.parsePreview(textFor(m.encoding).text, m.opts) };
      },
      import: function (m, id) {
        var c = textFor(m.encoding);
        search = null; dups = null;
        table = null; undo = null; everDropped = false; inferGen++; // allibera la taula anterior abans de construir-ne una de nova
        var t = GCSV.Table.fromText(c.text, m.opts, function (f) { post({ id: id, progress: f }); });
        cache = null; // només la taula conserva memòria
        table = t; resetTypes(t); undo = new GCSV.UndoStack(m.undoBudget); undo.onDrop = function (n, recs) { if (!recs || recs.some(function (x) { return !x.view; })) everDropped = true; };
        // els passos de mides surten abans que les edicions i tenen un pressupost propi (VIEW_BUDGET)
        viewBytes = 0; viewBudget = m.viewBudget > 0 ? m.viewBudget : VIEW_BUDGET;
        undo.preferDrop = isView;
        undo.onRemove = function (x) { if (x.view) viewBytes -= x.bytes; };
        var onDrop = undo.onDrop;
        undo.onDrop = function (n, recs) { lastDropped += n; onDrop(n, recs); };
        clip = null; importEncoding = m.encoding; cleanMark = START; pendingMark = null; pendingBytes = null;
        fileFormat = null; pendingFormat = null; // el format nou és el de la importació
        return { result: {
          rowCount: t.rowCount, colCount: t.colCount, columns: columnsInfo(t),
          irregularRows: t.meta.irregularRows, firstIrregular: t.meta.firstIrregular,
        } };
      },
      // 0.4.0: inv (només si alguna columna del bloc té tipus): Uint8Array files × columnes, 1 = invàlida.
      window: function (m) {
        var t = requireTable();
        var r0 = Math.floor(num(m, 'r0')), r1 = Math.floor(num(m, 'r1')), c0 = Math.floor(num(m, 'c0')), c1 = Math.floor(num(m, 'c1'));
        var cells = t.getWindow(r0, r1, c0, c1), out = { cells: cells }, transfer;
        r0 = Math.max(0, Math.min(r0, t.rowCount)); r1 = Math.max(r0, Math.min(r1, t.rowCount));
        c0 = Math.max(0, Math.min(c0, t.colCount)); c1 = Math.max(c0, Math.min(c1, t.colCount));
        var w = c1 - c0, inv = null;
        for (var c = c0; c < c1; c++) {
          var bad = badFn(c);
          if (!bad) continue;
          if (!inv) inv = new Uint8Array((r1 - r0) * w);
          var idx = t.columns[c].idx;
          for (var r = r0; r < r1; r++) if (bad(idx[r])) inv[(r - r0) * w + c - c0] = 1;
        }
        if (inv) { out.inv = inv; transfer = [inv.buffer]; }
        // 0.6.0: marks (només si n'hi ha): 3 coincidència de cerca, 4 duplicada
        var marks = null;
        for (c = c0; c < c1; c++) {
          var mark = markFn(c);
          if (!mark) continue;
          if (!marks) marks = new Uint8Array((r1 - r0) * w);
          for (r = r0; r < r1; r++) marks[(r - r0) * w + c - c0] = mark(r);
        }
        if (marks) { out.marks = marks; transfer = (transfer || []).concat([marks.buffer]); }
        return { result: out, transfer: transfer };
      },
      density: function (m) {
        var t = requireTable();
        var states = t.densityWindow(Math.floor(num(m, 'r0')), Math.floor(num(m, 'r1')), Math.floor(num(m, 'c0')), Math.floor(num(m, 'c1')), Math.floor(num(m, 'step')), badFn, markFn);
        return { result: { states: states }, transfer: [states.buffer] };
      },
      columnInfo: function (m) {
        var t = requireTable(), c = int(m, 'c');
        if (c < 0 || c >= t.colCount) throw new Error('columnInfo: column out of range');
        var idx = t.columns[c].idx, empty = 0;
        for (var r = 0; r < t.rowCount; r++) if (idx[r] === 0) empty++;
        var ty = types[c] || { type: 'text', fmt: null, inferred: false };
        return { result: { name: t.columns[c].name, index: c, empty: empty, type: ty.type, fmt: ty.fmt, inferred: ty.inferred, invalid: invalidCount(c) } };
      },
      // 0.3.0: valor complet d'una cel·la (indicador flotant, barra de contingut), retallat a max
      // caràcters (per defecte CELL_MAX); length és la longitud real.
      cell: function (m) {
        var t = requireTable(), r = int(m, 'r'), c = int(m, 'c');
        if (r < 0 || r >= t.rowCount || c < 0 || c >= t.colCount) throw new Error('cell: cell out of range');
        var v = t.getCell(r, c), max = capOf(m);
        return { result: { value: v.length > max ? v.slice(0, max) : v, length: v.length } };
      },
      // 0.3.0: valors d'una fila per al visor de fila: {r, cols: [c, ...], max} -> {values: [[valor retallat, longitud]]}
      rowValues: function (m) {
        var t = requireTable(), r = int(m, 'r'), max = capOf(m);
        if (r < 0 || r >= t.rowCount) throw new Error('rowValues: row out of range');
        if (!Array.isArray(m.cols) || m.cols.length > ROW_VALUES_MAX) throw new Error('rowValues: cols must be an array of columns');
        var out = [];
        for (var k = 0; k < m.cols.length; k++) {
          var c = m.cols[k];
          if (!Number.isInteger(c) || c < 0 || c >= t.colCount) throw new Error('rowValues: column out of range');
          var v = t.getCell(r, c);
          out.push([v.length > max ? v.slice(0, max) : v, v.length]);
        }
        return { result: { values: out } };
      },
      setCell: function (m) {
        var t = requireTable(), r = int(m, 'r'), c = int(m, 'c');
        if (typeof m.value !== 'string') throw new Error('setCell: value must be a string');
        if (r < 0 || r >= t.rowCount || c < 0 || c >= t.colCount) throw new Error('setCell: cell out of range');
        // mateix valor: cap registre de desfer (changed: null)
        if (t.getCell(r, c) === m.value) return { result: undoState(null) };
        undo.push(t.setCell(r, c, m.value));
        invCount[c] = null;
        return { result: undoState([{ r: r, c: c }]) };
      },
      // Ctrl+fletxa, semàntica de full de càlcul: si la veïna en aquella direcció és buida, va a
      // la primera no buida (o a la vora de la taula si no n'hi ha); si no és buida, va a l'última
      // no buida del tram contigu. A la vora, es queda on és.
      edge: function (m) {
        var t = requireTable(), r = int(m, 'r'), c = int(m, 'c');
        if (r < 0 || r >= t.rowCount || c < 0 || c >= t.colCount) throw new Error('edge: cell out of range');
        var dirs = { up: [-1, 0], down: [1, 0], left: [0, -1], right: [0, 1] };
        if (typeof m.dir !== 'string' || !Object.prototype.hasOwnProperty.call(dirs, m.dir)) throw new Error('edge: dir must be up, down, left or right');
        var d = dirs[m.dir];
        var dr = d[0], dc = d[1];
        function inside(rr, cc) { return rr >= 0 && rr < t.rowCount && cc >= 0 && cc < t.colCount; }
        function full(rr, cc) { return t.columns[cc].idx[rr] !== 0; }
        var nr = r + dr, nc = c + dc;
        if (!inside(nr, nc)) return { result: { r: r, c: c } };
        if (full(nr, nc)) {
          while (inside(nr + dr, nc + dc) && full(nr + dr, nc + dc)) { nr += dr; nc += dc; }
        } else {
          while (inside(nr + dr, nc + dc) && !full(nr, nc)) { nr += dr; nc += dc; }
        }
        return { result: { r: nr, c: nc } };
      },
      // 0.3.0 (T4): UNA operació sobre una regió (els rectangles disjunts de la selecció), un sol pas de
      // desfer. {rects, block | clip: true, origin: {r, c}?, stepCells?} -> {changed: [{r, c, r1, c1}] | null,
      // canUndo, canRedo, dirty, cells (canviades), dropped (passos antics descartats)} o {cancelled: true}.
      // Avança per passos de STEP_MS (amb progrés); cancelRegion la desfà i deixa la taula igual.
      // 0.4.0: {rects, normalize: {target}}: Columna › Normalitza el format. Cada columna dels rectangles es
      // reescriu des del seu tipus i format cap a target (GCSV.normalizer); les invàlides i les que no es poden
      // convertir sense perdre res es deixen igual i es compten (counts: {invalid, skip}). La columna passa a
      // tenir el format de destinació, dins del MATEIX registre de desfer (types).
      region: function (m, id) {
        var t = requireTable(), rects = rectsOf(t, m), block, ed, tlist = null;
        var stepCells = m.stepCells > 0 ? m.stepCells : 0;
        if (m.normalize) {
          var target = m.normalize.target, ncols = {};
          rects.forEach(function (q) { for (var c = q.c0; c <= q.c1; c++) ncols[c] = 1; });
          tlist = Object.keys(ncols).map(Number).map(function (c) {
            var src = normSource(c, m.normalize, 'region');
            var after = GCSV.fmtAfter(src.type, target);
            return { c: c, before: typeState(c), after: { type: src.type, fmt: after, set: true }, fn: GCSV.normalizer(src.type, src.fmt, target) };
          });
          var fns = {};
          tlist.forEach(function (x) { fns[x.c] = x.fn; delete x.fn; });
          ed = new GCSV.MapEdit(t, rects, function (c) { return fns[c]; });
          tlist = tlist.filter(function (x) { return !sameType(x.before, x.after) || !x.before.set; });
        } else if (m.fill) { // 0.7.0: sèries i buits amb el valor de sobre
          ed = new GCSV.FillEdit(t, rects, fillOf(t, m));
        } else if (m.map) { // 0.6.0: {rects, map: {spec} | {pre}}: substituir (i, des de la 0.7.0, la neteja)
          ed = new GCSV.MapEdit(t, rects, mapFns(t, m.map), true);
        } else {
          if (m.clip) { if (!clip) throw new Error('region: no clipboard block'); block = clip; } else block = blockOf(m);
          var o = m.origin && Number.isInteger(m.origin.r) && Number.isInteger(m.origin.c) ? m.origin : { r: rects[0].r0, c: rects[0].c0 };
          ed = new GCSV.RegionEdit(t, rects, block, o);
        }
        job = { id: id, cancel: false };
        var my = job, pushed = false, usedClip = !!m.clip;
        function extra(res) {
          if (ed.counts) { res.invalid = ed.counts.invalid; res.skipped = ed.counts.skip; res.lead0 = ed.counts.lead0; }
          if (tlist) res.types = tlist.map(function (x) { return typeOut(x.c); });
          return res;
        }
        function finish(res, err) {
          if (usedClip) clip = null; // el bloc preparat no es guarda més enllà de l'operació
          finishJob(res, err);
        }
        function step() {
          if (job !== my) return;
          try {
            if (my.cancel) { ed.rollback(); finish(Object.assign(undoState(null), { cancelled: true })); return; }
            if (!ed.run(STEP_MS, stepCells)) {
              post({ id: id, progress: ed.total ? ed.done / ed.total : 0 });
              setTimeout(step, 0);
              return;
            }
            lastDropped = 0;
            if (!ed.changed) {
              if (tlist && tlist.length) { applyTypeStates(tlist, 'after'); pushViewRecord(typeRecord(tlist)); }
              finish(extra(Object.assign(undoState(null), { cells: 0, dropped: lastDropped })));
              return;
            }
            var rec = ed.record();
            if (tlist && tlist.length) {
              var base = rec, list = tlist;
              applyTypeStates(list, 'after');
              rec = { region: true, types: list, bytes: base.bytes + TYPE_REC_BYTES * list.length,
                undo: function (tt) { var x = base.undo(tt); applyTypeStates(list, 'before'); return x; },
                redo: function (tt) { var x = base.redo(tt); applyTypeStates(list, 'after'); return x; } };
            }
            undo.push(rec);
            pushed = true;
            touch(ed.changedRects());
            finish(extra(Object.assign(undoState(ed.changedRects()), { cells: ed.changed, dropped: lastDropped })));
          } catch (e) {
            if (job !== my) return; // ja s'ha respost (l'error ve de després): res a desfer
            // amb el registre ja a la pila, la taula és coherent amb ella: no es desfà res
            if (!pushed) { try { ed.rollback(); } catch (e2) { /* res */ } }
            finish(null, e && e.message ? e.message : String(e));
          }
        }
        setTimeout(step, 0);
        return { async: true };
      },
      // --- 0.6.0: cerca i substitució ---
      // Textos diferents de cada columna dins dels rectangles, per avaluar una expressió regular a part (evalText):
      // {rects} -> {cols: [{c, ids: Uint32Array (entrades del diccionari), texts}]}
      texts: function (m, id) {
        var t = requireTable(), by = colsRects(rectsOf(t, m)), out = [];
        return scanJob(id, by.cols, function (c) {
          var col = t.columns[c], seen = new Uint8Array(col.dict.length), ids = [];
          by.each(c, function (r0, r1) { for (var r = r0; r <= r1; r++) { var x = col.idx[r]; if (!seen[x]) { seen[x] = 1; ids.push(x); } } });
          out.push({ c: c, ids: Uint32Array.from(ids), texts: ids.map(function (i) { return col.dict[i]; }) });
        }, function () { return { cols: out }; }, true);
      },
      // Sense taula: s'executa al worker auxiliar de l'app. {kind, spec, lists} -> {out}
      evalText: function (m) { return { result: { out: GCSV.evalText(m.kind, m.spec, m.lists) } }; },
      // {rects, find: spec} o {rects, pre} -> {cells, rows, cols} | {cancelled: true}. Les cel·les trobades queden marcades.
      search: function (m, id) {
        var t = requireTable(), by = colsRects(rectsOf(t, m)), fns = findFns(t, m);
        search = null;
        var s = { bits: {}, any: new Uint8Array((t.rowCount + 7) >> 3), cols: [], cells: 0, rows: t.rowCount, cc: t.colCount };
        return scanJob(id, by.cols, function (c) {
          var col = t.columns[c], fn = fns(c), memo = new Uint8Array(col.dict.length), bits = null;
          by.each(c, function (r0, r1) {
            for (var r = r0; r <= r1; r++) {
              var x = col.idx[r];
              if (!memo[x]) memo[x] = fn(col.dict[x], x) ? 2 : 1;
              if (memo[x] !== 2) continue;
              if (!bits) bits = new Uint8Array((t.rowCount + 7) >> 3);
              if (bits[r >> 3] >> (r & 7) & 1) continue;
              bits[r >> 3] |= 1 << (r & 7); s.any[r >> 3] |= 1 << (r & 7); s.cells++;
            }
          });
          if (bits) { s.bits[c] = bits; s.cols.push(c); }
        }, function () {
          search = s;
          return { cells: s.cells, rows: popcount(s.any, t.rowCount), cols: s.cols.length };
        }, true);
      },
      searchClear: function () { search = null; return { result: {} }; },
      // Coincidència següent (dir 1) o anterior (-1) en ordre de lectura, fent la volta. inclusive: la cel·la (r, c) hi compta.
      // -> {r, c, index (1..cells), cells, wrapped} | {none: true}
      searchNext: function (m) {
        requireTable();
        var s = liveSearch(), r = int(m, 'r'), c = int(m, 'c'), d = m.dir < 0 ? -1 : 1;
        if (!s || !s.cells) return { result: { none: true } };
        function scan(row, from) { // primera columna trobada d'aquesta fila a partir de from en el sentit d
          if (!(s.any[row >> 3] >> (row & 7) & 1)) return -1;
          for (var k = d > 0 ? 0 : s.cols.length - 1; k >= 0 && k < s.cols.length; k += d) {
            var cc = s.cols[k];
            if (d > 0 ? cc >= from : cc <= from) if (s.bits[cc][row >> 3] >> (row & 7) & 1) return cc;
          }
          return -1;
        }
        var row = Math.max(0, Math.min(r, s.rows - 1)), hit = scan(row, m.inclusive ? c : c + d), wrapped = false;
        for (var n = 0; hit < 0 && n <= s.rows; n++) {
          row += d;
          if (row < 0 || row >= s.rows) { row = d > 0 ? 0 : s.rows - 1; wrapped = true; }
          hit = scan(row, d > 0 ? 0 : s.cc);
        }
        if (hit < 0) return { result: { none: true } };
        return { result: { r: row, c: hit, index: indexOf(s, row, hit), cells: s.cells, wrapped: wrapped } };
      },
      // Primeres coincidències en ordre de lectura, per a la llista: {max, chars} -> {items: [[r, c, text retallat]], cells}
      searchList: function (m) {
        var t = requireTable(), s = liveSearch(), max = Math.min(5000, m.max > 0 ? m.max : 500), ch = m.chars > 0 ? m.chars : 160, items = [];
        if (!s) return { result: { items: items, cells: 0 } };
        for (var r = 0; r < s.rows && items.length < max; r++) {
          if (!s.any[r >> 3]) { r |= 7; continue; }
          if (!(s.any[r >> 3] >> (r & 7) & 1)) continue;
          for (var k = 0; k < s.cols.length && items.length < max; k++) {
            if (s.bits[s.cols[k]][r >> 3] >> (r & 7) & 1) items.push([r, s.cols[k], t.getCell(r, s.cols[k]).slice(0, ch)]);
          }
        }
        return { result: { items: items, cells: s.cells } };
      },
      // Coincidències com a parts de la selecció (trams verticals per columna, com invalidRects).
      searchRects: function (m, id) {
        requireTable();
        var s = liveSearch(), run = new Runs(m.max);
        return scanJob(id, s ? s.cols : [], function (c) {
          var b = s.bits[c];
          for (var r = 0; r < s.rows; r++) {
            if (!b[r >> 3]) { r |= 7; continue; }
            if (b[r >> 3] >> (r & 7) & 1) run.add(r, c);
          }
        }, function () { return run.result(); }, true);
      },
      // Previsualització d'una operació de text: {rects, map} -> {change, same, examples: [[r, c, abans, després]] (100),
      // rects (trams de cel·les que canvien), parts, truncated}
      mapPreview: function (m, id) {
        var t = requireTable(), by = colsRects(rectsOf(t, m)), fns = mapFns(t, m.map), run = new Runs(RECTS_MAX), same = 0, ex = [];
        return scanJob(id, by.cols, function (c) {
          var col = t.columns[c], fn = fns(c), memo = new Array(col.dict.length);
          by.each(c, function (r0, r1) {
            for (var r = r0; r <= r1; r++) {
              var x = col.idx[r], v = memo[x] || (memo[x] = fn(col.dict[x], x));
              if (v.k !== 'change') { same++; continue; }
              run.add(r, c);
              if (ex.length < MAP_EXAMPLES) ex.push([r, c, col.dict[x].slice(0, 200), v.out.slice(0, 200)]);
            }
          });
        }, function () { var res = run.result(); res.change = res.cells; res.same = same; res.examples = ex; return res; }, true);
      },
      // Com mapPreview, per a les operacions que depenen de la posició: {rects, fill, hiddenRows?}
      fillPreview: function (m, id) {
        var t = requireTable(), fill = fillOf(t, m), strips = GCSV.fillStrips(rectsOf(t, m)), run = new Runs(RECTS_MAX), ex = [], pos = {}, all = 0;
        return scanJob(id, strips, function (s) {
          var col = t.columns[s.c];
          all += s.r1 - s.r0 + 1;
          GCSV.walkStrip(t, s, fill, pos, function (r, nid, text) {
            var old = col.dict[col.idx[r]], v = nid < 0 ? text : col.dict[nid];
            if (v === old) return;
            run.add(r, s.c);
            if (ex.length < MAP_EXAMPLES) ex.push([r, s.c, old.slice(0, 200), v.slice(0, 200)]);
          });
        }, function () { var res = run.result(); res.change = res.cells; res.same = all - res.cells; res.examples = ex; return res; }, true);
      },
      // 0.7.0: dividir una columna. splitPreview -> {count (columnes noves), rows (files que es parteixen), examples: [[r, text, [parts]]] (100)}
      splitPreview: function (m) {
        var t = requireTable(), c = int(m, 'c'), rows = 0, k = 1, ex = [];
        if (c < 0 || c >= t.colCount) throw new Error('splitPreview: column out of range');
        var fn = partsFn(t, m), col = t.columns[c], memo = new Array(col.dict.length);
        for (var r = 0; r < t.rowCount; r++) {
          var x = col.idx[r], p = memo[x] || (memo[x] = fn(x));
          if (p.length < 2) continue;
          rows++;
          if (p.length > k) k = p.length;
          if (ex.length < MAP_EXAMPLES) ex.push([r, col.dict[x].slice(0, 200), p.slice(0, 12).map(function (s) { return s.slice(0, 80); })]);
        }
        return { result: { count: k, rows: rows, examples: ex } };
      },
      // {c, split, keep}: un pas de desfer; s'aplica a totes les files. Les columnes noves reben el tipus que els escau.
      split: function (m) {
        var t = requireTable(), c = int(m, 'c');
        if (c < 0 || c >= t.colCount) throw new Error('split: column out of range');
        var base = GCSV.splitColumn(t, c, partsFn(t, m), !!m.keep), rec = structural(null, base.colOrder, base);
        for (var i = 0; i < base.count; i++) { var ty = GCSV.inferColumn(t, base.first + i); setColType(base.first + i, ty.type, ty.fmt, false); }
        return structReply(rec, null, base.colOrder);
      },
      // 0.8.0: {spec, hiddenRows?, mark?, rects?: 'all' | 'first' | 'last', max?} -> {groups, rows, examples: [{rows (5
      // primeres), n, values}] (50 grups), runs: [[r0, r1]] (totes les duplicades, o les que sobren conservant la primera o
      // l'última), parts}. mark: queden marcades a la graella (columnes de la clau).
      duplicates: function (m) {
        var t = requireTable(), sp = dupSpec(t, m.spec, 'duplicates'), res = GCSV.findDuplicates(t, types, sp, hiddenFlags(t, m)), r;
        var out = { groups: res.groups, rows: res.rows };
        if (m.mark) {
          var cs = {};
          sp.cols.forEach(function (c) { cs[c] = 1; });
          dups = { dup: res.dup, cols: cs, rows: t.rowCount, cc: t.colCount };
        } else if (m.rects) {
          var f = m.rects === 'all' ? res.dup : GCSV.duplicateSurplus(res, m.rects === 'last'), runs = [], parts = 0, st = -1, max = m.max > 0 ? m.max : INVALID_PARTS_MAX;
          for (r = 0; r <= t.rowCount; r++) {
            if (r < t.rowCount && f[r]) { if (st < 0) st = r; } else if (st >= 0) { parts++; if (runs.length < max) runs.push([st, r - 1]); st = -1; }
          }
          out.runs = runs; out.parts = parts;
        } else {
          var by = new Map(), ex = [];
          for (r = 0; r < t.rowCount; r++) {
            if (!res.dup[r]) continue;
            var g = res.group[r], x = by.get(g);
            if (!x) {
              if (ex.length >= DUP_EXAMPLES) continue;
              x = { rows: [], n: res.size[g], values: sp.cols.slice(0, 8).map(function (c) { return t.getCell(r, c).slice(0, 80); }) };
              by.set(g, x); ex.push(x);
            }
            if (x.rows.length < 5) x.rows.push(r);
          }
          out.examples = ex;
        }
        return { result: out };
      },
      dupClear: function () { dups = null; return { result: {} }; },
      // {spec, hiddenRows?, last}: elimina les files que sobren. Un pas de desfer.
      dupRemove: function (m) {
        var t = requireTable(), sp = dupSpec(t, m.spec, 'dupRemove');
        var gone = GCSV.duplicateSurplus(GCSV.findDuplicates(t, types, sp, hiddenFlags(t, m)), !!m.last), keep = [];
        for (var r = 0; r < t.rowCount; r++) if (!gone[r]) keep.push(r);
        if (keep.length === t.rowCount) return { result: undoState(null) };
        var order = Int32Array.from(keep), rec = structural(order, null);
        return structReply(rec, order, null);
      },
      cancelScan: function () { if (job && job.scan) job.cancel = true; return { result: {} }; },
      cancelRegion: function () {
        if (job) job.cancel = true;
        return { result: { cancelling: !!job } };
      },
      // Text TSV de la selecció. Parts disjuntes: es copien les files i les columnes tocades (unió dels
      // intervals, sense les que no hi són), i dins d'aquesta graella les cel·les no seleccionades queden
      // buides. Massa gran: {tooBig: true, cells} (sense text).
      copy: function (m) {
        var t = requireTable(), rects = rectsOf(t, m);
        var maxCells = m.maxCells > 0 ? Math.min(m.maxCells, COPY_MAX_CELLS) : COPY_MAX_CELLS;
        var maxChars = m.maxChars > 0 ? Math.min(m.maxChars, COPY_MAX_CHARS) : COPY_MAX_CHARS;
        var rows = merged(rects.map(function (q) { return [q.r0, q.r1]; })), cols = merged(rects.map(function (q) { return [q.c0, q.c1]; }));
        var nR = 0, nC = 0, k;
        for (k = 0; k < rows.length; k++) nR += rows[k][1] - rows[k][0] + 1;
        for (k = 0; k < cols.length; k++) nC += cols[k][1] - cols[k][0] + 1;
        if (nR * nC > maxCells) return { result: { tooBig: true, cells: nR * nC, rows: nR, cols: nC } };
        var byR = rects.slice().sort(function (a, b) { return a.r0 - b.r0; }), ptr = 0, active = [], out = [], len = 0;
        for (var ri = 0; ri < rows.length; ri++) {
          for (var r = rows[ri][0]; r <= rows[ri][1]; r++) {
            while (ptr < byR.length && byR[ptr].r0 <= r) active.push(byR[ptr++]);
            active = active.filter(function (q) { return q.r1 >= r; });
            var line = [];
            for (var ci = 0; ci < cols.length; ci++) {
              for (var c = cols[ci][0]; c <= cols[ci][1]; c++) {
                var inside = false;
                for (k = 0; k < active.length; k++) if (c >= active[k].c0 && c <= active[k].c1) { inside = true; break; }
                line.push(inside ? GCSV.tsvField(t.getCell(r, c)) : '');
              }
            }
            var s = line.join('\t');
            len += s.length + 2;
            if (len > maxChars) return { result: { tooBig: true, chars: len, cells: nR * nC, rows: nR, cols: nC } };
            out.push(s);
          }
        }
        return { result: { text: out.join('\r\n'), rows: nR, cols: nC } };
      },
      // Analitza el text del porta-retalls (TSV) i el deixa preparat per a region {clip: true}.
      // -> {rows, cols, single (una sola cel·la), value (si és una sola, retallat a 200), suspect} | {tooBig: true, cells}
      clipPrepare: function (m) {
        requireTable();
        if (typeof m.text !== 'string') throw new Error('clipPrepare: text must be a string');
        var p = GCSV.parseTSV(m.text, BLOCK_MAX);
        clip = null;
        if (p.tooBig) return { result: { tooBig: true, cells: p.cells } };
        clip = p.block;
        var one = p.rows === 1 && p.cols === 1;
        return { result: { rows: p.rows, cols: p.cols, single: one, value: one ? p.block[0][0].slice(0, 200) : null, suspect: p.suspect } };
      },
      // 0.5.0: {axis: 'rows'|'cols', op: 'insert' (at, count) | 'remove' (iv) | 'duplicate' (iv) | 'move' (iv, to)}
      structure: function (m) {
        var t = requireTable(), isRows = m.axis === 'rows', n = isRows ? t.rowCount : t.colCount, order;
        if (!isRows && m.axis !== 'cols') throw new Error('structure: axis must be rows or cols');
        if (m.op === 'insert') {
          var at = int(m, 'at'), count = int(m, 'count');
          if (at < 0 || at > n || count < 1 || count > (isRows ? 1000000 : 1000)) throw new Error('structure: insert out of range');
          order = GCSV.orders.insert(n, at, count);
        } else if (m.op === 'remove') order = GCSV.orders.remove(n, intervalsOf(m, n));
        else if (m.op === 'duplicate') order = GCSV.orders.duplicate(n, intervalsOf(m, n));
        else if (m.op === 'move') {
          var to = int(m, 'to');
          if (to < 0 || to > n) throw new Error('structure: move out of range');
          order = GCSV.orders.move(n, intervalsOf(m, n), to);
        } else throw new Error('structure: unknown op');
        if (!isRows && !order.length) throw new Error('structure: a table needs at least one column');
        var same = order.length === n;
        for (var i = 0; same && i < n; i++) same = order[i] === i;
        if (same) return { result: undoState(null) };
        var rec = structural(isRows ? order : null, isRows ? null : order);
        return structReply(rec, isRows ? order : null, isRows ? null : order);
      },
      // 0.5.1: ordena el fitxer per una o més columnes: {keys: [{c, desc}]}. UN pas de desfer.
      sort: function (m) {
        var t = requireTable(), keys = m.keys;
        if (!Array.isArray(keys) || !keys.length || keys.some(function (k) { return !Number.isInteger(k.c) || k.c < 0 || k.c >= t.colCount; })) throw new Error('sort: bad keys');
        var order = GCSV.sortOrder(t, types, keys), same = true;
        for (var i = 0; same && i < order.length; i++) same = order[i] === i;
        if (same) return { result: undoState(null) };
        var rec = structural(order, null);
        return structReply(rec, order, null);
      },
      // 0.5.1: files que no passen els filtres (només vista: no canvia res).
      filter: function (m) {
        var t = requireTable(), fs = m.filters;
        if (!Array.isArray(fs) || fs.some(function (f) { return f.op !== 'dups' && (!Number.isInteger(f.c) || f.c < 0 || f.c >= t.colCount); })) throw new Error('filter: bad filters');
        fs.forEach(function (f) { if (f.op === 'dups') dupSpec(t, f.spec, 'filter'); });
        var hidden = fs.length ? GCSV.filterRows(t, types, fs) : new Int32Array(0);
        return { result: { hidden: hidden }, transfer: [hidden.buffer] };
      },
      uniqueValues: function (m) {
        var t = requireTable(), c = int(m, 'c');
        if (c < 0 || c >= t.colCount) throw new Error('uniqueValues: column out of range');
        return { result: GCSV.uniqueValues(t, c, 1000) };
      },
      // 0.5.0: canvi de nom d'una columna (només si el fitxer té capçalera).
      rename: function (m) {
        var t = requireTable(), c = int(m, 'c');
        if (c < 0 || c >= t.colCount) throw new Error('rename: column out of range');
        if (typeof m.name !== 'string') throw new Error('rename: name must be a string');
        if (t.meta.header === null) throw new Error('rename: the file has no header row');
        var col = t.columns[c], old = col.name, oldQ = col.nameQuoted, oldW = t.headerWidth;
        if ((old === null ? '' : old) === m.name && c < oldW) return { result: undoState(null) };
        var oldE = col.nameEdited;
        var rec = { struct: ++structSeq, bytes: 128 + 2 * m.name.length,
          undo: function (tt) { var k = tt.columns[c]; k.name = old; k.nameQuoted = oldQ; k.nameEdited = oldE; tt.headerWidth = oldW; return null; },
          redo: function (tt) { var k = tt.columns[c]; k.name = m.name; k.nameQuoted = false; k.nameEdited = true; tt.headerWidth = Math.max(oldW, c + 1); return null; } };
        rec.redo(t);
        undo.push(rec);
        var out = undoState(null);
        out.structure = structOut(rec, 'after');
        return { result: out };
      },
      // 0.5.2: transposa el fitxer sencer (un pas de desfer). Els tipus es tornen a inferir.
      transpose: function (m) {
        var t = requireTable(), o = { headerToColumn: !!m.headerToColumn, columnToHeader: !!m.columnToHeader };
        if (GCSV.transposeSize(t.rowCount, t.colCount, t.meta.header !== null, o).cols > GCSV.TRANSPOSE_MAX_COLS) throw new Error('transpose: too many columns');
        var tb = types, vb = valid, ff = fileFormat, base = GCSV.transpose(t, o);
        resetTypes(t);
        var ta = types, va = valid;
        // un format adoptat amb «Desa com…» ha de seguir la capçalera que hi ha ara
        var fa = ff ? Object.assign({}, ff, { out: Object.assign({}, ff.out, { header: base.header }) }) : ff;
        function use(which) {
          var old = which === 'before';
          types = old ? tb : ta; valid = old ? vb : va; fileFormat = old ? ff : fa;
          invCount = new Array(table.colCount).fill(null);
          inferGen++;
        }
        var rec = { struct: ++structSeq, bytes: base.bytes, header: { before: base.headerBefore, after: base.header },
          undo: function (tt) { base.apply(tt, 'before'); use('before'); return null; },
          redo: function (tt) { base.apply(tt, 'after'); use('after'); return null; } };
        use('after');
        lastDropped = 0;
        undo.push(rec);
        return structReply(rec, null, null);
      },
      // 0.4.0: un registre amb tipus (canvi de tipus o normalitzar) torna també types: [{c, type, fmt}] (l'estat aplicat).
      undo: function () {
        var t = requireTable(), rec = undo.canUndo ? undo.recs[undo.pos - 1] : null;
        var res = undoState(undo.undo(t));
        touch(res.changed);
        if (rec && rec.view && (rec.view.rows || rec.view.cols)) res.view = viewResult(rec.view, 'before');
        if (rec && rec.types) res.types = rec.types.map(function (x) { return typeOut(x.c); });
        if (rec && rec.struct) { search = null; dups = null; res.structure = structOut(rec, 'before'); }
        return { result: res };
      },
      redo: function () {
        var t = requireTable(), rec = undo.canRedo ? undo.recs[undo.pos] : null;
        var res = undoState(undo.redo(t));
        touch(res.changed);
        if (rec && rec.view && (rec.view.rows || rec.view.cols)) res.view = viewResult(rec.view, 'after');
        if (rec && rec.types) res.types = rec.types.map(function (x) { return typeOut(x.c); });
        if (rec && rec.struct) { search = null; dups = null; res.structure = structOut(rec, 'after'); }
        return { result: res };
      },
      // 0.4.0: inferència de tipus en segon pla, columna a columna (passos de STEP_MS: no és un `job` i no atura
      // les edicions). {first?} = columna per on comença (la primera visible). Cada pas envia progrés
      // {done, total, types: [{c, type, fmt, inferred}]}; la resposta final porta el darrer lot. Les columnes que
      // l'usuari ja ha triat no es toquen. Una importació o una càrrega nova l'aturen ({stopped: true}).
      inferTypes: function (m, id) {
        var t = requireTable(), my = ++inferGen, n = t.colCount, k = 0;
        var first = Number.isInteger(m.first) && m.first >= 0 && m.first < n ? m.first : 0;
        function step() {
          if (my !== inferGen || table !== t) { reply(id, { stopped: true }); return; }
          var t0 = Date.now(), batch = [];
          try {
            while (k < n) {
              var c = (first + k++) % n;
              if (!types[c].set) {
                var res = GCSV.inferColumn(t, c);
                setColType(c, res.type, res.fmt, false);
              } else types[c].inferred = true;
              batch.push(typeOut(c));
              if (Date.now() - t0 >= STEP_MS) break;
            }
          } catch (e) {
            post({ id: id, ok: false, error: e && e.message ? e.message : String(e) });
            return;
          }
          if (k < n) { post({ id: id, progress: { done: k, total: n, types: batch } }); setTimeout(step, 0); return; }
          reply(id, { done: n, total: n, types: batch });
        }
        setTimeout(step, 0);
        return { async: true };
      },
      // 0.4.0: canvi de tipus triat per l'usuari. {cols, ctype, fmt?} (sense fmt: el que més valors encaixa de cada
      // columna, GCSV.inferFormat). Un pas de desfer que no embruta el fitxer (com les mides).
      // -> {types: [{c, type, fmt}] (només les que canvien), canUndo, canRedo, dirty, changed: null}
      // Revisió 0.4.0 (I3): és un job per columnes (passos de STEP_MS, progrés, cancelRegion = cap canvi) i només
      // puntua els formats del tipus triat; si la columna ja té aquest tipus, en conserva el format. La validesa
      // de les cel·les es calcula després, de manera mandrosa, quan es demanen blocs.
      setType: function (m, id) {
        var t = requireTable(), cols = colsOf(t, m, 'cols');
        if (GCSV.TYPES.indexOf(m.ctype) < 0) throw new Error('setType: unknown ctype');
        var given = m.fmt === undefined || m.fmt === null ? null : GCSV.checkType(m.ctype, m.fmt);
        var list = [];
        return scanJob(id, cols, function (c) {
          var before = typeState(c), fmt = null;
          if (m.ctype !== 'text') fmt = given || (before.type === m.ctype && before.fmt ? before.fmt : GCSV.inferFormat(t, c, m.ctype));
          var after = { type: m.ctype, fmt: fmt, set: true };
          if (sameType(before, after) && before.set) return;
          list.push({ c: c, before: before, after: after });
        }, function () {
          if (!list.length) return Object.assign(undoState(null), { types: [] });
          applyTypeStates(list, 'after');
          pushViewRecord(typeRecord(list));
          return Object.assign(undoState(null), { types: list.map(function (x) { return typeOut(x.c); }) });
        });
      },
      // 0.4.0: format que més valors encaixa per a un tipus, en una columna. {c, ctype} -> {fmt}
      suggestFormat: function (m) {
        var t = requireTable(), c = int(m, 'c');
        if (c < 0 || c >= t.colCount) throw new Error('suggestFormat: column out of range');
        if (GCSV.TYPES.indexOf(m.ctype) < 0) throw new Error('suggestFormat: unknown ctype');
        return { result: { fmt: GCSV.inferFormat(t, c, m.ctype) } };
      },
      // 0.4.0: quantes cel·les d'una columna serien invàlides amb un tipus i un format. {c, ctype, fmt} -> {invalid, values}
      checkType: function (m) {
        var t = requireTable(), c = int(m, 'c');
        if (c < 0 || c >= t.colCount) throw new Error('checkType: column out of range');
        var fmt = GCSV.checkType(m.ctype, m.fmt), check = GCSV.validator(m.ctype, fmt), col = t.columns[c];
        var bits = new Uint8Array(col.dict.length), bad = 0, values = 0;
        for (var r = 0; r < t.rowCount; r++) {
          var id = col.idx[r];
          if (!id) continue;
          values++;
          if (!check) continue;
          var x = bits[id];
          if (!x) { x = check(col.dict[id]) ? 1 : 2; bits[id] = x; }
          if (x === 2) bad++;
        }
        return { result: { invalid: bad, values: values } };
      },
      // 0.4.0: previsualització de Normalitza el format (job de lectura). {cols, ctype?, source?, target} ->
      // {change, same, invalid, skip, empty, lead0, examples: [[abans, després]] (3), leadExamples} | {cancelled: true}
      // Revisió (I2): lectures de l'origen de la columna c, per mostrar-les i deixar-les corregir.
      // {c} -> {type, fmt (la de la columna), n (mostra), readings: [{type, fmt, fits}]}
      sourceReadings: function (m) {
        var t = requireTable(), c = int(m, 'c');
        if (c < 0 || c >= t.colCount) throw new Error('sourceReadings: column out of range');
        var ty = types[c];
        if (!ty || ty.type === 'text') throw new Error('sourceReadings: column ' + (c + 1) + ' has no type');
        var r = GCSV.typeReadings(t, c, ty.type);
        return { result: { type: ty.type, fmt: ty.fmt, n: r.n, readings: r.readings } };
      },
      normalizePreview: function (m, id) {
        var t = requireTable(), cols = colsOf(t, m, 'cols');
        var fns = cols.map(function (c) {
          var src = normSource(c, m, 'normalizePreview');
          return GCSV.normalizer(src.type, src.fmt, m.target);
        });
        // lead0: valors amb zeros inicials que es deixen igual (també dins de skip); leadExamples: alguns
        var res = { change: 0, same: 0, invalid: 0, skip: 0, empty: 0, lead0: 0, examples: [], leadExamples: [] }, seen = {}, k = 0;
        return scanJob(id, cols, function (c) {
          var fn = fns[k++], col = t.columns[c], memo = new Array(col.dict.length);
          for (var r = 0; r < t.rowCount; r++) {
            var cid = col.idx[r];
            if (cid === 0) { res.empty++; continue; }
            var x = memo[cid];
            if (!x) x = memo[cid] = fn(col.dict[cid]);
            res[x.k]++;
            if (x.lead0) { res.lead0++; if (res.leadExamples.length < NORM_EXAMPLES && !seen['0' + col.dict[cid]]) { seen['0' + col.dict[cid]] = 1; res.leadExamples.push(col.dict[cid].slice(0, 80)); } }
            if (x.k === 'change' && res.examples.length < NORM_EXAMPLES && !seen[col.dict[cid]]) {
              seen[col.dict[cid]] = 1;
              res.examples.push([col.dict[cid].slice(0, 80), x.out.slice(0, 80)]);
            }
          }
        }, function () { return res; });
      },
      // 0.4.0: Dades › Selecciona les cel·les invàlides (job de lectura). {cols?, max?} -> {rects: [{r0, r1, c0, c1}]
      // (trams verticals per columna, com a molt max parts), cells (invàlides en total), parts, truncated}
      invalidRects: function (m, id) {
        var t = requireTable(), cols = m.cols ? colsOf(t, m, 'cols') : null;
        var max = m.max > 0 ? Math.min(m.max, INVALID_PARTS_MAX) : INVALID_PARTS_MAX;
        if (!cols) { cols = []; for (var c0 = 0; c0 < t.colCount; c0++) cols.push(c0); }
        cols = cols.filter(function (c) { return !!valid[c]; });
        var rects = [], cells = 0, parts = 0;
        return scanJob(id, cols, function (c) {
          var bad = badFn(c), idx = t.columns[c].idx, start = -1, n = 0;
          for (var r = 0; r <= t.rowCount; r++) {
            var b = r < t.rowCount && bad(idx[r]);
            if (b) { n++; if (start < 0) start = r; }
            else if (start >= 0) {
              parts++;
              if (rects.length < max) rects.push({ r0: start, r1: r - 1, c0: c, c1: c });
              start = -1;
            }
          }
          invCount[c] = n; cells += n;
        }, function () { return { rects: rects, cells: cells, parts: parts, truncated: parts > rects.length }; });
      },
      // 0.3.0: canvi de mides de files/columnes (només de sessió, mai al CSV) com a pas de desfer.
      // view = {rows?: {before, after}, cols?: {before, after}}, cada estat {uniform, sizes: [[i, mida]]}.
      // No embruta el fitxer; undo/redo el retornen a result.view = {state: 'before'|'after', rows?, cols?}.
      pushView: function (m) {
        requireTable();
        var v = m.view, n = 0;
        if (!v || typeof v !== 'object' || (!v.rows && !v.cols)) throw new Error('pushView: view must have rows or cols');
        ['rows', 'cols'].forEach(function (k) {
          if (!v[k]) return;
          ['before', 'after'].forEach(function (w) {
            var st = v[k][w];
            if (!st || typeof st !== 'object' || !Array.isArray(st.sizes)) throw new Error('pushView: ' + k + '.' + w + ' must be {uniform, sizes}');
            if (st.uniform !== null && st.uniform !== undefined && !okSize(st.uniform)) throw new Error('pushView: uniform must be null or a positive size');
            for (var q = 0; q < st.sizes.length; q++) {
              var pr = st.sizes[q];
              if (!Array.isArray(pr) || !Number.isInteger(pr[0]) || pr[0] < 0 || !(pr[1] === null || okSize(pr[1]))) throw new Error('pushView: sizes must be [[index, size|null], ...]');
            }
            n += st.sizes.length;
          });
        });
        var view = {};
        if (v.rows) view.rows = { before: v.rows.before, after: v.rows.after };
        if (v.cols) view.cols = { before: v.cols.before, after: v.cols.after };
        var bytes = 128 + VIEW_PAIR_BYTES * n;
        viewBytes += bytes;
        undo.push({ view: view, bytes: bytes, undo: function () { return null; }, redo: function () { return null; } });
        if (viewBytes > viewBudget) undo.removeOldest(isView, function () { return viewBytes <= viewBudget; });
        return { result: undoState(null) };
      },
      // 0.3.0: mesura per a l'ajust automàtic de mides, amb un pressupost de cel·les (budget).
      //   {cols: [c, ...]} -> {widths: [caràcters de la línia més llarga]} (files mostrejades a passos
      //     regulars si rowCount × columnes passa del pressupost)
      //   {rows: [[a, b], ...], wrap: [[c, caràcters per línia], ...], maxLines}
      //     -> {lines: [[r, línies]] (només les de més d'una), done: files mesurades (en ordre; si el
      //     pressupost s'acaba abans, la resta queda sense mesurar)}
      measure: function (m) {
        var t = requireTable(), budget = m.budget > 0 && isFinite(m.budget) ? m.budget : MEASURE_BUDGET, c, r, k;
        if (Array.isArray(m.cols)) {
          var widths = [], per = Math.min(t.rowCount, Math.max(200, Math.floor(budget / Math.max(1, m.cols.length))));
          var stride = per > 0 ? t.rowCount / per : 1;
          for (k = 0; k < m.cols.length; k++) {
            c = m.cols[k];
            if (!Number.isInteger(c) || c < 0 || c >= t.colCount) throw new Error('measure: column out of range');
            var w = 0;
            for (var j = 0; j < per; j++) {
              var len = GCSV.longestLine(t.getCell(Math.min(t.rowCount - 1, Math.floor(j * stride)), c));
              if (len > w) w = len;
            }
            if (per < t.rowCount) { var lastLen = GCSV.longestLine(t.getCell(t.rowCount - 1, c)); if (lastLen > w) w = lastLen; }
            widths.push(Math.min(w, MEASURE_MAX_CHARS));
          }
          return { result: { widths: widths } };
        }
        if (!Array.isArray(m.rows) || !Array.isArray(m.wrap)) throw new Error('measure: cols or rows+wrap required');
        var wrap = m.wrap.filter(function (p) { return Array.isArray(p) && Number.isInteger(p[0]) && p[0] >= 0 && p[0] < t.colCount; });
        var maxLines = Math.max(1, Math.min(100, m.maxLines | 0 || 1)), lines = [], done = 0, cost = 0, nw = Math.max(1, wrap.length);
        for (var iv = 0; iv < m.rows.length; iv++) {
          var a = Math.max(0, m.rows[iv][0] | 0), b = Math.min(t.rowCount - 1, m.rows[iv][1] | 0);
          for (r = a; r <= b; r++) {
            if (cost + nw > budget && done > 0) return { result: { lines: lines, done: done } };
            var best = 1;
            for (k = 0; k < wrap.length && best < maxLines; k++) {
              var n = GCSV.lineCount(t.getCell(r, wrap[k][0]), Math.max(1, wrap[k][1] | 0), maxLines);
              if (n > best) best = n;
            }
            if (best > 1) lines.push([r, best]);
            cost += nw; done++;
          }
        }
        return { result: { lines: lines, done: done } };
      },
      // Sense opcions: opcions de sortida per defecte (o les del format adoptat amb «Desa com…»), codificació de
      // l'import i BOM detectat (el BOM només es conserva si es desa en la codificació detectada).
      // deferClean: true no marca l'estat com a net fins que l'app confirma l'escriptura amb
      // `saved` (si l'usuari cancel·la l'avís o l'escriptura falla, el punt de canvis es manté).
      // 0.3.0: adopt: true («Desa com…») fa que, un cop confirmat, aquest format (out, encoding, bom) passi a ser
      // el del fitxer. Resposta: {bytes, unrepresentable (caràcters), unrepCells: {cells, first} | null,
      // unquotable: {cells, first} | null, warnings, format: {out, encoding, bom}}.
      save: function (m) {
        var t = requireTable(), ff = fileFormat;
        var out = Object.assign({}, GCSV.defaultOutputOptions(t), ff ? ff.out : {}, m.out || {});
        if (ff) out.explicit = true;
        var enc = m.encoding || (ff ? ff.encoding : importEncoding);
        if (!GCSV.canEncode(enc)) throw new Error('save: cannot write ' + enc);
        var bom = m.bom !== undefined ? !!m.bom : ff && enc === ff.encoding ? ff.bom : (!!detected && detected.bom && enc === detected.encoding);
        if (bom && enc !== 'utf-8' && enc !== 'utf-16le' && enc !== 'utf-16be') bom = false;
        // 0.5.2: exportar només el visible (m.omit = files i columnes a deixar fora): còpia temporal de la
        // taula; el document no canvia (ni net, ni bytes de referència, ni format).
        var rowOrder = null, colOrder = null;
        if (m.omit) {
          var view = Object.assign(new GCSV.Table(), t, { meta: Object.assign({}, t.meta) });
          if (m.omit.rows && m.omit.rows.length) rowOrder = GCSV.orders.remove(t.rowCount, Array.from(m.omit.rows, function (i) { return [i, i]; }));
          if (m.omit.cols && m.omit.cols.length) colOrder = GCSV.orders.remove(t.colCount, Array.from(m.omit.cols, function (i) { return [i, i]; }));
          GCSV.restructure(view, rowOrder, colOrder);
          t = view;
        }
        var r = GCSV.saveBytes(t, out, enc, bom), u8 = r.bytes;
        var buf = u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength ? u8.buffer
          : u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength);
        var fmt = { out: out, encoding: enc, bom: bom };
        // còpia abans de transferir el buffer (el save el cedeix a la pàgina)
        var copy = new Uint8Array(u8);
        if (m.omit) { /* exportació: res no canvia */ }
        else if (m.deferClean) { pendingMark = cleanNow(); pendingBytes = copy; pendingFormat = m.adopt ? fmt : null; }
        else { cleanMark = cleanNow(); pendingMark = null; pendingBytes = null; pendingFormat = null; setSavedBytes(copy, m.adopt ? fmt : null); }
        var st = r.stats || {};
        var unrep = r.unrepresentable > 0 ? GCSV.unrepresentableCells(t, out, enc) : null;
        // en una exportació, les posicions dels avisos tornen a les de la taula oberta
        function real(p) { return p && { r: p.r >= 0 && rowOrder ? rowOrder[p.r] : p.r, c: colOrder ? colOrder[p.c] : p.c }; }
        if (unrep) unrep.first = real(unrep.first);
        return { result: {
          bytes: buf, unrepresentable: r.unrepresentable, warnings: GCSV.saveWarnings(t, out),
          unrepCells: unrep,
          unquotable: st.unquotable ? { cells: st.unquotable, first: real(st.firstUnquotable) } : null,
          format: { out: out, encoding: enc, bom: bom },
        }, transfer: [buf] };
      },
      // 0.3.0: mostra de les mateixes línies amb cada codificació (quadre de codificació), sobre els bytes de
      // referència. {encodings: [..], current, maxLines?} -> {samples: [{encoding, lines, bad}], bom}
      encSamples: function (m) {
        if (!bytes) throw new Error('no file loaded');
        if (!Array.isArray(m.encodings) || m.encodings.length > 200) throw new Error('encSamples: encodings must be an array');
        var cur = typeof m.current === 'string' ? m.current : (importEncoding || (detected && detected.encoding));
        return { result: { samples: GCSV.encodingSamples(bytes, cur, m.encodings, m.maxLines), bom: !!(detected && detected.bom), detected: detected && detected.encoding } };
      },
      // Confirma l'últim save {deferClean}: l'estat d'aquell moment passa a ser el net.
      saved: function () {
        requireTable();
        if (pendingMark === null) throw new Error('saved: no pending save');
        cleanMark = pendingMark; pendingMark = null;
        if (pendingBytes) { setSavedBytes(pendingBytes, pendingFormat); pendingBytes = null; }
        pendingFormat = null;
        return { result: { dirty: isDirty() } };
      },
    };

    function handle(msg) {
      var id = msg && msg.id;
      try {
        var op = Object.prototype.hasOwnProperty.call(ops, msg.type) ? ops[msg.type] : null;
        if (!op) throw new Error('unknown message type: ' + msg.type);
        if (job && !DURING_JOB[msg.type]) { queue.push(msg); return; } // espera que acabi l'operació en bloc
        var r = op(msg, id);
        if (r && r.async) return; // respondrà ella mateixa
        reply(id, r.result, r.transfer);
      } catch (e) {
        post({ id: id, ok: false, error: e && e.message ? e.message : String(e) });
      }
    }
    return handle;
  }

  GCSV.createHandler = createHandler;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
