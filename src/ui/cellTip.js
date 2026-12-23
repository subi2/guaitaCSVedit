var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Indicador flotant amb el text complet d'una cel·la (0.3.0).
  //
  //   const tip = new GCSV.CellTip(grid, {fetch(r, c) -> Promise<{value, length}>})
  //     tip.el (div role=tooltip, data-role=celltip; cal afegir-lo al DOM), tip.hide(), tip.visible
  //   Després de DELAY ms quiet sobre una cel·la que el dibuix no mostra sencera (grid.cellInfoAt:
  //   retallada amb «…», salts de línia aplanats o fila massa baixa), demana el valor al worker
  //   (no només a la memòria cau) i el mostra amb els salts de línia, retallat a MAX_CHARS caràcters
  //   i MAX_LINES línies amb «…». S'amaga en moure el ratolí fora d'aquell punt, amb la roda, en fer
  //   clic, amb qualsevol tecla (Esc inclosa), en perdre el focus la finestra i en editar.
  //   Es col·loca sota la cel·la (o a sobre si no hi cap) dins la zona de dades: mai sota la barra,
  //   el panell o la franja inferior. Text sempre amb textContent.

  var DELAY = 400, MAX_CHARS = 2000, MAX_LINES = 30, MOVE_TOL = 4, GAP = 4;

  function clip(v, length) {
    var s = v, cut = length > v.length;
    if (s.length > MAX_CHARS) { s = s.slice(0, MAX_CHARS); cut = true; }
    var lines = s.split(/\r\n|\r|\n/);
    if (lines.length > MAX_LINES) { s = lines.slice(0, MAX_LINES).join('\n'); cut = true; }
    return cut ? s + '…' : s;
  }

  function CellTip(grid, opts) {
    var self = this, canvas = grid.canvas, doc = canvas.ownerDocument, win = doc.defaultView;
    this.grid = grid;
    this.opts = opts || {};
    this.win = win;
    this.el = GCSV.el(doc, 'div', { class: 'gcsv-celltip', role: 'tooltip', 'data-role': 'celltip', hidden: true });
    this.visible = false;
    this._timer = 0;
    this._seq = 0;
    this._key = null;   // cel·la sota el punter (pendent o mostrada)
    this._pt = null;    // punt on s'ha mostrat
    canvas.addEventListener('mousemove', function (e) { self._move(e); });
    ['mouseleave', 'mousedown', 'wheel', 'dblclick'].forEach(function (t) { canvas.addEventListener(t, function () { self.hide(); }, { passive: true }); });
    win.addEventListener('keydown', function () { self.hide(); }, true);
    win.addEventListener('blur', function () { self.hide(); });
    win.addEventListener('resize', function () { self.hide(); });
  }

  CellTip.DELAY = DELAY;
  CellTip.MAX_CHARS = MAX_CHARS;

  CellTip.prototype.hide = function () {
    this.win.clearTimeout(this._timer);
    this._timer = 0;
    this._seq++;
    this._key = null;
    this._pt = null;
    if (this.visible) { this.visible = false; this.el.hidden = true; this.el.textContent = ''; }
  };

  CellTip.prototype._move = function (e) {
    var g = this.grid;
    if (e.buttons || g.resizing || g.editing) { this.hide(); return; }
    if (this.visible && this._pt && Math.abs(e.clientX - this._pt.x) <= MOVE_TOL && Math.abs(e.clientY - this._pt.y) <= MOVE_TOL) return;
    var info = g.cellInfoAt(e.clientX, e.clientY), key = info && info.truncated ? info.r + ':' + info.c : null;
    if (key && key === this._key && !this.visible) return; // ja compta per aquesta cel·la
    this.hide();
    if (!key) return;
    this._key = key;
    var self = this, seq = this._seq, x = e.clientX, y = e.clientY;
    this._timer = this.win.setTimeout(function () { self._show(info.r, info.c, seq, x, y); }, DELAY);
  };

  CellTip.prototype._show = function (r, c, seq, x, y) {
    var self = this;
    if (!this.opts.fetch) return;
    Promise.resolve(this.opts.fetch(r, c)).then(function (res) {
      if (seq !== self._seq || self.grid.editing || self.grid.resizing || !res) return;
      self.el.textContent = clip(String(res.value), res.length | 0);
      self.el.hidden = false;
      self.visible = true;
      self._pt = { x: x, y: y };
      self._place(r, c);
    }, function () { /* sense taula */ });
  };

  CellTip.prototype._place = function (r, c) {
    var d = this.grid.dataRect(), q = this.grid.cellRect(r, c), s = this.el.style;
    var availW = Math.max(80, d.right - d.left - 2 * GAP);
    s.maxWidth = Math.min(availW, 720) + 'px';
    var below = d.bottom - q.bottom - GAP, above = q.top - d.top - GAP;
    var w = this.el.offsetWidth || 0, h = this.el.offsetHeight || 0;
    var left = Math.max(d.left + GAP, Math.min(q.left, d.right - GAP - w));
    var top;
    if (h <= below || below >= above) { top = q.bottom + GAP; s.maxHeight = Math.max(40, below) + 'px'; }
    else { s.maxHeight = Math.max(40, above) + 'px'; top = q.top - GAP - Math.min(h, above); }
    s.left = left + 'px';
    s.top = Math.max(d.top, top) + 'px';
  };

  GCSV.CellTip = CellTip;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
