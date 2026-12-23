var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Panell dret i indicadors inferiors (DOM flotant sobre el canvas).
  //
  //   const p = new GCSV.SidePanel(doc, {onToggle(open)})
  //     p.el (aside data-role=panel), p.setOpen(bool), p.showColumn(info|null, rowCount),
  //     p.focusTarget() (element a enfocar amb F6), p.renderTexts()
  //     info = resultat de `columnInfo` del worker: {name, index, empty, type, fmt, inferred, invalid}
  //     0.4.0: la fila Tipus és un control real: un desplegable de tipus (opts.onType(type): s'aplica a les
  //     columnes de la selecció), el format (GCSV.fmtLabel) i el botó «Format…» (opts.onFormat()); la fila
  //     Invàlides diu quantes cel·les de la columna no encaixen amb el tipus (només si en té).
  //     p.showSelection(cols, columns): columnes de la selecció (0.3.0). cols = intervals [[a,b],...]
  //     de grid.getSelection().cols; columns = [{name}] de la taula. Amb més d'una columna es mostra
  //     la fila «Selecció» (nombre de columnes i els primers noms); amb una o cap, s'amaga.
  //     Amplada desplegat 280 px, plegat 28 px (la pestanya). L'app en treu chrome.right.
  //
  //   const s = new GCSV.StatusPill(doc, {onEnc(), onSep()})
  //     s.el (data-role=status), s.update(state|null), s.flash(text), s.renderTexts()
  //     state = {rows, cols, sel: {r0,r1,c0,c1}, selCells?, selParts? (rectangles disjunts), encoding, separators: [string], lineEnding,
  //              encNext?, sepNext?}   (noms del valor següent del cicle, per a l'aria-label)
  //     Des de la 0.2.0, el clic a la codificació o al separador fa el mateix que els botons de
  //     cicle de la barra d'eines (onEnc / onSep). s.tip: indicador flotant (data-role=tooltip).
  //   GCSV.sepName(sep) -> {short, long}   nom curt (símbol) i llarg d'un separador

  var PANEL_W = 280, TAB_W = 28;
  var uid = 0;

  function fmtInt(n) {
    try { return new Intl.NumberFormat(GCSV.lang === 'en' ? 'en' : 'ca').format(n); } catch (e) { return String(n); }
  }

  function SidePanel(doc, opts) {
    var el = GCSV.el, t = GCSV.t, self = this, id = 'gcsv-side' + (++uid);
    this.doc = doc;
    this.opts = opts || {};
    this.open = true;
    this.info = null;
    this.rowCount = 0;
    this.el = el(doc, 'aside', { class: 'gcsv-side', 'data-role': 'panel', 'data-open': 'true' });
    this.tab = el(doc, 'button', { type: 'button', role: 'tab', 'aria-selected': 'true', id: id + '-tab', 'aria-controls': id + '-body', class: 'side-tab', tabindex: '0' });
    this.tablist = el(doc, 'div', { role: 'tablist', class: 'side-tabs' }, [this.tab]);
    this.toggle = el(doc, 'button', { type: 'button', class: 'side-toggle', 'data-role': 'panel-toggle', 'aria-expanded': 'true', 'aria-controls': id + '-body' }, [
      el(doc, 'span', { class: 'side-chev', 'aria-hidden': 'true' }),
      el(doc, 'span', { class: 'side-toggle-label' }),
    ]);
    this.toggle.addEventListener('click', function () { self.setOpen(!self.open); if (self.opts.onToggle) self.opts.onToggle(self.open); });
    var head = el(doc, 'div', { class: 'side-head' }, [this.tablist, this.toggle]);
    this.none = el(doc, 'p', { class: 'side-none', 'data-role': 'col-none' });
    function row(role) {
      var dt = el(doc, 'dt'), dd = el(doc, 'dd', { 'data-role': role });
      return { dt: dt, dd: dd };
    }
    this.rows = { name: row('col-name'), type: row('col-type'), invalid: row('col-invalid'), pos: row('col-pos'), empty: row('col-empty'), sel: row('col-sel') };
    this.rows.sel.dt.setAttribute('data-role', 'col-sel-label');
    this.sel = null;
    // 0.4.0: control de tipus (es crea una vegada: no perd el focus quan el panell s'actualitza)
    this.typeSel = el(doc, 'select', { class: 'side-type', 'data-role': 'col-type-select', id: id + '-type' });
    GCSV.TYPES.forEach(function (ty) { self.typeSel.appendChild(el(doc, 'option', { value: ty })); });
    this.typeSel.addEventListener('change', function () { if (self.opts.onType) self.opts.onType(self.typeSel.value); });
    this.fmtText = el(doc, 'span', { class: 'side-fmt', 'data-role': 'col-fmt' });
    this.fmtBtn = el(doc, 'button', { type: 'button', class: 'side-fmt-btn', 'data-role': 'col-format' });
    this.fmtBtn.addEventListener('click', function () { if (self.opts.onFormat) self.opts.onFormat(); });
    this.rows.type.dd.appendChild(this.typeSel);
    this.rows.type.dd.appendChild(el(doc, 'span', { class: 'side-fmt-line' }, [this.fmtText, this.fmtBtn]));
    this.rows.type.dt.appendChild(el(doc, 'label', { for: id + '-type' }));
    this.dl = el(doc, 'dl', { class: 'side-props' });
    ['name', 'type', 'invalid', 'pos', 'empty', 'sel'].forEach(function (k) { self.dl.appendChild(self.rows[k].dt); self.dl.appendChild(self.rows[k].dd); });
    this.body = el(doc, 'div', { role: 'tabpanel', id: id + '-body', 'aria-labelledby': id + '-tab', class: 'side-body' }, [this.none, this.dl]);
    this.el.appendChild(head);
    this.el.appendChild(this.body);
    this.renderTexts();
  }

  SidePanel.WIDTH = PANEL_W;
  SidePanel.TAB = TAB_W;

  SidePanel.prototype.setOpen = function (open) {
    this.open = !!open;
    this.el.setAttribute('data-open', String(this.open));
    this.toggle.setAttribute('aria-expanded', String(this.open));
    this.body.hidden = !this.open;
    this.tablist.hidden = !this.open;
    this.renderTexts();
  };

  SidePanel.prototype.width = function () { return this.open ? PANEL_W : TAB_W; };

  SidePanel.prototype.focusTarget = function () { return this.open ? this.tab : this.toggle; };

  SidePanel.prototype.showColumn = function (info, rowCount) {
    this.info = info;
    this.rowCount = rowCount || 0;
    this.renderTexts();
  };

  var SEL_NAMES = 5;
  SidePanel.prototype.showSelection = function (cols, columns) {
    this.sel = cols && cols.length ? { cols: cols, columns: columns || [] } : null;
    this.renderTexts();
  };

  SidePanel.prototype._renderSel = function () {
    var t = GCSV.t, r = this.rows.sel, sel = this.sel, n = 0;
    if (sel) sel.cols.forEach(function (iv) { n += iv[1] - iv[0] + 1; });
    var show = !!this.info && n > 1;
    r.dt.hidden = r.dd.hidden = !show;
    r.dt.textContent = t('panel.sel');
    if (!show) { r.dd.textContent = ''; return; }
    var names = [];
    for (var i = 0; i < sel.cols.length && names.length < SEL_NAMES; i++) {
      for (var c = sel.cols[i][0]; c <= sel.cols[i][1] && names.length < SEL_NAMES; c++) {
        var col = sel.columns[c] || {};
        names.push(col.name === null || col.name === undefined ? t('col.default', { n: c + 1 }) : col.name === '' ? t('grid.emptyCell') : String(col.name));
      }
    }
    var txt = t('panel.selCols', { n: fmtInt(n) }) + ': ' + names.join(', ');
    if (n > names.length) txt += ' ' + t('panel.selMore', { n: fmtInt(n - names.length) });
    r.dd.textContent = txt;
  };

  SidePanel.prototype.renderTexts = function () {
    var t = GCSV.t, r = this.rows, info = this.info;
    this.el.setAttribute('aria-label', t('panel.label'));
    this.tab.textContent = t('panel.column');
    this.toggle.querySelector('.side-toggle-label').textContent = t('panel.column');
    var lbl = this.open ? t('panel.collapse') : t('panel.expand');
    this.toggle.setAttribute('aria-label', lbl);
    this.toggle.title = lbl;
    r.name.dt.textContent = t('panel.name');
    r.type.dt.firstChild.textContent = t('panel.type');
    r.invalid.dt.textContent = t('panel.invalid');
    this.typeSel.setAttribute('aria-label', t('panel.typeLabel'));
    this.typeSel.title = t('panel.typeLabel');
    Array.prototype.forEach.call(this.typeSel.options, function (o) { o.textContent = t('type.' + o.value); });
    this.fmtBtn.textContent = t('panel.formatBtn');
    r.pos.dt.textContent = t('panel.pos');
    r.empty.dt.textContent = t('panel.empty');
    this.none.textContent = t('panel.none');
    this.none.hidden = !!info;
    this.dl.hidden = !info;
    this._renderSel();
    if (!info) return;
    r.name.dd.textContent = info.name === null || info.name === undefined ? t('col.default', { n: info.index + 1 })
      : info.name === '' ? t('grid.emptyCell') : info.name;
    var ty = info.type || 'text', pending = !info.inferred;
    if (this.typeSel.value !== ty) this.typeSel.value = ty;
    this.fmtText.textContent = pending ? t('panel.typePending') : GCSV.fmtLabel(ty, info.fmt);
    this.fmtBtn.title = t('cmd.colFormat');
    var nInv = info.invalid || 0;
    r.invalid.dt.hidden = r.invalid.dd.hidden = !(nInv > 0 && ty !== 'text');
    r.invalid.dd.textContent = nInv > 0 ? fmtInt(nInv) : '';
    r.pos.dd.textContent = t('panel.posValue', { n: fmtInt(info.index + 1), total: fmtInt(info.total || 0) });
    var pct = this.rowCount ? info.empty / this.rowCount * 100 : 0;
    var pctS = (pct > 0 && pct < 0.1 ? '<0,1' : pct.toFixed(pct >= 10 || pct === 0 ? 0 : 1));
    if (GCSV.lang === 'en') pctS = pctS.replace(',', '.'); else pctS = pctS.replace('.', ',');
    r.empty.dd.textContent = t('panel.emptyValue', { n: fmtInt(info.empty), pct: pctS });
  };

  function sepName(s) {
    var t = GCSV.t;
    if (s === '\t') return { short: t('st.sep.tab'), long: t('imp.sep.tab') };
    if (s === ' ') return { short: '␣', long: t('imp.sep.space') };
    if (s === ',') return { short: ',', long: t('imp.sep.comma') };
    if (s === ';') return { short: ';', long: t('imp.sep.semicolon') };
    if (s === '|') return { short: '|', long: t('imp.sep.pipe') };
    return { short: s, long: '«' + s + '»' };
  }

  function StatusPill(doc, opts) {
    var el = GCSV.el, self = this;
    this.doc = doc;
    this.opts = opts || {};
    this.state = null;
    this.el = el(doc, 'div', { class: 'gcsv-status', 'data-role': 'status', hidden: true });
    this.size = el(doc, 'span', { class: 'st', 'data-role': 'st-size' });
    this.sel = el(doc, 'span', { class: 'st', 'data-role': 'st-sel' });
    this.enc = el(doc, 'button', { type: 'button', class: 'st st-btn', 'data-role': 'st-enc' });
    this.sep = el(doc, 'button', { type: 'button', class: 'st st-btn', 'data-role': 'st-sep' });
    this.eol = el(doc, 'span', { class: 'st', 'data-role': 'st-eol' });
    this.msg = el(doc, 'span', { class: 'st st-msg', 'data-role': 'st-msg', role: 'status', 'aria-live': 'polite' });
    [this.size, this.sel, this.enc, this.sep, this.eol, this.msg].forEach(function (n) { self.el.appendChild(n); });
    this.tip = el(doc, 'div', { class: 'gcsv-tooltip', 'data-role': 'tooltip', role: 'status', hidden: true });
    this._tipTimer = 0;
    this._msgTimer = 0;
    this.enc.addEventListener('click', function () { if (self.opts.onEnc) self.opts.onEnc(); });
    this.sep.addEventListener('click', function () { if (self.opts.onSep) self.opts.onSep(); });
  }

  StatusPill.prototype.update = function (st) {
    this.state = st;
    this.el.hidden = !st;
    if (st) this.renderTexts();
  };

  StatusPill.prototype.flash = function (text) {
    var win = this.doc.defaultView, msg = this.msg;
    msg.textContent = text;
    win.clearTimeout(this._msgTimer);
    this._msgTimer = win.setTimeout(function () { msg.textContent = ''; }, 2500);
  };

  StatusPill.prototype.renderTexts = function () {
    var t = GCSV.t, st = this.state;
    this.el.setAttribute('aria-label', t('st.label'));
    if (!st) return;
    this.size.textContent = fmtInt(st.rows) + ' × ' + fmtInt(st.cols) + (st.filtered === null || st.filtered === undefined ? '' : ' · ' + t('st.filtered', { n: fmtInt(st.filtered) }));
    this.size.title = t('st.size', { rows: fmtInt(st.rows), cols: fmtInt(st.cols) });
    var s = st.sel, sr = s ? s.r1 - s.r0 + 1 : 0, sc = s ? s.c1 - s.c0 + 1 : 0;
    var multi = st.selParts > 1;
    this.sel.textContent = !(st.rows && st.cols) ? ''
      : multi ? t('st.selMulti', { n: fmtInt(st.selCells || 0), k: fmtInt(st.selParts) })
      : t('st.sel', { r: fmtInt(sr), c: fmtInt(sc) });
    this.sel.hidden = !(st.rows && st.cols);
    var encName = GCSV.encodingLabel ? GCSV.encodingLabel(st.encoding) : st.encoding;
    this.enc.textContent = encName;
    var encHint = st.encNext ? '. ' + t('st.enc.next', { next: st.encNext }) : '';
    this.enc.setAttribute('aria-label', t('st.enc', { v: encName }) + encHint);
    this.enc.title = t('st.enc', { v: encName }) + encHint;
    var seps = (st.separators || []).map(sepName);
    this.sep.textContent = seps.length ? seps.map(function (x) { return x.short; }).join(' ') : '—';
    var sepHint = st.sepNext ? '. ' + t('st.enc.next', { next: st.sepNext }) : '';
    var sepLbl = t('st.sep', { v: seps.length ? seps.map(function (x) { return x.long; }).join(', ') : t('st.sep.none') }) + sepHint;
    this.sep.setAttribute('aria-label', sepLbl);
    this.sep.title = sepLbl;
    this.eol.textContent = st.lineEnding || '';
    this.eol.title = t('st.eol');
  };

  GCSV.SidePanel = SidePanel;
  GCSV.StatusPill = StatusPill;
  GCSV.formatInt = fmtInt;
  GCSV.sepName = sepName;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
