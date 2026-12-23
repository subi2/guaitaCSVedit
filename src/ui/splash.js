var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Pantalla de benvinguda, a cada inici (estructura de la de guaita.MDeditor: capçalera amb logo,
  // nom i versió, llista de fitxers recents, accions, avís d'arrossegar i peu amb la signatura).
  //
  //   const sp = new GCSV.Splash(doc, opts)
  //     opts.recentEnabled   bool: el navegador pot reobrir fitxers (File System Access API)
  //     opts.onOpen()        «Obre un fitxer…» (la benvinguda ja s'ha tancat)
  //     opts.onRecent(entry) clic en un fitxer recent (la benvinguda ja s'ha tancat)
  //     opts.onRemove(entry) -> Promise<entries>   treu una entrada de la llista
  //     opts.onClose()       s'ha tancat (per qualsevol via)
  //   sp.el, sp.isOpen, sp.show(), sp.setRecents(entries), sp.close(), sp.renderTexts()
  //     Mentre és oberta, la resta d'elements germans del document són `inert` (també per al cursor
  //     virtual dels lectors de pantalla). Les tecles de funció (F1–F12) no la tanquen.
  //
  // No és un diàleg modal de l'app (GCSV.isModalOpen no el compta): un fitxer arrossegat a la
  // finestra s'obre igualment (l'app tanca la benvinguda abans d'obrir-lo). No es tanca sola.
  // Tancar: botó ×, «Continua», clic fora de la targeta, Esc o qualsevol altra tecla. Tab, Maj+Tab,
  // ↑/↓, Intro i Espai serveixen per moure's i triar dins la benvinguda; Ctrl/⌘+tecla la tanca i
  // deixa passar la drecera (Ctrl+O obre el selector). prefers-reduced-motion: sense animació
  // (regla global de theme.css).

  var NAV = { Tab: 1, Enter: 1, ' ': 1, ArrowUp: 1, ArrowDown: 1, Home: 1, End: 1 };
  var MODS = { Shift: 1, Control: 1, Alt: 1, AltGraph: 1, Meta: 1, CapsLock: 1, NumLock: 1, Fn: 1, OS: 1 };
  var FOCUSABLE = 'button:not([disabled])';

  function Splash(doc, opts) {
    var el = GCSV.el, self = this;
    this.doc = doc;
    this.opts = opts || {};
    this.isOpen = false;
    this.recents = [];
    this._loaded = false;
    this._opener = null;

    this.logo = el(doc, 'div', { class: 'sp-logo', 'aria-hidden': 'true' });
    this.logo.innerHTML = GCSV.logoSVG(56); // SVG generat per l'app
    this.title = el(doc, 'h2', { class: 'sp-t', id: 'gcsv-splash-t' }, [
      doc.createTextNode('guaita'), el(doc, 'em', { text: 'CSVedit' }),
      el(doc, 'span', { class: 'sp-v', 'data-role': 'splash-version', text: GCSV.APP_VERSION }),
    ]);
    this.sub = el(doc, 'p', { class: 'sp-s' });
    this.closeBtn = el(doc, 'button', { type: 'button', class: 'sp-close', 'data-role': 'splash-close', text: '×' });
    this.recentTitle = el(doc, 'h3', { class: 'sp-rt', id: 'gcsv-splash-rt' });
    this.list = el(doc, 'ul', { class: 'sp-list', 'data-role': 'splash-recents', 'aria-labelledby': 'gcsv-splash-rt' });
    this.openBtn = el(doc, 'button', { type: 'button', class: 'primary sp-btn', 'data-role': 'splash-open' });
    this.goBtn = el(doc, 'button', { type: 'button', class: 'sp-btn', 'data-role': 'splash-continue' });
    this.dropHint = el(doc, 'p', { class: 'sp-drop' });
    this.keys = el(doc, 'span', { class: 'sp-keys' });
    this.sign = el(doc, 'span', { class: 'sp-sign', 'data-role': 'splash-sign' });
    this.card = el(doc, 'div', { class: 'sp-in' }, [
      this.closeBtn,
      el(doc, 'div', { class: 'sp-head' }, [this.logo, el(doc, 'div', null, [this.title, this.sub])]),
      this.recentTitle, this.list,
      el(doc, 'div', { class: 'sp-actions' }, [this.openBtn, this.goBtn]),
      this.dropHint,
      el(doc, 'div', { class: 'sp-foot' }, [this.keys, this.sign]),
    ]);
    this.el = el(doc, 'div', { class: 'gcsv-splash', 'data-role': 'splash', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'gcsv-splash-t', hidden: true }, [this.card]);

    this.closeBtn.addEventListener('click', function () { self.close(); });
    this.goBtn.addEventListener('click', function () { self.close(); });
    this.openBtn.addEventListener('click', function () { self.close(); if (self.opts.onOpen) self.opts.onOpen(); });
    this.el.addEventListener('mousedown', function (e) { if (e.target === self.el) self.close(); });
    this._onKey = function (e) { self._key(e); };
    this.renderTexts();
  }

  Splash.prototype.show = function () {
    if (this.isOpen) return;
    var d = this.doc;
    this.isOpen = true;
    this._opener = d.activeElement;
    this.el.hidden = false;
    this._setInert(true);
    this._renderList();
    d.defaultView.addEventListener('keydown', this._onKey, true);
    var first = this.list.querySelector('.sp-open') || this.openBtn;
    focusEl(first);
  };

  Splash.prototype.close = function () {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.hidden = true;
    this._setInert(false);
    this.doc.defaultView.removeEventListener('keydown', this._onKey, true);
    var a = this.doc.activeElement;
    if (!a || a === this.doc.body || this.el.contains(a)) {
      var o = this._opener;
      if (o && o.isConnected && o !== this.doc.body && !this.el.contains(o)) focusEl(o);
      else if (a && this.el.contains(a)) a.blur();
    }
    if (this.opts.onClose) this.opts.onClose();
  };

  // Fa inert la resta del document (només els germans que no ho eren ja) i ho desfà en tancar.
  Splash.prototype._setInert = function (on) {
    var self = this;
    if (on) {
      var p = this.el.parentNode;
      this._inerted = [];
      if (!p) return;
      Array.prototype.forEach.call(p.children, function (n) {
        if (n === self.el || n.tagName === 'SCRIPT' || n.hasAttribute('inert')) return;
        n.setAttribute('inert', '');
        self._inerted.push(n);
      });
    } else {
      (this._inerted || []).forEach(function (n) { n.removeAttribute('inert'); });
      this._inerted = [];
    }
  };

  Splash.prototype.setRecents = function (list) {
    this.recents = Array.isArray(list) ? list.slice() : [];
    this._loaded = true;
    if (this.isOpen) {
      var had = this.el.contains(this.doc.activeElement) && this.doc.activeElement === this.openBtn;
      this._renderList();
      if (had || !this.el.contains(this.doc.activeElement)) focusEl(this.list.querySelector('.sp-open') || this.openBtn);
    }
  };

  Splash.prototype._key = function (e) {
    if (!this.isOpen) return;
    var k = e.key;
    if (GCSV.isModalOpen(this.doc)) return; // un diàleg damunt (p. ex. el selector sense FS API) mana
    if (MODS[k] || /^F\d{1,2}$/.test(k)) return;
    if (k === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) { this.close(); return; } // la drecera continua (Ctrl+O obre)
    if (!NAV[k]) { this.close(); return; }
    var items = Array.prototype.slice.call(this.card.querySelectorAll(FOCUSABLE));
    if (!items.length) return;
    var i = items.indexOf(this.doc.activeElement);
    if (k === 'Tab') {
      e.preventDefault();
      var n = items.length;
      focusEl(items[i < 0 ? 0 : (i + (e.shiftKey ? -1 : 1) + n) % n]);
    } else if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Home' || k === 'End') {
      var opens = Array.prototype.slice.call(this.list.querySelectorAll('.sp-open'));
      if (!opens.length) return;
      e.preventDefault();
      var j = opens.indexOf(this.doc.activeElement);
      if (k === 'Home') j = 0;
      else if (k === 'End') j = opens.length - 1;
      else if (j < 0) j = 0;
      else j = (j + (k === 'ArrowDown' ? 1 : -1) + opens.length) % opens.length;
      focusEl(opens[j]);
    } else if (i < 0) {
      // Intro / Espai sense cap botó enfocat: no fan res (però tampoc tanquen per sorpresa)
      e.preventDefault();
    }
  };

  function fmtDate(ms) {
    try { return new Date(ms).toLocaleString(GCSV.lang === 'en' ? 'en' : 'ca', { dateStyle: 'medium', timeStyle: 'short' }); } catch (e) {
      try { return new Date(ms).toLocaleString(); } catch (e2) { return ''; }
    }
  }

  Splash.prototype._renderList = function () {
    var el = GCSV.el, d = this.doc, t = GCSV.t, self = this, list = this.list;
    list.textContent = '';
    if (!this.opts.recentEnabled) {
      list.appendChild(el(d, 'li', { class: 'sp-empty', 'data-role': 'splash-nofs', text: t('splash.noFs') }));
      return;
    }
    if (!this.recents.length) {
      list.appendChild(el(d, 'li', { class: 'sp-empty', 'data-role': 'splash-none', text: this._loaded ? t('splash.none') : '…' }));
      return;
    }
    this.recents.forEach(function (entry) {
      var ic = el(d, 'span', { class: 'sp-ico', 'aria-hidden': 'true' });
      ic.innerHTML = GCSV.iconSVG ? GCSV.iconSVG('recent', 18) : '';
      var when = entry.date ? t('splash.opened', { d: fmtDate(entry.date) }) : '';
      var open = el(d, 'button', { type: 'button', class: 'sp-open', 'data-role': 'splash-recent' }, [
        ic, el(d, 'span', { class: 'sp-n' }, [el(d, 'b', { text: entry.name }), when ? el(d, 'span', { text: when }) : null]),
      ]);
      open.addEventListener('click', function () { self.close(); if (self.opts.onRecent) self.opts.onRecent(entry); });
      var rm = el(d, 'button', { type: 'button', class: 'sp-x', 'data-role': 'splash-remove', text: '×',
        'aria-label': t('splash.remove', { name: entry.name }), title: t('splash.remove', { name: entry.name }) });
      rm.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (!self.opts.onRemove) return;
        Promise.resolve(self.opts.onRemove(entry)).then(function (l) { if (Array.isArray(l)) self.setRecents(l); });
      });
      list.appendChild(el(d, 'li', { class: 'sp-it' }, [open, rm]));
    });
  };

  Splash.prototype.renderTexts = function () {
    var t = GCSV.t;
    this.el.setAttribute('aria-label', t('splash.label'));
    this.sub.textContent = t('splash.sub');
    this.closeBtn.setAttribute('aria-label', t('splash.close'));
    this.closeBtn.title = t('splash.close');
    this.recentTitle.textContent = t('splash.recent');
    this.openBtn.textContent = t('splash.open');
    this.goBtn.textContent = t('splash.continue');
    this.dropHint.textContent = t('splash.drop');
    this.keys.textContent = t('splash.keys');
    this.sign.textContent = GCSV.APP_SIGNATURE();
    if (this.isOpen) this._renderList();
  };

  function focusEl(n) { if (n) { try { n.focus({ preventScroll: true }); } catch (e) { n.focus(); } } }

  GCSV.Splash = Splash;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
