var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.8.0: Dades › Duplicats… (§5.10): clau, com es compara i què se'n fa (marcar, seleccionar, filtrar, eliminar).
  // Amb un filtre actiu, només compten les files visibles. Eliminar sempre demana confirmació amb el nombre de files.
  var P = GCSV.AppProto, MAX_PARTS = 200000, SELECT_PARTS = 20000;
  function fmtN(n) { return GCSV.formatInt ? GCSV.formatInt(n) : String(n); }

  P._hiddenRows = function () { return this.grid.getLayout().hiddenRows; };

  P.duplicatesDialog = function () {
    var self = this;
    return this._bulk(function (d) {
      var t = GCSV.t, el = GCSV.el, doc = self.d, info = d.info, sel = new Set(self._selCols());
      function check(role, key, on) {
        var b = el(doc, 'input', { type: 'checkbox', 'data-role': role });
        b.checked = on;
        return { input: b, row: el(doc, 'label', { class: 'gcsv-check' }, [b, el(doc, 'span', { text: t(key) })]) };
      }
      var boxes = [], list = el(doc, 'div', { class: 'gcsv-scroll dp-cols', 'data-role': 'dp-cols' });
      for (var c = 0; c < info.colCount; c++) {
        var b = el(doc, 'input', { type: 'checkbox', value: String(c) });
        b.checked = sel.has(c);
        boxes.push(b);
        list.appendChild(el(doc, 'label', { class: 'gcsv-check' }, [b, el(doc, 'span', { text: self.grid.colName(c) })]));
      }
      function all(role, key, on) {
        var btn = el(doc, 'button', { type: 'button', class: 'sr-btn', 'data-role': role, text: t(key) });
        btn.addEventListener('click', function () { boxes.forEach(function (x) { x.checked = on; }); list.dispatchEvent(new self.win.Event('input', { bubbles: true })); });
        return btn;
      }
      var o = { trim: check('dp-trim', 'dp.trim', true), ignoreCase: check('dp-case', 'dp.case', false), accents: check('dp-accents', 'dp.accents', false),
        typed: check('dp-typed', 'dp.typed', false), skipBlank: check('dp-blank', 'dp.blank', true) };
      var act = el(doc, 'select', { class: 'gcsv-input', 'data-role': 'dp-act' }, ['mark', 'select', 'filter', 'first', 'last'].map(function (v) { return el(doc, 'option', { value: v, text: t('dp.act.' + v) }); }));
      var fields = [el(doc, 'p', { class: 'cl-note', text: t('dp.key') }), el(doc, 'div', { class: 'sr-row dp-all' }, [all('dp-all', 'dp.wholeRow', true), all('dp-none', 'filter.none', false)]), list,
        el(doc, 'div', { class: 'dp-opts' }, Object.keys(o).map(function (k) { return o[k].row; })),
        el(doc, 'label', { class: 'cl-field' }, [el(doc, 'span', { text: t('dp.act') }), act])];
      var hidden = self._hiddenRows();
      return GCSV.openMapDialog(doc, { title: t('dp.title'), ok: t('td.ok'), initial: '[data-role="dp-act"]', fields: fields, head: ['dp.rows', 'dp.value', 'dp.times'],
        note: t(hidden.length ? 'dp.noteFiltered' : 'dp.note'),
        spec: function () {
          var s = { cols: boxes.filter(function (x) { return x.checked; }).map(function (x) { return +x.value; }) };
          if (!s.cols.length) throw new Error(t('dp.err.cols'));
          for (var k in o) s[k] = o[k].input.checked;
          return s;
        },
        preview: function (s) { return self.client.call('duplicates', { spec: s, hiddenRows: hidden }); },
        show: function (r) {
          return { ok: r.rows > 0, text: r.rows ? t('dp.counts', { g: fmtN(r.groups), r: fmtN(r.rows), x: fmtN(r.rows - r.groups) }) : t('dp.none'),
            rows: r.examples.map(function (x) { return [x.rows.map(function (i) { return fmtN(i + 1); }).join(', ') + (x.n > x.rows.length ? '…' : ''), x.values, [fmtN(x.n)]]; }) };
        },
      }).then(function (v) {
        if (!v || self.doc !== d) return null;
        var what = act.value;
        if (what === 'mark') return self._markDups(v.spec);
        if (what === 'select') return self._selectDups(d, v.spec, hidden);
        if (what === 'filter') return self._applyFilters((self._filters || []).filter(function (f) { return f.op !== 'dups'; }).concat([{ c: -1, op: 'dups', spec: v.spec }]));
        return self._removeDups(d, v.spec, hidden, what === 'last');
      });
    });
  };

  // Les marques (ambre, a les columnes de la clau) es refan quan canvien les dades o el filtre.
  P._markDups = function (spec, quiet) {
    var self = this, d = this.doc;
    return this.client.call('duplicates', { spec: spec, hiddenRows: this._hiddenRows(), mark: true }).then(function (r) {
      if (self.doc !== d) return null;
      self._dupSpec = spec;
      self.grid.invalidate();
      if (!quiet) self.status.flash(GCSV.t('dp.marked', { r: fmtN(r.rows), g: fmtN(r.groups) }));
      return r;
    });
  };
  P.clearDupMarks = function () {
    clearTimeout(this._dupTimer);
    this._dupSpec = null;
    if (!this.doc) return Promise.resolve();
    this.grid.invalidate();
    return this.client.call('dupClear').then(function () {}, function () {});
  };
  // cols: l'ordre o el nombre de columnes ha canviat i la clau ja no és la mateixa: es treuen.
  P._dupsDirty = function (cols) {
    var self = this;
    if (!this._dupSpec) return;
    if (cols) { this.clearDupMarks(); return; }
    clearTimeout(this._dupTimer);
    this._dupTimer = setTimeout(function () { if (self.doc && self._dupSpec) self._markDups(self._dupSpec, true).catch(function () {}); }, 400);
  };

  P._selectDups = function (d, spec, hidden) {
    var self = this, t = GCSV.t;
    return this.client.call('duplicates', { spec: spec, hiddenRows: hidden, rects: 'all', max: SELECT_PARTS }).then(function (r) {
      if (self.doc !== d || !r.runs.length) return null;
      self.grid.selectRects(rowRects(r.runs, d.info.colCount));
      if (r.parts > r.runs.length) return GCSV.alertDialog(self.d, t('dp.title'), t('dp.cut', { n: fmtN(r.rows), p: fmtN(r.parts), k: fmtN(r.runs.length) })).then(function () { return r; });
      self.status.flash(t('dp.selected', { r: fmtN(r.rows) }));
      return r;
    });
  };

  P._removeDups = function (d, spec, hidden, last) {
    var self = this, t = GCSV.t, which = last ? 'last' : 'first';
    return this.client.call('duplicates', { spec: spec, hiddenRows: hidden, rects: which, max: MAX_PARTS }).then(function (r) {
      if (self.doc !== d) return null;
      var n = r.rows - r.groups;
      var body = [GCSV.el(self.d, 'p', { 'data-role': 'dp-confirm', text: t('dp.confirm.' + which, { n: fmtN(n), g: fmtN(r.groups) }) })];
      if (self.grid.hiddenCols().length) body.push(GCSV.el(self.d, 'p', { text: t('dp.confirm.hidden') }));
      // el nombre de files i, si n'hi ha que no es veuen, quantes cel·les i on és la més llunyana
      return GCSV.modal({ doc: self.d, title: t('dp.confirm.title'), body: body.concat([GCSV.el(self.d, 'p', { class: 'muted', text: t('bulk.undoHint') })]), role: 'alertdialog', initial: '[data-value="cancel"]',
        buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: t('dp.confirm.ok', { n: fmtN(n) }), value: 'ok' }] }).done.then(function (v) {
        if (v !== 'ok' || self.doc !== d) return null;
        return r.parts > r.runs.length ? true : self._guardOffscreen(rowRects(r.runs, d.info.colCount), 'delete');
      }).then(function (ok) {
        if (!ok || self.doc !== d) return null;
        return self._structCall(d, 'dupRemove', { spec: spec, hiddenRows: hidden, last: last }, function () { return t('dp.removed', { n: fmtN(n) }); });
      });
    });
  };

  function rowRects(runs, cols) { return runs.map(function (p) { return { r0: p[0], r1: p[1], c0: 0, c1: cols - 1 }; }); }

  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
