var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Diàlegs modals compartits per tota l'app (avisos, confirmacions, Quant a, dreceres, progrés).
  //
  //   GCSV.el(doc, tag, attrs?, children?)   crea un element; attrs.text = textContent (mai innerHTML)
  //   GCSV.modal({doc, title, body, buttons, role?, className?, initial?})
  //       -> {el, done: Promise<value|null>, close(value)}
  //     body: string | Node | [Node]; buttons: [{label, value, primary?}]
  //     role 'dialog' (per defecte) o 'alertdialog'. aria-modal, títol a aria-labelledby, cos a
  //     aria-describedby. Tab queda atrapat dins el diàleg; Esc tanca amb null (o amb el valor del
  //     botó 'cancel' si n'hi ha). En tancar, el focus torna a l'element que el tenia en obrir-lo.
  //   GCSV.alertDialog(doc, title, message, okLabel?)          -> Promise
  //   GCSV.confirmDialog(doc, {title, message|body, ok, cancel}) -> Promise<boolean>
  //   GCSV.progressDialog(doc, {title, cancelLabel, onCancel}) -> {set(fraction|null), close()}
  //   GCSV.isModalOpen(doc)  hi ha algun diàleg (aquest o el d'importació) obert

  var uid = 0;
  var FOCUSABLE = 'button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

  function el(doc, tag, attrs, children) {
    var e = doc.createElement(tag);
    if (attrs) for (var k in attrs) {
      var v = attrs[k];
      if (v === undefined || v === null || v === false) continue;
      if (k === 'text') e.textContent = v;
      else if (k === 'class') e.className = v;
      else e.setAttribute(k, v === true ? '' : v);
    }
    if (children) (Array.isArray(children) ? children : [children]).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      e.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
    });
    return e;
  }

  function focusables(root) {
    return Array.prototype.filter.call(root.querySelectorAll(FOCUSABLE), function (n) { return !n.hidden && !n.closest('[hidden]'); });
  }

  function focus(n) { try { n.focus({ preventScroll: true }); } catch (e) { n.focus(); } }

  function modal(o) {
    var doc = o.doc || globalThis.document, id = 'gcsv-dlg' + (++uid);
    var opener = doc.activeElement;
    var overlay = el(doc, 'div', { class: 'gcsv-overlay' });
    var box = el(doc, 'div', {
      class: 'gcsv-modal' + (o.className ? ' ' + o.className : ''), role: o.role || 'dialog',
      'aria-modal': 'true', 'aria-labelledby': id + '-t', 'aria-describedby': id + '-b', tabindex: '-1',
    });
    box.appendChild(el(doc, 'h2', { id: id + '-t', text: o.title }));
    var body = el(doc, 'div', { class: 'gcsv-modal-body', id: id + '-b' });
    if (typeof o.body === 'string') body.appendChild(el(doc, 'p', { text: o.body }));
    else if (o.body) (Array.isArray(o.body) ? o.body : [o.body]).forEach(function (n) { if (n) body.appendChild(n); });
    box.appendChild(body);
    var buttons = o.buttons || [];
    var footer = el(doc, 'div', { class: 'gcsv-modal-footer' });
    var resolveFn, closed = false;
    var done = new Promise(function (r) { resolveFn = r; });
    var hasCancel = buttons.some(function (b) { return b.value === 'cancel'; });
    function close(value) {
      if (closed) return;
      closed = true;
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (opener && opener.isConnected && typeof opener.focus === 'function') focus(opener);
      resolveFn(value === undefined ? null : value);
    }
    buttons.forEach(function (b) {
      var btn = el(doc, 'button', { type: 'button', class: b.primary ? 'primary' : null, 'data-value': b.value, text: b.label });
      btn.addEventListener('click', function () { close(b.value); });
      footer.appendChild(btn);
    });
    if (buttons.length) box.appendChild(footer);
    box.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(hasCancel ? 'cancel' : null); return; }
      if (e.key !== 'Tab') return;
      var f = focusables(box);
      if (!f.length) { e.preventDefault(); return; }
      var first = f[0], last = f[f.length - 1], a = doc.activeElement;
      if (e.shiftKey && (a === first || a === box)) { e.preventDefault(); focus(last); }
      else if (!e.shiftKey && a === last) { e.preventDefault(); focus(first); }
    });
    overlay.appendChild(box);
    doc.body.appendChild(overlay);
    var initial = o.initial ? box.querySelector(o.initial) : (footer.querySelector('button.primary') || focusables(box)[0]);
    focus(initial || box);
    return { el: box, done: done, close: close };
  }

  function alertDialog(doc, title, message, okLabel) {
    return modal({ doc: doc, title: title, body: message, role: 'alertdialog',
      buttons: [{ label: okLabel || GCSV.t('dlg.ok'), value: 'ok', primary: true }] }).done;
  }

  function confirmDialog(doc, o) {
    return modal({ doc: doc, title: o.title, body: o.body || o.message, role: 'alertdialog',
      buttons: [{ label: o.cancel || GCSV.t('dlg.cancel'), value: 'cancel' }, { label: o.ok, value: 'ok', primary: true }],
    }).done.then(function (v) { return v === 'ok'; });
  }

  function progressDialog(doc, o) {
    var bar = el(doc, 'div', { class: 'gcsv-progress-track', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-label': o.title });
    var fill = el(doc, 'div', { class: 'gcsv-progress-fill' });
    bar.appendChild(fill);
    var m = modal({ doc: doc, title: o.title, body: bar, className: 'gcsv-progress',
      buttons: [{ label: o.cancelLabel || GCSV.t('dlg.cancel'), value: 'cancel' }] });
    m.el.setAttribute('data-role', 'progress');
    m.el.querySelector('[data-value="cancel"]').setAttribute('data-role', 'progress-cancel');
    m.done.then(function (v) { if (v === 'cancel' && o.onCancel) o.onCancel(); });
    function set(f) {
      if (f === null || f === undefined) { bar.removeAttribute('aria-valuenow'); bar.classList.add('indeterminate'); fill.style.width = ''; return; }
      var pct = Math.max(0, Math.min(100, Math.round(f * 100)));
      bar.classList.remove('indeterminate');
      bar.setAttribute('aria-valuenow', String(pct));
      fill.style.width = pct + '%';
    }
    set(null);
    return { set: set, close: function () { m.close('closed'); }, el: m.el };
  }

  // 0.3.0: text amb les marques dels caràcters invisibles (GCSV.invisibleSegments) com a nodes de text i
  // <span class="inv|inv-alert"> (mai innerHTML). Les marques de salt de línia van seguides del salt real.
  function markedFragment(doc, s, max) {
    var f = doc.createDocumentFragment(), segs = GCSV.invisibleSegments(s, max);
    for (var i = 0; i < segs.length; i++) {
      var g = segs[i];
      if (!g.k) { f.appendChild(doc.createTextNode(g.t)); continue; }
      f.appendChild(el(doc, 'span', { class: g.k === 'alert' ? 'inv-alert' : 'inv', 'aria-hidden': 'true', text: g.t }));
      if (g.br) f.appendChild(doc.createTextNode('\n'));
    }
    return f;
  }

  function isModalOpen(doc) { return !!doc.querySelector('.gcsv-overlay, .imp-overlay'); }

  GCSV.el = el;
  GCSV.modal = modal;
  GCSV.alertDialog = alertDialog;
  GCSV.confirmDialog = confirmDialog;
  GCSV.progressDialog = progressDialog;
  GCSV.isModalOpen = isModalOpen;
  GCSV.markedFragment = markedFragment;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
