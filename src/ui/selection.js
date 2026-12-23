var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Model de selecció pur (sense DOM): llista de rectangles, possiblement disjunts.
  //
  //   const s = new GCSV.Selection(rowCount, colCount)
  //   s.reset(rowCount, colCount)          torna a (0,0)
  //   s.active / s.anchor / s.focus        {r, c} (còpies). L'activa és la cel·la de l'editor; l'àncora
  //                                        és l'extrem fix de la part actual i el focus el mòbil.
  //   s.select(r, c)                       una sola cel·la (clic)
  //   s.extend(r, c)                       la part actual va de l'àncora a (r, c) (Maj+clic, Maj+fletxa,
  //                                        arrossegar); en una part de files o de columnes continua sencera
  //   s.toggle(r, c)                       Ctrl+clic: afegeix la cel·la com a part nova ('added') o la
  //                                        treu si ja hi era ('removed'). Mai deixa la selecció buida.
  //   s.selectRows(r, cHint) / s.selectCols(c, rHint)     clic a la capçalera (hint: columna/fila activa)
  //   s.toggleRows(r, cHint) / s.toggleCols(c, rHint)     Ctrl+clic a la capçalera
  //   s.extendRows(r) / s.extendCols(c)                   Maj+clic a la capçalera (files/columnes
  //                                                       senceres des de l'àncora)
  //   s.selectAll()  s.wholeRows() (Maj+Espai)  s.wholeCols() (Ctrl+Espai)  s.collapse() (Esc)
  //   s.setRects(rects)                    0.4.0: selecciona aquests rectangles (cel·les invàlides)
  //   s.contains(r, c), s.intersects(r0, r1, c0, c1), s.rowState(r) / s.colState(c): 0 res,
  //     1 tocada, 2 sencera
  //   s.last() -> {r0,r1,c0,c1} part actual;  s.key() -> cadena que canvia quan canvia la selecció
  //   s.get() -> {
  //     active: {r,c},
  //     ranges: [{r0,r1,c0,c1,kind}]   parts tal com les ha fet l'usuari (l'última és l'actual); poden
  //                                    solapar-se. Després d'una eliminació amb Ctrl+clic es normalitzen a
  //                                    la unió i l'actual passa a ser una cel·la degenerada a l'activa.
  //                                    kind: 'cells' | 'rows' | 'cols' | 'all'
  //     rects:  [{r0,r1,c0,c1}]        unió en rectangles disjunts, fusionats per franges de files (cap
  //                                    cel·la dues vegades): és el que han de recórrer les operacions en bloc
  //     rows / cols: [[a,b], ...]      intervals fusionats de files / columnes tocades
  //     fullRows / fullCols: [[a,b]]   intervals de files / columnes senceres
  //     cellCount, all (tota la taula), single (una sola cel·la)
  //   }
  //   Tots els extrems són inclusius i dins la taula. Taula buida: cap part.

  function clampI(v, n) { return Math.max(0, Math.min(n - 1, v | 0)); }

  function overlaps(a, b) { return !(a.r1 < b.r0 || b.r1 < a.r0 || a.c1 < b.c0 || b.c1 < a.c0); }

  // a − b: fins a 4 rectangles (dalt, baix, esquerra, dreta).
  function subtract(a, b) {
    if (!overlaps(a, b)) return [a];
    var out = [];
    if (a.r0 < b.r0) out.push({ r0: a.r0, r1: b.r0 - 1, c0: a.c0, c1: a.c1 });
    if (a.r1 > b.r1) out.push({ r0: b.r1 + 1, r1: a.r1, c0: a.c0, c1: a.c1 });
    var r0 = Math.max(a.r0, b.r0), r1 = Math.min(a.r1, b.r1);
    if (a.c0 < b.c0) out.push({ r0: r0, r1: r1, c0: a.c0, c1: b.c0 - 1 });
    if (a.c1 > b.c1) out.push({ r0: r0, r1: r1, c0: b.c1 + 1, c1: a.c1 });
    return out;
  }

  function mergeIntervals(list) {
    list.sort(function (x, y) { return x[0] - y[0]; });
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var p = out[out.length - 1];
      if (p && list[i][0] <= p[1] + 1) p[1] = Math.max(p[1], list[i][1]);
      else out.push([list[i][0], list[i][1]]);
    }
    return out;
  }

  // Unió d'una llista de rectangles per franges de files (escombrada): cada franja {r0, r1, iv}
  // té els intervals de columnes fusionats; franges consecutives amb els mateixos intervals es
  // fusionen. Cost O(B · P log P) amb B <= 2P fronteres: no hi ha explosió de fragments amb parts
  // solapades (200 parts solapades: pocs mil·lisegons).
  function unionBands(ranges) {
    var P = ranges.length;
    if (!P) return [];
    var bset = [];
    for (var i = 0; i < P; i++) { bset.push(ranges[i].r0, ranges[i].r1 + 1); }
    bset.sort(function (a, b) { return a - b; });
    var bounds = [];
    for (i = 0; i < bset.length; i++) if (!bounds.length || bounds[bounds.length - 1] !== bset[i]) bounds.push(bset[i]);
    var byStart = ranges.slice().sort(function (a, b) { return a.r0 - b.r0; });
    var bands = [], active = [], ptr = 0;
    for (var bi = 0; bi < bounds.length - 1; bi++) {
      var b0 = bounds[bi], b1 = bounds[bi + 1] - 1;
      while (ptr < P && byStart[ptr].r0 <= b0) active.push(byStart[ptr++]);
      active = active.filter(function (q) { return q.r1 >= b0; });
      if (!active.length) continue;
      var iv = mergeIntervals(active.map(function (q) { return [q.c0, q.c1]; }));
      var last = bands[bands.length - 1];
      if (last && last.r1 === b0 - 1 && sameIv(last.iv, iv)) last.r1 = b1;
      else bands.push({ r0: b0, r1: b1, iv: iv });
    }
    return bands;
  }

  function sameIv(a, b) {
    if (a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i][0] !== b[i][0] || a[i][1] !== b[i][1]) return false;
    return true;
  }

  function bandRects(bands) {
    var out = [];
    bands.forEach(function (bd) { bd.iv.forEach(function (v) { out.push({ r0: bd.r0, r1: bd.r1, c0: v[0], c1: v[1] }); }); });
    return out;
  }

  // Intersecció de dues llistes d'intervals ordenades i disjuntes.
  function intersectIv(a, b) {
    var out = [], i = 0, j = 0;
    while (i < a.length && j < b.length) {
      var lo = Math.max(a[i][0], b[j][0]), hi = Math.min(a[i][1], b[j][1]);
      if (lo <= hi) out.push([lo, hi]);
      if (a[i][1] < b[j][1]) i++; else j++;
    }
    return out;
  }

  function Selection(rowCount, colCount) { this.reset(rowCount, colCount); }

  Selection.prototype.reset = function (rowCount, colCount) {
    this.rc = Math.max(0, rowCount | 0);
    this.cc = Math.max(0, colCount | 0);
    this._a = { r: 0, c: 0 }; this._an = { r: 0, c: 0 }; this._f = { r: 0, c: 0 };
    this._ranges = this._ok() ? [{ r0: 0, r1: 0, c0: 0, c1: 0, kind: 'cells' }] : [];
    this._cache = null; this._ucache = null;
  };

  Selection.prototype._ok = function () { return this.rc > 0 && this.cc > 0; };
  Selection.prototype._changed = function () { this._cache = null; this._ucache = null; };
  Selection.prototype._kindOf = function (q) {
    var allC = q.c0 === 0 && q.c1 === this.cc - 1, allR = q.r0 === 0 && q.r1 === this.rc - 1;
    return allC && allR ? 'all' : allC ? 'rows' : allR ? 'cols' : 'cells';
  };

  ['active', 'anchor', 'focus'].forEach(function (name, i) {
    var f = ['_a', '_an', '_f'][i];
    Object.defineProperty(Selection.prototype, name, { get: function () { return { r: this[f].r, c: this[f].c }; } });
  });

  Selection.prototype._setCursor = function (r, c) {
    this._a = { r: r, c: c }; this._an = { r: r, c: c }; this._f = { r: r, c: c };
  };

  Selection.prototype.last = function () {
    var q = this._ranges[this._ranges.length - 1];
    return q ? { r0: q.r0, r1: q.r1, c0: q.c0, c1: q.c1 } : { r0: 0, r1: -1, c0: 0, c1: -1 };
  };

  Selection.prototype.select = function (r, c) {
    if (!this._ok()) return;
    r = clampI(r, this.rc); c = clampI(c, this.cc);
    this._setCursor(r, c);
    this._ranges = [{ r0: r, r1: r, c0: c, c1: c, kind: 'cells' }];
    this._changed();
  };

  Selection.prototype.collapse = function () { this.select(this._a.r, this._a.c); };

  Selection.prototype.extend = function (r, c) {
    if (!this._ok()) return;
    r = clampI(r, this.rc); c = clampI(c, this.cc);
    var i = this._ranges.length - 1, q = this._ranges[i], an = this._an;
    var kind = q ? q.kind : 'cells';
    if (kind === 'all') { kind = 'cells'; an = this._an = { r: this._a.r, c: this._a.c }; }
    var nq = { r0: Math.min(an.r, r), r1: Math.max(an.r, r), c0: Math.min(an.c, c), c1: Math.max(an.c, c), kind: kind };
    if (kind === 'rows') { nq.c0 = 0; nq.c1 = this.cc - 1; }
    if (kind === 'cols') { nq.r0 = 0; nq.r1 = this.rc - 1; }
    if (i < 0) this._ranges = [nq]; else this._ranges[i] = nq;
    this._a = { r: an.r, c: an.c };
    this._f = { r: r, c: c };
    this._changed();
  };

  // Maj+clic a una capçalera: la part actual passa a files (o columnes) senceres des de l'àncora.
  Selection.prototype.extendRows = function (r) {
    if (!this._ok()) return;
    var i = this._ranges.length - 1;
    if (i >= 0 && this._ranges[i].kind !== 'rows') this._ranges[i].kind = 'rows';
    this.extend(r, this._f.c);
  };
  Selection.prototype.extendCols = function (c) {
    if (!this._ok()) return;
    var i = this._ranges.length - 1;
    if (i >= 0 && this._ranges[i].kind !== 'cols') this._ranges[i].kind = 'cols';
    this.extend(this._f.r, c);
  };

  // Treu el rectangle b de totes les parts; si la selecció quedaria buida no fa res (retorna false).
  Selection.prototype._remove = function (b) {
    var self = this, out = [];
    this._ranges.forEach(function (q) {
      subtract(q, b).forEach(function (p) {
        p.kind = p === q ? q.kind : self._kindOf(p);
        out.push(p);
      });
    });
    if (!out.length) return false;
    // es normalitza a la unió (rectangles disjunts i fusionats per franges)
    var norm = bandRects(unionBands(out));
    norm.forEach(function (p) { p.kind = self._kindOf(p); });
    this._ranges = norm;
    this._changed();
    if (!this.contains(this._a.r, this._a.c)) {
      var l = norm[norm.length - 1];
      this._setCursor(l.r0, l.c0);
    } else {
      this._setCursor(this._a.r, this._a.c);
    }
    // La part actual és una cel·la degenerada a l'activa (ja seleccionada): una extensió posterior
    // (Maj+fletxa, arrossegar) la substitueix a ella i no pas un fragment que quedi de l'eliminació.
    this._ranges.push({ r0: this._a.r, r1: this._a.r, c0: this._a.c, c1: this._a.c, kind: 'cells' });
    this._changed();
    return true;
  };

  Selection.prototype._add = function (q, r, c) {
    // normalització: les parts que queden dins la nova ja no calen
    this._ranges = this._ranges.filter(function (o) { return !(o.r0 >= q.r0 && o.r1 <= q.r1 && o.c0 >= q.c0 && o.c1 <= q.c1); });
    this._ranges.push(q);
    this._setCursor(r, c);
    this._changed();
  };

  Selection.prototype.toggle = function (r, c) {
    if (!this._ok()) return 'added';
    r = clampI(r, this.rc); c = clampI(c, this.cc);
    if (this.contains(r, c)) {
      var others = this._ranges.some(function (q) { return q.r0 !== r || q.r1 !== r || q.c0 !== c || q.c1 !== c; });
      if (others && this._remove({ r0: r, r1: r, c0: c, c1: c })) return 'removed';
      this.select(r, c);
      return 'added';
    }
    this._add({ r0: r, r1: r, c0: c, c1: c, kind: 'cells' }, r, c);
    return 'added';
  };

  Selection.prototype.selectRows = function (r, cHint) {
    if (!this._ok()) return;
    r = clampI(r, this.rc); var c = clampI(cHint || 0, this.cc);
    this._setCursor(r, c);
    this._ranges = [{ r0: r, r1: r, c0: 0, c1: this.cc - 1, kind: 'rows' }];
    this._changed();
  };

  Selection.prototype.selectCols = function (c, rHint) {
    if (!this._ok()) return;
    c = clampI(c, this.cc); var r = clampI(rHint || 0, this.rc);
    this._setCursor(r, c);
    this._ranges = [{ r0: 0, r1: this.rc - 1, c0: c, c1: c, kind: 'cols' }];
    this._changed();
  };

  Selection.prototype.toggleRows = function (r, cHint) {
    if (!this._ok()) return 'added';
    r = clampI(r, this.rc); var c = clampI(cHint || 0, this.cc);
    var b = { r0: r, r1: r, c0: 0, c1: this.cc - 1 };
    if (this.rowState(r) === 2 && this._remove(b)) return 'removed';
    if (this.rowState(r) === 2) { this.selectRows(r, c); return 'added'; }
    b.kind = 'rows';
    this._add(b, r, c);
    return 'added';
  };

  Selection.prototype.toggleCols = function (c, rHint) {
    if (!this._ok()) return 'added';
    c = clampI(c, this.cc); var r = clampI(rHint || 0, this.rc);
    var b = { r0: 0, r1: this.rc - 1, c0: c, c1: c };
    if (this.colState(c) === 2 && this._remove(b)) return 'removed';
    if (this.colState(c) === 2) { this.selectCols(c, r); return 'added'; }
    b.kind = 'cols';
    this._add(b, r, c);
    return 'added';
  };

  Selection.prototype.selectAll = function () {
    if (!this._ok()) return;
    this._an = { r: this._a.r, c: this._a.c };
    this._f = { r: this.rc - 1, c: this.cc - 1 };
    this._ranges = [{ r0: 0, r1: this.rc - 1, c0: 0, c1: this.cc - 1, kind: 'all' }];
    this._changed();
  };

  // Maj+Espai: files senceres de la part actual (si ja és de columnes, tot).
  Selection.prototype.wholeRows = function () {
    if (!this._ok()) return;
    var i = this._ranges.length - 1, q = this._ranges[i];
    if (q.kind === 'cols' || q.kind === 'all') { this.selectAll(); return; }
    this._ranges[i] = { r0: q.r0, r1: q.r1, c0: 0, c1: this.cc - 1, kind: 'rows' };
    this._changed();
  };

  // Ctrl+Espai: columnes senceres de la part actual (si ja és de files, tot).
  Selection.prototype.wholeCols = function () {
    if (!this._ok()) return;
    var i = this._ranges.length - 1, q = this._ranges[i];
    if (q.kind === 'rows' || q.kind === 'all') { this.selectAll(); return; }
    this._ranges[i] = { r0: 0, r1: this.rc - 1, c0: q.c0, c1: q.c1, kind: 'cols' };
    this._changed();
  };

  // 0.4.0: la selecció passa a ser aquests rectangles (dins la taula, p. ex. les cel·les invàlides); la cel·la
  // activa és el cantó del primer i la part actual, una cel·la degenerada a l'activa (com després de treure'n una).
  Selection.prototype.setRects = function (rects) {
    if (!this._ok() || !rects || !rects.length) return;
    var self = this, rc = this.rc, cc = this.cc;
    var list = rects.map(function (q) {
      var p = { r0: clampI(q.r0, rc), r1: clampI(q.r1, rc), c0: clampI(q.c0, cc), c1: clampI(q.c1, cc) };
      p.kind = self._kindOf(p);
      return p;
    });
    var f = list[0];
    this._ranges = list;
    this._setCursor(f.r0, f.c0);
    this._ranges.push({ r0: f.r0, r1: f.r0, c0: f.c0, c1: f.c0, kind: 'cells' });
    this._changed();
  };

  Selection.prototype.contains = function (r, c) {
    var rs = this._ranges;
    for (var i = 0; i < rs.length; i++) {
      var q = rs[i];
      if (r >= q.r0 && r <= q.r1 && c >= q.c0 && c <= q.c1) return true;
    }
    return false;
  };

  Selection.prototype.intersects = function (r0, r1, c0, c1) {
    var b = { r0: r0, r1: r1, c0: c0, c1: c1 }, rs = this._ranges;
    for (var i = 0; i < rs.length; i++) if (overlaps(rs[i], b)) return true;
    return false;
  };

  // 2 si la fila és sencera dins la unió de les parts (també si ho és per la suma de diverses), 1 si
  // en té alguna cel·la, 0 si no. Es calcula sobre la unió en memòria cau (cerca binària per franges).
  Selection.prototype.rowState = function (r) {
    var bands = this._u().bands, lo = 0, hi = bands.length - 1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1, b = bands[mid];
      if (r < b.r0) hi = mid - 1; else if (r > b.r1) lo = mid + 1;
      else return b.iv.length === 1 && b.iv[0][0] === 0 && b.iv[0][1] === this.cc - 1 ? 2 : 1;
    }
    return 0;
  };

  Selection.prototype.colState = function (c) {
    var u = this._u();
    if (inIv(u.fullCols, c)) return 2;
    return inIv(u.cols, c) ? 1 : 0;
  };

  function inIv(list, x) {
    var lo = 0, hi = list.length - 1;
    while (lo <= hi) {
      var mid = (lo + hi) >> 1;
      if (x < list[mid][0]) hi = mid - 1; else if (x > list[mid][1]) lo = mid + 1; else return true;
    }
    return false;
  }

  // Unió i intervals derivats, en memòria cau fins al proper canvi.
  Selection.prototype._u = function () {
    if (this._ucache) return this._ucache;
    var rc = this.rc, cc = this.cc, bands = unionBands(this._ranges), cells = 0;
    bands.forEach(function (b) { b.iv.forEach(function (v) { cells += (b.r1 - b.r0 + 1) * (v[1] - v[0] + 1); }); });
    var fullRows = mergeIntervals(bands.filter(function (b) {
      return b.iv.length === 1 && b.iv[0][0] === 0 && b.iv[0][1] === cc - 1;
    }).map(function (b) { return [b.r0, b.r1]; }));
    // columnes senceres: les franges cobreixen totes les files i la columna és a tots els intervals
    var fullCols = [], covered = 0;
    bands.forEach(function (b) { covered += b.r1 - b.r0 + 1; });
    if (bands.length && covered === rc) {
      fullCols = bands[0].iv.map(function (v) { return [v[0], v[1]]; });
      for (var i = 1; i < bands.length && fullCols.length; i++) fullCols = intersectIv(fullCols, bands[i].iv);
    }
    this._ucache = {
      bands: bands, cells: cells, fullRows: fullRows, fullCols: fullCols,
      rows: mergeIntervals(this._ranges.map(function (q) { return [q.r0, q.r1]; })),
      cols: mergeIntervals(this._ranges.map(function (q) { return [q.c0, q.c1]; })),
    };
    return this._ucache;
  };

  Selection.prototype.key = function () {
    return this._ranges.map(function (q) { return q.r0 + ',' + q.r1 + ',' + q.c0 + ',' + q.c1 + q.kind[0]; }).join(';');
  };

  Selection.prototype.get = function () {
    if (this._cache) return this._cache;
    var rc = this.rc, cc = this.cc, u = this._u();
    var ranges = this._ranges.map(function (q) { return { r0: q.r0, r1: q.r1, c0: q.c0, c1: q.c1, kind: q.kind }; });
    this._cache = {
      active: this.active, ranges: ranges, rects: bandRects(u.bands), rows: u.rows, cols: u.cols,
      fullRows: u.fullRows, fullCols: u.fullCols, cellCount: u.cells,
      all: rc > 0 && cc > 0 && u.cells === rc * cc, single: u.cells === 1,
    };
    return this._cache;
  };

  // 0.3.0 (T4): quantes cel·les d'uns rectangles es veuen a la pantalla, sense recórrer cel·les: O(rects × holes).
  //   GCSV.selectionVisibility(rects, vis, holes?) -> {total, visible, hidden, farthest: {r, c, covered?} | null}
  //   rects: [{r0, r1, c0, c1}] inclusius i DISJUNTS (Selection.get().rects); si se solapen, les cel·les
  //     comunes compten dues vegades.
  //   vis: {r0, r1, c0, c1} inclusius: files i columnes que es veuen almenys EN PART dins la zona de dades
  //     (grid.visibleCells()); r1 < r0 o c1 < c0 = no es veu res (p. ex. al minimapa, on no es dibuixen valors).
  //     Una cel·la és visible si qualsevol part seva és dins la zona de dades i no la tapa cap element opac.
  //   holes: [{r0, r1, c0, c1}] disjunts, dins de vis: cel·les tapades per un element opac a sobre de la graella
  //     (el visor de fila flotant; grid.occludedCells): no compten com a visibles.
  //   farthest: la cel·la amagada més allunyada de la zona visible, en distància de cel·les fora de
  //     l'interval visible (files fora + columnes fora); empats: la fila més gran i després la columna
  //     més gran. Si només n'hi ha de tapades (dins de vis), la de baix a la dreta de les tapades, amb
  //     covered: true. null si no n'hi ha cap d'amagada.
  function selectionVisibility(rects, vis, holes) {
    var total = 0, visible = 0, best = -1, far = null, hole = null;
    var empty = !vis || vis.r1 < vis.r0 || vis.c1 < vis.c0;
    holes = empty ? [] : (holes || []);
    function dist(x, a, b) { return x < a ? a - x : x > b ? x - b : 0; }
    function inter(q, b) {
      var r0 = Math.max(q.r0, b.r0), r1 = Math.min(q.r1, b.r1), c0 = Math.max(q.c0, b.c0), c1 = Math.min(q.c1, b.c1);
      return r0 <= r1 && c0 <= c1 ? { r0: r0, r1: r1, c0: c0, c1: c1 } : null;
    }
    for (var i = 0; i < rects.length; i++) {
      var q = rects[i], h = q.r1 - q.r0 + 1, w = q.c1 - q.c0 + 1;
      if (h <= 0 || w <= 0) continue;
      total += h * w;
      var inV = empty ? null : inter(q, vis), seen = 0;
      if (inV) {
        seen = (inV.r1 - inV.r0 + 1) * (inV.c1 - inV.c0 + 1);
        for (var j = 0; j < holes.length; j++) {
          var x = inter(inV, holes[j]);
          if (!x) continue;
          seen -= (x.r1 - x.r0 + 1) * (x.c1 - x.c0 + 1);
          if (!hole || x.r1 > hole.r || (x.r1 === hole.r && x.c1 > hole.c)) hole = { r: x.r1, c: x.c1, covered: true };
        }
      }
      visible += seen;
      if (inV && (inV.r1 - inV.r0 + 1) * (inV.c1 - inV.c0 + 1) === h * w) continue; // dins de vis (tapades: a dalt)
      // la distància (files fora + columnes fora) és convexa en r i en c: el màxim és a un cantó
      var corners = [[q.r0, q.c0], [q.r0, q.c1], [q.r1, q.c0], [q.r1, q.c1]];
      for (var k = 0; k < 4; k++) {
        var r = corners[k][0], c = corners[k][1];
        var d = empty ? r + c + 1 : dist(r, vis.r0, vis.r1) + dist(c, vis.c0, vis.c1);
        if (d <= 0) continue;
        if (d > best || (d === best && (r > far.r || (r === far.r && c > far.c)))) { best = d; far = { r: r, c: c }; }
      }
    }
    return { total: total, visible: visible, hidden: total - visible, farthest: far || hole };
  }

  GCSV.Selection = Selection;
  GCSV.selectionVisibility = selectionVisibility;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
