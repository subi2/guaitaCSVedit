var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.5.0: files i columnes des de l'app. Cada operació és UNA operació del worker i UN pas de desfer.
  var P = GCSV.AppProto;
  function fmtN(n) { return GCSV.formatInt ? GCSV.formatInt(n) : String(n); }
  function count(iv) { return iv.reduce(function (a, p) { return a + p[1] - p[0] + 1; }, 0); }

  P._structCall = function (d, type, payload, done) {
    var self = this;
    return this.client.call(type, payload).then(function (res) {
      if (self.doc !== d) return null;
      self._applyUndo(res, false);
      if (res.structure && done) {
        var msg = done();
        if (res.dropped) msg += ' · ' + GCSV.t('bulk.dropped', { n: fmtN(res.dropped) });
        self.status.flash(msg);
      }
      return res;
    }, function (err) {
      if (err.message === 'cancelled' || self.doc !== d) return null;
      return self._showError(GCSV.t('err.edit.title'), err).then(function () { return null; });
    });
  };

  // Posa a la graella l'estructura nova (o l'anterior, en desfer) conservant mides i columnes ocultes.
  P._applyStructure = function (res) {
    var s = res.structure, d = this.doc, g = this.grid;
    if (!this._layouts || this._layoutsFor !== d) { this._layouts = {}; this._layoutsFor = d; }
    var rec = this._layouts[s.id], old = g.getLayout(), a = g.active;
    if (res.rowOrder || res.colOrder) {
      rec = this._layouts[s.id] = { before: old, after: null, rowOrder: res.rowOrder || null, colOrder: res.colOrder || null };
      rec.after = { rows: permuteSizes(old.rows, rec.rowOrder), cols: permuteSizes(old.cols, rec.colOrder), hidden: permute(old.hidden, rec.colOrder) };
      rec.hiddenRows = old.hiddenRows;
    }
    var turned = s.header !== undefined; // transposició (o el seu desfer)
    if (turned) { // la capçalera pot haver aparegut o desaparegut
      d.opts = Object.assign({}, d.opts, { headerRows: s.header ? 1 : 0 });
      d.tableHeader = s.header;
      if (d.format) d.format = Object.assign({}, d.format, { out: Object.assign({}, d.format.out, { header: s.header }) });
    }
    d.info = Object.assign({}, d.info, { rowCount: s.rowCount, colCount: s.colCount,
      columns: s.columns.map(function (c, i) { return { name: c.name, width: c.width, type: s.types[i].type, fmt: s.types[i].fmt }; }),
      irregularRows: 0, firstIrregular: null });
    this.rowViewer.close(true);
    this.tip.hide();
    var oldRows = old.hiddenRows, filters = this._filters || [];
    g.setTable(d.info);
    if (rec) {
      var lay = s.state === 'before' ? rec.before : rec.after;
      // les columnes ocultes són de la vista: es conserven les d'ara, portades a l'ordre nou
      var hidden = lay.hidden;
      if (!res.rowOrder && !res.colOrder) {
        hidden = s.state === 'after' ? permute(old.hidden, rec.colOrder) : unpermute(old.hidden, rec.colOrder, rec.before.hidden);
      }
      g.setLayout({ rows: lay.rows, cols: lay.cols, hidden: hidden });
      // filtre: les columnes canvien d'índex i les files amagades segueixen la seva fila
      if (filters.length) {
        var rows = oldRows, after = s.state === 'after';
        if (rec.colOrder) {
          var map = after ? inverse(rec.colOrder) : null;
          filters = filters.map(function (f) {
            if (f.op === 'dups') { // la clau segueix les seves columnes; si en falta alguna, el filtre ja no té sentit
              var cs = f.spec.cols.map(function (x) { return after ? map.get(x) : rec.colOrder[x]; });
              return cs.some(function (x) { return x === undefined || x < 0; }) ? null : Object.assign({}, f, { spec: Object.assign({}, f.spec, { cols: cs }) });
            }
            var c = after ? map.get(f.c) : rec.colOrder[f.c];
            return c === undefined || c < 0 ? null : Object.assign({}, f, { c: c });
          }).filter(Boolean);
        }
        if (rec.rowOrder) rows = after ? permute(oldRows, rec.rowOrder) : unpermute(oldRows, rec.rowOrder, rec.hiddenRows);
        this._setFilterState(filters, filters.length ? rows : []);
      }
    } else if (turned) {
      // mides, columnes ocultes i filtres eren de l'altra orientació
      this._setFilterState([], []);
    } else {
      g.setLayout(old); // canvi de nom: l'estructura no es mou
      if (filters.length) this._setFilterState(filters, oldRows);
    }
    if (s.rowCount) g.goTo(Math.min(a.r, s.rowCount - 1), Math.min(a.c, s.colCount - 1));
    this._updateContent();
    this._updateStatus();
    this._updateSelectionPanel();
    this._scheduleColumnInfo(g.active.c, true);
    if (turned) this._startInfer(d);
  };

  P.transposeDialog = function () {
    var self = this;
    if (!this.doc || !this.doc.info.colCount || this.busy) return Promise.resolve(null);
    return this._flushEdits().then(function () {
      var d = self.doc;
      if (!d) return null;
      var t = GCSV.t, el = GCSV.el, doc = self.d, info = d.info;
      var hasHeader = self.doc.tableHeader !== undefined ? self.doc.tableHeader : self.doc.opts.headerRows === 1;
      function check(role, label, on) {
        var box = el(doc, 'input', { type: 'checkbox', 'data-role': role });
        box.checked = on;
        return { box: box, row: el(doc, 'label', { class: 'gcsv-check' }, [box, el(doc, 'span', { text: label })]) };
      }
      var names = hasHeader ? check('trNames', t('tr.names'), true) : null, first = check('trFirst', t('tr.first'), true);
      var size = el(doc, 'p', { 'data-role': 'trSize' }), lost = el(doc, 'p', { class: 'muted', text: t('tr.lost') });
      var m = GCSV.modal({ doc: doc, title: t('tr.title'), body: [el(doc, 'p', { text: t('tr.warn') }), names && names.row, first.row, size, lost, el(doc, 'p', { class: 'muted', text: t('tr.note') })].filter(Boolean),
        initial: '[data-value="cancel"]', buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: t('tr.apply'), value: 'ok', primary: true }] });
      var ok = m.el.querySelector('[data-value="ok"]');
      function opts() { return { headerToColumn: !!names && names.box.checked, columnToHeader: first.box.checked }; }
      function sync() {
        var z = GCSV.transposeSize(info.rowCount, info.colCount, hasHeader, opts()), big = z.cols > GCSV.TRANSPOSE_MAX_COLS;
        size.textContent = t(big ? 'tr.tooBig' : 'tr.size', { r: fmtN(info.rowCount), c: fmtN(info.colCount), r2: fmtN(z.rows), c2: fmtN(z.cols), max: fmtN(GCSV.TRANSPOSE_MAX_COLS) })
          + (hasHeader && !opts().headerToColumn ? ' ' + t('tr.namesLost') : '');
        size.className = big ? 'gcsv-error' : '';
        ok.disabled = big || !z.cols;
      }
      if (names) names.box.addEventListener('change', sync);
      first.box.addEventListener('change', sync);
      sync();
      return m.done.then(function (v) {
        if (v !== 'ok' || self.doc !== d) return null;
        var o = opts();
        return self._bulk(function (dd) { return self._structCall(dd, 'transpose', o, function () { return GCSV.t('tr.done'); }); });
      });
    });
  };

  P._setFilterState = function (filters, hidden) {
    this._filters = filters;
    var fc = new Set();
    filters.forEach(function (f) { (f.op === 'dups' ? f.spec.cols : [f.c]).forEach(function (c) { fc.add(c); }); });
    this.grid.filteredCols = fc;
    this.grid.setHiddenRows(hidden);
    this._searchDirty();
    this._dupsDirty(false);
  };

  // Aplica els filtres (tots alhora). -> Promise<nombre de files visibles | null>
  P._applyFilters = function (filters) {
    var self = this, d = this.doc, prog = null;
    // 0.6.0: les expressions regulars s'avaluen al worker auxiliar i es poden cancel·lar (abans podien blocar el document)
    var ready = Promise.resolve(filters);
    if (d.info.rowCount && filters.some(function (f) { return f.op === 'regex'; })) {
      prog = this._progress(GCSV.t('filter.prog'), function () { self._cancelEval(); });
      ready = filters.reduce(function (p, f) {
        return p.then(function (out) {
          if (f.op !== 'regex') return out.concat([f]);
          if (!f.value) return out.concat([f]);
          return self._evalPre('find', { text: f.value, regex: true, matchCase: true }, [{ r0: 0, r1: d.info.rowCount - 1, c0: f.c, c1: f.c }]).then(function (pre) {
            return out.concat([Object.assign({}, f, { pre: pre[0] })]);
          });
        });
      }, Promise.resolve([]));
    }
    return ready.then(function (list) { return self.client.call('filter', { filters: list }); }).then(function (res) {
      if (prog) prog.close();
      if (self.doc !== d) return null;
      self._setFilterState(filters, res.hidden);
      var n = d.info.rowCount - self.grid.rows.hiddenCount();
      self._updateStatus();
      self._updateSelectionPanel();
      self.status.flash(filters.length ? GCSV.t('filter.done', { n: fmtN(n), total: fmtN(d.info.rowCount) }) : GCSV.t('filter.cleared'));
      return n;
    }, function (err) {
      if (prog) prog.close();
      if (err.message === 'cancelled' || self.doc !== d) return null;
      return self._showError(GCSV.t('filter.title'), err).then(function () { return null; });
    });
  };
  P.clearFilters = function () { return this.doc && !this.busy ? this._applyFilters([]) : Promise.resolve(null); };

  function select(doc, name, options, value) {
    var el = GCSV.el, s = el(doc, 'select', { class: 'gcsv-input', 'data-role': name, 'aria-label': GCSV.t('dlg.' + name) },
      options.map(function (o) { return el(doc, 'option', { value: String(o[0]), text: o[1] }); }));
    s.value = String(value);
    return s;
  }

  P.filterDialog = function () {
    var self = this;
    if (!this.doc || !this.doc.info.colCount || this.busy) return Promise.resolve(null);
    return this._flushEdits().then(function () {
      var d = self.doc;
      if (!d) return null;
      var c = self.grid.active.c;
      return self.client.call('uniqueValues', { c: c }).then(function (u) {
        if (self.doc !== d) return null;
        var t = GCSV.t, el = GCSV.el, doc = self.d;
        var cur = (self._filters || []).filter(function (f) { return f.c === c; })[0];
        var op = select(doc, 'filterOp', GCSV.FILTER_OPS.map(function (o) { return [o, t('filter.op.' + o)]; }), cur ? cur.op : 'contains');
        var text = el(doc, 'input', { type: 'text', class: 'gcsv-input', 'data-role': 'filterText', 'aria-label': t('dlg.filterText') });
        text.value = cur && cur.value !== undefined ? cur.value : '';
        var chosen = cur && cur.values ? new Set(cur.values) : null;
        var boxes = u.values.map(function (v) {
          var box = el(doc, 'input', { type: 'checkbox' });
          box.checked = !chosen || chosen.has(v[0]);
          return { box: box, value: v[0], row: el(doc, 'label', { class: 'gcsv-check' }, [box, el(doc, 'span', { text: (v[0] === '' ? t('grid.emptyCell') : v[0].slice(0, 120)) + ' (' + fmtN(v[1]) + ')' })]) };
        });
        function all(on) { boxes.forEach(function (b) { b.box.checked = on; }); }
        var bAll = el(doc, 'button', { type: 'button', text: t('filter.all') }), bNone = el(doc, 'button', { type: 'button', text: t('filter.none') });
        bAll.addEventListener('click', function () { all(true); });
        bNone.addEventListener('click', function () { all(false); });
        var list = el(doc, 'div', { 'data-role': 'filterList' }, [el(doc, 'div', null, [bAll, bNone]),
          el(doc, 'div', { class: 'gcsv-scroll gcsv-values' }, boxes.map(function (b) { return b.row; }))]);
        if (u.truncated) list.appendChild(el(doc, 'p', { class: 'muted', text: t('filter.truncated') }));
        function sync() { text.hidden = op.value !== 'contains' && op.value !== 'regex'; list.hidden = op.value !== 'values'; }
        op.addEventListener('change', sync); sync();
        var m = GCSV.modal({ doc: doc, title: t('filter.of', { name: self.grid.colName(c) }), body: [op, text, list, el(doc, 'p', { class: 'muted', text: t('filter.note') })],
          initial: '[data-role="filterOp"]', buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: t('filter.remove'), value: 'remove' }, { label: t('filter.apply'), value: 'ok', primary: true }] });
        text.addEventListener('keydown', function (e) {
          if (e.key !== 'Enter' || e.isComposing) return;
          e.preventDefault();
          m.el.querySelector('[data-value="ok"]').click();
        });
        return m.done.then(function (v) {
          if ((v !== 'ok' && v !== 'remove') || self.doc !== d) return null;
          var others = (self._filters || []).filter(function (f) { return f.c !== c; });
          if (v === 'remove') return self._applyFilters(others);
          var f = { c: c, op: op.value };
          if (f.op === 'contains' || f.op === 'regex') f.value = text.value;
          if (f.op === 'values') f.values = boxes.filter(function (b) { return b.box.checked; }).map(function (b) { return b.value; });
          return self._applyFilters(others.concat([f]));
        });
      });
    });
  };

  P.sortDialog = function () {
    var self = this;
    if (!this.doc || !this.doc.info.rowCount || this.busy) return Promise.resolve(null);
    var t = GCSV.t, el = GCSV.el, doc = this.d, g = this.grid, n = this.doc.info.colCount, cols = [];
    for (var c = 0; c < n; c++) cols.push([c, g.colName(c)]);
    var keys = [0, 1, 2].map(function (i) {
      var col = select(doc, 'sortCol', (i ? [[-1, t('sort.none')]] : []).concat(cols), i ? -1 : g.active.c);
      var dir = select(doc, 'sortDir', [['asc', t('sort.asc')], ['desc', t('sort.desc')]], 'asc');
      return { col: col, dir: dir, row: el(doc, 'div', { class: 'gcsv-sortrow' }, [el(doc, 'span', { text: t(i ? 'sort.then' : 'sort.by') }), col, dir]) };
    });
    var body = keys.map(function (k) { return k.row; });
    body.push(el(doc, 'p', { class: 'muted', text: t(g.rows.hiddenCount() ? 'sort.noteFiltered' : 'sort.note') }));
    var m = GCSV.modal({ doc: doc, title: t('sort.title'), body: body, initial: '[data-role="sortCol"]',
      buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: t('sort.apply'), value: 'ok', primary: true }] });
    return m.done.then(function (v) {
      if (v !== 'ok') return null;
      var list = keys.filter(function (k) { return +k.col.value >= 0; }).map(function (k) { return { c: +k.col.value, desc: k.dir.value === 'desc' }; });
      return self._bulk(function (d) {
        return self._structCall(d, 'sort', { keys: list }, function () { return GCSV.t('sort.done'); }).then(function (res) {
          if (res && !res.structure) self.status.flash(GCSV.t('sort.same'));
          return res;
        });
      });
    });
  };

  function inverse(order) {
    var m = new Map();
    for (var p = 0; p < order.length; p++) if (order[p] >= 0 && !m.has(order[p])) m.set(order[p], p);
    return m;
  }
  function permuteSizes(state, order) {
    if (!order) return state;
    var m = new Map(state.sizes), sizes = [];
    if (m.size) for (var p = 0; p < order.length; p++) if (m.has(order[p])) sizes.push([p, m.get(order[p])]);
    return { uniform: state.uniform, sizes: sizes };
  }
  function permute(hidden, order) {
    if (!order) return hidden;
    var h = new Set(hidden), out = [];
    for (var p = 0; p < order.length; p++) if (h.has(order[p])) out.push(p);
    return out;
  }
  function unpermute(hidden, order, before) {
    if (!order) return hidden;
    var kept = inverse(order), out = hidden.map(function (p) { return order[p]; }).filter(function (i) { return i >= 0; });
    before.forEach(function (i) { if (!kept.has(i)) out.push(i); });
    return out;
  }

  // Intervals de la selecció en aquest eix.
  P._selIv = function (axis) {
    var g = this.grid.getSelection();
    return (axis === 'rows' ? g.rows : g.cols).map(function (p) { return p.slice(); });
  };

  // Insereix tantes files o columnes com n'hi ha de seleccionades, abans o després de la selecció.
  P.insertItems = function (axis, after) {
    var self = this;
    if (this.doc && !this.doc.info.rowCount && axis === 'rows') return this._structDirect({ axis: axis, op: 'insert', at: 0, count: 1 }, 'struct.rows.inserted', 1);
    return this._bulk(function (d) {
      var iv = self._selIv(axis), n = count(iv), at = after ? iv[iv.length - 1][1] + 1 : iv[0][0];
      return self._structCall(d, 'structure', { axis: axis, op: 'insert', at: at, count: n }, function () { return GCSV.t('struct.' + axis + '.inserted', { n: fmtN(n) }); });
    });
  };
  // Amb totes les files esborrades no hi ha selecció: _bulk no serveix.
  P._structDirect = function (payload, key, n) {
    var self = this, d = this.doc;
    if (!d || this.busy) return Promise.resolve(null);
    return this._structCall(d, 'structure', payload, function () { return GCSV.t(key, { n: fmtN(n) }); }).then(function (res) {
      if (self.doc === d && res) self.grid.goTo(0, 0);
      return res;
    });
  };

  P.duplicateItems = function (axis) {
    var self = this;
    return this._bulk(function (d) {
      var iv = self._selIv(axis), n = count(iv);
      return self._structCall(d, 'structure', { axis: axis, op: 'duplicate', iv: iv }, function () { return GCSV.t('struct.' + axis + '.duplicated', { n: fmtN(n) }); });
    });
  };

  // Esborrar: amb l'avís de cel·les que no es veuen, com buidar o retallar.
  P.deleteItems = function (axis) {
    var self = this;
    return this._bulk(function (d) {
      var iv = self._selIv(axis), n = count(iv), info = d.info;
      if (axis === 'cols' && n >= info.colCount) { self.status.flash(GCSV.t('struct.lastCol')); return null; }
      var rects = iv.map(function (p) {
        return axis === 'rows' ? { r0: p[0], r1: p[1], c0: 0, c1: info.colCount - 1 } : { r0: 0, r1: info.rowCount - 1, c0: p[0], c1: p[1] };
      });
      return self._guardOffscreen(rects, 'delete').then(function (ok) {
        return ok && self.doc === d ? self._structCall(d, 'structure', { axis: axis, op: 'remove', iv: iv }, function () { return GCSV.t('struct.' + axis + '.deleted', { n: fmtN(n) }); }) : null;
      });
    });
  };

  P.moveItems = function (axis, iv, to) {
    var self = this;
    return this._bulk(function (d) {
      var n = count(iv), before = 0;
      iv.forEach(function (p) { before += Math.max(0, Math.min(p[1], to - 1) - p[0] + 1); });
      var at = to - before; // posició on queda el bloc
      return self._structCall(d, 'structure', { axis: axis, op: 'move', iv: iv, to: to }, function () { return GCSV.t('struct.' + axis + '.moved', { n: fmtN(n) }); }).then(function (res) {
        if (res && res.structure && self.doc === d) {
          var rc = d.info.rowCount, cc = d.info.colCount;
          self.grid.selectRects([axis === 'rows' ? { r0: at, r1: at + n - 1, c0: 0, c1: cc - 1 } : { r0: 0, r1: rc - 1, c0: at, c1: at + n - 1 }]);
        }
        return res;
      });
    });
  };

  P.hideColumns = function () {
    if (!this.doc || !this.doc.info.colCount) return;
    var list = new Set(this.grid.hiddenCols()), cols = this._selCols();
    cols.forEach(function (c) { list.add(c); });
    if (!this.grid.setHiddenCols(Array.from(list))) this.status.flash(GCSV.t('struct.lastVisible'));
    else this.status.flash(GCSV.t('struct.hidden', { n: fmtN(list.size) }));
  };

  P.renameColumn = function () {
    var self = this;
    if (!this.doc || !this.doc.info.colCount || this.busy) return Promise.resolve(null);
    if (this.doc.opts && this.doc.opts.headerRows === 0) { this.status.flash(GCSV.t('struct.noHeader')); return Promise.resolve(null); }
    return this._flushEdits().then(function () {
      var d = self.doc, t = GCSV.t, el = GCSV.el, doc = self.d;
      if (!d) return null;
      var c = self.grid.active.c, old = d.info.columns[c].name;
      var input = el(doc, 'input', { type: 'text', class: 'gcsv-input', 'data-role': 'rename', 'aria-label': t('struct.newName') });
      input.value = old == null ? '' : old;
      var m = GCSV.modal({ doc: doc, title: t('struct.rename'), body: [el(doc, 'p', { text: t('struct.newName') }), input], initial: '[data-role="rename"]',
        buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: t('struct.renameOk'), value: 'ok', primary: true }] });
      input.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault();
        m.el.querySelector('[data-value="ok"]').click();
      });
      input.select();
      return m.done.then(function (v) {
        if (v !== 'ok' || self.doc !== d) return null;
        return self._structCall(d, 'rename', { c: c, name: input.value }, function () { return t('struct.renamed'); });
      });
    });
  };
})();
