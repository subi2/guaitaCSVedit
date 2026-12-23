var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Visor de fila (0.3.0): finestra flotant ancorada just sota la cel·la activa amb tots els camps
  // de la fila, un per línia (nom de la columna + valor editable).
  //
  //   const rv = new GCSV.RowViewer(doc, {
  //     fetch(r, cols) -> Promise<[[valor, longitud], ...]>   (worker rowValues)
  //     columns() -> [{name}], colCount() -> n,
  //     anchor() -> {cell: {left, top, right, bottom}, data: {left, top, right, bottom}}  (coords de client;
  //       data = zona de dades de la graella, dins la zona segura),
  //     onEdit(r, c, value, orig) -> Promise   (el mateix camí que l'editor de la graella: setCell, un pas de desfer),
  //     onClose(),  onSave(), onOpen()   (Ctrl+S / Ctrl+O dins el visor, després de confirmar el camp)
  //   })
  //   rv.el, rv.isOpen, rv.r, rv.open(r, focusCol), rv.close(), rv.setRow(r, focusCol), rv.place(),
  //   rv.refresh(cells), rv.commit() -> Promise, rv.renderTexts(), rv.setInvisibles(on)
  //   0.3.0: amb els caràcters invisibles visibles, sota cada camp que en té hi ha una línia de només lectura
  //   (aria-hidden) amb el valor marcat; la textarea continua amb el text real.
  //
  // Posició: amplada màxima de la zona de dades, sota la cel·la; si a sota no hi ha prou espai i a
  // sobre n'hi ha més, a sobre. Mai tapa la barra, el panell ni la franja inferior, i no tapa la fila.
  // Si la cel·la surt de la vista, es queda a la vora visible més propera (l'app crida place() a cada
  // dibuix de la graella i setRow() quan la cel·la activa canvia de fila).
  // Rendiment: es renderitzen com a molt MAX_RENDER camps (blocs de CHUNK demanats al worker), amb
  // càrrega en desplaçar-se i botons Anteriors/Següents; amb 2.000 columnes no hi ha 2.000 textareas.
  // Cerca de columnes per nom o número. Teclat: Intro confirma i passa al camp següent (Maj+Intro,
  // a l'anterior), Alt+Intro salt de línia, Esc desfà el camp modificat (si no, tanca), Tab queda dins.

  var CHUNK = 60, MAX_RENDER = 240, FIELD_MAX = 100000, MAX_LINES = 6, NEAR = 160, GAP = 4, MIN_H = 160, MAX_H = 520, MIN_FIT = 72;
  var uid = 0;
  var FOCUSABLE = 'button:not([disabled]),input:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

  function lineCount(s) { var n = 1; for (var i = 0; i < s.length && n < MAX_LINES; i++) if (s.charCodeAt(i) === 10) n++; return n; }

  function RowViewer(doc, opts) {
    var el = GCSV.el, self = this, id = 'gcsv-rv' + (++uid);
    this.doc = doc;
    this.win = doc.defaultView;
    this.opts = opts;
    this.isOpen = false;
    this.r = -1;
    this._gen = 0;
    this._fields = [];   // camps renderitzats, en ordre: {c, k (índex a matched), el, ta, orig, len}
    this._matched = [];
    this._lo = 0; this._hi = 0;
    this._loading = null;
    this._pending = [];
    this.title = el(doc, 'h2', { class: 'rv-title', id: id + '-t' });
    this.filter = el(doc, 'input', { type: 'search', class: 'rv-filter', 'data-role': 'rv-filter', autocomplete: 'off', spellcheck: 'false' });
    this.count = el(doc, 'span', { class: 'rv-count', 'data-role': 'rv-count', role: 'status', 'aria-live': 'polite' });
    this.closeBtn = el(doc, 'button', { type: 'button', class: 'rv-close', 'data-role': 'rv-close', text: '×' });
    this.prevBtn = el(doc, 'button', { type: 'button', class: 'rv-more', 'data-role': 'rv-prev', hidden: true });
    this.nextBtn = el(doc, 'button', { type: 'button', class: 'rv-more', 'data-role': 'rv-next', hidden: true });
    this.box = el(doc, 'div', { class: 'rv-fields', 'data-role': 'rv-fields' });
    this.list = el(doc, 'div', { class: 'rv-list', tabindex: '-1' }, [this.prevBtn, this.box, this.nextBtn]);
    this.el = el(doc, 'section', { class: 'gcsv-rowview', role: 'dialog', 'aria-labelledby': id + '-t', 'data-role': 'rowviewer', hidden: true }, [
      el(doc, 'div', { class: 'rv-head' }, [this.title, this.filter, this.count, this.closeBtn]), this.list]);
    this.closeBtn.addEventListener('click', function () { self.close(); });
    this.prevBtn.addEventListener('click', function () { self._load(-1); });
    this.nextBtn.addEventListener('click', function () { self._load(1); });
    this.list.addEventListener('scroll', function () { self._onScroll(); });
    this.filter.addEventListener('input', function () { self._applyFilter(null, true); });
    this.filter.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && self.filter.value) { e.preventDefault(); e.stopPropagation(); self.filter.value = ''; self._applyFilter(null, true); }
    });
    this.el.addEventListener('keydown', function (e) { self._onKey(e); });
    this.renderTexts();
  }

  RowViewer.CHUNK = CHUNK;
  RowViewer.MAX_RENDER = MAX_RENDER;
  RowViewer.FIELD_MAX = FIELD_MAX;

  RowViewer.prototype.renderTexts = function () {
    var t = GCSV.t, fmt = GCSV.formatInt || String;
    this.title.textContent = this.r >= 0 ? t('rv.title', { r: fmt(this.r + 1) }) : t('cmd.rowViewer');
    this.filter.setAttribute('aria-label', t('rv.filter'));
    this.filter.placeholder = t('rv.filter');
    this.closeBtn.setAttribute('aria-label', t('dlg.close'));
    this.closeBtn.title = t('dlg.close') + ' (Esc)';
    this._counts(false);
    var cols = this.opts.columns(), self = this;
    this._fields.forEach(function (f) { self._label(f, cols); });
  };

  RowViewer.prototype._colName = function (c, cols) {
    var col = cols[c] || {}, t = GCSV.t;
    return col.name === null || col.name === undefined ? t('col.default', { n: c + 1 }) : col.name === '' ? t('grid.emptyCell') : String(col.name);
  };

  RowViewer.prototype._counts = function (announce) {
    var t = GCSV.t, fmt = GCSV.formatInt || String, n = this._matched.length, total = this.opts.colCount();
    var txt = n === total ? t('rv.count', { n: fmt(total) }) : t('rv.countFiltered', { n: fmt(n), total: fmt(total) });
    if (announce || !this.count.textContent || this.count.getAttribute('data-n') !== String(n)) this.count.textContent = txt;
    this.count.setAttribute('data-n', String(n));
    this.prevBtn.hidden = this._lo <= 0;
    this.nextBtn.hidden = this._hi >= n;
    this.prevBtn.textContent = t('rv.prev', { n: fmt(this._lo) });
    this.nextBtn.textContent = t('rv.next', { n: fmt(n - this._hi) });
  };

  RowViewer.prototype.open = function (r, focusCol) {
    this.isOpen = true;
    this.el.hidden = false;
    this.filter.value = '';
    return this.setRow(r, focusCol, true);
  };

  // discard: no confirma els camps modificats (la taula ja canvia: l'app ja ha confirmat abans el que calia).
  RowViewer.prototype.close = function (discard) {
    if (!this.isOpen) return;
    var self = this;
    if (!discard) this.commit();
    this._placed = null;
    this.isOpen = false;
    this._gen++;
    this.el.hidden = true;
    this._clear();
    this.r = -1;
    if (this.opts.onClose) this.opts.onClose();
    void self;
  };

  // Fila nova (o la mateixa amb el filtre actual). Confirma abans el camp modificat.
  RowViewer.prototype.setRow = function (r, focusCol, focus) {
    if (!this.isOpen) return Promise.resolve();
    if (r === this.r && !focus) { this.place(); return Promise.resolve(); }
    this.commit();
    this.r = r;
    this._placed = null;
    this.renderTexts();
    return this._applyFilter(focusCol === undefined ? null : focusCol, !!focus);
  };

  RowViewer.prototype._clear = function () {
    this._fields = [];
    this.box.textContent = '';
    this._lo = this._hi = 0;
    this._loading = null;
  };

  // Recalcula les columnes que passen el filtre i torna a omplir la llista a partir de focusCol
  // (o del principi).
  RowViewer.prototype._applyFilter = function (focusCol, focus) {
    var q = this.filter.value.trim().toLowerCase(), cols = this.opts.columns(), n = this.opts.colCount(), m = [];
    for (var c = 0; c < n; c++) {
      if (!q || String(c + 1) === q || this._colName(c, cols).toLowerCase().indexOf(q) >= 0) m.push(c);
    }
    this._gen++;
    this._clear();
    this._matched = m;
    var k = 0;
    if (focusCol !== null && focusCol !== undefined) { k = m.indexOf(focusCol); if (k < 0) k = 0; }
    this._lo = this._hi = Math.max(0, Math.min(k - 4, m.length - CHUNK));
    this._counts(true);
    var self = this;
    return this._load(1).then(function () {
      self.place();
      if (!focus) return;
      var f = self._field(focusCol);
      if (f) { self._focus(f.ta); if (f.el.scrollIntoView) f.el.scrollIntoView({ block: 'nearest' }); }
      else self._focus(self.filter);
    });
  };

  RowViewer.prototype._focus = function (n) { try { n.focus({ preventScroll: true }); } catch (e) { n.focus(); } };

  RowViewer.prototype._field = function (c) {
    for (var i = 0; i < this._fields.length; i++) if (this._fields[i].c === c) return this._fields[i];
    return null;
  };

  // dir = 1: el bloc següent al final; dir = -1: l'anterior al principi.
  RowViewer.prototype._load = function (dir) {
    if (this._loading) return this._loading;
    var m = this._matched, a, b;
    if (dir > 0) { a = this._hi; b = Math.min(m.length, a + CHUNK); } else { b = this._lo; a = Math.max(0, b - CHUNK); }
    if (a >= b) { this._counts(false); return Promise.resolve(); }
    var self = this, gen = this._gen, r = this.r, cols = m.slice(a, b);
    var p = Promise.resolve(this.opts.fetch(r, cols)).then(function (vals) {
      self._loading = null;
      if (gen !== self._gen || !self.isOpen) return;
      var colsInfo = self.opts.columns(), frag = self.doc.createDocumentFragment(), made = [];
      for (var i = 0; i < cols.length; i++) made.push(self._make(cols[i], a + i, vals[i][0], vals[i][1], colsInfo, frag));
      var list = self.list, h0 = list.scrollHeight;
      if (dir > 0) {
        self.box.appendChild(frag);
        self._fields = self._fields.concat(made);
        self._hi = b;
        if (self._fields.length > MAX_RENDER) self._trim(self._fields.length - MAX_RENDER, true);
      } else {
        self.box.insertBefore(frag, self.box.firstChild);
        self._fields = made.concat(self._fields);
        self._lo = a;
        list.scrollTop += list.scrollHeight - h0; // la vista no salta
        if (self._fields.length > MAX_RENDER) self._trim(self._fields.length - MAX_RENDER, false);
      }
      self._counts(false);
    }, function () { self._loading = null; });
    this._loading = p;
    return p;
  };

  // Treu n camps del principi (front) o del final; els modificats es confirmen abans.
  RowViewer.prototype._trim = function (n, front) {
    var gone = front ? this._fields.splice(0, n) : this._fields.splice(this._fields.length - n, n), self = this;
    var h0 = this.list.scrollHeight, a = this.doc.activeElement;
    // el camp amb el focus no pot desaparèixer amb el focus a dins (Esc i Tab deixarien de funcionar)
    if (a && gone.some(function (f) { return f.el.contains(a); })) { this._commitField(gone.filter(function (f) { return f.el.contains(a); })[0]); this._focus(this.list); }
    gone.forEach(function (f) { self._commitField(f); if (f.el.parentNode) f.el.parentNode.removeChild(f.el); });
    if (front) { this._lo += n; this.list.scrollTop -= h0 - this.list.scrollHeight; } else this._hi -= n;
  };

  RowViewer.prototype._label = function (f, cols) {
    var name = this._colName(f.c, cols);
    f.name.textContent = name;
    f.name.title = name;
    f.ta.setAttribute('aria-label', name + ' (' + GCSV.t('rv.colN', { n: f.c + 1 }) + ')');
  };

  RowViewer.prototype._make = function (c, k, value, length, cols, parent) {
    var el = GCSV.el, d = this.doc, self = this, id = 'gcsv-rvf' + (++uid);
    var name = el(d, 'span', { class: 'rv-name' });
    var lab = el(d, 'label', { class: 'rv-label', for: id }, [el(d, 'span', { class: 'rv-idx', text: String(c + 1) }), name]);
    var ta = el(d, 'textarea', { id: id, class: 'rv-val', 'data-role': 'rv-val', 'data-c': String(c), spellcheck: 'false', rows: '1' });
    ta.value = value;
    var f = { c: c, k: k, ta: ta, name: name, orig: value, len: length, el: null };
    var kids = [lab, ta];
    if (length > value.length) {
      ta.readOnly = true;
      kids.push(el(d, 'p', { class: 'rv-note', text: GCSV.t('rv.tooLong', { n: (GCSV.formatInt || String)(length) }) }));
    }
    f.vis = el(d, 'p', { class: 'rv-vis', 'data-role': 'rv-vis', 'aria-hidden': 'true', hidden: true });
    kids.push(f.vis);
    f.el = el(d, 'div', { class: 'rv-field', 'data-c': String(c) }, kids);
    this._label(f, cols);
    this._size(ta);
    ta.addEventListener('input', function () { self._size(ta); self._vis(f); });
    ta.addEventListener('blur', function () { self._commitField(f); });
    ta.addEventListener('keydown', function (e) { self._onFieldKey(e, f); });
    this._vis(f);
    parent.appendChild(f.el);
    return f;
  };

  RowViewer.prototype._size = function (ta) { ta.rows = lineCount(ta.value); };

  var VIS_MAX = 2000; // caràcters marcats per camp (la línia de marques és orientativa)
  RowViewer.prototype._vis = function (f) {
    var on = this.invisibles && GCSV.hasInvisibles(f.ta.value);
    f.vis.hidden = !on;
    f.vis.textContent = '';
    if (on) {
      f.vis.appendChild(GCSV.markedFragment(this.doc, f.ta.value, VIS_MAX));
      if (f.ta.value.length > VIS_MAX) f.vis.appendChild(this.doc.createTextNode('…'));
    }
  };
  RowViewer.prototype.setInvisibles = function (on) {
    this.invisibles = !!on;
    var self = this;
    this._fields.forEach(function (f) { self._vis(f); });
  };

  RowViewer.prototype._commitField = function (f) {
    if (f.ta.readOnly || f.ta.value === f.orig || this.r < 0) return Promise.resolve();
    var v = f.ta.value, o = f.orig;
    f.orig = v;
    var p = Promise.resolve(this.opts.onEdit(this.r, f.c, v, o));
    this._pending.push(p);
    var self = this;
    p.then(function () { self._pending.splice(self._pending.indexOf(p), 1); }, function () { self._pending.splice(self._pending.indexOf(p), 1); });
    return p;
  };

  // Confirma el camp modificat (normalment el que té el focus). Resol quan el worker ha respost.
  RowViewer.prototype.commit = function () {
    var self = this;
    this._fields.forEach(function (f) { self._commitField(f); });
    return Promise.all(this._pending.slice()).then(function () {});
  };

  // Cel·les canviades fora del visor (editor de la graella, desfer/refer): es tornen a llegir les de
  // la fila oberta que es veuen i no s'estan modificant.
  RowViewer.prototype.refresh = function (cells) {
    if (!this.isOpen || !cells) return Promise.resolve();
    var self = this, r = this.r, gen = this._gen, list = [];
    cells.forEach(function (x) {
      if (x.r1 !== undefined) { // rectangle d'una operació en bloc: els camps renderitzats que hi cauen
        if (r < x.r || r > x.r1) return;
        self._fields.forEach(function (f) {
          if (f.c >= x.c && f.c <= x.c1 && f.ta.value === f.orig && list.indexOf(f) < 0) list.push(f);
        });
        return;
      }
      var f = x.r === r ? self._field(x.c) : null;
      if (f && f.ta.value === f.orig && list.indexOf(f) < 0) list.push(f);
    });
    if (!list.length) return Promise.resolve();
    return Promise.resolve(this.opts.fetch(r, list.map(function (f) { return f.c; }))).then(function (vals) {
      if (gen !== self._gen || r !== self.r) return;
      list.forEach(function (f, i) {
        if (f.ta.value !== f.orig) return;
        f.orig = f.ta.value = vals[i][0];
        f.len = vals[i][1];
        self._size(f.ta);
        self._vis(f);
      });
    }, function () {});
  };

  RowViewer.prototype._onScroll = function () {
    var l = this.list;
    if (l.scrollTop + l.clientHeight > l.scrollHeight - NEAR && this._hi < this._matched.length) this._load(1);
    else if (l.scrollTop < NEAR && this._lo > 0 && l.scrollHeight > l.clientHeight) this._load(-1);
  };

  RowViewer.prototype._onFieldKey = function (e, f) {
    if (e.isComposing) return;
    var k = e.key, ta = f.ta, ctrl = e.ctrlKey || e.metaKey;
    if (k === 'Enter' && e.altKey && !ctrl) {
      e.preventDefault();
      if (ta.readOnly) return;
      var s = ta.selectionStart, en = ta.selectionEnd;
      ta.value = ta.value.slice(0, s) + '\n' + ta.value.slice(en);
      ta.selectionStart = ta.selectionEnd = s + 1;
      this._size(ta);
      this._vis(f);
      return;
    }
    if (k === 'Enter' && !e.altKey && !ctrl) {
      e.preventDefault();
      this._commitField(f);
      this._step(f, e.shiftKey ? -1 : 1);
      return;
    }
    if (k === 'Escape' && ta.value !== f.orig) {
      e.preventDefault(); e.stopPropagation();
      ta.value = f.orig;
      this._size(ta);
      this._vis(f);
    }
  };

  // Passa al camp anterior / següent (carrega el bloc veí si cal).
  RowViewer.prototype._step = function (f, dir) {
    var i = this._fields.indexOf(f), self = this, k = f.k + dir;
    var go = function () {
      for (var j = 0; j < self._fields.length; j++) if (self._fields[j].k === k) { self._focus(self._fields[j].ta); self._fields[j].ta.scrollIntoView && self._fields[j].ta.scrollIntoView({ block: 'nearest' }); return; }
    };
    if (k < 0 || k >= this._matched.length) return;
    if ((dir > 0 && i === this._fields.length - 1) || (dir < 0 && i === 0)) this._load(dir).then(go); else go();
  };

  RowViewer.prototype._onKey = function (e) {
    var k = e.key, ctrl = e.ctrlKey || e.metaKey;
    if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); return; }
    if (ctrl && !e.altKey && !e.isComposing) {
      var l = k && k.toLowerCase(), self = this;
      if (l === 's' || l === 'o') {
        e.preventDefault(); e.stopPropagation();
        var shift = e.shiftKey;
        this.commit().then(function () {
          if (l === 'o') { self.close(); if (self.opts.onOpen) self.opts.onOpen(); }
          else if (self.opts.onSave) self.opts.onSave(shift);
        });
        return;
      }
    }
    if (k !== 'Tab') return;
    var list = Array.prototype.filter.call(this.el.querySelectorAll(FOCUSABLE), function (n) { return !n.hidden && !n.closest('[hidden]'); });
    if (!list.length) return;
    var first = list[0], last = list[list.length - 1], a = this.doc.activeElement;
    if (list.indexOf(a) < 0) { e.preventDefault(); this._focus(e.shiftKey ? last : first); return; }
    if (e.shiftKey && (a === first || !this.el.contains(a))) { e.preventDefault(); this._focus(last); }
    else if (!e.shiftKey && (a === last || !this.el.contains(a))) { e.preventDefault(); this._focus(first); }
  };

  // Col·loca el visor sota la cel·la activa (o a sobre), amb l'amplada de la zona de dades.
  RowViewer.prototype.place = function () {
    if (!this.isOpen) return;
    var a = this.opts.anchor(), d = a.data, q = a.cell, s = this.el.style;
    var key = [d.left, d.top, d.right, d.bottom, q.top, q.bottom, this.win.innerHeight].join(',');
    if (key === this._placed) return; // res no ha canviat: cap escriptura d'estil
    this._placed = key;
    var clampY = function (y) { return Math.max(d.top, Math.min(d.bottom, y)); };
    var top = clampY(q.top), bot = clampY(q.bottom);
    var below = Math.max(0, d.bottom - bot - 2 * GAP), above = Math.max(0, top - d.top - 2 * GAP);
    var want = Math.min(MAX_H, Math.max(MIN_H, Math.round((d.bottom - d.top) * 0.6)));
    s.left = (d.left + GAP) + 'px';
    s.width = Math.max(0, d.right - d.left - 2 * GAP) + 'px';
    // l'alçada no passa mai de l'espai disponible (sense mínim): no surt mai de la zona de dades
    var side, h;
    if (below >= Math.min(want, MIN_H) || (below >= above && below >= MIN_FIT)) { side = 'below'; h = Math.min(want, below); }
    else if (above >= MIN_FIT) { side = 'above'; h = Math.min(want, above); }
    else { side = 'over'; h = Math.max(0, d.bottom - d.top - 2 * GAP); } // no hi cap enlloc: tota la zona de dades (tapa la fila)
    s.maxHeight = h + 'px';
    this.el.setAttribute('data-side', side);
    if (side === 'below') { s.top = (bot + GAP) + 'px'; s.bottom = ''; }
    else if (side === 'above') { s.top = ''; s.bottom = ((this.win.innerHeight || 0) - (top - GAP)) + 'px'; }
    else { s.top = (d.top + GAP) + 'px'; s.bottom = ''; }
  };

  RowViewer.prototype.contains = function (n) { return !!n && this.el.contains(n); };
  // Rectangle de client que tapa el visor (per a l'avís de cel·les fora de la pantalla). Sense mides reals
  // (sense disposició), la posició i l'alçada màxima de place(): una sobreestimació, que avisa de més.
  RowViewer.prototype.rect = function () {
    if (!this.isOpen || this.el.hidden) return null;
    var b = this.el.getBoundingClientRect();
    if (b && b.height > 0 && b.width > 0) return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
    var s = this.el.style, h = parseFloat(s.maxHeight) || 0, left = parseFloat(s.left) || 0, w = parseFloat(s.width) || 0, top;
    if (s.top) top = parseFloat(s.top); else if (s.bottom) top = (this.win.innerHeight || 0) - parseFloat(s.bottom) - h; else return null;
    return h > 0 && w > 0 ? { left: left, top: top, right: left + w, bottom: top + h } : null;
  };

  GCSV.RowViewer = RowViewer;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
