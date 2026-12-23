var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.5.0: canvis d'estructura (files i columnes) sobre GCSV.Table.
  //   GCSV.restructure(t, rowOrder|null, colOrder|null) -> record
  //     rowOrder / colOrder: per a cada posició nova, l'índex d'origen (-1 = buida nova). Un índex repetit
  //     duplica. Cobreix inserir, esborrar, duplicar, moure, ordenar i desar només les visibles.
  //   record.apply(t, 'before'|'after') posa la taula en aquell estat; record.bytes per a la pila de desfer.
  // Les columnes no es modifiquen mai in situ: l'estat anterior queda sencer i desfer és exacte (byte a byte).

  var END_CODE = { CRLF: 0, LF: 1, CR: 2 };
  var ENDING_TEXT = { CRLF: '\r\n', LF: '\n', CR: '\r' };

  function snapshot(t) {
    return { rowCount: t.rowCount, colCount: t.colCount, columns: t.columns, rowWidth: t.rowWidth, rowEnding: t.rowEnding,
      headerWidth: t.headerWidth, comments: t.meta.comments || [] };
  }
  function restore(t, s) {
    t.rowCount = s.rowCount; t.colCount = s.colCount; t.columns = s.columns; t.rowWidth = s.rowWidth;
    t.rowEnding = s.rowEnding; t.headerWidth = s.headerWidth; t.meta.comments = s.comments;
    for (var c = 0; c < s.columns.length; c++) s.columns[c]._map = null; // el diccionari pot ser compartit
  }

  function getBit(a, i) { return (a[i >> 3] >> (i & 7)) & 1; }

  // Columna amb les files reordenades. El diccionari es comparteix (només s'hi afegeix).
  function reorderColumn(col, order, n) {
    var idx = col.idx instanceof Uint16Array ? new Uint16Array(n) : new Uint32Array(n);
    var q = new Uint8Array((n + 7) >> 3), e = new Uint8Array((n + 7) >> 3);
    for (var p = 0; p < n; p++) {
      var s = order[p];
      if (s < 0) { e[p >> 3] |= 1 << (p & 7); continue; }
      idx[p] = col.idx[s];
      if (getBit(col.quoted, s)) q[p >> 3] |= 1 << (p & 7);
      if (getBit(col.edited, s)) e[p >> 3] |= 1 << (p & 7);
    }
    return { name: col.name, nameQuoted: col.nameQuoted, dict: col.dict, idx: idx, quoted: q, edited: e, width: col.width, nameEdited: col.nameEdited, _map: null };
  }
  function emptyColumn(rows) {
    var bits = new Uint8Array((rows + 7) >> 3); bits.fill(255);
    return { name: null, nameQuoted: false, dict: [''], idx: new Uint16Array(rows), quoted: new Uint8Array((rows + 7) >> 3), edited: bits, width: 0, _map: null };
  }
  function copyColumn(col) {
    return { name: col.name, nameQuoted: col.nameQuoted, dict: col.dict.slice(), idx: col.idx.slice(), quoted: col.quoted.slice(), edited: col.edited.slice(), width: col.width, nameEdited: col.nameEdited, _map: null };
  }

  // Amplada (nombre de camps) d'una fila quan es reordenen les columnes: una fila completa continua completa;
  // una fila curta arriba fins a l'últim camp d'origen que tenia.
  function newWidth(w, oldCount, colOrder) {
    if (w === 0) return 0;
    if (w >= oldCount) return colOrder.length;
    for (var p = colOrder.length - 1; p >= 0; p--) if (colOrder[p] >= 0 && colOrder[p] < w) return p + 1;
    return 1;
  }

  function monotonic(order) {
    var last = -1;
    for (var p = 0; p < order.length; p++) if (order[p] >= 0) { if (order[p] < last) return false; last = order[p]; }
    return true;
  }
  // Comentaris: en inserir, esborrar i duplicar segueixen la fila que precedien; en moure i ordenar es
  // queden a la mateixa posició del fitxer.
  function moveComments(comments, order) {
    if (!comments.length) return comments;
    var mono = monotonic(order), n = order.length;
    return comments.map(function (cm) {
      var index = Math.min(cm.index, n);
      if (mono && !cm.beforeHeader && cm.index > 0) {
        index = n;
        for (var p = 0; p < n; p++) if (order[p] >= cm.index) { index = p; break; }
      }
      return Object.assign({}, cm, { index: index });
    });
  }

  function restructure(t, rowOrder, colOrder) {
    var before = snapshot(t), after = Object.assign({}, before), bytes = 256, p, c;
    if (colOrder) {
      var used = {};
      after.columns = Array.prototype.map.call(colOrder, function (s) {
        if (s < 0) { bytes += t.rowCount * 2; return emptyColumn(t.rowCount); }
        if (used[s]) { var cp = copyColumn(t.columns[s]); bytes += cp.idx.byteLength + 16 * cp.dict.length; return cp; }
        used[s] = 1; return t.columns[s];
      });
      after.colCount = colOrder.length;
      var w = new Uint16Array(t.rowCount);
      for (p = 0; p < t.rowCount; p++) w[p] = newWidth(t.rowWidth[p], t.colCount, colOrder);
      after.rowWidth = w;
      after.headerWidth = t.meta.header === null ? 0 : newWidth(t.headerWidth, t.colCount, colOrder);
      bytes += 2 * t.rowCount;
    }
    if (rowOrder) {
      var n = rowOrder.length;
      after.columns = after.columns.map(function (col) { var x = reorderColumn(col, rowOrder, n); bytes += x.idx.byteLength + 2 * x.quoted.length; return x; });
      var widths = new Uint16Array(n), src = after.rowWidth;
      for (p = 0; p < n; p++) widths[p] = rowOrder[p] < 0 ? after.colCount : src[rowOrder[p]];
      after.rowWidth = widths;
      after.rowCount = n;
      if (t.rowEnding) {
        var def = END_CODE[t.meta.lineEnding] === undefined ? 1 : END_CODE[t.meta.lineEnding], en = new Uint8Array(n);
        for (p = 0; p < n; p++) {
          c = rowOrder[p] < 0 ? def : t.rowEnding[rowOrder[p]];
          en[p] = c === 3 ? def : c; // «sense final de línia» només pot ser l'última fila
        }
        if (n && !t.meta.trailingNewline) en[n - 1] = 3;
        after.rowEnding = en;
      }
      after.comments = moveComments(before.comments, rowOrder);
      bytes += 3 * n;
    }
    var rec = { bytes: bytes, apply: function (tt, which) { restore(tt, which === 'before' ? before : after); } };
    rec.apply(t, 'after');
    return rec;
  }

  // 0.5.2: transposa la taula sencera. o = {headerToColumn, columnToHeader}. Els noms de columna passen a
  // ser la primera columna (si headerToColumn i n'hi ha) i la primera columna passa a ser la capçalera.
  // -> record {bytes, header (bool després), headerBefore, apply(t, 'before'|'after')}
  function transposeSize(rows, cols, hasHeader, o) {
    var k = rows + (hasHeader && o.headerToColumn ? 1 : 0);
    return { cols: k, rows: Math.max(0, cols - (o.columnToHeader ? 1 : 0)) };
  }
  function setBit(a, i) { a[i >> 3] |= 1 << (i & 7); }
  function transpose(t, o) {
    var meta = t.meta, hasHeader = meta.header !== null, names = hasHeader && !!o.headerToColumn, toHeader = !!o.columnToHeader;
    var R = t.rowCount, C = t.colCount, size = transposeSize(R, C, hasHeader, o), K = size.cols, N = size.rows;
    if (!K || !C) throw new Error('transpose: empty result');
    var mo = meta.opts || {}, special = (mo.separators || []).concat([mo.quote === '' ? '' : mo.quote || '"', '\n', '\r']).filter(Boolean);
    function breaks(s) { for (var i = 0; i < special.length; i++) if (s.indexOf(special[i]) >= 0) return true; return false; }
    // cel·la de la matriu d'origen: fila (0 = noms, si hi van) i columna
    function read(r, c) {
      var col = t.columns[c];
      if (names && r === 0) {
        var s = col.name === null || c >= t.headerWidth ? '' : col.name;
        return { v: s, q: !!col.nameQuoted, e: !!col.nameEdited };
      }
      var i = r - (names ? 1 : 0);
      return { v: t.getCell(i, c), q: t.isQuoted(i, c), e: t.isEdited(i, c) };
    }
    var columns = new Array(K), header = toHeader ? new Array(K) : null, bytes = 512, first = toHeader ? 1 : 0;
    for (var k = 0; k < K; k++) {
      var map = new Map(), dict = [''], idx = new Uint32Array(N), q = new Uint8Array((N + 7) >> 3), e = new Uint8Array((N + 7) >> 3), width = 0;
      map.set('', 0);
      var name = null, nq = false, ne = false;
      if (toHeader) { var h = read(k, 0); name = h.v; nq = h.q; ne = h.e; header[k] = h.v; }
      for (var n = 0; n < N; n++) {
        var x = read(k, n + first), id = map.get(x.v);
        if (id === undefined) { id = dict.length; dict.push(x.v); map.set(x.v, id); bytes += 16 + 2 * x.v.length; }
        idx[n] = id;
        if (x.q) setBit(q, n);
        if (x.e && (!x.q || breaks(x.v))) setBit(e, n);
        if (x.v.length > width) width = x.v.length;
      }
      var small = dict.length <= 65536;
      columns[k] = { name: name, nameQuoted: nq, nameEdited: ne, dict: dict, idx: small ? Uint16Array.from(idx) : idx, quoted: q, edited: e, width: width, _map: null };
      bytes += N * (small ? 2 : 4) + 2 * q.length + 64;
    }
    var eol = ENDING_TEXT[meta.lineEnding] || '\n';
    var comments = (meta.comments || []).map(function (cm) {
      var raw = /[\r\n]$/.test(cm.raw) ? cm.raw : cm.raw + eol;
      return Object.assign({}, cm, { raw: raw, index: 0, beforeHeader: true });
    });
    var newMeta = Object.assign({}, meta, {
      header: header, headerLineEnding: meta.headerLineEnding || eol, comments: comments,
      opts: Object.assign({}, mo, { headerRows: toHeader ? 1 : 0 }),
    });
    var widths = new Uint16Array(N); widths.fill(K);
    var before = Object.assign(snapshot(t), { meta: meta });
    var after = { rowCount: N, colCount: K, columns: columns, rowWidth: widths, rowEnding: null,
      headerWidth: toHeader ? K : 0, comments: comments, meta: newMeta };
    var rec = { bytes: bytes, header: toHeader, headerBefore: hasHeader,
      apply: function (tt, which) { var s = which === 'before' ? before : after; tt.meta = s.meta; restore(tt, s); } };
    rec.apply(t, 'after');
    return rec;
  }

  // 0.7.0: divideix la columna c. partsOf(id del diccionari) -> [parts]; les columnes noves (tantes com el màxim de
  // parts) queden just després de la columna (keep) o al seu lloc, amb els noms «nom_1…n».
  // -> record {bytes, colOrder, count, apply}; llança 'split: nothing' si cap valor es parteix i 'split: too many'.
  var SPLIT_MAX_COLS = 200;
  function splitColumn(t, c, partsOf, keep) {
    var col = t.columns[c], R = t.rowCount, memo = new Array(col.dict.length), k = 1, r, i;
    for (r = 0; r < R; r++) {
      var id = col.idx[r];
      if (!memo[id]) { memo[id] = partsOf(id); if (memo[id].length > k) k = memo[id].length; }
    }
    if (k < 2) throw new Error('split: nothing');
    if (k > SPLIT_MAX_COLS) throw new Error('split: too many');
    var order = [], C = t.colCount;
    for (i = 0; i < C; i++) {
      if (i !== c || keep) order.push(i);
      if (i === c) for (var j = 0; j < k; j++) order.push(-1);
    }
    order = Int32Array.from(order);
    var taken = new Set(t.columns.map(function (x) { return x.name; })), named = t.meta.header !== null && c < t.headerWidth, bytes = 256, first = c + (keep ? 1 : 0);
    var fresh = [], nb = (R + 7) >> 3;
    for (j = 0; j < k; j++) {
      var map = new Map([['', 0]]), dict = [''], idx = new Uint32Array(R), width = 0, of = new Int32Array(col.dict.length).fill(-1);
      for (r = 0; r < R; r++) {
        id = col.idx[r];
        if (of[id] < 0) {
          var v = memo[id][j] === undefined ? '' : memo[id][j], x = map.get(v);
          if (x === undefined) { x = dict.length; dict.push(v); map.set(v, x); bytes += 32 + 2 * v.length; if (v.length > width) width = v.length; }
          of[id] = x;
        }
        idx[r] = of[id];
      }
      var name = null;
      if (named) { name = col.name + '_' + (j + 1); while (taken.has(name)) name += '_'; taken.add(name); }
      var bits = new Uint8Array(nb); bits.fill(255);
      fresh.push({ name: name, nameQuoted: false, nameEdited: named, dict: dict, idx: dict.length <= 65536 ? Uint16Array.from(idx) : idx, quoted: new Uint8Array(nb), edited: bits, width: width, _map: null });
      bytes += R * (dict.length <= 65536 ? 2 : 4) + 2 * nb;
    }
    var before = snapshot(t), after = Object.assign({}, before), nw = 0;
    after.columns = Array.prototype.map.call(order, function (s) { return s < 0 ? fresh[nw++] : t.columns[s]; });
    after.colCount = order.length;
    // una fila curta que tenia la columna ha d'arribar fins a l'última columna nova
    function fields(w) { var n = newWidth(w, C, order); return w > c ? Math.max(n, first + k) : n; }
    after.rowWidth = Uint16Array.from(t.rowWidth, fields);
    after.headerWidth = t.meta.header === null ? 0 : fields(t.headerWidth);
    var rec = { bytes: bytes + 2 * R, colOrder: order, first: first, count: k, apply: function (tt, which) { restore(tt, which === 'before' ? before : after); } };
    rec.apply(t, 'after');
    return rec;
  }

  // --- constructors d'ordres. iv = [[a, b], ...] intervals inclusius, ordenats i disjunts ---
  function inside(iv, i) {
    for (var k = 0; k < iv.length; k++) if (i >= iv[k][0] && i <= iv[k][1]) return true;
    return false;
  }
  function flags(n, iv) {
    var f = new Uint8Array(n);
    for (var k = 0; k < iv.length; k++) for (var i = Math.max(0, iv[k][0]); i <= Math.min(n - 1, iv[k][1]); i++) f[i] = 1;
    return f;
  }
  var orders = {
    insert: function (n, at, count) {
      var o = new Int32Array(n + count);
      for (var p = 0; p < o.length; p++) o[p] = p < at ? p : p < at + count ? -1 : p - count;
      return o;
    },
    remove: function (n, iv) {
      var f = flags(n, iv), out = [];
      for (var i = 0; i < n; i++) if (!f[i]) out.push(i);
      return Int32Array.from(out);
    },
    duplicate: function (n, iv) { // cada interval es repeteix a continuació d'ell mateix
      var out = [], k = 0;
      for (var i = 0; i < n; i++) {
        out.push(i);
        if (k < iv.length && i === iv[k][1]) { for (var j = iv[k][0]; j <= iv[k][1]; j++) out.push(j); k++; }
      }
      return Int32Array.from(out);
    },
    // Els intervals es mouen junts a la posició «to» (índex d'origen davant del qual queden; n = al final).
    move: function (n, iv, to) {
      var f = flags(n, iv), moved = [], out = [], i;
      for (i = 0; i < n; i++) if (f[i]) moved.push(i);
      for (i = 0; i <= n; i++) {
        if (i === to) for (var k = 0; k < moved.length; k++) out.push(moved[k]);
        if (i < n && !f[i]) out.push(i);
      }
      return Int32Array.from(out);
    },
  };

  GCSV.restructure = restructure;
  GCSV.transpose = transpose;
  GCSV.splitColumn = splitColumn;
  GCSV.SPLIT_MAX_COLS = SPLIT_MAX_COLS;
  GCSV.transposeSize = transposeSize;
  GCSV.TRANSPOSE_MAX_COLS = 16384;
  GCSV.orders = orders;
  GCSV.inIntervals = inside;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
