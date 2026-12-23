var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Còpia desvinculada del text font: els camps del parser són subcadenes de V8 que
  // mantindrien viu tot el text d'origen. Es fa només en inserir una entrada nova al diccionari.
  function detach(s) { return s.length < 2 ? s : (' ' + s).slice(1); }

  function growU32(a, cap) { var b = new Uint32Array(cap); b.set(a); return b; }
  function growU8(a, len) { var b = new Uint8Array(len); b.set(a); return b; }

  // Magatzem per columnes amb diccionari. Cada columna:
  //   { name: string|null, nameQuoted, dict: string[] (dict[0]===''), idx: Uint16Array|Uint32Array,
  //     quoted: Uint8Array (bitmap), edited: Uint8Array (bitmap), width }
  function Table() {
    this.rowCount = 0; this.colCount = 0; this.columns = [];
    this.meta = null; this.rowWidth = new Uint16Array(0); this.rowEnding = null; this.headerWidth = 0;
  }

  Table.fromText = function (text, opts, onProgress) {
    var t = new Table();
    var cap = 1024, nrows = 0;
    var cols = [];       // estat de càrrega: {name,nameQuoted,dict,map,idx,quoted,width}
    var rowWidth = new Uint16Array(cap);
    var endings = new Uint8Array(cap);

    function newCol() {
      var map = new Map(); map.set('', 0);
      return { name: null, nameQuoted: false, dict: [''], map: map, idx: new Uint32Array(cap),
               quoted: new Uint8Array((cap + 7) >> 3), width: 0 };
    }
    function grow() {
      cap *= 2;
      for (var c = 0; c < cols.length; c++) {
        cols[c].idx = growU32(cols[c].idx, cap);
        cols[c].quoted = growU8(cols[c].quoted, (cap + 7) >> 3);
      }
      var w = new Uint16Array(cap); w.set(rowWidth); rowWidth = w;
      endings = growU8(endings, cap);
    }

    var sink = {
      addRow: function (fields, quoted, ending) {
        if (nrows >= cap) grow();
        var n = fields.length, r = nrows++;
        while (cols.length < n) cols.push(newCol());
        rowWidth[r] = n;
        endings[r] = ending === '\r\n' ? 0 : ending === '\n' ? 1 : ending === '\r' ? 2 : 3;
        for (var c = 0; c < n; c++) {
          var col = cols[c], s = fields[c], id = 0;
          if (s.length) {
            id = col.map.get(s);
            if (id === undefined) {
              s = detach(s);
              id = col.dict.length; col.dict.push(s); col.map.set(s, id);
            }
          }
          col.idx[r] = id;
          if (quoted[c]) col.quoted[r >> 3] |= 1 << (r & 7);
          if (s.length > col.width) col.width = s.length;
        }
      },
    };
    var meta = GCSV.parseInto(text, opts, sink, onProgress);
    t.meta = meta;
    meta.opts = opts; // opcions d'importació usades (per a la serialització)
    t.headerWidth = meta.header ? meta.header.length : 0;
    while (cols.length < t.headerWidth) cols.push(newCol());

    var nbytes = (nrows + 7) >> 3;
    t.rowCount = nrows; t.colCount = cols.length;
    t.rowWidth = rowWidth.slice(0, nrows);
    t.rowEnding = meta.mixedEndings ? endings.slice(0, nrows) : null;
    for (var c = 0; c < cols.length; c++) {
      var col = cols[c], small = col.dict.length <= 65536;
      var idx = small ? new Uint16Array(nrows) : new Uint32Array(nrows);
      if (small) { var src = col.idx; for (var r = 0; r < nrows; r++) idx[r] = src[r]; }
      else idx.set(col.idx.subarray(0, nrows));
      var hn = meta.header && c < meta.header.length;
      t.columns.push({
        name: hn ? detach(meta.header[c]) : null,
        nameQuoted: hn ? !!meta.headerQuoted[c] : false,
        dict: col.dict, idx: idx, quoted: col.quoted.slice(0, nbytes),
        edited: new Uint8Array(nbytes), width: col.width,
        _map: null,
      });
    }
    return t;
  };

  Table.prototype.getCell = function (r, c) {
    var col = this.columns[c];
    return col.dict[col.idx[r]];
  };
  Table.prototype.isQuoted = function (r, c) {
    return (this.columns[c].quoted[r >> 3] >> (r & 7) & 1) === 1;
  };
  Table.prototype.isEdited = function (r, c) {
    return (this.columns[c].edited[r >> 3] >> (r & 7) & 1) === 1;
  };

  function setBit(arr, r, v) {
    if (v) arr[r >> 3] |= 1 << (r & 7); else arr[r >> 3] &= ~(1 << (r & 7));
  }

  function internValue(col, value) {
    if (value === '') return 0;
    if (!col._map) {
      col._map = new Map();
      for (var i = 1; i < col.dict.length; i++) col._map.set(col.dict[i], i);
    }
    var id = col._map.get(value);
    if (id === undefined) {
      value = detach(value);
      id = col.dict.length; col.dict.push(value); col._map.set(value, id);
      if (id > 65535 && col.idx instanceof Uint16Array) col.idx = Uint32Array.from(col.idx);
    }
    return id;
  }

  function applyCell(col, r, id, quoted, edited) {
    col.idx[r] = id; setBit(col.quoted, r, quoted); setBit(col.edited, r, edited);
  }

  Table.prototype.setCell = function (r, c, value) {
    var col = this.columns[c];
    var oldIdx = col.idx[r];
    var oldQuoted = this.isQuoted(r, c), oldEdited = this.isEdited(r, c);
    var newIdx = internValue(col, value);
    applyCell(col, r, newIdx, false, true);
    return {
      undo: function (t) { applyCell(t.columns[c], r, oldIdx, oldQuoted, oldEdited); return [{ r: r, c: c }]; },
      redo: function (t) { applyCell(t.columns[c], r, newIdx, false, true); return [{ r: r, c: c }]; },
      bytes: 32 + 2 * value.length,
    };
  };

  // 0.3.0 (T4): edició d'una regió (rectangles disjunts) com UNA sola operació, per passos.
  //   const ed = new GCSV.RegionEdit(table, rects, block, origin)
  //     rects: [{r0, r1, c0, c1}] (inclusius, dins la taula); block: [[string]] rectangular (h × w);
  //     origin {r, c}: la cel·la (r, c) rep block[mod(r - origin.r, h)][mod(c - origin.c, w)] (mosaic).
  //     Buidar = [['']]; omplir amb un valor = [[v]]; enganxar un bloc = rects del bloc i origin = cantó.
  //   ed.run(ms, maxCells) -> true si ha acabat (treballa per franges columna × rectangle fins que passa
  //     ms o maxCells); ed.rollback() desfà el que s'ha fet (cancel·lar); ed.record() -> registre de desfer.
  //   ed.done / ed.total (cel·les recorregudes / totals), ed.changed (cel·les canviades), ed.bytes.
  // Només canvien les cel·les amb un valor diferent: una cel·la ja igual conserva les cometes i la marca
  // d'editada (fidelitat byte a byte). Les canviades queden editades i sense cometes (política de desar).
  // Desfer: per cada franja canviada, còpia del tros del vector d'índexs del diccionari (2 o 4 bytes per
  // cel·la) i dels bytes dels mapes de bits de cometes i d'editades; cap objecte per cel·la. Com que la pila
  // és LIFO, restaurar els bytes sencers dels mapes de bits als extrems és correcte.
  function RegionEdit(t, rects, block, origin) {
    this.t = t; this.rects = rects; this.block = block;
    this.h = block.length; this.w = block[0].length;
    this.R0 = origin.r; this.C0 = origin.c;
    this.slices = []; this.ri = 0; this.c = rects.length ? rects[0].c0 : 0;
    this.total = 0; this.done = 0; this.changed = 0; this.bytes = 0;
    for (var i = 0; i < rects.length; i++) this.total += (rects[i].r1 - rects[i].r0 + 1) * (rects[i].c1 - rects[i].c0 + 1);
  }

  function mod(a, n) { var m = a % n; return m < 0 ? m + n : m; }

  // Aplica una franja (columna c, files r0..r1) amb els identificadors ids (un per fila del bloc, cicle h).
  // Si save, guarda l'estat anterior (només si alguna cel·la canvia) i el retorna. -> {slice|null, n}
  function applyStrip(col, c, r0, r1, ids, R0, save) {
    var idx = col.idx, h = ids.length, r, n = 0, tid = ids[0];
    var any = false;
    if (h === 1) { for (r = r0; r <= r1; r++) if (idx[r] !== tid) { any = true; break; } }
    else { for (r = r0; r <= r1; r++) if (idx[r] !== ids[mod(r - R0, h)]) { any = true; break; } }
    if (!any) return { slice: null, n: 0 };
    var slice = null;
    if (save) {
      var b0 = r0 >> 3, b1 = (r1 >> 3) + 1;
      slice = { c: c, r0: r0, r1: r1, idx: idx.slice(r0, r1 + 1), q: col.quoted.slice(b0, b1), e: col.edited.slice(b0, b1), ids: ids, R0: R0 };
    }
    var q = col.quoted, e = col.edited;
    for (r = r0; r <= r1; r++) {
      var want = h === 1 ? tid : ids[mod(r - R0, h)];
      if (idx[r] !== want) {
        idx[r] = want;
        q[r >> 3] &= ~(1 << (r & 7));
        e[r >> 3] |= 1 << (r & 7);
        n++;
      }
    }
    return { slice: slice, n: n };
  }

  function restoreSlices(t, slices) {
    for (var i = slices.length - 1; i >= 0; i--) {
      var s = slices[i], col = t.columns[s.c];
      col.idx.set(s.idx, s.r0);
      col.quoted.set(s.q, s.r0 >> 3);
      col.edited.set(s.e, s.r0 >> 3);
    }
  }

  RegionEdit.prototype.run = function (ms, maxCells, now) {
    now = now || Date.now;
    var t0 = now(), cells = 0, t = this.t, rects = this.rects;
    while (this.ri < rects.length) {
      var q = rects[this.ri], c = this.c, col = t.columns[c];
      var bcol = mod(c - this.C0, this.w), ids = new Array(this.h), d0 = col.dict.length;
      for (var i = 0; i < this.h; i++) ids[i] = internValue(col, this.block[i][bcol]);
      for (var j = d0; j < col.dict.length; j++) this.bytes += 32 + 2 * col.dict[j].length;
      var res = applyStrip(col, c, q.r0, q.r1, ids, this.R0, true);
      if (res.slice) {
        this.slices.push(res.slice);
        this.bytes += 64 + res.slice.idx.byteLength + 2 * res.slice.q.length + 8 * this.h;
        this.changed += res.n;
      }
      var n = q.r1 - q.r0 + 1;
      this.done += n; cells += n;
      if (++this.c > q.c1) { this.ri++; if (this.ri < rects.length) this.c = rects[this.ri].c0; }
      if (this.ri < rects.length && ((maxCells > 0 && cells >= maxCells) || now() - t0 >= ms)) return false;
    }
    return true;
  };

  RegionEdit.prototype.rollback = function () { restoreSlices(this.t, this.slices); this.slices = []; this.changed = 0; };

  // Rectangles canviats (per invalidar la vista): els rectangles de l'operació, {r, c, r1, c1}.
  RegionEdit.prototype.changedRects = function () {
    return this.rects.map(function (q) { return { r: q.r0, c: q.c0, r1: q.r1, c1: q.c1 }; });
  };

  RegionEdit.prototype.record = function () {
    var slices = this.slices, rects = this.changedRects();
    return {
      undo: function (t) { restoreSlices(t, slices); return rects; },
      redo: function (t) {
        for (var i = 0; i < slices.length; i++) {
          var s = slices[i];
          applyStrip(t.columns[s.c], s.c, s.r0, s.r1, s.ids, s.R0, false);
        }
        return rects;
      },
      bytes: 128 + this.bytes, // el registre només guarda les franges (no el bloc)
      region: true,
    };
  };

  // 0.4.0: edició d'una regió en què cada cel·la passa per una funció del seu text (Columna › Normalitza el
  // format), com UNA sola operació i UN registre de desfer, amb la mateixa interfície que RegionEdit (run,
  // rollback, record, changedRects, done, total, changed, bytes).
  //   const ed = new GCSV.MapEdit(table, rects, fnFor)
  //     fnFor(c) -> function (text) -> {k: 'change', out} | {k: 'same'|'invalid'|'skip'|'empty'}
  //   El resultat es calcula UNA vegada per entrada del diccionari de cada columna (mapa id -> id nou), no per
  //   cel·la. ed.counts = {invalid, skip, empty, same} (cel·les recorregudes de cada classe).
  //   Desfer: les franges canviades (vector d'índexs i bytes dels mapes de bits), com RegionEdit; refer torna
  //   a aplicar el mapa de la columna (els identificadors del diccionari no canvien mai de valor).
  var M_UNKNOWN = -1, M_INVALID = -2, M_SKIP = -3, M_EMPTY = -4, M_LEAD0 = -5; // M_LEAD0: es deixa igual (zeros inicials)
  //   0.6.0: empty = true: les cel·les buides també passen per la funció (que rep (text, id del diccionari)).
  function MapEdit(t, rects, fnFor, empty) {
    this.t = t; this.rects = rects; this.fnFor = fnFor; this.withEmpty = !!empty;
    this.maps = {}; this.fns = {};
    this.slices = []; this.ri = 0; this.c = rects.length ? rects[0].c0 : 0;
    this.total = 0; this.done = 0; this.changed = 0; this.bytes = 0;
    this.counts = { invalid: 0, skip: 0, empty: 0, same: 0, lead0: 0 };
    for (var i = 0; i < rects.length; i++) this.total += (rects[i].r1 - rects[i].r0 + 1) * (rects[i].c1 - rects[i].c0 + 1);
  }

  MapEdit.prototype._map = function (c) {
    var m = this.maps[c];
    if (!m) {
      var n = this.t.columns[c].dict.length;
      m = this.maps[c] = new Int32Array(n).fill(M_UNKNOWN);
      if (!this.withEmpty) m[0] = M_EMPTY;
      this.fns[c] = this.fnFor(c);
      this.bytes += 4 * n;
    }
    return m;
  };

  MapEdit.prototype._target = function (col, c, m, id) {
    var v = m[id];
    if (v !== M_UNKNOWN) return v;
    var res = this.fns[c](col.dict[id], id);
    if (res.k === 'change') {
      var d0 = col.dict.length;
      v = internValue(col, res.out);
      if (col.dict.length > d0) this.bytes += 32 + 2 * res.out.length;
    } else v = res.k === 'invalid' ? M_INVALID : res.k === 'skip' ? (res.lead0 ? M_LEAD0 : M_SKIP) : res.k === 'empty' ? M_EMPTY : id;
    m[id] = v;
    return v;
  };

  MapEdit.prototype.run = function (ms, maxCells, now) {
    now = now || Date.now;
    var t0 = now(), cells = 0, t = this.t, rects = this.rects, cnt = this.counts;
    while (this.ri < rects.length) {
      var q = rects[this.ri], c = this.c, col = t.columns[c], m = this._map(c), r;
      var slice = null, n = 0;
      for (r = q.r0; r <= q.r1; r++) {
        var id = col.idx[r], v = this._target(col, c, m, id);
        if (v >= 0 && v !== id) {
          if (!slice) {
            var b0 = q.r0 >> 3, b1 = (q.r1 >> 3) + 1;
            slice = { c: c, r0: q.r0, r1: q.r1, idx: col.idx.slice(q.r0, q.r1 + 1), q: col.quoted.slice(b0, b1), e: col.edited.slice(b0, b1) };
          }
          col.idx[r] = v;
          col.quoted[r >> 3] &= ~(1 << (r & 7));
          col.edited[r >> 3] |= 1 << (r & 7);
          n++;
        } else if (v === M_INVALID) cnt.invalid++;
        else if (v === M_SKIP) cnt.skip++;
        else if (v === M_LEAD0) { cnt.skip++; cnt.lead0++; }
        else if (v === M_EMPTY) cnt.empty++;
        else cnt.same++;
      }
      if (slice) {
        this.slices.push(slice);
        this.bytes += 64 + slice.idx.byteLength + 2 * slice.q.length;
        this.changed += n;
      }
      var len = q.r1 - q.r0 + 1;
      this.done += len; cells += len;
      if (++this.c > q.c1) { this.ri++; if (this.ri < rects.length) this.c = rects[this.ri].c0; }
      if (this.ri < rects.length && ((maxCells > 0 && cells >= maxCells) || now() - t0 >= ms)) return false;
    }
    return true;
  };

  MapEdit.prototype.rollback = function () { restoreSlices(this.t, this.slices); this.slices = []; this.changed = 0; };
  MapEdit.prototype.changedRects = RegionEdit.prototype.changedRects;

  MapEdit.prototype.record = function () {
    var slices = this.slices, rects = this.changedRects(), maps = this.maps;
    return {
      undo: function (t) { restoreSlices(t, slices); return rects; },
      redo: function (t) {
        for (var i = 0; i < slices.length; i++) {
          var s = slices[i], col = t.columns[s.c], m = maps[s.c];
          for (var r = s.r0; r <= s.r1; r++) {
            var id = col.idx[r], v = id < m.length ? m[id] : M_UNKNOWN;
            if (v >= 0 && v !== id) {
              col.idx[r] = v;
              col.quoted[r >> 3] &= ~(1 << (r & 7));
              col.edited[r >> 3] |= 1 << (r & 7);
            }
          }
        }
        return rects;
      },
      bytes: 128 + this.bytes,
      region: true,
    };
  };

  // 0.7.0: omplir una regió segons la posició, amb la mateixa interfície que RegionEdit. fill:
  //   {series: function (k) -> text}: cada columna rep la sèrie de dalt a baix, seguint d'un rectangle al següent
  //   {above: true, hidden: Uint8Array | null}: cada cel·la buida (o només amb espais) rep el valor de la de sobre, també
  //     si és fora de la regió; les files de hidden (filtre) se salten
  // FillEdit.walk(t, rects, fill, i) visita la franja i-èsima: (c, r, id nou | -1, text nou | null).
  function fillStrips(rects) {
    var out = [];
    rects.slice().sort(function (a, b) { return a.r0 - b.r0 || a.c0 - b.c0; }).forEach(function (q) { for (var c = q.c0; c <= q.c1; c++) out.push({ c: c, r0: q.r0, r1: q.r1 }); });
    return out;
  }
  function walkStrip(t, s, fill, pos, visit) {
    var col = t.columns[s.c], r;
    if (fill.series) {
      var k = pos[s.c] || 0;
      for (r = s.r0; r <= s.r1; r++) visit(r, -1, fill.series(k++));
      pos[s.c] = k;
      return;
    }
    var hid = fill.hidden, last = -1, blank = function (id) { return id === 0 || !col.dict[id].trim(); };
    for (r = s.r0 - 1; r >= 0; r--) {
      if (hid && hid[r]) continue;
      if (!blank(col.idx[r])) last = col.idx[r];
      break; // la de sobre és buida: no hi ha valor per copiar
    }
    for (r = s.r0; r <= s.r1; r++) { if (!blank(col.idx[r])) last = col.idx[r]; else if (last >= 0) visit(r, last, null); }
  }
  function FillEdit(t, rects, fill) {
    this.t = t; this.rects = rects; this.fill = fill; this.strips = fillStrips(rects); this.i = 0; this.pos = {};
    this.slices = []; this.total = 0; this.done = 0; this.changed = 0; this.bytes = 0;
    for (var i = 0; i < this.strips.length; i++) this.total += this.strips[i].r1 - this.strips[i].r0 + 1;
  }
  FillEdit.prototype.run = function (ms, maxCells, now) {
    now = now || Date.now;
    var t0 = now(), cells = 0, self = this;
    while (this.i < this.strips.length) {
      var s = this.strips[this.i++], col = this.t.columns[s.c], n = 0, d0 = col.dict.length;
      var b0 = s.r0 >> 3, b1 = (s.r1 >> 3) + 1;
      var slice = { c: s.c, r0: s.r0, r1: s.r1, idx: col.idx.slice(s.r0, s.r1 + 1), q: col.quoted.slice(b0, b1), e: col.edited.slice(b0, b1), after: null };
      this.slices.push(slice); // abans de tocar res: si la sèrie falla a mig fer, rollback ho desfà
      walkStrip(this.t, s, this.fill, this.pos, function (r, id, text) {
        if (id < 0) id = internValue(col, text);
        if (col.idx[r] === id) return;
        applyCell(col, r, id, false, true);
        n++;
      });
      if (n) {
        slice.after = col.idx.slice(s.r0, s.r1 + 1);
        for (var j = d0; j < col.dict.length; j++) self.bytes += 32 + 2 * col.dict[j].length;
        this.bytes += 64 + slice.idx.byteLength + slice.after.byteLength + 2 * slice.q.length;
        this.changed += n;
      } else this.slices.pop();
      this.done += s.r1 - s.r0 + 1; cells += s.r1 - s.r0 + 1;
      if (this.i < this.strips.length && ((maxCells > 0 && cells >= maxCells) || now() - t0 >= ms)) return false;
    }
    return true;
  };
  FillEdit.prototype.rollback = function () { restoreSlices(this.t, this.slices); this.slices = []; this.changed = 0; };
  FillEdit.prototype.changedRects = RegionEdit.prototype.changedRects;
  FillEdit.prototype.record = function () {
    var slices = this.slices, rects = this.changedRects();
    return {
      undo: function (t) { restoreSlices(t, slices); return rects; },
      redo: function (t) {
        slices.forEach(function (s) {
          var col = t.columns[s.c];
          for (var r = s.r0; r <= s.r1; r++) if (s.after[r - s.r0] !== col.idx[r]) applyCell(col, r, s.after[r - s.r0], false, true);
        });
        return rects;
      },
      bytes: 128 + this.bytes, region: true,
    };
  };

  function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

  Table.prototype.getWindow = function (r0, r1, c0, c1) {
    r0 = clamp(r0, 0, this.rowCount); r1 = clamp(r1, r0, this.rowCount);
    c0 = clamp(c0, 0, this.colCount); c1 = clamp(c1, c0, this.colCount);
    var out = [];
    for (var r = r0; r < r1; r++) {
      var row = [];
      for (var c = c0; c < c1; c++) { var col = this.columns[c]; row.push(col.dict[col.idx[r]]); }
      out.push(row);
    }
    return out;
  };

  // Estats per cel·la (o per grup de step × step): 0 buida, 1 amb valor, 2 invàlida per tipus (0.4.0; la més
  // prioritària del grup). invalidOf(c) -> null (columna sense tipus) | function (id) -> true si és invàlida.
  // 0.6.0: 3 coincidència de cerca, 4 duplicada. markOf(c) -> null | function (r) -> 0 | 3 | 4.
  // Prioritat: invàlida > cerca > duplicada > valor > buida.
  var D_RANK = [0, 1, 4, 3, 2];
  Table.prototype.densityWindow = function (r0, r1, c0, c1, step, invalidOf, markOf) {
    step = step > 1 ? step | 0 : 1;
    r0 = clamp(r0, 0, this.rowCount); r1 = clamp(r1, r0, this.rowCount);
    c0 = clamp(c0, 0, this.colCount); c1 = clamp(c1, c0, this.colCount);
    var h = Math.ceil((r1 - r0) / step), w = Math.ceil((c1 - c0) / step);
    var out = new Uint8Array(h * w);
    for (var c = c0; c < c1; c++) {
      var idx = this.columns[c].idx, ox = ((c - c0) / step) | 0, bad = invalidOf ? invalidOf(c) : null, mark = markOf ? markOf(c) : null;
      for (var r = r0; r < r1; r++) {
        var id = idx[r];
        var mk = mark ? mark(r) : 0;
        if (id === 0 && !mk) continue;
        var o = (((r - r0) / step) | 0) * w + ox, st = bad && bad(id) ? 2 : mk || 1;
        if (D_RANK[st] > D_RANK[out[o]]) out[o] = st;
      }
    }
    return out;
  };

  GCSV.Table = Table;
  GCSV.RegionEdit = RegionEdit;
  GCSV.MapEdit = MapEdit;
  GCSV.FillEdit = FillEdit;
  GCSV.fillStrips = fillStrips;
  GCSV.walkStrip = walkStrip;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
