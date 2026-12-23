var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.6.0: diàleg comú de les operacions de text (substituir i, des de la 0.7.0, la neteja): opcions, recompte i
  // les primeres 100 parelles abans → després, que es refan quan canvien les opcions.
  //   GCSV.openMapDialog(doc, o) -> Promise<{spec, res} | null>
  //     o = {title, ok, fields: [Node], spec() -> spec (llança Error amb el text per mostrar si falta res),
  //          preview(spec) -> Promise<res de mapPreview | null si s'ha cancel·lat>, cancel() (atura la previsualització),
  //          colName(c), note?, initial? (selector), head? (claus de les tres columnes),
  //          show?(res) -> {text, ok, error?, rows: [[posició, [textos], [textos]]]} (per defecte, el resultat de mapPreview)}
  // Els valors del fitxer sempre entren com a nodes de text, amb les marques dels caràcters invisibles.
  var DELAY = 200;

  function openMapDialog(doc, o) {
    var t = GCSV.t, el = GCSV.el, seq = 0, timer = 0, last = null, okBtn = null, fmtN = GCSV.formatInt || String;
    var counts = el(doc, 'p', { class: 'md-counts', 'data-role': 'map-counts', 'aria-live': 'polite' });
    var tbody = el(doc, 'tbody');
    var table = el(doc, 'div', { class: 'gcsv-scroll md-wrap', 'data-role': 'map-examples', tabindex: '0', 'aria-label': t('md.examples') }, [
      el(doc, 'table', { class: 'md-table' }, [el(doc, 'thead', null, [el(doc, 'tr', null, (o.head || ['md.cell', 'md.before', 'md.after']).map(function (k) { return el(doc, 'th', { scope: 'col', text: t(k) }); }))]), tbody])]);
    var fields = el(doc, 'div', { class: 'md-fields' }, o.fields || []);
    function cellText(s) {
      return s === '' ? el(doc, 'span', { class: 'muted', text: t('grid.emptyCell') }) : GCSV.markedFragment(doc, s, 200);
    }
    function cells(list) { // un text, o les parts d'una divisió separades
      return el(doc, 'td', null, list.map(function (s) { return list.length > 1 ? el(doc, 'span', { class: 'md-part' }, [cellText(s)]) : cellText(s); }));
    }
    function mapView(res) {
      return { ok: res.change > 0, text: !res.change ? t('md.none') : t(res.change === 1 ? 'md.change1' : 'md.change', { n: fmtN(res.change) }) +
        (res.change > res.examples.length ? ' ' + t('md.first', { n: fmtN(res.examples.length) }) : ''),
        rows: res.examples.map(function (x) { return [o.colName(x[1]) + ' · ' + fmtN(x[0] + 1), [x[2]], [x[3]]]; }) };
    }
    function show(v) {
      tbody.textContent = '';
      table.hidden = !v.rows.length;
      v.rows.forEach(function (x) { tbody.appendChild(el(doc, 'tr', null, [el(doc, 'td', { class: 'md-pos', text: x[0] }), cells(x[1]), cells(x[2])])); });
      counts.className = 'md-counts' + (v.error ? ' gcsv-error' : '');
      counts.textContent = v.text;
    }
    function fail(msg) { counts.className = 'md-counts gcsv-error'; counts.textContent = msg; tbody.textContent = ''; table.hidden = true; }
    function refresh() {
      var my = ++seq, spec;
      last = null;
      if (okBtn) okBtn.disabled = true;
      if (o.cancel) o.cancel();
      try { spec = o.spec(); } catch (e) { fail(e.message); return; }
      counts.className = 'md-counts';
      counts.textContent = t('nd.loading');
      o.preview(spec).then(function (res) {
        if (my !== seq || !res || res.cancelled) return;
        var v = (o.show || mapView)(res);
        show(v);
        if (v.ok) last = { spec: spec, res: res };
        if (okBtn) okBtn.disabled = !v.ok;
      }, function (err) { if (my === seq && err.message !== 'cancelled') fail(err && err.message ? err.message : String(err)); });
    }
    function later() { last = null; if (okBtn) okBtn.disabled = true; clearTimeout(timer); timer = setTimeout(refresh, DELAY); }
    fields.addEventListener('input', later);
    // un camp de text ja ha avisat amb «input»: el seu «change» arriba en clicar el botó i el desactivaria a mig clic
    fields.addEventListener('change', function (e) { if (e.target.type !== 'text') later(); });
    fields.addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' || e.isComposing || e.target.type !== 'text') return;
      e.preventDefault();
      if (last) okBtn.click();
    });
    var m = GCSV.modal({ doc: doc, title: o.title, body: [fields, counts, table, el(doc, 'p', { class: 'muted', text: o.note || t('md.note') })], className: 'gcsv-wide',
      initial: o.initial || '[data-value="cancel"]', buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: o.ok, value: 'ok', primary: true }] });
    m.el.setAttribute('data-role', 'map-dialog');
    okBtn = m.el.querySelector('[data-value="ok"]');
    refresh();
    return m.done.then(function (v) {
      clearTimeout(timer);
      seq++;
      if (v === 'ok' && last) return last;
      if (o.cancel) o.cancel();
      return null;
    });
  }

  GCSV.openMapDialog = openMapDialog;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
