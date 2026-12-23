var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.8.0: duplicats (§5.10).
  //   GCSV.findDuplicates(t, types, {cols, trim, ignoreCase, accents, typed, skipBlank}, hidden: Uint8Array | null)
  //     -> {group: Int32Array (grup de cada fila, -1 = no hi compta), size: Int32Array (files de cada grup), groups
  //         (grups amb més d'una fila), rows (files en aquests grups), dup: Uint8Array (1 = fila duplicada)}
  // cols són les columnes de la clau. hidden: files que no hi compten (les filtrades). skipBlank: una clau tota buida no
  // és un duplicat. Les claus es comparen senceres (cada columna redueix el seu valor a un número i cada parella (grup,
  // número) té una entrada pròpia): no hi ha col·lisions possibles.
  // typed: els números i les dates es comparen pel valor exacte (1,0 = 1; 007 = 7), no per una aproximació decimal.

  function typedKey(s, ty) {
    var x;
    if (ty.type === 'integer' || ty.type === 'decimal') {
      x = GCSV.parseNumber(s, ty.fmt, ty.type === 'integer');
      if (!x || x.exp !== null) return null;
      var i = (x.int || '').replace(/^0+/, '') || '0', f = (x.frac || '').replace(/0+$/, '');
      return (x.neg && (i !== '0' || f) ? '-' : '') + i + (f ? '.' + f : '');
    }
    if (ty.type === 'datetime') { x = GCSV.parseDate(s, ty.fmt.date); return x ? x.value + (x.frac && x.frac.length > 3 ? '+' + x.frac : '') : null; }
    if (ty.type === 'boolean') { x = GCSV.parseBool(s, ty.fmt.pair); return x === null ? null : String(x); }
    return null;
  }

  function keyFn(o, ty) {
    return function (s) {
      if (o.typed && ty && ty.type !== 'text') { var k = typedKey(s, ty); if (k !== null) return '\u0001' + k; } // mai igual que un text
      if (o.trim) s = s.trim();
      if (o.accents) s = s.normalize('NFD').replace(/\p{Mn}/gu, '');
      if (o.ignoreCase) s = s.toLowerCase();
      return s;
    };
  }

  function findDuplicates(t, types, o, hidden) {
    var n = t.rowCount, group = new Int32Array(n), blank = new Uint8Array(n).fill(1), r;
    for (r = 0; r < n; r++) if (hidden && hidden[r]) group[r] = -1;
    o.cols.forEach(function (c) {
      var col = t.columns[c], key = keyFn(o, types[c]), nums = new Int32Array(col.dict.length).fill(-1), empty = new Uint8Array(col.dict.length), seen = new Map(), pairs = new Map();
      for (var r = 0; r < n; r++) {
        if (group[r] < 0) continue;
        var id = col.idx[r];
        if (nums[id] < 0) {
          var s = col.dict[id], k = key(s), x = seen.get(k);
          if (x === undefined) { x = seen.size; seen.set(k, x); }
          nums[id] = x; empty[id] = s.trim() ? 0 : 1;
        }
        if (!empty[id]) blank[r] = 0;
        var p = group[r] * col.dict.length + nums[id], g = pairs.get(p);
        if (g === undefined) { g = pairs.size; pairs.set(p, g); }
        group[r] = g;
      }
    });
    var size = new Int32Array(n), dup = new Uint8Array(n), groups = 0, rows = 0;
    for (r = 0; r < n; r++) { if (group[r] >= 0 && o.skipBlank && blank[r]) group[r] = -1; if (group[r] >= 0) size[group[r]]++; }
    for (r = 0; r < n; r++) if (group[r] >= 0 && size[group[r]] > 1) { dup[r] = 1; rows++; }
    for (r = 0; r < n; r++) if (size[r] > 1) groups++;
    return { group: group, size: size, groups: groups, rows: rows, dup: dup };
  }

  // Files que sobren si de cada grup es conserva la primera o l'última: Uint8Array (1 = sobra).
  function surplus(res, keepLast) {
    var n = res.dup.length, out = new Uint8Array(n), seen = new Uint8Array(n);
    for (var k = 0; k < n; k++) {
      var r = keepLast ? n - 1 - k : k;
      if (!res.dup[r]) continue;
      if (seen[res.group[r]]) out[r] = 1; else seen[res.group[r]] = 1;
    }
    return out;
  }

  GCSV.findDuplicates = findDuplicates;
  GCSV.duplicateSurplus = surplus;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
