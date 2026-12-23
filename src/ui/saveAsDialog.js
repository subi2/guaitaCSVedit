var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Desa com… (0.3.0, spec §5.12): diàleg d'exportació.
  //   GCSV.openSaveAsDialog(doc, cur, info) -> Promise<choice | null>
  //     cur  = {separator, quote, lineEnding: 'keep'|'LF'|'CRLF', quotePolicy, header, encoding, bom}  (format actual)
  //     info = {name, hasHeader, lineEnding (detectat: CRLF/LF/CR), multiSeparator, merged, noSeparator (l'original no en tenia)}
  //     choice = {name, encoding, bom, out: {separator, quote, lineEnding, quotePolicy, header, explicit: true}}
  //   Format: CSV (coma), CSV (punt i coma), TSV o un delimitador propi (qualsevol cadena sense salts de línia);
  //   codificació (només les que es poden escriure: GCSV.canEncode) i BOM (UTF-8 i UTF-16); final de línia
  //   (com l'original, LF o CRLF); delimitador de text (", ' o cap); política de cometes (només quan cal,
  //   totes, només text) i fila de capçalera. Amb files filtrades o columnes ocultes, només el visible
  //   (choice.visibleRows/visibleCols: exportació; el document no canvia). Errors de validació en línia (el diàleg no es tanca). Mai innerHTML amb dades.

  var FORMATS = [
    { id: 'comma', sep: ',', key: 'sa.fmt.comma', ext: '.csv' },
    { id: 'semicolon', sep: ';', key: 'sa.fmt.semicolon', ext: '.csv' },
    { id: 'tab', sep: '\t', key: 'sa.fmt.tab', ext: '.tsv' },
    { id: 'custom', sep: null, key: 'sa.fmt.custom', ext: '.txt' },
  ];
  var EXT_RE = /\.(csv|tsv|tab|txt)$/i;
  var uid = 0;

  function writableEncodings() {
    var list = GCSV.ENCODINGS.filter(GCSV.canEncode);
    var others = (GCSV.otherEncodings ? GCSV.otherEncodings() : []).filter(function (e) { return list.indexOf(e) < 0 && GCSV.canEncode(e); });
    return { main: list, others: others };
  }

  function withExt(name, ext) {
    if (!name) return 'data' + ext;
    return EXT_RE.test(name) ? name.replace(EXT_RE, ext) : name;
  }

  function openSaveAsDialog(doc, cur, info) {
    var t = GCSV.t, el = GCSV.el, id = 'gcsv-sa' + (++uid);
    function field(role, labelKey, input, cls) {
      input.setAttribute('data-role', role);
      input.id = id + '-' + role;
      return el(doc, 'div', { class: 'sa-field' + (cls ? ' ' + cls : '') }, [el(doc, 'label', { for: input.id, text: t(labelKey) }), input]);
    }
    function option(value, text) { return el(doc, 'option', { value: value, text: text }); }

    // nom
    var nameIn = el(doc, 'input', { type: 'text', spellcheck: 'false', autocomplete: 'off', value: info.name || 'data.csv' });
    // format
    var curFmt = FORMATS.filter(function (f) { return f.sep === cur.separator; })[0] || FORMATS[3];
    var radios = [], otherIn = el(doc, 'input', { type: 'text', size: '5', spellcheck: 'false', autocomplete: 'off', 'data-role': 'sa-sep-other', 'aria-label': t('sa.fmt.customLabel') });
    otherIn.value = curFmt.id === 'custom' ? cur.separator : '';
    var fmtBox = el(doc, 'div', { class: 'sa-formats', role: 'radiogroup', 'aria-labelledby': id + '-fmt' });
    FORMATS.forEach(function (f) {
      var r = el(doc, 'input', { type: 'radio', name: id + '-fmt', value: f.id, id: id + '-fmt-' + f.id, 'data-role': 'sa-fmt-' + f.id });
      r.checked = f === curFmt;
      radios.push(r);
      var lab = el(doc, 'label', { for: r.id, class: 'sa-radio' }, [r, doc.createTextNode(' ' + t(f.key))]);
      fmtBox.appendChild(lab);
      if (f.id === 'custom') fmtBox.appendChild(otherIn);
    });
    // codificació i BOM
    var encSel = el(doc, 'select');
    var encs = writableEncodings();
    encs.main.forEach(function (e) { encSel.appendChild(option(e, GCSV.encodingLabel(e))); });
    if (encs.others.length) {
      var og = el(doc, 'optgroup', { label: t('imp.encoding.other') });
      encs.others.forEach(function (e) { og.appendChild(option(e, GCSV.encodingLabel(e))); });
      encSel.appendChild(og);
    }
    encSel.value = GCSV.canEncode(cur.encoding) ? cur.encoding : 'utf-8';
    var bomIn = el(doc, 'input', { type: 'checkbox', 'data-role': 'sa-bom', id: id + '-bom' });
    bomIn.checked = !!cur.bom;
    var bomWrap = el(doc, 'label', { for: bomIn.id, class: 'sa-check' }, [bomIn, doc.createTextNode(' ' + t('sa.bom'))]);
    // final de línia
    var eolSel = el(doc, 'select', null, [
      option('keep', t('sa.eol.keep', { v: info.lineEnding || 'LF' })), option('LF', 'LF'), option('CRLF', 'CRLF')]);
    eolSel.value = cur.lineEnding || 'keep';
    // delimitador de text i política
    var quoteSel = el(doc, 'select', null, [option('"', '"'), option("'", "'"), option('', t('imp.quote.none'))]);
    quoteSel.value = cur.quote === undefined || cur.quote === null ? '"' : cur.quote;
    var polSel = el(doc, 'select', null, [option('needed', t('sa.pol.needed')), option('all', t('sa.pol.all')), option('text', t('sa.pol.text'))]);
    polSel.value = cur.quotePolicy || 'needed';
    // capçalera
    var hdrIn = el(doc, 'input', { type: 'checkbox', 'data-role': 'sa-header', id: id + '-hdr' });
    hdrIn.checked = !!info.hasHeader && cur.header !== false;
    hdrIn.disabled = !info.hasHeader;
    var hdrWrap = el(doc, 'label', { for: hdrIn.id, class: 'sa-check' }, [hdrIn, doc.createTextNode(' ' + t(info.hasHeader ? 'sa.header' : 'sa.header.none'))]);

    // només el visible (0.5.2): apareix si hi ha files filtrades o columnes ocultes
    function only(role, key, n) {
      if (!n) return null;
      var box = el(doc, 'input', { type: 'checkbox', 'data-role': role, id: id + '-' + role });
      return { box: box, row: el(doc, 'label', { for: box.id, class: 'sa-check' }, [box, doc.createTextNode(' ' + t(key, { n: (GCSV.formatInt || String)(n) }))]) };
    }
    var visRows = only('sa-vrows', 'sa.visibleRows', info.hiddenRows), visCols = only('sa-vcols', 'sa.visibleCols', info.hiddenCols);
    var visBox = visRows || visCols ? el(doc, 'div', { class: 'sa-field sa-wide' }, [visRows && visRows.row, visCols && visCols.row].filter(Boolean)) : null;

    var notes = el(doc, 'div', { class: 'sa-notes', 'aria-live': 'polite' });
    var err = el(doc, 'p', { class: 'gcsv-error', 'data-role': 'sa-error', role: 'alert', hidden: true });

    function sepValue() {
      var f = FORMATS.filter(function (x, i) { return radios[i].checked; })[0] || curFmt;
      return f.id === 'custom' ? otherIn.value : f.sep;
    }
    function fmtId() { for (var i = 0; i < radios.length; i++) if (radios[i].checked) return FORMATS[i].id; return curFmt.id; }
    function refresh() {
      var e = encSel.value, uni = e === 'utf-8' || e === 'utf-16le' || e === 'utf-16be';
      bomIn.disabled = !uni;
      if (!uni) bomIn.checked = false;
      polSel.disabled = quoteSel.value === '';
      otherIn.disabled = fmtId() !== 'custom';
      notes.textContent = '';
      // sense separador a l'original, qualsevol separador és un format nou (les cel·les amb ell o amb cometes en reben)
      var same = !info.noSeparator && sepValue() === cur.separator && quoteSel.value === (cur.quote == null ? '"' : cur.quote) && polSel.value === 'needed';
      notes.appendChild(el(doc, 'p', { 'data-role': 'sa-fidelity', text: t(same ? 'sa.note.same' : 'sa.note.changed') }));
      if ((visRows && visRows.box.checked) || (visCols && visCols.box.checked)) notes.appendChild(el(doc, 'p', { class: 'warn', 'data-role': 'sa-export', text: t('sa.note.export') }));
      if (info.multiSeparator || info.merged) notes.appendChild(el(doc, 'p', { class: 'warn', text: t('sa.note.multi') }));
      if (quoteSel.value === '') notes.appendChild(el(doc, 'p', { class: 'warn', 'data-role': 'sa-noquote', text: t('sa.note.noQuote') }));
    }
    radios.forEach(function (r, i) {
      r.addEventListener('change', function () {
        if (!r.checked) return;
        nameIn.value = withExt(nameIn.value.trim(), FORMATS[i].ext);
        if (FORMATS[i].id === 'custom') otherIn.focus();
        refresh();
      });
    });
    [visRows, visCols].forEach(function (v) { if (v) v.box.addEventListener('change', refresh); });
    [encSel, quoteSel, polSel, eolSel].forEach(function (c) { c.addEventListener('change', refresh); });
    otherIn.addEventListener('input', refresh);
    otherIn.addEventListener('focus', function () { if (fmtId() !== 'custom') { radios[3].checked = true; refresh(); } });

    var cancelBtn = el(doc, 'button', { type: 'button', 'data-role': 'sa-cancel', text: t('dlg.cancel') });
    var okBtn = el(doc, 'button', { type: 'button', class: 'primary', 'data-role': 'sa-ok', text: t('sa.ok') });
    var body = [
      field('sa-name', 'sa.name', nameIn, 'sa-wide'),
      el(doc, 'div', { class: 'sa-field sa-wide' }, [el(doc, 'span', { class: 'sa-lab', id: id + '-fmt', text: t('sa.format') }), fmtBox]),
      el(doc, 'div', { class: 'sa-grid' }, [
        field('sa-encoding', 'imp.encoding', encSel), el(doc, 'div', { class: 'sa-field sa-checkwrap' }, [bomWrap]),
        field('sa-eol', 'sa.eol', eolSel), field('sa-quote', 'imp.quote', quoteSel),
        field('sa-policy', 'sa.policy', polSel), el(doc, 'div', { class: 'sa-field sa-checkwrap' }, [hdrWrap]),
      ]),
      visBox, notes, err,
      el(doc, 'div', { class: 'gcsv-modal-footer' }, [cancelBtn, okBtn]),
    ];
    body = body.filter(Boolean);
    var m = GCSV.modal({ doc: doc, title: t('sa.title', { name: info.name || '' }), body: body, className: 'gcsv-wide gcsv-saveas', buttons: [], initial: '[data-role="sa-name"]' });
    m.el.setAttribute('data-role', 'saveas');
    refresh();

    function fail(key) { err.textContent = t(key); err.hidden = false; }
    function submit() {
      var sep = sepValue(), q = quoteSel.value, name = nameIn.value.trim();
      err.hidden = true;
      if (!name || /[\\/:*?"<>|]/.test(name)) { fail('sa.err.name'); nameIn.focus(); return; }
      if (!sep) { fail('sa.err.sep'); otherIn.focus(); return; }
      if (/[\r\n]/.test(sep)) { fail('sa.err.sepBreak'); otherIn.focus(); return; }
      if (q && sep.indexOf(q) >= 0) { fail('sa.err.sepQuote'); otherIn.focus(); return; }
      m.close({
        visibleRows: !!(visRows && visRows.box.checked), visibleCols: !!(visCols && visCols.box.checked),
        name: name, encoding: encSel.value, bom: !bomIn.disabled && bomIn.checked,
        out: { separator: sep, quote: q, lineEnding: eolSel.value, quotePolicy: q ? polSel.value : 'needed', header: !hdrIn.disabled && hdrIn.checked, explicit: true },
      });
    }
    cancelBtn.addEventListener('click', function () { m.close(null); });
    okBtn.addEventListener('click', submit);
    m.el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing && e.target && e.target.tagName === 'INPUT' && e.target.type === 'text') { e.preventDefault(); submit(); }
    });
    return m.done;
  }

  GCSV.openSaveAsDialog = openSaveAsDialog;
  GCSV.saveAsExt = withExt;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
