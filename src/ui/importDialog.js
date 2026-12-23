var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Diàleg d'importació en dos temps (spec §5.3).
  //   GCSV.openImportDialog(client, fileInfo: {name, size}, detected, initial?: {encoding, opts, title?, okLabel?})
  //     (0.3.0: Fitxer › Reinterpreta… el reobre amb els paràmetres actuals, un altre títol i «Reinterpreta»)
  //     -> Promise<{encoding, opts: ImportOptions} | null>   (null = cancel·lat)
  //   `detected` és el resultat del missatge `load` del worker ({encoding, lineEnding, separator|null, ...}).
  //   Usa el `document` global (la pàgina; als tests, el de jsdom).
  //   Per defecte cap separador marcat i la detecció automàtica desactivada: sense separadors la
  //   previsualització mostra una columna per línia. Marcar «Detecta automàticament» marca
  //   detected.separator; desmarcar-la deixa les caselles com estan.
  //   El contingut del fitxer és no fiable: mai s'insereix amb innerHTML, només com a nodes de text.

  var LINE_HEIGHT = 20;   // px, alçada fixa de cada línia del text pla
  var BLOCK = 200;        // línies demanades per bloc a rawLines
  var DEBOUNCE = 60;      // ms abans de refer la previsualització
  var MAX_LINE_CHARS = 4000; // una línia més llarga es talla en pantalla (només visual)
  var SEPS = [
    { role: 'sep-tab', value: '\t', key: 'imp.sep.tab' },
    { role: 'sep-comma', value: ',', key: 'imp.sep.comma' },
    { role: 'sep-semicolon', value: ';', key: 'imp.sep.semicolon' },
    { role: 'sep-pipe', value: '|', key: 'imp.sep.pipe' },
    { role: 'sep-space', value: ' ', key: 'imp.sep.space' },
  ];
  var uid = 0;

  function encLabel(e) {
    var m = { 'utf-8': 'UTF-8', 'utf-16le': 'UTF-16 LE', 'utf-16be': 'UTF-16 BE', 'windows-1252': 'Windows-1252',
      'iso-8859-1': 'ISO-8859-1', 'iso-8859-15': 'ISO-8859-15', 'macintosh': 'Macintosh', 'cp850': 'CP850', 'cp437': 'CP437' };
    return m[e] || e.toUpperCase();
  }

  function fmtSize(bytes) {
    var v, u;
    if (bytes < 1000) { v = bytes; u = 'B'; }
    else if (bytes < 1e6) { v = bytes / 1e3; u = 'KB'; }
    else if (bytes < 1e9) { v = bytes / 1e6; u = 'MB'; }
    else { v = bytes / 1e9; u = 'GB'; }
    var s = u === 'B' ? String(v) : v.toFixed(1);
    if (GCSV.lang === 'ca') s = s.replace('.', ',');
    return s + ' ' + u;
  }

  function openImportDialog(client, fileInfo, detected, initial) {
    var doc = globalThis.document;
    var id = 'gcsv-imp' + (++uid);
    var opener = doc.activeElement;
    var t = GCSV.t;

    function el(tag, attrs, children) {
      var e = doc.createElement(tag);
      if (attrs) for (var k in attrs) {
        if (k === 'text') e.textContent = attrs[k];
        else if (k === 'class') e.className = attrs[k];
        else e.setAttribute(k, attrs[k]);
      }
      if (children) children.forEach(function (c) { if (c) e.appendChild(c); });
      return e;
    }
    // Control amb etiqueta associada (for/id). Retorna {wrap, input}.
    function labelled(role, labelKey, input, after) {
      input.setAttribute('data-role', role);
      input.id = id + '-' + role;
      var lab = el('label', { for: input.id, text: t(labelKey) });
      var wrap = el('span', { class: 'imp-field' }, after ? [lab, input] : [input, lab]);
      return { wrap: wrap, input: input };
    }
    function checkbox(role, labelKey) { return labelled(role, labelKey, el('input', { type: 'checkbox' }), false); }

    // ---- estat inicial ----
    var init = initial && initial.opts ? initial.opts : null;
    var startEnc = (initial && initial.encoding) || detected.encoding;

    // ---- controls ----
    var encSel = el('select');
    var core = GCSV.ENCODINGS.slice();
    if (core.indexOf(startEnc) < 0 && core.indexOf(detected.encoding) < 0) core.push(startEnc);
    if (core.indexOf(startEnc) < 0) core.push(startEnc);
    core.forEach(function (e) {
      var label = e === detected.encoding ? t('imp.encoding.detected', { name: encLabel(e) }) : encLabel(e);
      encSel.appendChild(el('option', { value: e, text: label }));
    });
    var others = (GCSV.otherEncodings ? GCSV.otherEncodings() : []).filter(function (e) { return core.indexOf(e) < 0; });
    if (others.length) {
      var og = el('optgroup', { label: t('imp.encoding.other') });
      others.forEach(function (e) { og.appendChild(el('option', { value: e, text: encLabel(e) })); });
      encSel.appendChild(og);
    }
    encSel.value = startEnc;
    var encF = labelled('encoding', 'imp.encoding', encSel, true);

    var sepBoxes = SEPS.map(function (s) { return { def: s, f: checkbox(s.role, s.key) }; });
    var otherInput = el('input', { type: 'text', size: '6', spellcheck: 'false', autocomplete: 'off' });
    var otherF = labelled('sep-other', 'imp.sep.other', otherInput, true);
    var autoF = checkbox('autodetect', 'imp.autodetect');
    var mergeF = checkbox('merge', 'imp.merge');
    var quoteSel = el('select', null, [
      el('option', { value: '"', text: '"' }), el('option', { value: "'", text: "'" }),
      el('option', { value: '', text: t('imp.quote.none') }),
    ]);
    var quoteF = labelled('quote', 'imp.quote', quoteSel, true);
    var skipIn = el('input', { type: 'number', min: '0', step: '1', value: '0' });
    var skipF = labelled('skip', 'imp.skip', skipIn, true);
    var headerF = checkbox('header', 'imp.header');
    var commentF = checkbox('comment-on', 'imp.comment');
    var commentIn = el('input', { type: 'text', size: '4', spellcheck: 'false', autocomplete: 'off', 'aria-label': t('imp.commentPrefix') });
    commentIn.setAttribute('data-role', 'comment-prefix'); commentIn.id = id + '-comment-prefix';
    var invisF = checkbox('invisibles', 'imp.invisibles');

    // valors inicials
    var seps = init ? init.separators : [];
    sepBoxes.forEach(function (b) { b.f.input.checked = seps.indexOf(b.def.value) >= 0; });
    var extra = seps.filter(function (s) { return !SEPS.some(function (d) { return d.value === s; }); });
    otherInput.value = extra.length ? extra[0] : '';
    quoteSel.value = init ? init.quote : '"';
    skipIn.value = String(init ? init.skipRows : 0);
    headerF.input.checked = init ? init.headerRows === 1 : true;
    mergeF.input.checked = !!(init && init.mergeConsecutive);
    commentF.input.checked = !!(init && init.commentPrefix != null);
    commentIn.value = init && init.commentPrefix != null ? init.commentPrefix : '';

    function readOpts() {
      var s = [];
      sepBoxes.forEach(function (b) { if (b.f.input.checked) s.push(b.def.value); });
      var o = otherInput.value;
      if (o !== '' && s.indexOf(o) < 0) s.push(o);
      var skip = parseInt(skipIn.value, 10);
      return {
        separators: s, quote: quoteSel.value,
        skipRows: isFinite(skip) && skip > 0 ? skip : 0,
        headerRows: headerF.input.checked ? 1 : 0,
        commentPrefix: commentF.input.checked && commentIn.value !== '' ? commentIn.value : null,
        mergeConsecutive: mergeF.input.checked,
      };
    }

    // ---- estructura ----
    var titleId = id + '-title';
    var title = el('h2', { id: titleId, text: initial && initial.title ? initial.title : t('imp.title', { name: fileInfo.name, size: fmtSize(fileInfo.size) }) });
    var rawBox = el('div', { class: 'imp-raw', 'data-role': 'raw', tabindex: '0', 'aria-label': t('imp.raw') });
    var spacer = el('div', { class: 'imp-spacer' });
    var winEl = el('div', { class: 'imp-window' });
    rawBox.appendChild(spacer); rawBox.appendChild(winEl);
    var previewBox = el('div', { class: 'imp-preview', 'data-role': 'preview', tabindex: '0', 'aria-label': t('imp.preview') });
    var warnBox = el('div', { class: 'imp-warns', 'aria-live': 'polite' });
    var cancelBtn = el('button', { type: 'button', 'data-role': 'cancel', text: t('imp.cancel') });
    var okBtn = el('button', { type: 'button', 'data-role': 'ok', class: 'primary', text: initial && initial.okLabel ? initial.okLabel : t('imp.ok') });

    var dlg = el('div', { class: 'imp-dialog', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId }, [
      title,
      el('div', { class: 'imp-controls' }, [
        el('div', { class: 'imp-row' }, [encF.wrap, el('span', { class: 'imp-note', text: t('imp.lineEnding', { value: detected.lineEnding || '' }) })]),
        el('div', { class: 'imp-row', role: 'group', 'aria-label': t('imp.separators') },
          [el('span', { class: 'imp-group', text: t('imp.separators') })].concat(sepBoxes.map(function (b) { return b.f.wrap; }), [otherF.wrap])),
        el('div', { class: 'imp-row' }, [autoF.wrap, mergeF.wrap]),
        el('div', { class: 'imp-row' }, [quoteF.wrap, skipF.wrap, headerF.wrap]),
        el('div', { class: 'imp-row' }, [commentF.wrap, commentIn, invisF.wrap]),
      ]),
      el('div', { class: 'imp-panes' }, [
        el('section', { class: 'imp-pane' }, [el('h3', { text: t('imp.raw') }), rawBox]),
        el('section', { class: 'imp-pane' }, [el('h3', { text: t('imp.preview') }), previewBox, warnBox]),
      ]),
      el('div', { class: 'imp-footer' }, [cancelBtn, okBtn]),
    ]);
    var overlay = el('div', { class: 'imp-overlay' }, [dlg]);
    doc.body.appendChild(overlay);

    // ---- text pla virtualitzat ----
    var closed = false;
    var rawGen = 0;           // canvia amb la codificació: descarta respostes de rawLines antigues
    var blocks = new Map();   // índex de bloc -> línies | null (pendent)
    var total = null;

    function activeSeps() {
      return readOpts().separators.slice().sort(function (a, b) { return b.length - a.length; });
    }
    function vis(s, invis) { return invis ? s.replace(/\t/g, '→').replace(/ /g, '·') : s; }

    function lineNode(text, seps, invis) {
      var f = doc.createDocumentFragment();
      var clipped = text.length > MAX_LINE_CHARS;
      if (clipped) text = text.slice(0, MAX_LINE_CHARS);
      var run = '', i = 0;
      function flush() { if (run) { f.appendChild(doc.createTextNode(vis(run, invis))); run = ''; } }
      while (i < text.length) {
        var hit = null;
        for (var k = 0; k < seps.length; k++) if (seps[k] && text.startsWith(seps[k], i)) { hit = seps[k]; break; }
        if (hit) { flush(); f.appendChild(el('span', { class: 'sep', text: vis(hit, invis) })); i += hit.length; }
        else { run += text[i]; i++; }
      }
      flush();
      if (clipped) f.appendChild(doc.createTextNode('…'));
      if (invis) f.appendChild(el('span', { class: 'eol', text: '¶' }));
      return f;
    }

    function viewHeight() { return rawBox.clientHeight || 400; }

    function renderRaw() {
      if (closed) return;
      winEl.textContent = '';
      if (total === null) { winEl.appendChild(el('div', { class: 'imp-loading', text: t('imp.loading') })); spacer.style.height = '0px'; return; }
      spacer.style.height = total * LINE_HEIGHT + 'px';
      var first = Math.max(0, Math.floor(rawBox.scrollTop / LINE_HEIGHT) - 2);
      var last = Math.min(total, Math.ceil((rawBox.scrollTop + viewHeight()) / LINE_HEIGHT) + 2);
      winEl.style.top = first * LINE_HEIGHT + 'px';
      var seps = activeSeps(), invis = invisF.input.checked;
      for (var n = first; n < last; n++) {
        var blk = blocks.get(Math.floor(n / BLOCK));
        var text = blk ? blk[n % BLOCK] : undefined;
        var row = el('div', { class: 'imp-line' }, [el('span', { class: 'ln', text: String(n + 1) })]);
        var body = el('span', { class: 'tx' });
        if (text !== undefined) body.appendChild(lineNode(text, seps, invis));
        row.appendChild(body);
        winEl.appendChild(row);
      }
      requestBlocks(first, last);
    }

    function requestBlocks(first, last) {
      var b0 = Math.floor(first / BLOCK), b1 = Math.floor(Math.max(first, last - 1) / BLOCK);
      for (var b = b0; b <= b1; b++) {
        if (blocks.has(b)) continue;
        blocks.set(b, null);
        (function (b) {
          var gen = rawGen;
          client.call('rawLines', { encoding: encSel.value, from: b * BLOCK, count: BLOCK }).then(function (res) {
            if (closed || gen !== rawGen) return;
            blocks.set(b, res.lines); total = res.total; renderRaw();
          }, function () { if (!closed && gen === rawGen) blocks.delete(b); });
        })(b);
      }
    }

    function resetRaw() {
      rawGen++; blocks.clear(); total = null; rawBox.scrollTop = 0;
      renderRaw();
      requestBlocks(0, 1);
    }

    // ---- previsualització ----
    var seq = 0, timer = null;
    function renderPreview(res) {
      previewBox.textContent = '';
      var table = el('table');
      var head = el('tr');
      res.header.forEach(function (h) { head.appendChild(el('th', { scope: 'col', text: String(h) })); });
      table.appendChild(el('thead', null, [head]));
      var body = el('tbody');
      res.rows.forEach(function (r) {
        var tr = el('tr');
        r.forEach(function (c) { tr.appendChild(el('td', { text: String(c) })); });
        body.appendChild(tr);
      });
      table.appendChild(body);
      previewBox.appendChild(table);
      warnBox.textContent = '';
      if (res.irregularRows > 0) warnBox.appendChild(el('p', { class: 'warn', 'data-role': 'warn-irregular', text: '⚠ ' + t('imp.warn.irregular', { n: res.irregularRows }) }));
      if (res.unclosedQuote) warnBox.appendChild(el('p', { class: 'warn', 'data-role': 'warn-quote', text: '⚠ ' + t('imp.warn.quote') }));
    }
    function requestPreview() {
      timer = null;
      var mine = ++seq;
      client.call('preview', { encoding: encSel.value, opts: readOpts() }).then(function (res) {
        if (!closed && mine === seq) renderPreview(res);
      }, function (err) {
        if (closed || mine !== seq) return;
        previewBox.textContent = t('imp.error') + (err && err.message ? ': ' + err.message : '');
        warnBox.textContent = '';
      });
    }
    function schedule() {
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(requestPreview, DEBOUNCE);
    }

    // ---- esdeveniments ----
    function onOptionChange() { renderRaw(); schedule(); }
    sepBoxes.forEach(function (b) { b.f.input.addEventListener('change', onOptionChange); });
    [mergeF.input, quoteSel, headerF.input, commentF.input].forEach(function (c) { c.addEventListener('change', onOptionChange); });
    [otherInput, skipIn, commentIn].forEach(function (c) { c.addEventListener('input', onOptionChange); c.addEventListener('change', onOptionChange); });
    invisF.input.addEventListener('change', renderRaw);
    autoF.input.addEventListener('change', function () {
      if (autoF.input.checked) {
        var d = detected.separator;
        if (d != null) {
          var known = false;
          sepBoxes.forEach(function (b) { var on = b.def.value === d; if (on) known = true; b.f.input.checked = on; });
          otherInput.value = known ? '' : d;
        }
      }
      onOptionChange();
    });
    encSel.addEventListener('change', function () { resetRaw(); schedule(); });
    rawBox.addEventListener('scroll', renderRaw);

    function focusables() {
      return Array.prototype.filter.call(dlg.querySelectorAll('button, input, select, [tabindex="0"]'),
        function (e) { return !e.disabled; });
    }
    var done;
    var promise = new Promise(function (res) { done = res; });
    function close(result) {
      if (closed) return;
      closed = true;
      if (timer !== null) clearTimeout(timer);
      overlay.remove();
      if (opener && opener.focus) opener.focus();
      done(result);
    }
    dlg.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); close(null); return; }
      if (e.key !== 'Tab') return;
      var list = focusables();
      if (!list.length) return;
      var first = list[0], lastEl = list[list.length - 1], a = doc.activeElement;
      if (!dlg.contains(a)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && a === first) { e.preventDefault(); lastEl.focus(); }
      else if (!e.shiftKey && a === lastEl) { e.preventDefault(); first.focus(); }
    });
    cancelBtn.addEventListener('click', function () { close(null); });
    okBtn.addEventListener('click', function () { close({ encoding: encSel.value, opts: readOpts() }); });

    // ---- arrencada ----
    renderRaw();
    requestBlocks(0, 1);
    requestPreview();
    encSel.focus();
    return promise;
  }

  GCSV.IMPORT_LINE_HEIGHT = LINE_HEIGHT;
  GCSV.openImportDialog = openImportDialog;
  GCSV.encodingLabel = encLabel;
  GCSV.formatSize = fmtSize;
  if (typeof module !== 'undefined') module.exports = GCSV.openImportDialog;
})();
