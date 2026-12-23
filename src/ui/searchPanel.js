var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.6.0: Cerca i substitueix (§5.9). El panell ocupa el lloc del panell dret (no tapa cap cel·la nova) i no és modal.
  //   new GCSV.SearchPanel(doc, {onInput(), onScope(), onRecapture(), onNext(dir), onSelectAll(), onGo(r, c), onReplace(),
  //     onReplaceAll(), onCancel(), onClose()})
  //     .el, .spec() -> {text, regex, matchCase, word, whole}, .by() (text de substitució), .scope() -> 'all'|'cols'|'sel'
  //     .setStatus(text, {error, busy}), .setEnabled(hi ha coincidències), .showList(items, total, colName), .renderTexts()
  // Una expressió regular s'avalua en un worker auxiliar: si es penja, es pot cancel·lar i el document no en depèn.
  var WIDTH = 300, LIST_MAX = 500, DELAY = 250, EDIT_DELAY = 400;
  var P = GCSV.AppProto;
  function fmtN(n) { return GCSV.formatInt ? GCSV.formatInt(n) : String(n); }
  function focus(n) { try { n.focus({ preventScroll: true }); } catch (e) { n.focus(); } }

  function SearchPanel(doc, on) {
    var el = GCSV.el, self = this;
    this.doc = doc; this.on = on;
    this._labels = [];
    function lab(key) { var s = el(doc, 'span'); self._labels.push([s, key]); return s; }
    function btn(role, key, fn, cls) {
      var b = el(doc, 'button', { type: 'button', class: 'sr-btn' + (cls ? ' ' + cls : ''), 'data-role': role }, [lab(key)]);
      b.addEventListener('click', fn);
      return b;
    }
    this.title = el(doc, 'h2', { class: 'sr-title' });
    this.close = el(doc, 'button', { type: 'button', class: 'rv-close', 'data-role': 'sr-close', text: '×' });
    this.close.addEventListener('click', on.onClose);
    this.text = el(doc, 'input', { type: 'text', class: 'gcsv-input mono', 'data-role': 'sr-text', spellcheck: 'false', autocomplete: 'off' });
    this.repl = el(doc, 'input', { type: 'text', class: 'gcsv-input mono', 'data-role': 'sr-by', spellcheck: 'false', autocomplete: 'off' });
    this.opts = {};
    var checks = ['regex', 'matchCase', 'word', 'whole'].map(function (k) {
      var b = self.opts[k] = el(doc, 'input', { type: 'checkbox', 'data-role': 'sr-' + k });
      b.addEventListener('change', on.onInput);
      return el(doc, 'label', { class: 'gcsv-check' }, [b, lab('sr.' + k)]);
    });
    this.scopeSel = el(doc, 'select', { class: 'gcsv-input', 'data-role': 'sr-scope' }, ['all', 'cols', 'sel'].map(function (v) { return el(doc, 'option', { value: v }); }));
    this.scopeSel.addEventListener('change', on.onScope);
    this.recapture = btn('sr-recapture', 'sr.recapture', on.onRecapture);
    this.status = el(doc, 'p', { class: 'sr-status', 'data-role': 'sr-status', role: 'status' });
    this.cancel = btn('sr-cancel', 'dlg.cancel', on.onCancel);
    this.prev = btn('sr-prev', 'cmd.findPrev', function () { on.onNext(-1); });
    this.next = btn('sr-next', 'cmd.findNext', function () { on.onNext(1); }, 'primary');
    this.all = btn('sr-all', 'sr.selectAll', on.onSelectAll);
    this.one = btn('sr-replace', 'sr.replace', on.onReplace);
    this.every = btn('sr-replace-all', 'sr.replaceAll', on.onReplaceAll);
    this.list = el(doc, 'ul', { class: 'sr-list', 'data-role': 'sr-list' });
    this.more = el(doc, 'p', { class: 'muted sr-more' });
    this.text.addEventListener('input', on.onInput);
    function keys(inp, enter) {
      inp.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter' || e.isComposing || e.ctrlKey || e.metaKey) return;
        e.preventDefault();
        enter(e);
      });
    }
    keys(this.text, function (e) { on.onNext(e.shiftKey ? -1 : 1); });
    keys(this.repl, function () { on.onReplace(); });
    this.el = el(doc, 'section', { class: 'gcsv-search', 'data-role': 'search', hidden: true }, [
      el(doc, 'div', { class: 'sr-head' }, [this.title, this.close]),
      el(doc, 'div', { class: 'sr-body' }, [this.text].concat(el(doc, 'div', { class: 'sr-checks' }, checks), this.scopeSel, this.recapture,
        el(doc, 'div', { class: 'sr-row' }, [this.prev, this.next]), this.status, this.cancel,
        el(doc, 'div', { class: 'sr-repl' }, [this.repl, el(doc, 'div', { class: 'sr-row' }, [this.one, this.every])]),
        this.all, this.list, this.more)),
    ]);
    this.el.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); on.onClose(); }
    });
    this.cancel.hidden = true;
    this.setEnabled(false);
    this.renderTexts();
  }
  SearchPanel.WIDTH = WIDTH;
  SearchPanel.prototype.spec = function () {
    var o = this.opts;
    return { text: this.text.value, regex: o.regex.checked, matchCase: o.matchCase.checked, word: o.word.checked, whole: o.whole.checked };
  };
  SearchPanel.prototype.by = function () { return this.repl.value; };
  SearchPanel.prototype.scope = function () { return this.scopeSel.value; };
  SearchPanel.prototype.setStatus = function (text, o) {
    o = o || {};
    this.status.textContent = text;
    this.status.classList.toggle('gcsv-error', !!o.error);
    this.cancel.hidden = !o.busy;
  };
  SearchPanel.prototype.setEnabled = function (on) {
    [this.prev, this.next, this.all, this.one, this.every].forEach(function (b) { b.disabled = !on; });
  };
  SearchPanel.prototype.showList = function (items, total, colName) {
    var el = GCSV.el, doc = this.doc, self = this;
    this.list.textContent = '';
    items.forEach(function (x) {
      var b = el(doc, 'button', { type: 'button', class: 'sr-item' }, [el(doc, 'span', { class: 'sr-pos', text: fmtN(x[0] + 1) + ' · ' + colName(x[1]) }),
        el(doc, 'span', { class: 'sr-val', text: x[2] === '' ? GCSV.t('grid.emptyCell') : x[2] })]);
      b.addEventListener('click', function () { self.on.onGo(x[0], x[1]); });
      self.list.appendChild(el(doc, 'li', null, [b]));
    });
    this.more.textContent = total > items.length ? GCSV.t('sr.more', { n: fmtN(items.length) }) : '';
  };
  SearchPanel.prototype.renderTexts = function () {
    var t = GCSV.t;
    this.el.setAttribute('aria-label', t('sr.title'));
    this.title.textContent = t('sr.title');
    this.close.setAttribute('aria-label', t('dlg.close'));
    this.close.title = t('dlg.close');
    this.text.setAttribute('aria-label', t('sr.text')); this.text.placeholder = t('sr.text');
    this.repl.setAttribute('aria-label', t('sr.by')); this.repl.placeholder = t('sr.by');
    this.scopeSel.setAttribute('aria-label', t('sr.scope'));
    Array.prototype.forEach.call(this.scopeSel.options, function (o) { o.textContent = t('scope.' + o.value); });
    this.list.setAttribute('aria-label', t('sr.list'));
    this._labels.forEach(function (l) { l[0].textContent = t(l[1]); });
  };

  // --- worker auxiliar per a les expressions regulars ---
  P._scratchClient = function () {
    if (!this._scratch) this._scratch = new GCSV.WorkerClient(this._workerFactory);
    return this._scratch;
  };
  // Avalua spec sobre els textos diferents de rects. -> Promise<[{c, ids, out}]>; rebutja amb 'cancelled' si s'atura.
  P._evalPre = function (kind, spec, rects) {
    var self = this;
    this._cancelEval();
    var token = this._evalToken = {};
    return this.client.call('texts', { rects: rects }).then(function (res) {
      if (res.cancelled || self._evalToken !== token) throw new Error('cancelled');
      var p = self._scratchClient().call('evalText', { kind: kind, spec: spec, lists: res.cols.map(function (x) { return x.texts; }) });
      token.id = p.id;
      return p.then(function (r) {
        if (self._evalToken === token) self._evalToken = null;
        return res.cols.map(function (x, i) { return { c: x.c, ids: x.ids, out: r.out[i] }; });
      });
    });
  };
  P._cancelEval = function () {
    var token = this._evalToken;
    this._evalToken = null;
    if (token && token.id && this._scratch) this._scratch.cancel(token.id); // acaba el worker auxiliar i en crea un de nou
  };
  // Atura la cerca o la previsualització en curs (la que faci servir la taula i l'auxiliar).
  P._cancelScan = function () {
    this._cancelEval();
    if (this.doc) this.client.call('cancelScan').catch(function () {});
  };

  // --- cerca ---
  P._searchOpen = function () { return !!this.search && !this.search.el.hidden; };

  P._buildSearch = function () {
    var self = this;
    this.search = new SearchPanel(this.d, {
      onInput: function () { self._searchSoon(DELAY); },
      onScope: function () { self._captureScope(); self._runSearch(); },
      onRecapture: function () { self._captureScope(); self._runSearch(); },
      onNext: function (dir) { self.findNext(dir); },
      onSelectAll: function () { self.selectFound(); },
      onGo: function (r, c) { if (self.doc) { self.grid.goTo(r, c); self._srFresh = false; } },
      onReplace: function () { self.replaceOne(); },
      onReplaceAll: function () { self.replaceAll(); },
      onCancel: function () { self._srSeq++; self._cancelScan(); self._srBusy = false; self.search.setStatus(GCSV.t('sr.cancelled')); },
      onClose: function () { self.closeSearch(); },
    });
    this.root.appendChild(this.search.el);
  };

  P.openSearch = function (replace) {
    if (!this.doc || !this.doc.info.colCount || GCSV.isModalOpen(this.d)) return;
    if (!this.search) this._buildSearch();
    var was = this._searchOpen(), s = this.search;
    s.el.hidden = false;
    this.panel.el.hidden = true;
    if (!was) { this._captureScope(); this._layout(); if (s.spec().text) this._runSearch(); }
    var tg = replace && s.spec().text ? s.repl : s.text;
    focus(tg);
    tg.select();
  };

  P.closeSearch = function (keepFocus) {
    if (!this._searchOpen()) return;
    this._srSeq++;
    clearTimeout(this._srTimer);
    this._cancelScan();
    this._srBusy = false; this._sr = null;
    this.search.el.hidden = true;
    this.panel.el.hidden = false;
    this.search.showList([], 0);
    this.search.setEnabled(false);
    this.search.setStatus('');
    if (this.doc) { this.client.call('searchClear').catch(function () {}); this.grid.invalidate(); }
    this._layout();
    if (!keepFocus) focus(this.canvas);
  };

  // «Selecció» i «Columnes seleccionades» són les del moment de triar-ho: anar a una coincidència canvia la selecció.
  P._captureScope = function () {
    var g = this.grid, v = this.search.scope(), last = this.doc.info.rowCount - 1;
    this._srScope = v === 'all' ? null : v === 'sel' ? g.getSelection().rects.slice()
      : g.getSelection().cols.map(function (iv) { return { r0: 0, r1: last, c0: iv[0], c1: iv[1] }; });
    this.search.recapture.hidden = v === 'all';
  };

  // Rectangles d'un abast, només amb les files i les columnes que es veuen (sense les filtrades ni les ocultes).
  P._visibleScope = function (rects) {
    var hidden = this.grid.hiddenCols(), out = [];
    if (hidden.length) {
      var h = new Set(hidden);
      rects.forEach(function (q) {
        for (var c = q.c0, st = -1; c <= q.c1 + 1; c++) {
          if (c <= q.c1 && !h.has(c)) { if (st < 0) st = c; } else if (st >= 0) { out.push({ r0: q.r0, r1: q.r1, c0: st, c1: c - 1 }); st = -1; }
        }
      });
      rects = out;
    }
    return this.grid.visibleRects(rects);
  };
  P._searchRects = function () {
    var i = this.doc.info;
    if (this.search.scope() !== 'all' && !this._srScope) return null; // l'estructura ha canviat: cal tornar a triar l'abast
    if (!i.rowCount) return [];
    return this._visibleScope(this._srScope || [{ r0: 0, r1: i.rowCount - 1, c0: 0, c1: i.colCount - 1 }]);
  };

  P._searchSoon = function (ms) {
    var self = this;
    clearTimeout(this._srTimer);
    this._sr = null;
    this._srTimer = setTimeout(function () { if (self._searchOpen() && self.doc) self._runSearch(); }, ms);
  };
  // Han canviat les dades, el filtre o les columnes ocultes. structure: files o columnes han canviat de lloc.
  P._searchDirty = function (structure) {
    if (!this._searchOpen() || !this.doc) return;
    if (structure && this._srScope) this._srScope = null;
    if (this.search.spec().text) this._searchSoon(EDIT_DELAY);
  };

  // -> Promise<{cells, rows, cols} | null>
  P._runSearch = function () {
    var self = this, d = this.doc, s = this.search, t = GCSV.t, my = this._srSeq = (this._srSeq || 0) + 1, spec = s.spec(), rects;
    clearTimeout(this._srTimer);
    this._sr = null; this._srFresh = true;
    this._cancelScan();
    function none(text, error) {
      self._srBusy = false;
      s.setStatus(text, { error: error }); s.setEnabled(false); s.showList([], 0);
      self.client.call('searchClear').catch(function () {});
      self.grid.invalidate();
      return Promise.resolve(null);
    }
    if (!spec.text) return none('');
    try { GCSV.compileSearch(spec); } catch (e) { return none(t('sr.badRegex', { msg: e.message }), true); }
    rects = this._searchRects();
    if (!rects) return none(t('sr.scopeLost'), true);
    if (!rects.length) return none(t('sr.none'));
    if (rects.length > 200000) return none(t('filter.tooMany'), true);
    this._srBusy = true;
    s.setStatus(t('sr.busy'), { busy: true });
    var ready = spec.regex ? this._evalPre('find', spec, rects).then(function (pre) { return { rects: rects, pre: pre }; }) : Promise.resolve({ rects: rects, find: spec });
    return ready.then(function (m) { return my === self._srSeq ? self.client.call('search', m) : null; }).then(function (res) {
      if (!res || res.cancelled || my !== self._srSeq || self.doc !== d) return null;
      return self.client.call('searchList', { max: LIST_MAX }).then(function (l) {
        if (my !== self._srSeq || self.doc !== d) return null;
        self._srBusy = false;
        self._sr = res;
        self.grid.invalidate();
        s.setEnabled(res.cells > 0);
        s.setStatus(!res.cells ? t('sr.none') : t(res.cells === 1 ? 'sr.found1' : 'sr.found', { n: fmtN(res.cells) }));
        s.showList(l.items, res.cells, function (c) { return self.grid.colName(c); });
        return res;
      });
    }).catch(function (err) {
      if (my !== self._srSeq || self.doc !== d) return null;
      self._srBusy = false;
      s.setStatus(err.message === 'cancelled' ? t('sr.cancelled') : t('err.detail', { msg: err.message }), { error: err.message !== 'cancelled' });
      return null;
    });
  };

  // Cerca al dia: la que hi ha o, si el text o les dades acaben de canviar, una de nova.
  P._freshSearch = function () { return this._sr ? Promise.resolve(this._sr) : this._runSearch(); };

  P.findNext = function (dir) {
    var self = this, d = this.doc;
    if (!d) return Promise.resolve(null);
    if (!this._searchOpen()) this.openSearch(false);
    if (!this._searchOpen() || !this.search.spec().text) return Promise.resolve(null);
    return this._freshSearch().then(function (res) {
      if (!res || !res.cells || self.doc !== d) return null;
      var a = self.grid.active, inclusive = !!self._srFresh;
      return self.client.call('searchNext', { r: a.r, c: a.c, dir: dir < 0 ? -1 : 1, inclusive: inclusive }).then(function (x) {
        if (x.none || self.doc !== d) return null;
        self._srFresh = false;
        self.grid.goTo(x.r, x.c);
        self.search.setStatus(GCSV.t(x.wrapped ? 'sr.atWrapped' : 'sr.at', { i: fmtN(x.index), n: fmtN(x.cells) }));
        return x;
      });
    });
  };

  P.selectFound = function () {
    var self = this, d = this.doc, t = GCSV.t;
    if (!d || !this._searchOpen()) return Promise.resolve(null);
    return this._freshSearch().then(function (res) {
      if (!res || !res.cells) return null;
      return self.client.call('searchRects', { max: 20000 }).then(function (x) {
        if (self.doc !== d || x.cancelled || !x.rects.length) return null;
        self.grid.selectRects(x.rects);
        focus(self.canvas);
        if (x.truncated) return GCSV.alertDialog(self.d, t('sr.title'), t('sr.cut', { n: fmtN(x.cells), p: fmtN(x.parts), k: fmtN(x.rects.length) })).then(function () { return x; });
        self.status.flash(t(x.cells === 1 ? 'sr.selected1' : 'sr.selected', { n: fmtN(x.cells) }));
        return x;
      });
    });
  };

  // --- operacions de text amb previsualització (substituir i neteja) ---
  // spec d'una operació -> {spec} o, si porta una expressió regular de l'usuari, {pre} avaluat a part.
  P._mapPayload = function (spec, rects) {
    if (!spec.find || !spec.find.regex) return Promise.resolve({ spec: spec });
    return this._evalPre('map', spec, rects).then(function (pre) { return { pre: pre }; });
  };
  // o = {title, ok, action (clau de bulk.ok / bulk.prog / bulk.done), fields, spec(), rects(spec), initial, note}. Dins de _bulk.
  P._mapFlow = function (d, o) {
    var self = this, ready = null;
    return GCSV.openMapDialog(this.d, { title: o.title, ok: o.ok, fields: o.fields, note: o.note, initial: o.initial, spec: o.spec,
      colName: function (c) { return self.grid.colName(c); }, cancel: function () { self._cancelScan(); },
      preview: function (spec) {
        var rects = o.rects(spec);
        if (!rects.length) return Promise.resolve({ change: 0, same: 0, examples: [], rects: [] });
        if (rects.length > 200000) return Promise.reject(new Error(GCSV.t('filter.tooMany')));
        if (spec.fill) { // 0.7.0: depèn de la posició: s'aplica sobre tot l'abast, no només on canvia
          var pl = { rects: rects, fill: spec.fill, hiddenRows: self.grid.getLayout().hiddenRows };
          return self.client.call('fillPreview', pl).then(function (res) { ready = pl; return res; });
        }
        return self._mapPayload(spec, rects).then(function (map) {
          return self.client.call('mapPreview', { rects: rects, map: map }).then(function (res) { ready = { map: map, rects: rects }; return res; });
        });
      } }).then(function (v) {
      if (!v || self.doc !== d) return null;
      // l'avís i l'operació són exactament sobre les cel·les que canvien; si són massa trams, sobre tot l'abast (el
      // diàleg ja n'ha dit el nombre i no poden ser totes a la pantalla)
      var exact = !v.res.truncated, rects = exact ? v.res.rects : ready.rects;
      return (exact ? self._guardOffscreen(rects, o.action) : Promise.resolve(true)).then(function (ok) {
        return ok && self.doc === d ? self._runRegion(ready.fill ? ready : { rects: rects, map: ready.map }, o.action) : null;
      });
    });
  };

  P._replaceSpec = function () { return { op: 'replace', find: this.search.spec(), by: this.search.by() }; };

  // Substitueix a la cel·la activa si és una coincidència i va a la següent; si no ho és, només hi va.
  P.replaceOne = function () {
    var self = this;
    if (!this.doc || !this._searchOpen() || !this.search.spec().text) return Promise.resolve(null);
    if (this._srFresh || !this._sr) return this.findNext(1); // primer es veu què es canviarà
    var a = this.grid.active;
    return this.client.call('searchNext', { r: a.r, c: a.c, dir: 1, inclusive: true }).then(function (x) {
      if (x.none) return null;
      if (x.r !== a.r || x.c !== a.c) return self.findNext(1);
      return self._bulk(function (d) {
        var rects = [{ r0: a.r, r1: a.r, c0: a.c, c1: a.c }];
        return self._mapPayload(self._replaceSpec(), rects).then(function (map) { return self.doc === d ? self._runRegion({ rects: rects, map: map }, 'replace') : null; });
      }).then(function (res) {
        return self._runSearch().then(function () { self._srFresh = false; return self.findNext(1); }).then(function () { return res; });
      });
    });
  };

  P.replaceAll = function () {
    var self = this, t = GCSV.t;
    if (!this.doc || !this._searchOpen() || !this.search.spec().text) return Promise.resolve(null);
    var spec = this._replaceSpec();
    clearTimeout(this._srTimer);
    return this._bulk(function (d) {
      var rects = self._searchRects();
      if (!rects) return null;
      return self._mapFlow(d, { title: t('sr.replaceTitle', { a: spec.find.text, b: spec.by }), ok: t('bulk.ok.replace'), action: 'replace',
        spec: function () { return spec; }, rects: function () { return rects; } });
    }).then(function (res) { if (self._searchOpen()) self._searchSoon(0); return res; });
  };

  GCSV.SearchPanel = SearchPanel;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
