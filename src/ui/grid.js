var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Graella canvas: estat de la vista, memòria cau de cel·les, selecció, teclat i editor.
  //
  //   const grid = new GCSV.Grid(canvas, client, getChrome)
  //     client: WorkerClient (call('window'|'density', ...)); getChrome() -> {top,right,bottom,margin}
  //   grid.setTable({rowCount, colCount, columns: [{name: string|null, width: chars}]})
  //   grid.invalidate(cells?: [{r,c}])   sense arguments buida tota la memòria cau
  //   grid.setZoom(z, cursor?: {x,y})    cursor en píxels de pantalla (per defecte, centre de la zona segura)
  //   grid.view / grid.active {r,c} / grid.selection {r0,r1,c0,c1} (part actual, extrems inclosos)
  //   grid.getSelection() -> selecció completa normalitzada (vegeu GCSV.Selection.get): parts
  //     disjuntes (Ctrl+clic a cel·les i capçaleres), rectangles disjunts, files/columnes tocades i
  //     senceres, cellCount, all, single. És la interfície per al panell i les operacions en bloc.
  //   grid.onActiveChange(cell), grid.onSelectionChange(sel) (sel = grid.selection; la completa amb
  //     getSelection()), grid.onEdit(r, c, value) -> Promise
  //   grid.rows / grid.cols: GCSV.Axis d'alçades / amplades a zoom 1 (memòria només per a les mides
  //     personalitzades). Després de canviar-les, grid.sizesChanged() torna a limitar la vista i redibuixa.
  //   Redimensionar (0.3.0): arrossegar la vora d'una capçalera (cursor col-resize / row-resize);
  //     si la fila/columna és sencera dins la selecció, totes les senceres seleccionades prenen la
  //     mateixa mida (un setMany per fotograma); amb tot seleccionat, mida uniforme per a totes.
  //     Doble clic a la vora: ajust al contingut (mesura al worker, amb pressupost). Mínims
  //     GCSV.MIN_COL_W / MIN_ROW_H. Mides només de sessió.
  //   grid.resizeSelection('cols'|'rows', +1|-1) / grid.autofitSelection(eix) -> Promise /
  //     grid.resetSizes(): accions de menú sobre la selecció.
  //   grid.onSizesCommit(view): un cop per canvi complet (no per moviment), view = {rows?, cols?:
  //     {before, after}} (GCSV.Axis.delta); grid.resizing (arrossegada en curs); grid.applySizes(view, 'before'|'after') per desfer/refer.
  //     Els canvis s'anuncien a la regió aria-live.
  //   Ratolí: clic, arrossegar, Maj+clic (amplia), Ctrl/Cmd+clic (afegeix o treu una part); clic i
  //     arrossegar a les capçaleres de fila/columna (també amb Maj i Ctrl); cantonada = tot.
  //   Teclat: fletxes, Maj+fletxes, Ctrl+Espai (columnes), Maj+Espai (files), Ctrl+Maj+Espai (tot),
  //     Esc (torna a la cel·la activa).
  //   grid.draw()          dibuix síncron amb la memòria cau actual (i demana els blocs que hi falten)
  //   grid.getContext()    retorna el context 2D; els tests el substitueixen per un de simulat
  //   grid.refreshTheme()  torna a llegir les variables CSS del tema (també automàtic en canviar data-theme)
  //   grid.onViewChange(view)  es crida a cada dibuix (l'app hi actualitza el control de zoom)
  //   grid.selectAll() / grid.editActive() / grid.goTo(r, c) / grid.editing   (menús de l'app)
  //   grid.commitEdit() -> Promise   confirma l'editor obert (dreceres de l'app dins l'editor)
  //   0.3.0 T4: grid.onDelete() (Supr; Retrocés amb més d'una cel·la), grid.visibleCells() -> {r0,r1,c0,c1}
  //     (cel·les que es veuen almenys en part), grid.revealCell(r, c) (sense tocar la selecció),
  //     grid.invalidate([{r, c, r1, c1}]) també amb rectangles.
  //   El contorn de la selecció i de l'editor fa servir --sel-line (o --accent-line, o --accent).
  //   0.4.0: cada bloc de text porta també inv (cel·les invàlides per tipus, del worker); grid.isInvalid(r, c);
  //     grid.typesChanged(cols) torna a demanar els blocs d'aquelles columnes (el tipus és a info.columns[c].type);
  //     grid.onTypeLabel(c): clic a l'etiqueta de tipus de la capçalera (GCSV.typeLabelBox), sense tocar la
  //     selecció; grid.selectRects(rects) selecciona parts disjuntes (Dades › Selecciona les cel·les invàlides).
  //
  // Memòria cau: blocs de 64 files × 32 columnes. Un bloc en vol no es torna a demanar; una
  // resposta d'un bloc que ja no cal (invalidat, desallotjat, fora de la vista o d'una taula
  // anterior) es descarta. Fins a CACHE_MAX blocs (LRU).

  var BR = 64, BC = 32, CACHE_MAX = 400, EDITOR_MAX_LINES = 8;

  var HIT = 3, FIT_COL_MAX = 600, FIT_MAX_LINES = 10, FIT_BUDGET = 4000000;

  function clampSize(axis, v) {
    return axis === 'cols' ? Math.min(GCSV.MAX_COL_W, Math.max(GCSV.MIN_COL_W, v)) : Math.min(GCSV.MAX_ROW_H, Math.max(GCSV.MIN_ROW_H, v));
  }
  function range(a, b) { var out = []; for (var i = a; i <= b; i++) out.push(i); return out; }
  function expand(iv) { var out = []; for (var k = 0; k < iv.length; k++) for (var i = iv[k][0]; i <= iv[k][1]; i++) out.push(i); return out; }
  // Llista ordenada d'índexs -> intervals [[a, b], ...].
  function intervals(list) {
    var s = list.slice().sort(function (a, b) { return a - b; }), out = [];
    for (var k = 0; k < s.length; k++) {
      var p = out[out.length - 1];
      if (p && s[k] <= p[1] + 1) p[1] = Math.max(p[1], s[k]); else out.push([s[k], s[k]]);
    }
    return out;
  }

  // Amplada inicial d'una columna (px a zoom 1) a partir de l'amplada en caràcters del worker. 0.4.0: inclou
  // l'espai de l'etiqueta de tipus de la capçalera (TYPE_ROOM), perquè el nom i l'etiqueta hi càpiguen.
  var TYPE_ROOM = 36;
  function colWidthPx(width) {
    if (typeof width !== 'number' || !(width > 0)) return GCSV.COL_W;
    return Math.min(360 + TYPE_ROOM, Math.max(48 + TYPE_ROOM, width * 7.5 + 16 + TYPE_ROOM));
  }

  function Grid(canvas, client, getChrome) {
    this.canvas = canvas;
    this.client = client;
    this.getChrome = getChrome;
    this.doc = canvas.ownerDocument;
    this.win = this.doc.defaultView;
    this.onActiveChange = null;
    this.onSelectionChange = null;
    this.onEdit = null;
    this.onDelete = null; // 0.3.0: Supr (i Retrocés amb més d'una cel·la) sobre la selecció
    this.onViewChange = null;
    this.onMove = null;     // 0.5.0: (axis, intervals, destí) — moure files o columnes
    this._mv = null;
    this.filteredCols = new Set(); // 0.5.1: columnes amb filtre (marca a la capçalera)
    this._view = { zoom: 1, sx: 0, sy: 0 };
    this._s = new GCSV.Selection(0, 0);
    this._cache = new Map();
    this._optimistic = new Map(); // edicions enviades al worker i encara sense resposta: 'r,c' -> {r, c, v}
    this._needed = new Set();
    this._gen = 0;
    this._raf = 0;
    this._editor = null;
    this._drag = false;
    this._theme = null;
    this.invisibles = false;
    this.setTable({ rowCount: 0, colCount: 0, columns: [] });

    canvas.tabIndex = 0;
    canvas.setAttribute('role', 'grid');
    var live = this.doc.createElement('div');
    live.setAttribute('aria-live', 'polite');
    live.setAttribute('role', 'status');
    live.style.cssText = 'position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0';
    if (canvas.parentNode) canvas.parentNode.insertBefore(live, canvas.nextSibling);
    this._live = live;

    var self = this;
    canvas.addEventListener('wheel', function (e) { self._onWheel(e); }, { passive: false });
    canvas.addEventListener('mousedown', function (e) { self._onMouseDown(e); });
    canvas.addEventListener('mousemove', function (e) { self._onMouseMove(e); });
    canvas.addEventListener('dblclick', function (e) {
      e.preventDefault();
      var bh = self._hitBorder(self._point(e));
      if (bh) { self._autofit(bh.axis, self._targets(bh.axis, bh.i)); return; } // doble clic a una vora: ajusta
      self._openEditor(null);
    });
    canvas.addEventListener('keydown', function (e) { self._onKey(e); });
    this.win.addEventListener('mouseup', function () { self._drag = false; self._endResize(); self._endMove(); });
    this.win.addEventListener('resize', function () { self._view = self._clamp(self._view); self._reposEditor(); self._schedule(); });
    if (this.win.MutationObserver) {
      new this.win.MutationObserver(function () { self.refreshTheme(); })
        .observe(this.doc.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }
  }

  Object.defineProperty(Grid.prototype, 'view', { get: function () { return Object.assign({}, this._view); } });
  Object.defineProperty(Grid.prototype, 'active', { get: function () { return { r: this._active.r, c: this._active.c }; } });
  Object.defineProperty(Grid.prototype, 'selection', { get: function () { return this._s.last(); } });
  // Accessos interns: la cel·la activa i el focus (extrem mòbil) són els del model de selecció.
  Object.defineProperty(Grid.prototype, '_active', { get: function () { return this._s._a; } });
  Object.defineProperty(Grid.prototype, '_focus', { get: function () { return this._s._f; } });
  function visibleRuns(ax, iv) {
    var out = [];
    for (var k = 0; k < iv.length; k++) {
      for (var r = ax.next(iv[k][0]); r <= iv[k][1]; r = ax.next(r + 1)) {
        var p = out[out.length - 1];
        if (p && p[1] === r - 1) p[1] = r; else out.push([r, r]);
      }
    }
    return out;
  }
  // Parteix els rectangles en trams de files visibles.
  Grid.prototype.visibleRects = function (rects) {
    var ax = this.rows;
    if (!ax.hiddenCount()) return rects;
    var out = [];
    rects.forEach(function (q) {
      visibleRuns(ax, [[q.r0, q.r1]]).forEach(function (p) { out.push({ r0: p[0], r1: p[1], c0: q.c0, c1: q.c1 }); });
    });
    return out;
  };
  // 0.5.1: amb files filtrades, la selecció que veuen les operacions només té les visibles.
  Grid.prototype.getSelection = function () {
    var g = this._s.get();
    if (!this.rows || !this.rows.hiddenCount()) return g;
    var ax = this.rows;
    function runs(iv) { return visibleRuns(ax, iv); }
    var rects = this.visibleRects(g.rects), cells = 0;
    rects.forEach(function (q) { cells += (q.r1 - q.r0 + 1) * (q.c1 - q.c0 + 1); });
    return Object.assign({}, g, { rects: rects, cellCount: cells, rows: runs(g.rows), fullRows: runs(g.fullRows), all: false, single: cells === 1 });
  };
  // Files ocultes pel filtre (llista) o cap; porta la cel·la activa a una fila visible.
  Grid.prototype.setHiddenRows = function (list) {
    this.rows.setHidden(list);
    this._cache.clear(); // els blocs demanats depenen de les files visibles
    this._gen++;
    this._needed = new Set();
    this.sizesChanged();
    var a = this._active;
    if (this.info.rowCount && this.rows.isHidden(a.r)) this._setActive(this.rows.nearestVisible(a.r, 1), a.c, false);
  };
  // colX: sumes prefix de les amplades. NOMÉS PER ALS TESTS: crea un array O(colCount) a cada accés;
  // el codi de l'aplicació ha de fer servir this.cols (offset/size).
  Object.defineProperty(Grid.prototype, 'colX', { get: function () {
    var n = this.cols.n, x = new Float64Array(n + 1);
    for (var c = 0; c < n; c++) x[c + 1] = x[c] + this.cols.size(c);
    return x;
  } });

  Grid.prototype.getContext = function () { return this.canvas.getContext('2d'); };

  Grid.prototype.setTable = function (info) {
    var cols = info.columns || [];
    this.info = { rowCount: info.rowCount | 0, colCount: info.colCount | 0, columns: cols };
    var n = this.info.colCount, widths = new Float64Array(n);
    for (var c = 0; c < n; c++) widths[c] = colWidthPx(cols[c] && cols[c].width);
    this.cols = new GCSV.Axis(n, GCSV.COL_W, widths);
    this.rows = new GCSV.Axis(this.info.rowCount, GCSV.ROW_H);
    this._gen++;
    this._cache.clear();
    if (this._optimistic) this._optimistic.clear();
    this._needed = new Set();
    this._closeEditor(false);
    this._pendingEdit = null;
    this._pendingAnnounce = false;
    this._rz = null;
    this._mv = null;
    this._view = { zoom: this._view.zoom, sx: 0, sy: 0 };
    this._s.reset(this.info.rowCount, this.info.colCount);
    if (this._selAnn) this.win.clearTimeout(this._selAnn);
    this._schedule();
  };

  // Les mides de grid.rows / grid.cols han canviat: torna a limitar la vista i redibuixa.
  Grid.prototype.sizesChanged = function () {
    this._view = this._clamp(this._view);
    this._reposEditor();
    this._schedule();
  };

  // Les entrades afectades es marquen obsoletes: es continuen mostrant fins que arriba el
  // valor nou (sense parpelleig) i la resposta d'una petició anterior es descarta.
  Grid.prototype.invalidate = function (cells) {
    var self = this;
    if (!cells) {
      this._cache.forEach(function (e, k) { if (self._needed.has(k)) e.stale = true; else self._cache.delete(k); });
      this._schedule();
      return;
    }
    for (var i = 0; i < cells.length; i++) {
      // una cel·la {r, c} o un rectangle {r, c, r1, c1} (operacions en bloc, inclusiu)
      var r = cells[i].r, c = cells[i].c, r1 = cells[i].r1 === undefined ? r : cells[i].r1, c1 = cells[i].c1 === undefined ? c : cells[i].c1;
      this._cache.forEach(function (e) {
        if (r1 >= e.r0 && r < e.r1 && c1 >= e.c0 && c < e.c1) e.stale = true;
      });
    }
    this._schedule();
  };

  // --- geometria (tot passa per aquí per donar sempre rowCount) ---
  Grid.prototype._size = function () {
    var w = this.canvas.clientWidth || this.win.innerWidth || 0;
    var h = this.canvas.clientHeight || this.win.innerHeight || 0;
    return { w: w, h: h };
  };
  Grid.prototype._geo = function () {
    var s = this._size();
    return { vw: s.w, vh: s.h, sz: GCSV.safeZone(s.w, s.h, this.getChrome()), rc: this.info.rowCount };
  };
  Grid.prototype._content = function () {
    return { w: this.cols.total(), h: this.rows.total() };
  };
  Grid.prototype._clamp = function (v) {
    var g = this._geo();
    return GCSV.clampView(v, this._content(), g.sz, g.rc);
  };
  Grid.prototype._lod = function () { return GCSV.lod(Math.round(this._view.zoom * 1e4) / 1e4); };
  Grid.prototype._origin = function (g, z) {
    return { x: g.sz.left + GCSV.rowHeaderWidth(g.rc, z), y: g.sz.top + GCSV.HEADER_H * z };
  };

  Grid.prototype.setZoom = function (z, cursor) {
    var g = this._geo();
    if (!cursor) {
      var o = this._origin(g, this._view.zoom);
      cursor = { x: (o.x + g.sz.right) / 2, y: (o.y + g.sz.bottom) / 2 };
    }
    var v = GCSV.zoomAt(this._view, z, cursor, g.sz, g.rc);
    v.zoom = Math.round(v.zoom * 1e4) / 1e4;
    this._view = GCSV.clampView(v, this._content(), g.sz, g.rc);
    this._reposEditor();
    this._schedule();
  };

  // --- tema ---
  Grid.prototype.refreshTheme = function () { this._theme = null; this._schedule(); };
  Grid.prototype._readTheme = function () {
    if (this._theme) return this._theme;
    var cs = this.win.getComputedStyle(this.doc.documentElement);
    function v(n) { return cs.getPropertyValue(n).trim(); }
    this._theme = { bg: v('--bg'), panel: v('--panel'), surface: v('--surface'), text: v('--text'),
      muted: v('--text-muted'), line: v('--line'), accent: v('--accent'), inv: v('--inv'), invAlert: v('--inv-alert'),
      search: v('--search'), dup: v('--dup'), invalid: v('--invalid'), invalidText: v('--invalid-text') || v('--error-text') }; // 0.4.0: AA sobre el fons vermellós de la cel·la
    this._theme.selLine = v('--sel-line') || v('--accent-line') || this._theme.accent;
    return this._theme;
  };

  // --- memòria cau ---
  // Retorna l'entrada vigent (i la passa al final de l'LRU); undefined si falta o és obsoleta.
  Grid.prototype._touch = function (k) {
    var e = this._cache.get(k);
    if (e) { this._cache.delete(k); this._cache.set(k, e); }
    return e && !e.stale ? e : undefined;
  };
  Grid.prototype._evict = function () {
    if (this._cache.size <= CACHE_MAX) return;
    var self = this;
    for (var k of this._cache.keys()) {
      if (this._cache.size <= CACHE_MAX) break;
      if (!self._needed.has(k)) this._cache.delete(k);
    }
  };
  Grid.prototype._request = function (k, kind, r0, r1, c0, c1, step) {
    var self = this, gen = this._gen;
    var prev = this._cache.get(k);
    var entry = { kind: kind, r0: r0, r1: r1, c0: c0, c1: c1, step: step, data: prev ? prev.data : null, stale: false };
    this._cache.set(k, entry);
    var p = kind === 't'
      ? this.client.call('window', { r0: r0, r1: r1, c0: c0, c1: c1 })
      : this.client.call('density', { r0: r0, r1: r1, c0: c0, c1: c1, step: step });
    p.then(function (res) {
      if (gen !== self._gen || self._cache.get(k) !== entry) return; // obsolet
      var a = self._active;
      var hasActive = kind === 't' && a.r >= r0 && a.r < r1 && a.c >= c0 && a.c < c1;
      if (!self._needed.has(k) && !hasActive) { self._cache.delete(k); return; } // ja no cal
      entry.data = kind === 't' ? res.cells : res.states;
      if (kind === 't') {
        entry.inv = res.inv || null;
        entry.marks = res.marks || null; // 0.6.0: cerca i duplicades
        // un bloc demanat abans d'una edició encara no confirmada pel worker no l'esborra de la vista (0.4.0:
        // les invalidacions per tipus fan més probable que una resposta així arribi just després d'editar)
        self._optimistic.forEach(function (o) {
          if (o.r >= r0 && o.r < r1 && o.c >= c0 && o.c < c1 && entry.data[o.r - r0]) entry.data[o.r - r0][o.c - c0] = o.v;
        });
      }
      self._schedule();
      if (hasActive && self._pendingAnnounce) self._announce();
      var pe = self._pendingEdit;
      if (hasActive && pe && pe.r === a.r && pe.c === a.c) { self._pendingEdit = null; self._openEditor(null); }
    }, function () {
      if (self._cache.get(k) === entry) self._cache.delete(k);
    });
    this._evict();
  };

  Grid.prototype._cell = function (r, c) {
    var e = this._cache.get('t:' + Math.floor(r / BR) + ':' + Math.floor(c / BC));
    if (!e || !e.data) return undefined;
    var row = e.data[r - e.r0];
    return row ? row[c - e.c0] : undefined;
  };

  // 0.4.0: cel·la invàlida per al tipus de la columna, segons el bloc a la memòria cau (false si no hi és).
  Grid.prototype.isInvalid = function (r, c) {
    var e = this._cache.get('t:' + Math.floor(r / BR) + ':' + Math.floor(c / BC));
    if (!e || !e.inv) return false;
    return e.inv[(r - e.r0) * (e.c1 - e.c0) + (c - e.c0)] === 1;
  };
  // 0.6.0: 3 coincidència de cerca, 4 duplicada, 0 cap (segons el bloc a la memòria cau).
  Grid.prototype.markAt = function (r, c) {
    var e = this._cache.get('t:' + Math.floor(r / BR) + ':' + Math.floor(c / BC));
    return e && e.marks ? e.marks[(r - e.r0) * (e.c1 - e.c0) + (c - e.c0)] : 0;
  };
  // 0.4.0: el tipus d'aquestes columnes (info.columns[c].type / fmt) ha canviat: es tornen a demanar els seus blocs.
  Grid.prototype.typesChanged = function (cols) {
    var rc = this.info.rowCount;
    if (!rc || !cols || !cols.length) { this._schedule(); return; }
    this.invalidate(cols.map(function (c) { return { r: 0, c: c, r1: rc - 1, c1: c }; }));
  };
  // 0.4.0: selecciona aquests rectangles disjunts (la cel·la activa, la primera) i la porta a la vista.
  Grid.prototype.selectRects = function (rects) {
    if (!rects || !rects.length) return;
    this._change(function (sel) { sel.setRects(rects); }, true);
  };

  // Demana els blocs que falten per a l'interval visible; retorna l'accessor de densitat si cal.
  Grid.prototype._ensure = function (rg, mode) {
    var needed = new Set(), self = this;
    var rc = this.info.rowCount, cc = this.info.colCount;
    this._needed = needed; // abans de demanar res, perquè _evict no tregui blocs d'aquesta vista
    if (rg.r1 < rg.r0 || rg.c1 < rg.c0 || rc === 0 || cc === 0) return null;
    if (mode === 'text') {
      // només els blocs amb alguna fila visible (amb filtre, l'interval pot ser molt llarg)
      for (var rv = this.rows.next(rg.r0); rv <= rg.r1; rv = this.rows.next((Math.floor(rv / BR) + 1) * BR)) {
        var br = Math.floor(rv / BR);
        for (var bc = Math.floor(rg.c0 / BC); bc <= Math.floor(rg.c1 / BC); bc++) {
          var k = 't:' + br + ':' + bc;
          needed.add(k);
          if (!this._touch(k)) this._request(k, 't', br * BR, Math.min(rc, (br + 1) * BR), bc * BC, Math.min(cc, (bc + 1) * BC), 1);
        }
      }
      return null;
    }
    var step = Math.max(1, Math.floor(1 / (GCSV.ROW_H * this._view.zoom)));
    var bh = BR * step, bw = BC * step;
    for (var dbr = Math.floor(rg.r0 / bh); dbr <= Math.floor(rg.r1 / bh); dbr++) {
      for (var dbc = Math.floor(rg.c0 / bw); dbc <= Math.floor(rg.c1 / bw); dbc++) {
        var dk = 'd:' + step + ':' + dbr + ':' + dbc;
        needed.add(dk);
        if (!this._touch(dk)) this._request(dk, 'd', dbr * bh, Math.min(rc, (dbr + 1) * bh), dbc * bw, Math.min(cc, (dbc + 1) * bw), step);
      }
    }
    return {
      step: step,
      get: function (r, c) {
        var e = self._cache.get('d:' + step + ':' + Math.floor(r / bh) + ':' + Math.floor(c / bw));
        if (!e || !e.data) return undefined;
        var w = Math.ceil((e.c1 - e.c0) / step);
        return e.data[Math.floor((r - e.r0) / step) * w + Math.floor((c - e.c0) / step)];
      },
    };
  };

  // 0.3.0: marques dels caràcters invisibles (només dibuix; res per cel·la)
  Grid.prototype.setInvisibles = function (on) { this.invisibles = !!on; this._schedule(); };

  // --- dibuix ---
  Grid.prototype._schedule = function () {
    if (this._raf) return;
    var self = this, raf = this.win.requestAnimationFrame || function (f) { return setTimeout(f, 16); };
    this._raf = raf.call(this.win, function () { self._raf = 0; self.draw(); });
  };

  Grid.prototype.draw = function () {
    if (this._rz) this._applyResize(); // un sol setMany per pas d'arrossegada (per fotograma)
    var g = this._geo(), v = this._view, mode = this._lod();
    var rg = GCSV.visibleRange(v, this.cols, this.rows, g.sz, g.vw, g.vh);
    var density = this._ensure(rg, mode);
    if (this.onViewChange) this.onViewChange(this.view);
    var ctx = this.getContext();
    if (!ctx) return;
    var dpr = this.win.devicePixelRatio || 1;
    var pw = Math.round(g.vw * dpr), ph = Math.round(g.vh * dpr);
    if (this.canvas.width !== pw) this.canvas.width = pw;
    if (this.canvas.height !== ph) this.canvas.height = ph;
    var self = this;
    GCSV.drawGrid(ctx, {
      view: v, sz: g.sz, range: rg, rowCount: g.rc, vw: g.vw, vh: g.vh, dpr: dpr,
      cells: function (r, c) { return self._cell(r, c); }, density: density,
      invalid: function (r, c) { return self.isInvalid(r, c); }, mark: function (r, c) { return self.markAt(r, c); },
      columns: this.info.columns, cols: this.cols, rows: this.rows,
      filtered: this.filteredCols, active: this._active, selection: this._s, theme: this._readTheme(), invisibles: this.invisibles,
    });
    this._drawDrop(ctx, g, dpr);
  };

  // --- selecció i navegació ---
  // Aplica un canvi al model de selecció i avisa (cel·la activa, selecció) si cal.
  // scroll: porta el focus (extrem mòbil) a la vista.
  Grid.prototype._change = function (fn, scroll) {
    if (this.info.rowCount === 0 || this.info.colCount === 0) return;
    var sel = this._s, pa = sel.active, pk = sel.key();
    fn(sel);
    if (scroll) { var f = sel._f; this._scrollIntoView(f.r, f.c); }
    var a = sel._a;
    var moved = pa.r !== a.r || pa.c !== a.c, changed = pk !== sel.key();
    if (moved) {
      this._pendingEdit = null;
      this.win.clearTimeout(this._selAnn);
      this._announce();
      if (this.onActiveChange) this.onActiveChange(this.active);
    } else if (changed) {
      this._announceSelection();
    }
    if (changed && this.onSelectionChange) this.onSelectionChange(this.selection);
    this._schedule();
  };

  // Mou la cel·la activa (extend = false) o estén la part actual des de l'àncora fins a (r, c)
  // (extend = true: la cel·la activa es queda a l'àncora i (r, c) és l'extrem mòbil).
  Grid.prototype._setActive = function (r, c, extend) {
    var cc = this.info.colCount;
    var rc = this.info.rowCount;
    if (rc) {
      r = Math.max(0, Math.min(rc - 1, r));
      if (this.rows.isHidden(r)) r = this.rows.nearestVisible(r, r >= (extend ? this._focus : this._active).r ? 1 : -1);
    }
    if (cc) {
      c = Math.max(0, Math.min(cc - 1, c));
      if (this.cols.isHidden(c)) c = this.cols.nearestVisible(c, c >= (extend ? this._focus : this._active).c ? 1 : -1);
    }
    this._change(function (sel) { if (extend) sel.extend(r, c); else sel.select(r, c); }, true);
  };

  Grid.prototype._scrollIntoView = function (r, c) {
    var g = this._geo(), v = this._view, z = v.zoom, o = this._origin(g, z);
    var visW = Math.max(0, (g.sz.right - o.x) / z), visH = Math.max(0, (g.sz.bottom - o.y) / z);
    var x0 = this.cols.offset(c), x1 = this.cols.offset(c + 1), y0 = this.rows.offset(r), y1 = this.rows.offset(r + 1);
    var sx = v.sx, sy = v.sy;
    if (x0 < sx) sx = x0; else if (x1 > sx + visW) sx = Math.min(x0, x1 - visW);
    if (y0 < sy) sy = y0; else if (y1 > sy + visH) sy = Math.min(y0, y1 - visH);
    if (sx !== v.sx || sy !== v.sy) {
      this._view = GCSV.clampView({ zoom: z, sx: sx, sy: sy }, this._content(), g.sz, g.rc);
      this._reposEditor();
    }
  };

  // Files que caben en una pàgina a partir de la fila r, cap avall (up = false) o cap amunt
  // (up = true), amb alçades variables.
  Grid.prototype._pageRows = function (r, up) {
    var g = this._geo(), z = this._view.zoom, o = this._origin(g, z);
    var visH = Math.max(0, (g.sz.bottom - o.y) / z);
    r = r || 0;
    if (up) return Math.max(1, r - this.rows.indexAt(Math.max(0, this.rows.offset(r + 1) - visH)) - 1);
    return Math.max(1, this.rows.indexAt(this.rows.offset(r) + visH) - r - 1);
  };

  // Canvis només de selecció (Maj+fletxa, Ctrl+Espai, capçaleres...): anunci diferit del recompte.
  Grid.prototype._announceSelection = function () {
    var self = this;
    this.win.clearTimeout(this._selAnn);
    this._selAnn = this.win.setTimeout(function () {
      var g = self._s.get(), fmt = GCSV.formatInt || String;
      if (!g.cellCount) return;
      self._live.textContent = g.rects.length > 1
        ? GCSV.t('grid.selCountMulti', { n: fmt(g.cellCount), k: fmt(g.rects.length) })
        : g.cellCount === 1 ? GCSV.t('grid.selCount1') : GCSV.t('grid.selCount', { n: fmt(g.cellCount) });
    }, 250);
  };

  Grid.prototype._announce = function () {
    var a = this._active, val = this._cell(a.r, a.c);
    if (val === undefined) {
      this._pendingAnnounce = true;
      this._ensureCell(a.r, a.c);
      return;
    }
    this._pendingAnnounce = false;
    var col = this.info.columns[a.c] || {};
    var name = col.name != null ? String(col.name) : GCSV.t('col.default', { n: a.c + 1 });
    var shown = val === '' ? GCSV.t('grid.emptyCell') : (val.length > 200 ? val.slice(0, 200) + '…' : val);
    var bad = col.type && col.type !== 'text' && this.isInvalid(a.r, a.c);
    this._live.textContent = GCSV.t(bad ? 'grid.announceInvalid' : 'grid.announce', { col: name, row: a.r + 1, value: shown, type: bad ? GCSV.t('type.' + col.type) : '' });
  };

  // Assegura que el bloc de text d'una cel·la és a la memòria cau (o en vol).
  Grid.prototype._ensureCell = function (r, c) {
    var br = Math.floor(r / BR), bc = Math.floor(c / BC), k = 't:' + br + ':' + bc;
    this._needed.add(k);
    if (!this._touch(k)) this._request(k, 't', br * BR, Math.min(this.info.rowCount, (br + 1) * BR), bc * BC, Math.min(this.info.colCount, (bc + 1) * BC), 1);
    return this._cache.get(k);
  };

  // --- ratolí ---
  Grid.prototype._point = function (e) {
    var rect = this.canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  Grid.prototype._hit = function (p) {
    var g = this._geo(), v = this._view;
    var cx = GCSV.contentX(v, p.x, g.sz, g.rc), cy = GCSV.contentY(v, p.y, g.sz);
    var rc = this.info.rowCount, cc = this.info.colCount;
    if (rc === 0 || cc === 0) return null;
    var o = this._origin(g, v.zoom);
    if (p.x < o.x || p.y < o.y) return null; // capçaleres
    var content = this._content();
    if (cx < 0 || cy < 0 || cx >= content.w || cy >= content.h) return null;
    return { r: this.rows.indexAt(cy), c: this.cols.indexAt(cx), cx: cx, cy: cy };
  };

  // Capçaleres: {kind: 'row', r} | {kind: 'col', c} | {kind: 'corner'} | null.
  Grid.prototype._hitHeader = function (p) {
    var g = this._geo(), v = this._view, o = this._origin(g, v.zoom);
    if (this.info.rowCount === 0 || this.info.colCount === 0) return null;
    if (p.x < g.sz.left || p.y < g.sz.top) return null;
    var inColBand = p.y < o.y, inRowBand = p.x < o.x;
    if (inColBand && inRowBand) return { kind: 'corner' };
    var content = this._content();
    if (inColBand) {
      var cx = GCSV.contentX(v, p.x, g.sz, g.rc);
      return cx >= 0 && cx < content.w ? { kind: 'col', c: this.cols.indexAt(cx) } : null;
    }
    if (inRowBand) {
      var cy = GCSV.contentY(v, p.y, g.sz);
      return cy >= 0 && cy < content.h ? { kind: 'row', r: this.rows.indexAt(cy) } : null;
    }
    return null;
  };

  // 0.4.0: columna de l'etiqueta de tipus sota el punt (capçalera de columnes, text visible), o -1.
  Grid.prototype._hitTypeLabel = function (p) {
    var hh = this._hitHeader(p);
    if (!hh || hh.kind !== 'col' || this._lod() !== 'text') return -1;
    var col = this.info.columns[hh.c] || {}, tl = col.type && GCSV.TYPE_LABEL ? GCSV.TYPE_LABEL[col.type] : null;
    if (!tl) return -1;
    var g = this._geo(), v = this._view, z = v.zoom, o = this._origin(g, z);
    var x = GCSV.screenX(v, this.cols.offset(hh.c), g.sz, g.rc), box = GCSV.typeLabelBox(x, this.cols.size(hh.c) * z, z, tl);
    return box && box.x0 >= o.x && p.x >= box.x0 && p.x <= box.x1 ? hh.c : -1;
  };

  // Primera fila / columna sencera a la vista (per a la cel·la activa en clicar una capçalera).
  Grid.prototype._firstVisible = function () {
    var v = this._view, r = this.rows.indexAt(v.sy), c = this.cols.indexAt(v.sx);
    if (this.rows.offset(r) < v.sy - 1e-9 && r < this.info.rowCount - 1) r++;
    if (this.cols.offset(c) < v.sx - 1e-9 && c < this.info.colCount - 1) c++;
    return { r: r, c: c };
  };
  // Columna activa si és a la vista; si no, la primera visible (ídem files).
  Grid.prototype._hintCol = function () {
    var g = this._geo(), v = this._view, o = this._origin(g, v.zoom), a = this._active;
    var x0 = GCSV.screenX(v, this.cols.offset(a.c), g.sz, g.rc), x1 = GCSV.screenX(v, this.cols.offset(a.c + 1), g.sz, g.rc);
    return x0 >= o.x - 1e-6 && x1 <= g.sz.right + 1e-6 ? a.c : this._firstVisible().c;
  };
  Grid.prototype._hintRow = function () {
    var g = this._geo(), v = this._view, o = this._origin(g, v.zoom), a = this._active;
    var y0 = GCSV.screenY(v, this.rows.offset(a.r), g.sz), y1 = GCSV.screenY(v, this.rows.offset(a.r + 1), g.sz);
    return y0 >= o.y - 1e-6 && y1 <= g.sz.bottom + 1e-6 ? a.r : this._firstVisible().r;
  };

  // Clic a una capçalera (també el clic sense moviment a la zona d'una vora, en deixar anar).
  Grid.prototype._headerDown = function (hh, shift, add, drag) {
    if (hh.kind === 'corner') { this.selectAll(); return; }
    var res;
    if (hh.kind === 'row') {
      var hc = this._hintCol();
      this._change(function (sel) {
        if (shift) sel.extendRows(hh.r);
        else if (add) res = sel.toggleRows(hh.r, hc);
        else sel.selectRows(hh.r, hc);
      }, false);
    } else {
      var hr = this._hintRow();
      this._change(function (sel) {
        if (shift) sel.extendCols(hh.c);
        else if (add) res = sel.toggleCols(hh.c, hr);
        else sel.selectCols(hh.c, hr);
      }, false);
    }
    // després de treure una fila/columna amb Ctrl+clic no s'arrossega (no hi ha cap part per ampliar)
    this._drag = drag && res !== 'removed' ? (hh.kind === 'row' ? 'rows' : 'cols') : false;
  };

  Grid.prototype._onMouseDown = function (e) {
    if (e.button !== undefined && e.button !== 0) return;
    if (this._editor) this._commitEditor(null);
    try { this.canvas.focus({ preventScroll: true }); } catch (err) { this.canvas.focus(); }
    var p = this._point(e), add = e.ctrlKey || e.metaKey;
    var bh = this._hitBorder(p);
    if (bh) { e.preventDefault(); this._startResize(bh, p, { shift: e.shiftKey, add: add }); return; }
    var tc = this.onTypeLabel ? this._hitTypeLabel(p) : -1;
    if (tc >= 0) { e.preventDefault(); this.onTypeLabel(tc); return; } // etiqueta de tipus: tipus i format
    var hh = this._hitHeader(p);
    if (hh) {
      e.preventDefault();
      if (this.onMove && !e.shiftKey && !add && this._startMove(hh, p)) return; // capçalera ja sencera: es pot arrossegar
      this._headerDown(hh, e.shiftKey, add, true);
      return;
    }
    var h = this._hit(p);
    if (!h) return;
    if (this._lod() === 'density') {
      // minimapa: zoom al 100% centrat en aquell punt
      var g = this._geo(), o = this._origin(g, 1);
      var mx = (o.x + g.sz.right) / 2, my = (o.y + g.sz.bottom) / 2;
      this._view = GCSV.clampView({ zoom: 1, sx: h.cx - (mx - o.x), sy: h.cy - (my - o.y) }, this._content(), g.sz, g.rc);
      this._setActive(h.r, h.c, false);
      this._schedule();
      return;
    }
    if (e.shiftKey) { this._setActive(h.r, h.c, true); return; }
    if (add) {
      var res;
      this._change(function (sel) { res = sel.toggle(h.r, h.c); }, true);
      this._drag = res === 'added' ? 'cells' : false;
      return;
    }
    this._setActive(h.r, h.c, false);
    this._drag = 'cells';
  };

  Grid.prototype._onMouseMove = function (e) {
    if (this._rz) {
      if (e.buttons === 0) { this._endResize(); return; }
      this._moveResize(this._point(e));
      return;
    }
    if (this._mv) {
      if (e.buttons === 0) { this._endMove(); return; }
      this._moveDrag(this._point(e));
      return;
    }
    if (!this._drag) {
      // cursor de redimensionar sobre les vores de les capçaleres
      var pt = this._point(e), bh = this._hitBorder(pt), cur = bh ? (bh.axis === 'cols' ? 'col-resize' : 'row-resize') : '';
      if (!cur && this.onTypeLabel && this._hitTypeLabel(pt) >= 0) cur = 'pointer';
      if (this.canvas.style.cursor !== cur) this.canvas.style.cursor = cur;
      return;
    }
    if (e.buttons === 0) { this._drag = false; return; }
    var p = this._point(e), g, v;
    if (this._drag === 'rows' || this._drag === 'cols') {
      g = this._geo(); v = this._view;
      var r = this.rows.indexAt(GCSV.contentY(v, p.y, g.sz)), c = this.cols.indexAt(GCSV.contentX(v, p.x, g.sz, g.rc));
      var rowsMode = this._drag === 'rows';
      this._change(function (sel) {
        if (rowsMode) sel.extend(r, sel._f.c); else sel.extend(sel._f.r, c);
      }, false);
      return;
    }
    var h = this._hit(p);
    if (h) this._setActive(h.r, h.c, true);
  };

  Grid.prototype._onWheel = function (e) {
    e.preventDefault();
    var unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this._size().h : 1;
    var dx = e.deltaX * unit, dy = e.deltaY * unit;
    if (e.ctrlKey) { // Ctrl+roda i pessic del trackpad
      this.setZoom(this._view.zoom * Math.exp(-dy * 0.002), this._point(e));
      return;
    }
    if (e.shiftKey && !dx) { dx = dy; dy = 0; }
    var v = this._view;
    this._view = this._clamp({ zoom: v.zoom, sx: v.sx + dx / v.zoom, sy: v.sy + dy / v.zoom });
    this._reposEditor();
    this._schedule();
  };

  // --- redimensionar files i columnes (0.3.0) ---
  // Mides només de sessió (mai al CSV). Cada canvi complet (una arrossegada, un ajust, una acció de
  // menú) avisa onSizesCommit(view) una sola vegada, amb view = {rows?: {before, after}, cols?: {...}}
  // (diferències de GCSV.Axis.delta: només les mides que canvien) per a la pila de desfer;
  // applySizes(view, 'before'|'after') l'aplica.

  // Vora d'una capçalera sota el punter: {axis: 'cols', i} (vora dreta de la columna i) o
  // {axis: 'rows', i} (vora inferior de la fila i). La zona fa menys de 3 px a cada costat, però mai
  // més d'un terç de l'element a la pantalla (a zoom molt baix les files no es poden agafar; les
  // columnes sí).
  Grid.prototype._hitBorder = function (p) {
    var g = this._geo(), v = this._view, z = v.zoom, o = this._origin(g, z);
    if (this.info.rowCount === 0 || this.info.colCount === 0) return null;
    if (p.x < g.sz.left || p.y < g.sz.top || p.x > g.sz.right || p.y > g.sz.bottom) return null;
    var ax, pos, at, edge, axis;
    if (p.y < o.y && p.x >= o.x) { axis = 'cols'; ax = this.cols; pos = p.x; at = GCSV.contentX(v, p.x, g.sz, g.rc); edge = o.x; }
    else if (p.x < o.x && p.y >= o.y) { axis = 'rows'; ax = this.rows; pos = p.y; at = GCSV.contentY(v, p.y, g.sz); edge = o.y; }
    else return null;
    var i = ax.indexAt(at), sv = axis === 'cols' ? v.sx : v.sy;
    for (var k = i; k >= 0; k--) {
      if (ax.size(k) === 0) continue; // ocult: la vora és la de l'anterior visible
      if (k < i - 1 && edge + (ax.offset(k + 1) - sv) * z < pos - HIT) break;
      var b = edge + (ax.offset(k + 1) - sv) * z, tol = Math.min(HIT, ax.size(k) * z / 3);
      if (tol >= 1 && b >= edge && Math.abs(pos - b) < tol) return { axis: axis, i: k };
    }
    return null;
  };

  // Elements afectats pel redimensionament de l'element i: tot (mida uniforme) amb tota la taula
  // seleccionada; les files/columnes senceres seleccionades si i n'és una; si no, només i.
  Grid.prototype._targets = function (axis, i) {
    var g = this._s.get();
    if (g.all) return { all: true };
    var iv = axis === 'cols' ? g.fullCols : g.fullRows;
    for (var k = 0; k < iv.length; k++) if (i >= iv[k][0] && i <= iv[k][1]) return { list: expand(iv) };
    return { list: [i] };
  };
  // Elements de la selecció per a les accions de menú (totes les files/columnes tocades).
  Grid.prototype._selTargets = function (axis) {
    var g = this._s.get();
    if (g.all) return { all: true };
    return { list: expand(axis === 'cols' ? g.cols : g.rows) };
  };

  Grid.prototype._axis = function (axis) { return axis === 'cols' ? this.cols : this.rows; };

  // Posició del punter en coordenades de contingut de l'eix (independent del zoom: si el zoom canvia
  // durant l'arrossegada, la mida no salta).
  Grid.prototype._contentPos = function (axis, p) {
    var g = this._geo();
    return axis === 'cols' ? GCSV.contentX(this._view, p.x, g.sz, g.rc) : GCSV.contentY(this._view, p.y, g.sz);
  };
  Grid.prototype._startResize = function (bh, p, mods) {
    var ax = this._axis(bh.axis);
    this._drag = false;
    this._rz = { axis: bh.axis, i: bh.i, start: this._contentPos(bh.axis, p), size0: ax.size(bh.i), before: ax.snapshot(),
      tg: this._targets(bh.axis, bh.i), pending: null, applied: ax.size(bh.i), pairs: null, any: false,
      p: p, mods: mods || { shift: false, add: false }, hh: this._hitHeader(p) };
  };
  Grid.prototype._moveResize = function (p) {
    var rz = this._rz;
    rz.pending = clampSize(rz.axis, Math.round(rz.size0 + this._contentPos(rz.axis, p) - rz.start));
    this._schedule();
  };
  Object.defineProperty(Grid.prototype, 'resizing', { get: function () { return !!this._rz; } });
  Grid.prototype._applyResize = function () {
    var rz = this._rz;
    if (!rz || rz.pending === null) return;
    var size = rz.pending, ax = this._axis(rz.axis);
    rz.pending = null;
    if (size === rz.applied && rz.any) return;
    if (rz.tg.all) ax.setState({ uniform: size, sizes: [] });
    else {
      if (!rz.pairs) rz.pairs = rz.tg.list.map(function (i) { return [i, size]; });
      for (var k = 0; k < rz.pairs.length; k++) rz.pairs[k][1] = size;
      ax.setMany(rz.pairs);
    }
    rz.applied = size; rz.any = true;
    this._view = this._clamp(this._view);
    this._reposEditor();
  };
  Grid.prototype._endResize = function () {
    var rz = this._rz;
    if (!rz) return;
    this._applyResize();
    this._rz = null;
    if (!rz.any) {
      // clic sense moviment a la zona d'una vora: és un clic a la capçalera (selecció). Sense
      // modificadors, sobre una fila/columna ja sencera dins la selecció no es toca (doble clic de grup).
      var hh = rz.hh;
      if (hh && hh.kind !== 'corner') {
        var st = hh.kind === 'row' ? this._s.rowState(hh.r) : this._s.colState(hh.c);
        if (rz.mods.shift || rz.mods.add || st !== 2) this._headerDown(hh, rz.mods.shift, rz.mods.add, false);
      }
      this._schedule();
      return;
    }
    var view = {}, d = GCSV.Axis.delta(rz.before, this._axis(rz.axis).snapshot());
    if (d) view[rz.axis] = d;
    this._commitSizes(view, this._sizeMsg(rz.axis, rz.tg, rz.applied, rz.i));
  };

  // view: només les diferències (GCSV.Axis.delta); sense cap diferència no hi ha pas de desfer.
  Grid.prototype._commitSizes = function (view, msg) {
    this.sizesChanged();
    if (msg) { this.win.clearTimeout(this._selAnn); this._live.textContent = msg; }
    if ((view.rows || view.cols) && this.onSizesCommit) this.onSizesCommit(view);
  };

  // Text per a la regió aria-live. size === null: mides diferents.
  Grid.prototype._sizeMsg = function (axis, tg, size, i) {
    var t = GCSV.t, fmt = GCSV.formatInt || String, cols = axis === 'cols';
    var n = tg.all ? (cols ? this.info.colCount : this.info.rowCount) : tg.list.length;
    var px = size === null ? null : fmt(Math.round(size));
    if (tg.all && px !== null) return t(cols ? 'size.colAll' : 'size.rowAll', { px: px });
    if (n === 1 && px !== null) {
      var idx = tg.list ? tg.list[0] : i;
      return cols ? t('size.col1', { name: this._colName(idx), px: px }) : t('size.row1', { r: fmt(idx + 1), px: px });
    }
    if (px === null) return t(cols ? 'size.colVar' : 'size.rowVar', { n: fmt(n) });
    return t(cols ? 'size.colN' : 'size.rowN', { n: fmt(n), px: px });
  };
  Grid.prototype._colName = function (c) {
    var col = this.info.columns[c] || {};
    return col.name != null ? String(col.name) : GCSV.t('col.default', { n: c + 1 });
  };

  // Mètriques de text a zoom 1: amplada d'un caràcter de les cel·les i del nom de capçalera.
  Grid.prototype._metrics = function () {
    var ctx = this.getContext(), ch = 13 * 0.6, hdr = function (s) { return s.length * 12 * 0.6; };
    if (ctx && typeof ctx.measureText === 'function') {
      ctx.font = '13px ' + GCSV.FONT_MONO;
      ch = ctx.measureText('0').width || ch;
      hdr = function (s) { ctx.font = '500 12px ' + GCSV.FONT_SANS; return ctx.measureText(s).width; };
    }
    return { ch: ch, hdr: hdr };
  };

  // Ajust automàtic al contingut (doble clic a una vora o menú). Columnes: línia més llarga (mostra
  // de files limitada al worker) i nom de la capçalera, fins a FIT_COL_MAX. Files: línies que ocupa
  // la cel·la més llarga amb l'amplada actual de cada columna, fins a FIT_MAX_LINES; les d'una sola
  // línia tornen a l'alçada per defecte. Retorna una promesa.
  Grid.prototype._autofit = function (axis, tg) {
    var self = this, gen = this._gen, rc = this.info.rowCount, cc = this.info.colCount;
    if (!rc || !cc || !this.client) return Promise.resolve();
    var m = this._metrics(), PAD = GCSV.CELL_PAD, ax = this._axis(axis), t = GCSV.t, fmt = GCSV.formatInt || String;
    function fail() { /* sense taula: no canvia res */ }
    if (axis === 'cols') {
      var list = tg.all ? range(0, cc - 1) : tg.list;
      return this.client.call('measure', { cols: list }).then(function (res) {
        if (gen !== self._gen) return;
        var before = ax.snapshot(); // ara, no abans de la mesura: un canvi fet mentrestant es conserva al desfer
        var pairs = list.map(function (c, k) {
          var col = self.info.columns[c] || {}, room = col.type ? TYPE_ROOM : 0; // l'etiqueta de tipus comparteix la capçalera amb el nom
          var w = Math.max(res.widths[k] * m.ch, m.hdr(self._colName(c)) + room) + 2 * PAD + 2;
          return [c, Math.min(FIT_COL_MAX, Math.max(GCSV.MIN_COL_W, Math.ceil(w - 1e-6)))];
        });
        if (tg.all) ax.setState({ uniform: null, sizes: pairs }); else ax.setMany(pairs);
        self._commitSizes({ cols: GCSV.Axis.delta(before, ax.snapshot()) }, t('size.fitCols', { n: fmt(list.length) }));
      }, fail);
    }
    var iv = tg.all ? [[0, rc - 1]] : intervals(tg.list), nRows = 0, k;
    for (k = 0; k < iv.length; k++) nRows += iv[k][1] - iv[k][0] + 1;
    var c0 = 0, c1 = cc - 1;
    if (nRows * cc > FIT_BUDGET) { // massa cel·les: només les columnes visibles
      var g = this._geo(), vr = GCSV.visibleRange(this._view, this.cols, this.rows, g.sz, g.vw, g.vh);
      c0 = Math.max(0, vr.c0); c1 = Math.max(c0, Math.min(cc - 1, vr.c1));
    }
    var wrap = [];
    for (var c = c0; c <= c1; c++) wrap.push([c, Math.max(1, Math.floor((this.cols.size(c) - 2 * PAD) / m.ch))]);
    return this.client.call('measure', { rows: iv, wrap: wrap, maxLines: FIT_MAX_LINES }).then(function (res) {
      if (gen !== self._gen) return;
      var before = ax.snapshot();
      var R = GCSV.ROW_H, fitted = res.lines.map(function (p) { return [p[0], p[1] * R]; });
      if (tg.all) ax.setState({ uniform: null, sizes: fitted });
      else {
        var pairs = [], left = res.done;
        for (var j = 0; j < iv.length && left > 0; j++) {
          for (var r = iv[j][0]; r <= iv[j][1] && left > 0; r++, left--) pairs.push([r, null]);
        }
        ax.setMany(pairs.concat(fitted));
      }
      var msg = res.done < nRows ? t('size.fitRowsCut', { n: fmt(res.done) }) : t('size.fitRows', { n: fmt(nRows) });
      self._commitSizes({ rows: GCSV.Axis.delta(before, ax.snapshot()) }, msg);
    }, fail);
  };

  // --- accions públiques (menús i teclat) ---
  // dir = +1 / -1. Columnes: ±COL_STEP px. Files: a la línia sencera següent / anterior (per sota
  // d'una línia, a la meitat). Amb tota la taula seleccionada, les files fan servir la mida uniforme.
  Grid.prototype.resizeSelection = function (axis, dir) {
    if (!this.info.rowCount || !this.info.colCount) return;
    var tg = this._selTargets(axis), ax = this._axis(axis), snap = ax.snapshot(), before = ax.getState(), last = null, same = true;
    function step(sz) {
      var R = GCSV.ROW_H, nv;
      if (axis === 'cols') nv = sz + dir * GCSV.COL_STEP;
      else if (dir > 0) nv = (Math.floor(sz / R + 1e-9) + 1) * R;
      else nv = sz > R ? (Math.ceil(sz / R - 1e-9) - 1) * R : sz / 2;
      nv = clampSize(axis, nv);
      if (last !== null && nv !== last) same = false;
      last = nv;
      return nv;
    }
    if (tg.all && axis === 'rows') {
      ax.setState({ uniform: step(before.uniform !== null ? before.uniform : ax.def),
        sizes: before.sizes.map(function (p) { return [p[0], step(p[1])]; }) });
      if (before.sizes.length) same = false;
    } else {
      var list = tg.all ? range(0, this.info.colCount - 1) : tg.list;
      ax.setMany(list.map(function (i) { return [i, step(ax.size(i))]; }));
    }
    var view = {};
    view[axis] = GCSV.Axis.delta(snap, ax.snapshot());
    this._commitSizes(view, this._sizeMsg(axis, tg, same ? last : null, this._active[axis === 'cols' ? 'c' : 'r']));
  };
  Grid.prototype.autofitSelection = function (axis) { return this._autofit(axis, this._selTargets(axis)); };
  Grid.prototype.resetSizes = function () {
    var view = {}, any = false, self = this;
    ['rows', 'cols'].forEach(function (k) {
      var ax = self._axis(k), snap = ax.snapshot();
      if (snap.u === null && !snap.m.size) return;
      ax.reset();
      view[k] = GCSV.Axis.delta(snap, ax.snapshot());
      any = true;
    });
    if (any) this._commitSizes(view, GCSV.t('size.reset'));
  };
  // Desfer/refer: aplica l'estat 'before' o 'after' d'un view (sense tornar a avisar onSizesCommit).
  Grid.prototype.applySizes = function (view, which) {
    if (!view) return;
    if (view.rows) this.rows.applyDelta(view.rows[which]);
    if (view.cols) this.cols.applyDelta(view.cols[which]);
    this.sizesChanged();
    this.win.clearTimeout(this._selAnn);
    this._live.textContent = GCSV.t(which === 'before' ? 'size.undone' : 'size.redone');
  };

  // --- 0.5.0: moure files i columnes arrossegant una capçalera ja seleccionada sencera ---
  Grid.prototype._startMove = function (hh, p) {
    if (hh.kind === 'corner') return false;
    var g = this._s.get(), axis = hh.kind === 'row' ? 'rows' : 'cols', iv = axis === 'rows' ? g.fullRows : g.fullCols;
    var i = axis === 'rows' ? hh.r : hh.c;
    if (g.all || !GCSV.inIntervals(iv, i) || (axis === 'rows' && this.rows.hiddenCount())) return false;
    this._mv = { axis: axis, iv: iv.map(function (x) { return x.slice(); }), hh: hh, from: p, to: null, moved: false };
    return true;
  };
  Grid.prototype._moveDrag = function (p) {
    var m = this._mv, rows = m.axis === 'rows';
    if (!m.moved && Math.abs(rows ? p.y - m.from.y : p.x - m.from.x) < 5) return;
    m.moved = true;
    var g = this._geo(), v = this._view, ax = rows ? this.rows : this.cols;
    var at = rows ? GCSV.contentY(v, p.y, g.sz) : GCSV.contentX(v, p.x, g.sz, g.rc);
    var i = ax.indexAt(at);
    m.to = at > ax.offset(i) + ax.size(i) / 2 ? i + 1 : i;
    this.canvas.style.cursor = 'grabbing';
    this._schedule();
  };
  Grid.prototype._endMove = function () {
    var m = this._mv;
    if (!m) return;
    this._mv = null;
    this.canvas.style.cursor = '';
    if (!m.moved) this._headerDown(m.hh, false, false, false);
    else if (m.to !== null && this.onMove) this.onMove(m.axis, m.iv, m.to);
    this._schedule();
  };
  // Línia que indica on anirà allò que s'arrossega.
  Grid.prototype._drawDrop = function (ctx, g, dpr) {
    var m = this._mv;
    if (!m || m.to === null) return;
    var v = this._view, th = this._readTheme();
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = th.selLine || th.accent;
    if (m.axis === 'rows') ctx.fillRect(g.sz.left, GCSV.screenY(v, this.rows.offset(m.to), g.sz) - 1.5, g.vw, 3);
    else ctx.fillRect(GCSV.screenX(v, this.cols.offset(m.to), g.sz, g.rc) - 1.5, g.sz.top, 3, g.vh);
    ctx.restore();
  };

  // --- 0.5.0: disposició (mides de l'usuari i columnes ocultes) ---
  Grid.prototype.getLayout = function () {
    return { rows: this.rows.getState(), cols: this.cols.getState(), hidden: this.cols.hidden(), hiddenRows: this.rows.hidden() };
  };
  Grid.prototype.setLayout = function (lay) {
    this.rows.setState(lay.rows);
    this.cols.setState(lay.cols);
    this.cols.setHidden(lay.hidden);
    this.sizesChanged();
  };
  Grid.prototype.hiddenCols = function () { return this.cols.hidden(); };
  // Oculta les columnes (en queda sempre almenys una de visible) o, amb null, les mostra totes.
  Grid.prototype.setHiddenCols = function (list) {
    if (list && list.length >= this.info.colCount) return false;
    this.cols.setHidden(list || []);
    this.sizesChanged();
    var a = this._active;
    if (this.info.rowCount && this.cols.isHidden(a.c)) this._setActive(a.r, this.cols.nearestVisible(a.c, 1), false);
    return true;
  };

  // --- teclat ---
  Grid.prototype._onKey = function (e) {
    if (e.target !== this.canvas) return;
    var rc = this.info.rowCount, cc = this.info.colCount;
    var ctrl = e.ctrlKey || e.metaKey, sh = e.shiftKey, k = e.key;
    var a = sh ? this._focus : this._active, mv = null;
    var ARROWS = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' };
    if (k === 'Enter' && ctrl && sh && !e.altKey) return; // visor de fila: el gestiona l'app
    if (ctrl && !e.altKey && ARROWS[k]) {
      // vora de dades (semàntica de full de càlcul), calculada al worker
      e.preventDefault();
      if (rc > 0 && cc > 0) this._jumpEdge(a.r, a.c, ARROWS[k], sh);
      return;
    }
    if (k === ' ' && !e.altKey && (ctrl || sh)) {
      // Ctrl+Espai: columnes; Maj+Espai: files; Ctrl+Maj+Espai: tot
      e.preventDefault();
      this._change(function (sel) {
        if (ctrl && sh) sel.selectAll(); else if (ctrl) sel.wholeCols(); else sel.wholeRows();
      }, false);
      return;
    }
    if (e.altKey && !ctrl && !sh && ARROWS[k] && this.onMove) {
      // Alt+fletxa: mou les files o columnes seleccionades una posició
      e.preventDefault();
      this.moveSelection(k === 'ArrowUp' || k === 'ArrowDown' ? 'rows' : 'cols', k === 'ArrowUp' || k === 'ArrowLeft' ? -1 : 1);
      return;
    }
    switch (k) {
      case 'ArrowUp': mv = [a.r - 1, a.c]; break;
      case 'ArrowDown': mv = [a.r + 1, a.c]; break;
      case 'ArrowLeft': mv = [a.r, a.c - 1]; break;
      case 'ArrowRight': mv = [a.r, a.c + 1]; break;
      case 'PageUp': mv = [a.r - this._pageRows(a.r, true), a.c]; break;
      case 'PageDown': mv = [a.r + this._pageRows(a.r), a.c]; break;
      case 'Home': mv = ctrl ? [0, 0] : [a.r, 0]; break;
      case 'End': mv = ctrl ? [rc - 1, cc - 1] : [a.r, cc - 1]; break;
      case 'Enter': a = this._active; mv = [a.r + (sh ? -1 : 1), a.c]; sh = false; break;
      case 'Tab': a = this._active; mv = [a.r, a.c + (sh ? -1 : 1)]; sh = false; break;
    }
    if (mv) { e.preventDefault(); this._setActive(mv[0], mv[1], sh); return; }
    if (ctrl && !e.altKey && (k === '+' || k === '=' || k === '-' || k === '0')) {
      e.preventDefault();
      this.setZoom(k === '0' ? 1 : this._view.zoom * (k === '-' ? 1 / 1.25 : 1.25));
      return;
    }
    a = this._active;
    if (k === 'F2' && !sh) { e.preventDefault(); this._openEditor(null); return; }
    if (k === 'Escape') {
      e.preventDefault(); this._setActive(a.r, a.c, false); return;
    }
    // Supr buida la selecció sencera (l'app la fa al worker com una sola operació, amb l'avís de cel·les
    // fora de la pantalla); Retrocés fa el mateix si hi ha més d'una cel·la, i amb una sola obre l'editor buit.
    if (k === 'Delete' && !e.altKey && !ctrl) {
      e.preventDefault();
      if (this.onDelete) this.onDelete(); else this._commitValue(a.r, a.c, '', this._cell(a.r, a.c));
      return;
    }
    if (k === 'Backspace' && !e.altKey && !ctrl) {
      e.preventDefault();
      if (this.onDelete && !this._s.get().single) this.onDelete(); else this._openEditor('');
      return;
    }
    // AltGr arriba com a Ctrl+Alt a Windows (@ # € [ ] { } \\ | als teclats catalans i espanyols)
    var altGr = (e.ctrlKey && e.altKey && !e.metaKey) || (e.getModifierState && e.getModifierState('AltGraph'));
    if (k.length === 1 && (altGr || (!ctrl && !e.altKey))) { e.preventDefault(); this._openEditor(k); }
  };

  Grid.prototype._jumpEdge = function (r, c, dir, extend) {
    var self = this, gen = this._gen, from = { r: this._active.r, c: this._active.c };
    this.client.call('edge', { r: r, c: c, dir: dir }).then(function (res) {
      // descarta si la taula ha canviat o l'usuari ja s'ha mogut
      if (gen !== self._gen || self._active.r !== from.r || self._active.c !== from.c) return;
      self._setActive(res.r, res.c, extend);
    }, function () { /* sense taula o error: no es mou */ });
  };

  // --- editor ---
  // initial: null = valor actual de la cel·la; string = substitueix el valor (lletra escrita).
  Grid.prototype._openEditor = function (initial) {
    if (this._editor || this.info.rowCount === 0 || this.info.colCount === 0) return;
    if (this._lod() === 'density') return; // al minimapa no s'edita
    var self = this, a = this.active;
    this._scrollIntoView(a.r, a.c);
    this._schedule();
    var cur = this._cell(a.r, a.c);
    if (initial === null && cur === undefined) {
      // la cel·la encara no és a la memòria cau: s'obre quan arribi el bloc
      this._pendingEdit = { r: a.r, c: a.c };
      this._ensureCell(a.r, a.c);
      return;
    }
    this._pendingEdit = null;
    var ta = this.doc.createElement('textarea');
    ta.className = 'gcsv-cell-editor';
    ta.setAttribute('aria-label', GCSV.t('grid.editor'));
    ta.spellcheck = false;
    ta.rows = 1;
    ta.value = initial === null ? cur : initial;
    this._editor = { el: ta, r: a.r, c: a.c, orig: cur };
    var th = this._readTheme();
    ta.style.cssText = 'position:fixed;z-index:5;margin:0;resize:none;overflow-x:hidden;box-sizing:border-box;' +
      'border:0;box-shadow:0 0 0 2px ' + th.selLine + ';background:' + th.panel + ';color:' + th.text + ';' +
      "font-family:'IBM Plex Mono',ui-monospace,monospace;outline:none;";
    this._reposEditor();
    ta.addEventListener('keydown', function (ev) { self._onEditorKey(ev); });
    ta.addEventListener('input', function () { self._reposEditor(); });
    ta.addEventListener('blur', function () { if (self._editor && self._editor.el === ta) self._commitEditor(null); });
    (this.canvas.parentNode || this.doc.body).appendChild(ta);
    ta.focus();
    var n = ta.value.length;
    try { ta.setSelectionRange(n, n); } catch (err) { /* res */ }
  };

  Grid.prototype._reposEditor = function () {
    var ed = this._editor;
    if (!ed) return;
    var g = this._geo(), v = this._view, z = v.zoom;
    var rect = this.canvas.getBoundingClientRect();
    var x = GCSV.screenX(v, this.cols.offset(ed.c), g.sz, g.rc), y = GCSV.screenY(v, this.rows.offset(ed.r), g.sz);
    var s = ed.el.style;
    s.left = (rect.left + x) + 'px';
    s.top = (rect.top + y) + 'px';
    s.minWidth = (this.cols.size(ed.c) * z) + 'px';
    s.width = (this.cols.size(ed.c) * z) + 'px';
    // una fila d'alt; creix amb els salts de línia fins a EDITOR_MAX_LINES (després, desplaçament intern)
    var lineH = GCSV.ROW_H * z;
    var lines = Math.min(EDITOR_MAX_LINES, ed.el.value.split(/\r\n|\r|\n/).length);
    s.height = Math.max(lines * lineH, this.rows.size(ed.r) * z) + 'px';
    s.lineHeight = lineH + 'px';
    s.overflowY = lines >= EDITOR_MAX_LINES ? 'auto' : 'hidden';
    s.fontSize = (13 * z) + 'px';
    s.padding = '0 ' + (4 * z) + 'px';
  };

  Grid.prototype._onEditorKey = function (e) {
    e.stopPropagation();
    if (e.isComposing) return;
    var ta = e.target, k = e.key;
    if ((k === 'Enter' && e.altKey) || (k === 'F2' && e.shiftKey)) {
      e.preventDefault();
      var s = ta.selectionStart, en = ta.selectionEnd;
      ta.value = ta.value.slice(0, s) + '\n' + ta.value.slice(en);
      ta.selectionStart = ta.selectionEnd = s + 1;
      return;
    }
    if (k === 'Enter') { e.preventDefault(); this._commitEditor([e.shiftKey ? -1 : 1, 0]); return; }
    if (k === 'Tab') { e.preventDefault(); this._commitEditor([0, e.shiftKey ? -1 : 1]); return; }
    if (k === 'Escape') { e.preventDefault(); this._closeEditor(true); }
  };

  Grid.prototype._closeEditor = function (refocus) {
    var ed = this._editor;
    if (!ed) return null;
    this._editor = null;
    if (ed.el.parentNode) ed.el.parentNode.removeChild(ed.el);
    if (refocus) { try { this.canvas.focus({ preventScroll: true }); } catch (err) { this.canvas.focus(); } }
    return ed;
  };

  // move: [dr, dc] després de desar (Enter/Tab) o null (clic fora).
  Grid.prototype._commitEditor = function (move) {
    var ed = this._closeEditor(!!move);
    if (!ed) return undefined;
    var p = this._commitValue(ed.r, ed.c, ed.el.value, ed.orig);
    if (move) this._setActive(ed.r + move[0], ed.c + move[1], false);
    return p;
  };

  Grid.prototype._commitValue = function (r, c, value, orig) {
    if (value === orig || !this.onEdit) return undefined;
    // optimista: el valor nou es veu de seguida; després es torna a demanar al worker
    var e = this._cache.get('t:' + Math.floor(r / BR) + ':' + Math.floor(c / BC));
    if (e && e.data && e.data[r - e.r0]) e.data[r - e.r0][c - e.c0] = value;
    var key = r + ',' + c, opt = { r: r, c: c, v: value };
    this._optimistic.set(key, opt);
    var self = this, gen = this._gen, done = function () {
      if (gen !== self._gen) return;
      if (self._optimistic.get(key) === opt) self._optimistic.delete(key);
      self.invalidate([{ r: r, c: c }]);
    };
    var p;
    try { p = this.onEdit(r, c, value); } catch (err) { done(); return undefined; }
    var settled = Promise.resolve(p).then(done, done);
    if (r === this._active.r && c === this._active.c) this._announce();
    this._schedule();
    return settled;
  };

  // --- 0.3.0 T3: geometria i valors per a l'indicador flotant, la barra de contingut i el visor de fila ---
  // Zona de dades (sota la capçalera de columnes, a la dreta dels números de fila) en coordenades de client.
  Grid.prototype.dataRect = function () {
    var g = this._geo(), o = this._origin(g, this._view.zoom), rc = this.canvas.getBoundingClientRect();
    return { left: rc.left + o.x, top: rc.top + o.y, right: rc.left + g.sz.right, bottom: rc.top + g.sz.bottom };
  };
  // Rectangle d'una cel·la en coordenades de client; visible = es veu almenys en part dins la zona de dades.
  Grid.prototype.cellRect = function (r, c) {
    var g = this._geo(), v = this._view, z = v.zoom, rc = this.canvas.getBoundingClientRect();
    var x = GCSV.screenX(v, this.cols.offset(c), g.sz, g.rc), y = GCSV.screenY(v, this.rows.offset(r), g.sz);
    var q = { left: rc.left + x, top: rc.top + y, right: rc.left + x + this.cols.size(c) * z, bottom: rc.top + y + this.rows.size(r) * z };
    var d = this.dataRect();
    q.visible = q.right > d.left && q.left < d.right && q.bottom > d.top && q.top < d.bottom;
    return q;
  };
  // Cel·la sota un punt de client: {r, c, value (de la memòria cau o undefined), truncated} o null.
  // truncated: el dibuix no en mostra tot el text (retallat amb «…», salts de línia aplanats o fila massa baixa).
  Grid.prototype.cellInfoAt = function (clientX, clientY) {
    var rc = this.canvas.getBoundingClientRect(), p = { x: clientX - rc.left, y: clientY - rc.top };
    var g = this._geo();
    if (p.x > g.sz.right || p.y > g.sz.bottom || this._lod() !== 'text') return null;
    var h = this._hit(p);
    if (!h) return null;
    var val = this._cell(h.r, h.c);
    return { r: h.r, c: h.c, value: val, truncated: this._truncated(h.r, h.c, val) };
  };
  Grid.prototype._truncated = function (r, c, s) {
    if (s === undefined || s === '') return false;
    var z = this._view.zoom, R = GCSV.ROW_H, PAD = GCSV.CELL_PAD, ctx = this.getContext(), chW = 13 * z * 0.6;
    if (ctx && typeof ctx.measureText === 'function') { ctx.font = (13 * z) + 'px ' + GCSV.FONT_MONO; chW = ctx.measureText('0').width || chW; }
    var maxChars = Math.floor((this.cols.size(c) * z - 2 * PAD * z) / chW), rh = this.rows.size(r);
    if (rh < R || maxChars < 1) return true;
    var nLines = Math.floor(rh / R + 1e-9);
    if (nLines >= 2) return GCSV.wrapText(s, maxChars, nLines).more;
    return s.length > maxChars || s.indexOf('\n') >= 0 || s.indexOf('\r') >= 0;
  };
  // Edició des de fora de l'editor (visor de fila): mateix camí que l'editor (optimista, onEdit ->
  // setCell al worker, un pas de desfer). Sense canvi respecte d'orig, no fa res. -> Promise
  Grid.prototype.setValue = function (r, c, value, orig) {
    if (orig === undefined) orig = this._cell(r, c);
    return Promise.resolve(this._commitValue(r, c, value, orig));
  };

  // --- 0.3.0 T4: zona visible i operacions en bloc ---
  // Files i columnes que es veuen almenys en part dins la zona de dades (sota la capçalera de columnes, a
  // la dreta dels números de fila, dins la zona segura): {r0, r1, c0, c1} inclusius; r1 < r0 si no es veu cap
  // fila (ídem columnes). Al minimapa és el tros de taula que es veu com a densitat.
  Grid.prototype.visibleCells = function () {
    var g = this._geo(), v = this._view, z = v.zoom, o = this._origin(g, z), rc = this.info.rowCount, cc = this.info.colCount;
    var out = { r0: 0, r1: -1, c0: 0, c1: -1 };
    var w = (g.sz.right - o.x) / z, h = (g.sz.bottom - o.y) / z, content = this._content();
    if (rc > 0 && h > 0 && v.sy < content.h) {
      out.r0 = this.rows.indexAt(v.sy);
      out.r1 = Math.min(rc - 1, this.rows.indexAt(Math.min(content.h, v.sy + h) - 1e-6));
    }
    if (cc > 0 && w > 0 && v.sx < content.w) {
      out.c0 = this.cols.indexAt(v.sx);
      out.c1 = Math.min(cc - 1, this.cols.indexAt(Math.min(content.w, v.sx + w) - 1e-6));
    }
    return out;
  };
  // Desplaça la vista perquè la cel·la es vegi sencera (si hi cap), sense tocar la selecció.
  Grid.prototype.revealCell = function (r, c) {
    if (!this.info.rowCount || !this.info.colCount) return;
    this._scrollIntoView(Math.max(0, Math.min(this.info.rowCount - 1, r)), Math.max(0, Math.min(this.info.colCount - 1, c)));
    this._schedule();
  };
  Grid.prototype.colName = function (c) { return this._colName(c); };
  // Minimapa (zoom per sota del nivell de text): no es dibuixen valors i no s'edita.
  Grid.prototype.isMinimap = function () { return this._lod() === 'density'; };
  // Cel·les tapades per un element opac (rectangle de client {left, top, right, bottom}) dins de visibleCells():
  // files que queden tapades en TOTA la seva alçada, a les columnes que tenen el centre sota l'element.
  // -> {r0, r1, c0, c1} | null
  Grid.prototype.occludedCells = function (q) {
    var vis = this.visibleCells();
    if (!q || vis.r1 < vis.r0 || vis.c1 < vis.c0 || !(q.right > q.left) || !(q.bottom > q.top)) return null;
    var g = this._geo(), v = this._view, cr = this.canvas.getBoundingClientRect();
    var y0 = GCSV.contentY(v, q.top - cr.top, g.sz), y1 = GCSV.contentY(v, q.bottom - cr.top, g.sz);
    var x0 = GCSV.contentX(v, q.left - cr.left, g.sz, g.rc), x1 = GCSV.contentX(v, q.right - cr.left, g.sz, g.rc);
    var r0 = this.rows.indexAt(y0);
    if (this.rows.offset(r0) < y0 - 1e-6) r0++;
    var r1 = this.rows.indexAt(y1);
    if (this.rows.offset(r1 + 1) > y1 + 1e-6) r1--;
    var c0 = this.cols.indexAt(x0), c1 = this.cols.indexAt(x1), self = this;
    function center(c) { return self.cols.offset(c) + self.cols.size(c) / 2; }
    if (center(c0) < x0) c0++;
    if (center(c1) > x1) c1--;
    r0 = Math.max(r0, vis.r0); r1 = Math.min(r1, vis.r1); c0 = Math.max(c0, vis.c0); c1 = Math.min(c1, vis.c1);
    return r0 <= r1 && c0 <= c1 ? { r0: r0, r1: r1, c0: c0, c1: c1 } : null;
  };

  // --- accions públiques per als menús ---
  Object.defineProperty(Grid.prototype, 'editing', { get: function () { return !!this._editor; } });
  Grid.prototype.selectAll = function () {
    this._change(function (sel) { sel.selectAll(); }, false);
  };
  Grid.prototype.editActive = function () { this._openEditor(null); };
  // Confirma l'editor obert (si n'hi ha) sense moure's; la promesa es resol quan onEdit acaba.
  Grid.prototype.commitEdit = function () { return Promise.resolve(this._commitEditor([0, 0])); };
  Grid.prototype.goTo = function (r, c) { this._setActive(r, c, false); };
  // Mou el bloc de files o columnes tocades per la selecció una posició (dir -1 / 1); si són diversos
  // trossos, queden junts.
  Grid.prototype.moveSelection = function (axis, dir) {
    if (!this.info.rowCount || !this.onMove) return;
    if (axis === 'rows' && this.rows.hiddenCount()) return; // moure files no té sentit amb files amagades
    var g = this._s.get(), iv = axis === 'rows' ? g.rows : g.cols, n = axis === 'rows' ? this.info.rowCount : this.info.colCount;
    var to = dir < 0 ? iv[0][0] - 1 : iv[iv.length - 1][1] + 2;
    if (to < 0 || to > n) return;
    this.onMove(axis, iv.map(function (x) { return x.slice(); }), to);
  };

  GCSV.Grid = Grid;
  GCSV.colWidthPx = colWidthPx;
  GCSV.TYPE_ROOM = TYPE_ROOM;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
