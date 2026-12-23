var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Barra de contingut (0.3.0): franja de tota l'amplada de la finestra, damunt de la franja del peu,
  // amb la cel·la activa: posició (fila i columna), nom de la columna, longitud i el valor complet
  // amb els salts de línia, seleccionable. Es pot fer més alta o més baixa (botó Amplia/Redueix,
  // arrossegar la vora superior o fletxes sobre aquesta vora) i té el botó que obre el visor de fila.
  //
  //   const cb = new GCSV.ContentBar(doc, {onRow(), onResize(h), onResizeEnd(h)})
  //     cb.el (section role=region, data-role=cbar), cb.height (px), cb.setHeight(px), cb.setMax(px),
  //     cb.show({row, col, name, value, length}) / cb.clear(), cb.renderTexts(), cb.setInvisibles(on)
  //   L'app la mostra amb un fitxer obert (si no s'ha amagat des del menú) i en treu chrome.bottom.
  //   No és una regió aria-live: el lector de pantalla ja rep l'anunci de la graella.

  var MIN_H = 64, COMPACT_H = 86, STEP = 24;
  var MAX_CHARS = 100000; // caràcters que es mostren (la resta, «…» i la longitud real)

  function ContentBar(doc, opts) {
    var el = GCSV.el, self = this;
    this.doc = doc;
    this.opts = opts || {};
    this.height = COMPACT_H;
    this.max = 4000;
    this.state = null;
    this.grip = el(doc, 'div', { class: 'cb-grip', role: 'separator', tabindex: '0', 'aria-orientation': 'horizontal', 'data-role': 'cbar-grip' });
    this.pos = el(doc, 'span', { class: 'cb-pos', 'data-role': 'cbar-pos' });
    this.name = el(doc, 'span', { class: 'cb-name', 'data-role': 'cbar-col' });
    this.len = el(doc, 'span', { class: 'cb-len', 'data-role': 'cbar-len' });
    this.rowBtn = el(doc, 'button', { type: 'button', class: 'cb-btn', 'data-role': 'cbar-row' });
    this.toggle = el(doc, 'button', { type: 'button', class: 'cb-btn cb-toggle', 'data-role': 'cbar-toggle', 'aria-expanded': 'false' });
    this.value = el(doc, 'div', { class: 'cb-value', 'data-role': 'cbar-value', tabindex: '0', role: 'textbox', 'aria-readonly': 'true', 'aria-multiline': 'true' });
    var head = el(doc, 'div', { class: 'cb-head' }, [this.pos, this.name, this.len, el(doc, 'span', { class: 'cb-fill' }), this.rowBtn, this.toggle]);
    this.el = el(doc, 'section', { class: 'gcsv-cbar', role: 'region', 'data-role': 'cbar', hidden: true }, [this.grip, head, this.value]);
    this.rowBtn.addEventListener('click', function () { if (self.opts.onRow) self.opts.onRow(); });
    this.toggle.addEventListener('click', function () {
      self.setHeight(self.expanded() ? COMPACT_H : Math.max(COMPACT_H + STEP, Math.round(self.max * 0.6)));
      self._end();
    });
    this.grip.addEventListener('keydown', function (e) {
      var k = e.key, h = null;
      if (k === 'ArrowUp') h = self.height + STEP;
      else if (k === 'ArrowDown') h = self.height - STEP;
      else if (k === 'Home') h = MIN_H;
      else if (k === 'End') h = self.max;
      if (h === null) return;
      e.preventDefault();
      self.setHeight(h);
      self._end();
    });
    this.grip.addEventListener('mousedown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      e.preventDefault();
      var win = doc.defaultView, y0 = e.clientY, h0 = self.height;
      function mv(ev) { if (ev.buttons === 0) { up(); return; } self.setHeight(h0 + (y0 - ev.clientY)); }
      function up() { win.removeEventListener('mousemove', mv); win.removeEventListener('mouseup', up); self._end(); }
      win.addEventListener('mousemove', mv);
      win.addEventListener('mouseup', up);
    });
    this.renderTexts();
  }

  ContentBar.MIN_H = MIN_H;
  ContentBar.COMPACT_H = COMPACT_H;
  ContentBar.MAX_CHARS = MAX_CHARS;

  // Fi d'un canvi d'alçada (deixar anar, tecla, botó): l'app la desa (no a cada moviment).
  ContentBar.prototype._end = function () { if (this.opts.onResizeEnd) this.opts.onResizeEnd(this.height); };

  ContentBar.prototype.expanded = function () { return this.height > COMPACT_H; };

  // Alçada màxima (la fixa l'app perquè la graella sempre conservi espai).
  ContentBar.prototype.setMax = function (px) {
    this.max = Math.max(MIN_H, Math.floor(px));
    if (this.height > this.max) this._apply(this.max, false);
  };

  ContentBar.prototype.setHeight = function (px) { this._apply(px, true); };

  ContentBar.prototype._apply = function (px, notify) {
    var h = Math.round(Math.max(MIN_H, Math.min(this.max, px)));
    var changed = h !== this.height;
    this.height = h;
    this.el.style.height = h + 'px';
    this._aria();
    if (changed && notify && this.opts.onResize) this.opts.onResize(h);
  };

  ContentBar.prototype._aria = function () {
    var t = GCSV.t, ex = this.expanded();
    this.grip.setAttribute('aria-valuemin', String(MIN_H));
    this.grip.setAttribute('aria-valuemax', String(this.max));
    this.grip.setAttribute('aria-valuenow', String(this.height));
    this.toggle.setAttribute('aria-expanded', String(ex));
    this.toggle.textContent = ex ? t('cbar.collapse') : t('cbar.expand');
  };

  ContentBar.prototype.clear = function () { this.state = null; this.renderTexts(); };

  // st = {row, col (índexs 0), name (string|null), value (potser retallat), length (real)}
  ContentBar.prototype.show = function (st) { this.state = st; this.renderTexts(); };

  ContentBar.prototype.renderTexts = function () {
    var t = GCSV.t, st = this.state, fmt = GCSV.formatInt || String;
    this.el.setAttribute('aria-label', t('cbar.label'));
    this.grip.setAttribute('aria-label', t('cbar.grip'));
    this.grip.title = t('cbar.grip');
    this.rowBtn.textContent = t('cmd.rowViewer');
    this.rowBtn.title = t('cmd.rowViewer') + ' (' + t('key.rowViewer') + ')';
    this.value.setAttribute('aria-label', t('cbar.value'));
    this.value.setAttribute('data-empty', t('grid.emptyCell'));
    this._aria();
    this.rowBtn.disabled = !st;
    if (!st) { this.pos.textContent = ''; this.name.textContent = ''; this.len.textContent = ''; this.value.textContent = ''; return; }
    this.pos.textContent = t('cbar.pos', { r: fmt(st.row + 1), c: fmt(st.col + 1) });
    this.name.textContent = st.name === null || st.name === undefined ? t('col.default', { n: st.col + 1 }) : st.name === '' ? t('grid.emptyCell') : st.name;
    this.name.title = this.name.textContent;
    var v = String(st.value), len = st.length | 0, cut = len > v.length || v.length > MAX_CHARS;
    if (v.length > MAX_CHARS) v = v.slice(0, MAX_CHARS);
    this.len.textContent = len ? (cut ? t('cbar.lenCut', { n: fmt(len), k: fmt(v.length) }) : t('cbar.len', { n: fmt(len) })) : '';
    this.value.textContent = '';
    if (this.invisibles && GCSV.hasInvisibles(v)) {
      this.value.appendChild(GCSV.markedFragment(this.doc, v));
      if (cut) this.value.appendChild(this.doc.createTextNode('…'));
    } else this.value.textContent = cut ? v + '…' : v;
  };

  // 0.3.0: Visualització › Caràcters invisibles també marca el valor de la barra.
  ContentBar.prototype.setInvisibles = function (on) { this.invisibles = !!on; this.renderTexts(); };

  GCSV.ContentBar = ContentBar;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
