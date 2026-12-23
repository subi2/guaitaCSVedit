var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Quadre de codificació (0.3.0, spec §5.2): Fitxer › Codificació….
  //   GCSV.openEncodingDialog(doc, client, {current, detected, bom}) -> Promise<encoding | null>
  //   Llista de les codificacions que aquest navegador pot llegir (GCSV.ENCODINGS i «Altres»), cadascuna amb
  //   el nombre de caràcters no vàlids (U+FFFD) a la mostra, i una previsualització de les mateixes línies
  //   amb caràcters no ASCII amb la codificació actual i amb la triada (worker encSamples, sobre els bytes de
  //   referència). Mostra la codificació actual, la detectada i el BOM d'entrada; el BOM de sortida es tria a
  //   Desa com…. Aplica (o doble clic, o Intro a la llista) -> l'app torna a interpretar pel mateix camí que el
  //   botó de la barra d'eines (amb la confirmació si hi ha canvis sense desar). Mai innerHTML amb dades.

  var OWN = { cp850: 1, cp437: 1, 'iso-8859-1': 1 };
  function readable(e) {
    if (OWN[e]) return true;
    try { new TextDecoder(e); return true; } catch (err) { return false; }
  }
  function allEncodings() {
    var main = GCSV.ENCODINGS.filter(readable);
    var others = (GCSV.otherEncodings ? GCSV.otherEncodings() : []).filter(function (e) { return main.indexOf(e) < 0 && readable(e); });
    return { main: main, others: others };
  }

  function openEncodingDialog(doc, client, info) {
    var t = GCSV.t, el = GCSV.el, fmt = GCSV.formatInt || String;
    var encs = allEncodings(), list = encs.main.concat(encs.others), cur = info.current;
    if (list.indexOf(cur) < 0) { list.unshift(cur); encs.main.unshift(cur); }
    var sel = el(doc, 'select', { size: '12', class: 'enc-list', 'data-role': 'enc-list', id: 'gcsv-enc-list' });
    var opts = {};
    function add(parent, e) {
      var o = el(doc, 'option', { value: e, text: GCSV.encodingLabel(e) });
      opts[e] = o;
      parent.appendChild(o);
    }
    encs.main.forEach(function (e) { add(sel, e); });
    if (encs.others.length) {
      var og = el(doc, 'optgroup', { label: t('imp.encoding.other') });
      encs.others.forEach(function (e) { add(og, e); });
      sel.appendChild(og);
    }
    sel.value = cur;
    var samples = null;
    var head = el(doc, 'p', { class: 'enc-info', 'data-role': 'enc-info', text: t('enc.info', {
      cur: GCSV.encodingLabel(cur), det: info.detected ? GCSV.encodingLabel(info.detected) : '—', bom: t(info.bom ? 'enc.bom.yes' : 'enc.bom.no') }) });
    var prevHead = el(doc, 'p', { class: 'enc-sel', 'data-role': 'enc-sel' });
    var table = el(doc, 'table', { class: 'enc-preview', 'data-role': 'enc-preview' });
    var status = el(doc, 'p', { class: 'enc-status', 'data-role': 'enc-status', 'aria-live': 'polite', text: t('imp.loading') });
    var wrap = el(doc, 'div', { class: 'gcsv-scroll enc-prev-wrap', tabindex: '0', 'aria-label': t('enc.preview') }, [table]);
    var body = [
      head,
      el(doc, 'div', { class: 'enc-panes' }, [
        el(doc, 'div', { class: 'enc-left' }, [el(doc, 'label', { for: sel.id, text: t('enc.list') }), sel]),
        el(doc, 'div', { class: 'enc-right' }, [prevHead, wrap, status]),
      ]),
      el(doc, 'p', { class: 'enc-note', text: t('enc.note') }),
    ];
    var m = GCSV.modal({ doc: doc, title: t('enc.title'), body: body, className: 'gcsv-wide gcsv-encdlg', initial: '[data-role="enc-list"]',
      buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: t('enc.apply'), value: 'ok', primary: true }] });
    m.el.setAttribute('data-role', 'encoding');
    var okBtn = m.el.querySelector('[data-value="ok"]');
    okBtn.setAttribute('data-role', 'enc-apply');

    function byEnc(e) { return samples ? samples.filter(function (x) { return x.encoding === e; })[0] : null; }
    function render() {
      var e = sel.value, a = byEnc(cur), b = byEnc(e);
      okBtn.disabled = e === cur;
      prevHead.textContent = t('enc.selected', { v: GCSV.encodingLabel(e) }) + (b ? ' · ' + (b.bad ? t('enc.bad', { n: fmt(b.bad) }) : t('enc.ok')) : '');
      table.textContent = '';
      if (!samples) return;
      var thead = el(doc, 'thead', null, [el(doc, 'tr', null, [el(doc, 'th', { scope: 'col', text: t('enc.col.cur', { v: GCSV.encodingLabel(cur) }) }),
        el(doc, 'th', { scope: 'col', text: t('enc.col.new', { v: GCSV.encodingLabel(e) }) })])]);
      var tb = el(doc, 'tbody'), n = Math.max(a ? a.lines.length : 0, b ? b.lines.length : 0);
      for (var i = 0; i < n; i++) {
        tb.appendChild(el(doc, 'tr', null, [el(doc, 'td', { text: a && a.lines[i] !== undefined ? a.lines[i] : '' }),
          el(doc, 'td', { text: b && b.lines[i] !== undefined ? b.lines[i] : (b ? '' : t('enc.unreadable')) })]));
      }
      table.appendChild(thead); table.appendChild(tb);
    }
    sel.addEventListener('change', render);
    sel.addEventListener('dblclick', function () { if (sel.value !== cur) m.close('ok'); });
    sel.addEventListener('keydown', function (e) { if (e.key === 'Enter' && sel.value !== cur) { e.preventDefault(); m.close('ok'); } });
    render();
    client.call('encSamples', { encodings: list, current: cur, maxLines: 8 }).then(function (res) {
      samples = res.samples;
      status.textContent = samples.some(function (x) { return x.lines.some(function (l) { return /[^\x00-\x7f]/.test(l); }); }) ? '' : t('enc.ascii');
      samples.forEach(function (x) {
        var o = opts[x.encoding];
        if (o) o.textContent = GCSV.encodingLabel(x.encoding) + (x.encoding === cur ? ' · ' + t('enc.current') : '') + (x.bad ? '  ⚠ ' + fmt(x.bad) : '');
      });
      render();
    }, function (err) { status.textContent = t('imp.error') + (err && err.message ? ': ' + err.message : ''); });
    return m.done.then(function (v) { return v === 'ok' && sel.value !== cur ? sel.value : null; });
  }

  GCSV.openEncodingDialog = openEncodingDialog;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
