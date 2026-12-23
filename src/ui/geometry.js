var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Geometria pura de la graella (sense DOM): zona segura, zoom i desplaçament.
  //
  // Model de coordenades
  //   - Coordenades de contingut: píxels a zoom 1, amb (0,0) a la cantonada superior
  //     esquerra de la primera cel·la de dades (no de la capçalera).
  //   - View = {zoom, sx, sy}: desplaçament (sx, sy) en coordenades de contingut.
  //   - Origen de les cel·les de dades a la pantalla:
  //       ox = sz.left + rowHeaderWidth(rowCount, zoom)
  //       oy = sz.top  + HEADER_H * zoom
  //     x de pantalla d'una X de contingut = ox + (X - sx) * zoom (ídem y).
  //   - Les capçaleres són fixes: la franja de capçaleres de columna es dibuixa a
  //     y = sz.top i la de números de fila a x = sz.left.
  //   - Amb sx = sy = 0 cap columna principal ni la fila de capçalera queda sota la
  //     barra o el panell flotants; només en desplaçar cap a la dreta/avall hi passen.
  //   - zona segura sz = {left, top, right, bottom} en píxels de pantalla.

  var ROW_H = 22, COL_W = 120, HEADER_H = 28;
  var ZOOM_MIN = 0.1, ZOOM_MAX = 4, LOD_TEXT = 0.35;
  var MIN_COL_W = 20, MIN_ROW_H = 8, MAX_COL_W = 4000, MAX_ROW_H = 2200, COL_STEP = 20; // redimensionar (0.3.0)
  var CHAR_W = 8, ROWHDR_PAD = 16; // amplada d'un dígit Mono a zoom 1 i farciment

  function safeZone(vw, vh, chrome) {
    return {
      left: chrome.margin,
      top: chrome.top,
      right: vw - chrome.right,
      bottom: vh - chrome.bottom,
    };
  }

  function rowHeaderWidth(rowCount, zoom) {
    var digits = String(Math.max(1, Math.floor(rowCount))).length;
    return (digits * CHAR_W + ROWHDR_PAD) * zoom;
  }

  function lod(zoom) { return zoom >= LOD_TEXT ? 'text' : 'density'; }

  function originX(zoom, sz, rowCount) { return sz.left + rowHeaderWidth(rowCount || 0, zoom); }
  function originY(zoom, sz) { return sz.top + HEADER_H * zoom; }

  function contentX(v, screenXpx, sz, rowCount) {
    return v.sx + (screenXpx - originX(v.zoom, sz, rowCount)) / v.zoom;
  }
  function contentY(v, screenYpx, sz) {
    return v.sy + (screenYpx - originY(v.zoom, sz)) / v.zoom;
  }
  function screenX(v, X, sz, rowCount) {
    return originX(v.zoom, sz, rowCount) + (X - v.sx) * v.zoom;
  }
  function screenY(v, Y, sz) {
    return originY(v.zoom, sz) + (Y - v.sy) * v.zoom;
  }

  function clampZoom(z) { return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z)); }

  function zoomAt(v, z, cursor, sz, rowCount) {
    z = clampZoom(z);
    if (v.sx === 0 && v.sy === 0) return { zoom: z, sx: 0, sy: 0 };
    var cx = contentX(v, cursor.x, sz, rowCount);
    var cy = contentY(v, cursor.y, sz);
    var sx = cx - (cursor.x - originX(z, sz, rowCount)) / z;
    var sy = cy - (cursor.y - originY(z, sz)) / z;
    return { zoom: z, sx: Math.max(0, sx), sy: Math.max(0, sy) };
  }

  // Màxim: la vora dreta de l'última columna arriba a sz.right i la inferior de
  // l'última fila a sz.bottom (el recorregut inclou els marges dret i inferior).
  function clampView(v, content, sz, rowCount) {
    var z = v.zoom;
    var maxX = Math.max(0, content.w - (sz.right - originX(z, sz, rowCount)) / z);
    var maxY = Math.max(0, content.h - (sz.bottom - originY(z, sz)) / z);
    return { zoom: z, sx: Math.min(maxX, Math.max(0, v.sx)), sy: Math.min(maxY, Math.max(0, v.sy)) };
  }

  // --- Eix de mides variables (files o columnes) ---
  //
  //   const ax = new GCSV.Axis(n, def, base?)
  //     n elements de mida per defecte def (píxels a zoom 1). base: mides inicials opcionals
  //     (array/Float64Array de longitud n, o Map índex→mida); només es guarden les que difereixen
  //     de def. Les mides de l'usuari (set/setMany) van en una segona capa que reset() buida.
  //   ax.size(i), ax.offset(i) (0 <= i <= n; offset(n) = total), ax.total(),
  //   ax.indexAt(x) -> última i (0..n-1) amb offset(i) <= x (0 si x < 0; n-1 si x passa del total)
  //   ax.set(i, mida|null), ax.setMany([[i, mida|null], ...]), ax.reset(), ax.customCount()
  //   ax.userSizes() -> [[i, mida], ...], ax.setUserSizes(llista)
  //   Mida uniforme (0.3.0, «tot seleccionat»): amb uniform != null tots els elements sense mida
  //   d'usuari fan aquella mida (la base queda amagada, no esborrada). Cost O(1) en memòria.
  //   ax.getState() -> {uniform: number|null, sizes: [[i, mida], ...]} (còpia, per desfer/refer)
  //   ax.setState(estat) torna exactament a aquell estat; reset() equival a {uniform: null, sizes: []}
  //
  // Memòria proporcional a les mides personalitzades: claus ordenades + sumes prefix de les
  // diferències respecte de def. offset() és O(log k) i indexAt() O(log n · log k), on k és el
  // nombre de mides que no són def (taules de desenes de milers de files × milers de columnes).
  function validSize(v) { return typeof v === 'number' && isFinite(v) && v > 0; }

  function Axis(n, def, base) {
    this.n = Math.max(0, n | 0);
    this.def = def;
    this._base = new Map();
    this._user = new Map();
    this._uniform = null;
    this._hidden = new Set(); // 0.5.0: elements ocults (mida 0); no toca les mides que tenien
    if (base) {
      var self = this;
      if (typeof base.forEach === 'function' && !(base.length >= 0)) {
        base.forEach(function (sz, i) { if (i >= 0 && i < self.n && sz !== def) self._base.set(i, sz); });
      } else {
        for (var i = 0; i < this.n && i < base.length; i++) if (base[i] !== def) this._base.set(i, base[i]);
      }
    }
    this._rebuild();
  }

  // Les sumes prefix es reconstrueixen mandrosament (a la primera consulta després d'un canvi):
  // moltes crides a set() seguides costen una sola reconstrucció.
  // _keysDirty: el conjunt de claus ha canviat (cal tornar a ordenar); si només canvien mides de claus
  // que ja hi eren (cada pas d'arrossegada d'un grup), només es tornen a sumar les diferències.
  Axis.prototype._rebuild = function () { this._dirty = true; this._keysDirty = true; };
  Axis.prototype._build = function () {
    this._dirty = false;
    var j, ed = this._eff();
    if (!this._keysDirty && this._keys) {
      var ks0 = this._keys, cum0 = this._cum;
      for (j = 0; j < ks0.length; j++) cum0[j + 1] = cum0[j] + (this.size(ks0[j]) - ed);
      return;
    }
    this._keysDirty = false;
    var self = this, keys = [], uni = this._uniform !== null;
    if (!uni) this._base.forEach(function (_, i) { keys.push(i); });
    this._user.forEach(function (_, i) { if (uni || !self._base.has(i)) keys.push(i); });
    this._hidden.forEach(function (i) { if (!self._user.has(i) && (uni || !self._base.has(i))) keys.push(i); });
    keys.sort(function (a, b) { return a - b; });
    var k = keys.length, cum = new Float64Array(k + 1), ks = new Int32Array(k);
    for (j = 0; j < k; j++) { ks[j] = keys[j]; cum[j + 1] = cum[j] + (this.size(keys[j]) - ed); }
    this._keys = ks; this._cum = cum;
  };

  // Mida dels elements sense entrada a les claus: la uniforme si n'hi ha, si no def.
  Axis.prototype._eff = function () { return this._uniform !== null ? this._uniform : this.def; };

  Axis.prototype.setHidden = function (list) {
    var h = new Set();
    for (var k = 0; k < (list ? list.length : 0); k++) if (list[k] >= 0 && list[k] < this.n) h.add(list[k]);
    this._hidden = h;
    this._next = null;
    if (h.size) {
      var nx = new Int32Array(this.n + 1); nx[this.n] = this.n;
      for (var i = this.n - 1; i >= 0; i--) nx[i] = h.has(i) ? nx[i + 1] : i;
      this._next = nx;
    }
    this._rebuild();
  };
  Axis.prototype.hidden = function () { return Array.from(this._hidden).sort(function (a, b) { return a - b; }); };
  Axis.prototype.isHidden = function (i) { return this._hidden.has(i); };
  Axis.prototype.hiddenCount = function () { return this._hidden.size; };
  // Primer element visible >= i (n si no n'hi ha cap): per recórrer només els visibles.
  Axis.prototype.next = function (i) { return this._next && i < this.n ? this._next[i] : i; };
  // L'element visible més proper a i, mirant primer cap a dir (1 o -1); i si no n'hi ha cap.
  Axis.prototype.nearestVisible = function (i, dir) {
    var k;
    for (k = i; k >= 0 && k < this.n; k += dir) if (!this._hidden.has(k)) return k;
    for (k = i; k >= 0 && k < this.n; k -= dir) if (!this._hidden.has(k)) return k;
    return i;
  };

  Axis.prototype.size = function (i) {
    if (this._hidden.has(i)) return 0;
    var u = this._user.get(i);
    if (u !== undefined) return u;
    if (this._uniform !== null) return this._uniform;
    var b = this._base.get(i);
    return b !== undefined ? b : this.def;
  };

  // Nombre de claus personalitzades < i.
  Axis.prototype._below = function (i) {
    if (this._dirty) this._build();
    var ks = this._keys, lo = 0, hi = ks.length;
    while (lo < hi) { var mid = (lo + hi) >> 1; if (ks[mid] < i) lo = mid + 1; else hi = mid; }
    return lo;
  };

  Axis.prototype.offset = function (i) {
    if (i <= 0) return 0;
    if (i > this.n) i = this.n;
    var j = this._below(i); // reconstrueix abans de llegir _cum
    return i * this._eff() + this._cum[j];
  };

  Axis.prototype.total = function () { return this.offset(this.n); };

  Axis.prototype.indexAt = function (x) {
    var n = this.n;
    if (n === 0 || !(x > 0)) return 0;
    if (this._dirty) this._build();
    // sense personalitzacions: divisió directa
    if (this._keys.length === 0) return Math.min(n - 1, Math.floor(x / this._eff()));
    var lo = 0, hi = n - 1;
    while (lo < hi) {
      var mid = (lo + hi + 1) >> 1;
      if (this.offset(mid) <= x) lo = mid; else hi = mid - 1;
    }
    return lo;
  };

  Axis.prototype.set = function (i, sz) { this.setMany([[i, sz]]); };
  Axis.prototype.setMany = function (list) {
    var keysChanged = false;
    for (var j = 0; j < list.length; j++) {
      var i = list[j][0], sz = list[j][1];
      if (!(i >= 0 && i < this.n) || i !== Math.floor(i)) continue;
      if (sz !== null && sz !== undefined && !validSize(sz)) continue; // NaN, ∞ o ≤ 0 enverinarien els offsets
      if (sz === null || sz === undefined) { if (this._user.delete(i) && (this._uniform !== null || !this._base.has(i))) keysChanged = true; }
      else {
        if (!this._user.has(i) && (this._uniform !== null || !this._base.has(i))) keysChanged = true;
        this._user.set(i, sz);
      }
    }
    this._dirty = true;
    if (keysChanged) this._keysDirty = true;
  };
  Axis.prototype.reset = function () { this._user.clear(); this._uniform = null; this._rebuild(); };
  Axis.prototype.customCount = function () { if (this._dirty) this._build(); return this._keys.length; };
  Axis.prototype.userSizes = function () {
    var out = [];
    this._user.forEach(function (sz, i) { out.push([i, sz]); });
    return out.sort(function (a, b) { return a[0] - b[0]; });
  };
  Axis.prototype.setUserSizes = function (list) { this._user.clear(); this._rebuild(); this.setMany(list || []); };
  Axis.prototype.getState = function () { return { uniform: this._uniform, sizes: this.userSizes() }; };
  Axis.prototype.setState = function (st) {
    this._uniform = st && validSize(st.uniform) ? st.uniform : null;
    this.setUserSizes(st && st.sizes);
  };
  // Desfer/refer per diferències: snapshot() -> {u, m: Map còpia}; Axis.delta(a, b) ->
  // {before: {uniform, sizes: [[i, mida|null]]}, after: {...}} amb només les claus que canvien
  // (null = sense mida d'usuari), o null si no canvia res. applyDelta(costat) aplica un costat.
  Axis.prototype.snapshot = function () { return { u: this._uniform, m: new Map(this._user) }; };
  Axis.prototype.applyDelta = function (st) {
    if (!st) return;
    var u = validSize(st.uniform) ? st.uniform : null;
    if (u !== this._uniform) { this._uniform = u; this._rebuild(); }
    this.setMany(st.sizes || []);
  };
  Axis.delta = function (a, b) {
    var keys = [];
    a.m.forEach(function (v, i) { if (b.m.get(i) !== v) keys.push(i); });
    b.m.forEach(function (v, i) { if (!a.m.has(i)) keys.push(i); });
    if (!keys.length && a.u === b.u) return null;
    keys.sort(function (x, y) { return x - y; });
    var bs = [], as = [];
    for (var k = 0; k < keys.length; k++) {
      var i = keys[k], va = a.m.get(i), vb = b.m.get(i);
      bs.push([i, va === undefined ? null : va]);
      as.push([i, vb === undefined ? null : vb]);
    }
    return { before: { uniform: a.u, sizes: bs }, after: { uniform: b.u, sizes: as } };
  };

  // Eix de columnes a partir d'unes sumes prefix (compatibilitat amb colX).
  function axisFromPrefix(colX) {
    var n = colX.length - 1, sizes = new Float64Array(Math.max(0, n));
    for (var c = 0; c < n; c++) sizes[c] = colX[c + 1] - colX[c];
    return new Axis(n, COL_W, sizes);
  }
  function asColAxis(cols) { return cols instanceof Axis ? cols : axisFromPrefix(cols); }
  function asRowAxis(rows) { return rows instanceof Axis ? rows : new Axis(rows || 0, ROW_H); }

  // Interval de files i columnes que intersequen tot el viewport [0,vw]x[0,vh]
  // (també les que queden sota les flotants, perquè s'hi dibuixen).
  //   cols: GCSV.Axis o sumes prefix colX (length colCount+1)
  //   rows: GCSV.Axis o rowCount (files d'alçada ROW_H)
  // Taula buida: {r0:0, r1:-1, c0:0, c1:-1}.
  function visibleRange(v, cols, rows, sz, vw, vh) {
    var ca = asColAxis(cols), ra = asRowAxis(rows);
    var rowCount = ra.n, colCount = ca.n;
    var xmin = contentX(v, 0, sz, rowCount), xmax = contentX(v, vw, sz, rowCount);
    var ymin = contentY(v, 0, sz), ymax = contentY(v, vh, sz);
    var r0 = 0, r1 = -1, c0 = 0, c1 = -1;
    if (rowCount > 0) {
      r0 = ra.indexAt(ymin);
      r1 = ra.indexAt(ymax);
    }
    if (colCount > 0) {
      c0 = ca.indexAt(xmin);
      c1 = ca.indexAt(xmax);
    }
    return { r0: r0, r1: r1, c0: c0, c1: c1 };
  }

  GCSV.ROW_H = ROW_H; GCSV.COL_W = COL_W; GCSV.HEADER_H = HEADER_H;
  GCSV.MIN_COL_W = MIN_COL_W; GCSV.MIN_ROW_H = MIN_ROW_H; GCSV.MAX_COL_W = MAX_COL_W; GCSV.MAX_ROW_H = MAX_ROW_H;
  GCSV.COL_STEP = COL_STEP;
  GCSV.ZOOM_MIN = ZOOM_MIN; GCSV.ZOOM_MAX = ZOOM_MAX; GCSV.LOD_TEXT = LOD_TEXT;
  GCSV.safeZone = safeZone; GCSV.zoomAt = zoomAt; GCSV.clampView = clampView;
  GCSV.visibleRange = visibleRange; GCSV.rowHeaderWidth = rowHeaderWidth; GCSV.lod = lod;
  GCSV.Axis = Axis; GCSV.axisFromPrefix = axisFromPrefix;
  GCSV.contentX = contentX; GCSV.contentY = contentY;
  GCSV.screenX = screenX; GCSV.screenY = screenY;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
