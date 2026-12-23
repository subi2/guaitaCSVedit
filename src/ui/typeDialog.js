var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.4.0: diàlegs dels tipus de columna (§5.6). Només nodes DOM amb text (cap innerHTML amb dades).
  //
  //   GCSV.fmtLabel(type, fmt) -> text curt del format («decimal: coma · milers: punt», «dd/mm/aaaa», «sí / no»)
  //   GCSV.openTypeDialog(doc, o) -> Promise<{type, fmt} | null>          Columnes › Tipus i format…, clic a l'etiqueta
  //     o = {type, fmt, name (columna de la comprovació), n (columnes a les quals s'aplica),
  //          suggest(type) -> Promise<fmt>, check(type, fmt) -> Promise<{invalid, values}>}
  //     En canviar de tipus es proposa el format que més valors encaixa (suggest); en canviar el tipus o el format
  //     es diu quantes cel·les de la columna quedarien invàlides (check).
  //   GCSV.openNormalizeDialog(doc, o) -> Promise<{ctype, source, target} | null>   Columnes › Normalitza el format…
  //     És la confirmació: lectura de l'origen (corregible, amb avís si és ambigua), destinació, quantes cel·les es
  //     reescriuen, quantes invàlides i amb zeros inicials no es toquen, i 3 exemples reals (vegeu més avall).

  var SEP_KEY = { '': 'sep.none', '.': 'sep.dot', ',': 'sep.comma', ' ': 'sep.space' };

  function pairLabel(k) { var p = GCSV.BOOL_PAIRS[k]; return p ? p[0] + ' / ' + p[1] : k; }

  function fmtLabel(type, fmt) {
    var t = GCSV.t;
    if (!fmt || type === 'text') return '';
    if (type === 'integer') return t('fmt.thou', { v: t(SEP_KEY[fmt.thou]) });
    if (type === 'decimal') return t('fmt.dec', { v: t(SEP_KEY[fmt.dec]) }) + ' · ' + t('fmt.thou', { v: t(SEP_KEY[fmt.thou]) });
    if (type === 'datetime') return t('fmt.date.' + fmt.date);
    return pairLabel(fmt.pair);
  }

  var uid = 0;
  function select(doc, role, label, options, value) {
    var el = GCSV.el, id = 'gcsv-fmt' + (++uid);
    var s = el(doc, 'select', { id: id, 'data-role': role });
    options.forEach(function (o) { s.appendChild(el(doc, 'option', { value: o[0], text: o[1] })); });
    s.value = value;
    return { wrap: el(doc, 'div', { class: 'td-field' }, [el(doc, 'label', { for: id, text: label }), s]), sel: s };
  }

  // Controls de format d'un tipus. target: inclou ISO 8601 amb «T» a les dates. -> {el, get(), onChange}
  function formatFields(doc, type, fmt, target, onChange) {
    var t = GCSV.t, el = GCSV.el, box = el(doc, 'div', { class: 'td-fmt', 'data-role': 'fmt-fields' }), get;
    fmt = fmt || GCSV.defaultFormat(type) || {};
    var sepOpts = GCSV.THOU_SEPS.map(function (v) { return [v, t(SEP_KEY[v])]; });
    if (type === 'integer') {
      var th = select(doc, 'fmt-thou', t('fmt.label.thou'), sepOpts, fmt.thou);
      box.appendChild(th.wrap);
      get = function () { return { thou: th.sel.value }; };
    } else if (type === 'decimal') {
      var dc = select(doc, 'fmt-dec', t('fmt.label.dec'), [['.', t('sep.dot')], [',', t('sep.comma')]], fmt.dec);
      var th2 = select(doc, 'fmt-thou', t('fmt.label.thou'), sepOpts, fmt.thou);
      // el separador de milers no pot ser el decimal
      var sync = function () {
        Array.prototype.forEach.call(th2.sel.options, function (o) { o.disabled = o.value === dc.sel.value; });
        if (th2.sel.value === dc.sel.value) th2.sel.value = '';
      };
      dc.sel.addEventListener('change', sync);
      sync();
      box.appendChild(dc.wrap); box.appendChild(th2.wrap);
      get = function () { return { dec: dc.sel.value, thou: th2.sel.value }; };
    } else if (type === 'datetime') {
      var dates = GCSV.DATE_FORMATS.concat(target ? ['iso'] : []);
      var dt = select(doc, 'fmt-date', t('fmt.label.date'), dates.map(function (v) { return [v, t('fmt.date.' + v)]; }), fmt.date);
      box.appendChild(dt.wrap);
      get = function () { return { date: dt.sel.value }; };
    } else if (type === 'boolean') {
      var keys = Object.keys(GCSV.BOOL_PAIRS);
      var pr = select(doc, 'fmt-pair', t('fmt.label.pair'), keys.map(function (k) { return [k, pairLabel(k)]; }), fmt.pair);
      box.appendChild(pr.wrap);
      get = function () { return { pair: pr.sel.value }; };
    } else {
      box.appendChild(el(doc, 'p', { class: 'muted', text: t('td.noFormat') }));
      get = function () { return null; };
    }
    box.addEventListener('change', function () { if (onChange) onChange(); });
    return { el: box, get: get };
  }

  function openTypeDialog(doc, o) {
    var t = GCSV.t, el = GCSV.el, type = o.type || 'text', fmt = o.fmt || null, seq = 0;
    var group = el(doc, 'div', { class: 'td-types', role: 'radiogroup', 'aria-label': t('td.type'), 'data-role': 'type-radios' });
    var gname = 'gcsv-type' + (++uid);
    GCSV.TYPES.forEach(function (ty) {
      var id = gname + '-' + ty;
      var r = el(doc, 'input', { type: 'radio', name: gname, id: id, value: ty, 'data-role': 'type-radio' });
      r.checked = ty === type;
      group.appendChild(el(doc, 'label', { for: id, class: 'td-type' }, [r, ' ' + t('type.' + ty) + ' ', el(doc, 'span', { class: 'td-tag mono', text: GCSV.TYPE_LABEL[ty] })]));
    });
    var host = el(doc, 'div', { class: 'td-fmt-host' });
    var check = el(doc, 'p', { class: 'td-check', 'data-role': 'type-check', 'aria-live': 'polite' });
    var fields = null;
    function runCheck() {
      var my = ++seq, f = fields.get();
      if (type === 'text' || !o.check) { check.textContent = type === 'text' ? t('td.textNote') : ''; return; }
      check.textContent = t('td.checking');
      o.check(type, f).then(function (r) {
        if (my !== seq) return;
        var fmtN = GCSV.formatInt || String;
        check.textContent = r.invalid ? t('td.check', { n: fmtN(r.invalid), m: fmtN(r.values), name: o.name }) : t('td.check0', { name: o.name });
      }, function () { if (my === seq) check.textContent = ''; });
    }
    function render() {
      host.textContent = '';
      fields = formatFields(doc, type, fmt, false, runCheck);
      host.appendChild(el(doc, 'h3', { class: 'td-h', text: t('td.format') }));
      host.appendChild(fields.el);
      runCheck();
    }
    group.addEventListener('change', function (e) {
      var ty = e.target && e.target.value;
      if (!ty || ty === type) return;
      type = ty;
      if (type === 'text') { fmt = null; render(); return; }
      fmt = GCSV.defaultFormat(type);
      render();
      var my = ++seq;
      Promise.resolve(o.suggest ? o.suggest(type) : null).then(function (f) {
        if (my !== seq || type !== ty || !f) return;
        fmt = f; render();
      }, function () { /* es queda el format per defecte */ });
    });
    render();
    var body = [el(doc, 'h3', { class: 'td-h', text: t('td.type') }), group, host, check];
    if (o.n > 1) body.push(el(doc, 'p', { class: 'muted', 'data-role': 'type-multi', text: t('td.multi', { n: GCSV.formatInt ? GCSV.formatInt(o.n) : o.n, name: o.name }) }));
    body.push(el(doc, 'p', { class: 'muted', text: t('td.note') }));
    var title = o.n > 1 ? t('td.titleN', { n: GCSV.formatInt ? GCSV.formatInt(o.n) : o.n }) : t('td.title', { name: o.name });
    var m = GCSV.modal({ doc: doc, title: title, body: body, className: 'gcsv-typedlg', initial: 'input[type="radio"]:checked',
      buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: t('td.ok'), value: 'ok', primary: true }] });
    m.el.setAttribute('data-role', 'type-dialog');
    return m.done.then(function (v) { return v === 'ok' ? { type: type, fmt: type === 'text' ? null : fields.get() } : null; });
  }

  // Revisió 0.4.0 (I1, I2). o = {type, fmt, names, readings: {n, readings: [{type, fmt, fits}]} (lectures de
  // l'origen de la primera columna, del worker), preview(spec) -> Promise<recomptes>}. spec = {ctype, source, target}:
  // com es llegeix l'origen (es pot corregir: dd/mm o mm/dd, «1.500» com a enter de milers o com a decimal) i el
  // format de destinació. Es diu quan la lectura és ambigua (una altra encaixa amb els mateixos valors). Els zeros
  // inicials es conserven tret que es marqui «Treu els zeros inicials». -> Promise<spec | null>
  function readingLabel(type, fmt) { return GCSV.t('type.' + type) + ' · ' + fmtLabel(type, fmt); }
  function openNormalizeDialog(doc, o) {
    var t = GCSV.t, el = GCSV.el, seq = 0, fmtN = GCSV.formatInt || String;
    var names = o.names.slice(0, 5).map(function (n) { return '«' + n + '»'; }).join(', ') + (o.names.length > 5 ? ' ' + t('panel.selMore', { n: fmtN(o.names.length - 5) }) : '');
    var rd = o.readings || { n: 0, readings: [] }, key = function (ty, f) { return ty + ' ' + JSON.stringify(f); };
    var cur = { type: o.type, fmt: o.fmt }, curKey = key(cur.type, cur.fmt), list = rd.readings.slice();
    if (!list.some(function (r) { return key(r.type, r.fmt) === curKey; })) list.unshift({ type: cur.type, fmt: cur.fmt, fits: 0 });
    var curFits = (list.filter(function (r) { return key(r.type, r.fmt) === curKey; })[0] || {}).fits || 0;
    // es mostren la lectura actual i les que encaixen amb algun valor, de més a menys
    list = list.filter(function (r) { return r.fits > 0 || key(r.type, r.fmt) === curKey; }).sort(function (a, b) { return b.fits - a.fits; });
    var srcId = 'gcsv-nsrc' + (++uid);
    var srcSel = el(doc, 'select', { id: srcId, 'data-role': 'norm-source' });
    list.forEach(function (r, i) {
      srcSel.appendChild(el(doc, 'option', { value: String(i), text: readingLabel(r.type, r.fmt) + ' — ' + t('nd.fits', { n: fmtN(r.fits), m: fmtN(rd.n) }) }));
    });
    srcSel.value = String(list.findIndex(function (r) { return key(r.type, r.fmt) === curKey; }));
    var others = list.filter(function (r) { return key(r.type, r.fmt) !== curKey && r.fits > 0 && r.fits >= curFits; });
    var amb = others.length ? el(doc, 'p', { class: 'nd-amb', 'data-role': 'norm-ambiguous', text: t('nd.ambiguous', { others: others.map(function (r) { return readingLabel(r.type, r.fmt); }).join('; ') }) }) : null;
    var counts = el(doc, 'div', { class: 'nd-counts', 'data-role': 'norm-counts', 'aria-live': 'polite' });
    var examples = el(doc, 'ul', { class: 'nd-examples mono', 'data-role': 'norm-examples' });
    var stripBox = el(doc, 'input', { type: 'checkbox', 'data-role': 'norm-strip', id: srcId + '-strip' });
    var stripWrap = el(doc, 'p', { class: 'nd-strip', 'data-role': 'norm-strip-wrap', hidden: true }, [stripBox, ' ', el(doc, 'label', { for: srcId + '-strip', text: t('nd.strip') })]);
    var host = el(doc, 'div'), fields = null, fieldsType = null, okBtn = null;
    function source() { return list[+srcSel.value] || list[0]; }
    function spec() {
      var src = source(), target = fields.get();
      if (target && (src.type === 'integer' || src.type === 'decimal')) target.stripZeros = stripBox.checked;
      return { ctype: src.type, source: src.fmt, target: target };
    }
    function renderTarget() {
      var src = source();
      if (fields && fieldsType === src.type) return;
      var init = src.type === o.type ? o.fmt : src.fmt;
      fields = formatFields(doc, src.type, init, true, refresh);
      fieldsType = src.type;
      host.textContent = '';
      host.appendChild(fields.el);
    }
    function line(role, text) { counts.appendChild(el(doc, 'p', { 'data-role': role, text: text })); }
    function refresh() {
      var my = ++seq;
      counts.textContent = ''; examples.textContent = '';
      line('norm-loading', t('nd.loading'));
      if (okBtn) okBtn.disabled = true;
      Promise.resolve(o.preview(spec())).then(function (r) {
        if (my !== seq) return;
        counts.textContent = '';
        line('norm-change', t('nd.counts', { change: fmtN(r.change), same: fmtN(r.same) }));
        if (r.invalid) line('norm-invalid', t('nd.invalid', { n: fmtN(r.invalid) }));
        var lead = r.lead0 || 0, skip = r.skip - lead;
        stripWrap.hidden = !(lead > 0 || stripBox.checked);
        if (lead) line('norm-lead0', t('nd.lead0', { n: fmtN(lead), ex: (r.leadExamples || []).join(', ') }));
        if (skip > 0) line('norm-skip', t('nd.skip', { n: fmtN(skip) }));
        r.examples.forEach(function (ex) { examples.appendChild(el(doc, 'li', { text: ex[0] + '  →  ' + ex[1] })); });
        if (okBtn) okBtn.disabled = false;
      }, function (err) {
        if (my !== seq) return;
        counts.textContent = '';
        line('norm-error', t('err.detail', { msg: err && err.message ? err.message : String(err) }));
      });
    }
    srcSel.addEventListener('change', function () { renderTarget(); refresh(); });
    stripBox.addEventListener('change', refresh);
    renderTarget();
    var body = [
      el(doc, 'p', { 'data-role': 'norm-cols', text: t('nd.cols', { type: t('type.' + o.type), names: names }) }),
      el(doc, 'h3', { class: 'td-h' }, [el(doc, 'label', { for: srcId, text: t('nd.source') })]), srcSel, amb,
      el(doc, 'h3', { class: 'td-h', text: t('nd.target') }), host,
      counts, stripWrap, el(doc, 'h3', { class: 'td-h', text: t('nd.examples') }), examples,
      el(doc, 'p', { class: 'muted', text: t('nd.note') }),
    ];
    var m = GCSV.modal({ doc: doc, title: t('nd.title'), body: body, className: 'gcsv-typedlg', role: 'dialog', initial: 'select',
      buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: t('nd.ok'), value: 'ok', primary: true }] });
    m.el.setAttribute('data-role', 'normalize-dialog');
    okBtn = m.el.querySelector('[data-value="ok"]');
    refresh();
    return m.done.then(function (v) { return v === 'ok' ? spec() : null; });
  }

  GCSV.fmtLabel = fmtLabel;
  GCSV.openTypeDialog = openTypeDialog;
  GCSV.openNormalizeDialog = openNormalizeDialog;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
