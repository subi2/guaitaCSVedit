var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.5.1: ordenar i filtrar. Tot es calcula una vegada per valor del diccionari, no per fila.

  var collator = typeof Intl !== 'undefined' ? new Intl.Collator('ca', { numeric: true }) : null;
  function cmpText(a, b) { return collator ? collator.compare(a, b) : (a < b ? -1 : a > b ? 1 : 0); }

  // Clau d'ordenació d'un valor segons el tipus, o null si no hi encaixa.
  function keyOf(s, ty) {
    var x;
    if (ty.type === 'integer' || ty.type === 'decimal') { x = GCSV.parseNumber(s, ty.fmt, ty.type === 'integer'); return x === null ? null : x.value; }
    if (ty.type === 'datetime') { x = GCSV.parseDate(s, ty.fmt.date); return x === null ? null : x.value; }
    if (ty.type === 'boolean') { x = GCSV.parseBool(s, ty.fmt.pair); return x === null ? null : x ? 1 : 0; }
    return s;
  }

  // Rang de cada entrada del diccionari: primer els valors del tipus (en el sentit demanat), després els que
  // no hi encaixen (per text) i sempre al final els buits.
  function ranks(dict, ty, desc) {
    var good = [], bad = [], i, rank = new Int32Array(dict.length);
    for (i = 0; i < dict.length; i++) {
      var s = dict[i];
      if (!s || !s.trim()) continue;
      var k = keyOf(s, ty);
      if (k === null) bad.push({ id: i, k: s }); else good.push({ id: i, k: k });
    }
    var text = ty.type === 'text';
    good.sort(function (a, b) { return text ? cmpText(a.k, b.k) : a.k - b.k; });
    bad.sort(function (a, b) { return cmpText(a.k, b.k); });
    var n = 0;
    for (i = 0; i < good.length; i++) {
      if (i && (text ? cmpText(good[i - 1].k, good[i].k) !== 0 : good[i - 1].k !== good[i].k)) n++;
      rank[good[i].id] = n;
    }
    var top = good.length ? n : 0;
    if (desc) for (i = 0; i < good.length; i++) rank[good[i].id] = top - rank[good[i].id];
    for (i = 0; i < bad.length; i++) rank[bad[i].id] = top + 1 + i;
    var empty = top + bad.length + 1;
    for (i = 0; i < dict.length; i++) if (!dict[i] || !dict[i].trim()) rank[i] = empty;
    return rank;
  }

  // keys = [{c, desc}] -> Int32Array: per a cada posició nova, la fila d'origen. Estable.
  function sortOrder(t, types, keys) {
    var parts = keys.map(function (k) {
      var col = t.columns[k.c];
      return { idx: col.idx, rank: ranks(col.dict, types[k.c] || { type: 'text' }, !!k.desc) };
    });
    var order = new Int32Array(t.rowCount);
    for (var i = 0; i < order.length; i++) order[i] = i;
    order.sort(function (a, b) {
      for (var j = 0; j < parts.length; j++) {
        var p = parts[j], d = p.rank[p.idx[a]] - p.rank[p.idx[b]];
        if (d) return d;
      }
      return a - b;
    });
    return order;
  }

  var OPS = ['contains', 'regex', 'empty', 'invalid', 'values'];
  // Funció (valor) -> passa el filtre? invalid: funció (valor) -> és invàlid (o null si la columna és de text).
  // 0.6.0: f.pre = {ids, out}: resultat de l'expressió regular ja avaluat a part (vegeu textops.js).
  function matcher(f, invalid) {
    if (f.pre) {
      var hits = new Set();
      for (var i = 0; i < f.pre.ids.length; i++) if (f.pre.out[i]) hits.add(f.pre.ids[i]);
      return function (s, id) { return hits.has(id); };
    }
    if (f.op === 'contains') { var q = String(f.value).toLowerCase(); return function (s) { return s.toLowerCase().indexOf(q) >= 0; }; }
    if (f.op === 'regex') { var re = new RegExp(String(f.value)); return function (s) { return re.test(s); }; }
    if (f.op === 'empty') return function (s) { return !s.trim(); };
    if (f.op === 'invalid') return invalid || function () { return false; };
    if (f.op === 'values') { var set = new Set(f.values); return function (s) { return set.has(s); }; }
    throw new Error('filter: unknown op');
  }

  // filters = [{c, op, value|values}] (es compleixen tots) -> Int32Array de les files que NO passen.
  // 0.8.0: {op: 'dups', spec}: files duplicades entre les que passen la resta de filtres.
  function filterRows(t, types, filters) {
    var dups = filters.filter(function (f) { return f.op === 'dups'; });
    filters = filters.filter(function (f) { return f.op !== 'dups'; });
    var parts = filters.map(function (f) {
      var col = t.columns[f.c], ty = types[f.c] || { type: 'text' };
      var valid = ty.type === 'text' ? null : GCSV.validator(ty.type, ty.fmt);
      var test = matcher(f, valid && function (s) { return !valid(s); }), memo = new Uint8Array(col.dict.length);
      return { idx: col.idx, pass: function (id) {
        if (!memo[id]) memo[id] = test(col.dict[id], id) ? 2 : 1;
        return memo[id] === 2;
      } };
    });
    var hidden = [];
    for (var r = 0; r < t.rowCount; r++) {
      for (var j = 0; j < parts.length; j++) if (!parts[j].pass(parts[j].idx[r])) { hidden.push(r); break; }
    }
    dups.forEach(function (f) {
      var hid = new Uint8Array(t.rowCount);
      hidden.forEach(function (r) { hid[r] = 1; });
      var res = GCSV.findDuplicates(t, types, f.spec, hid);
      hidden = [];
      for (var r = 0; r < t.rowCount; r++) if (!res.dup[r]) hidden.push(r);
    });
    return Int32Array.from(hidden);
  }

  // Valors diferents d'una columna amb el nombre de files, fins a max: {values: [[valor, n]], truncated}.
  function uniqueValues(t, c, max) {
    var col = t.columns[c], counts = new Map(), i;
    for (i = 0; i < t.rowCount; i++) { var v = col.dict[col.idx[i]]; counts.set(v, (counts.get(v) || 0) + 1); }
    var all = Array.from(counts).sort(function (a, b) { return cmpText(a[0], b[0]); });
    return { values: all.slice(0, max), truncated: all.length > max };
  }

  GCSV.sortOrder = sortOrder;
  GCSV.filterRows = filterRows;
  GCSV.uniqueValues = uniqueValues;
  GCSV.FILTER_OPS = OPS;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
