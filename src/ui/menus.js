var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Barra de menús en cascada (patró ARIA menubar / menu / menuitem).
  //
  //   const mb = new GCSV.MenuBar(doc, getSpec, {label})
  //     getSpec() -> [{id, label, icon?, items: [Item]}]; icon = id de GCSV.ICONS (a l'esquerra del text); es torna a llegir cada vegada que s'obre un menú
  //     (els estats habilitat / marcat sempre són els actuals).
  //     Item = {sep: true}
  //          | {id, label, key?, run?, disabled?, since?, checked?, radio?, submenu?: [Item] | () => [Item]}
  //       since: versió que porta l'opció (es mostra deshabilitada amb «0.x»)
  //       checked: true/false → menuitemcheckbox (o menuitemradio si radio)
  //   mb.el          l'element role=menubar (cal afegir-lo al DOM)
  //   mb.render()    torna a crear els botons (p. ex. en canviar d'idioma); tanca els menús
  //   mb.focusBar()  enfoca el botó actiu de la barra (tabindex mòbil)
  //   mb.close(restore)  tanca tots els menús; restore = torna el focus on era abans d'obrir
  //   mb.isOpen
  //
  // Teclat: a la barra ←/→ (amb menú obert obre el veí), ↓/Intro/Espai obre i enfoca el primer,
  // ↑ obre i enfoca l'últim, Inici/Fi. Dins un menú ↑/↓, Inici/Fi, → obre el submenú (o passa al
  // menú següent), ← tanca el submenú (o passa a l'anterior), Intro/Espai executa, Esc tanca un
  // nivell, Tab tanca tot, una lletra salta a l'opció que hi comença.
  // Les opcions deshabilitades es poden enfocar (aria-disabled) però no s'executen.

  var uid = 0;

  function MenuBar(doc, getSpec, opts) {
    this.doc = doc;
    this.getSpec = getSpec;
    this.opts = opts || {};
    this.el = GCSV.el(doc, 'div', { role: 'menubar', class: 'gcsv-menubar', 'aria-label': this.opts.label || '' });
    this.buttons = [];
    this.current = 0;     // índex del botó amb tabindex 0
    this.openIndex = -1;
    this.levels = [];     // [{el, items, els, parent: element|null}]
    this.returnFocus = null;
    var self = this;
    this._onDocDown = function (e) {
      if (self.openIndex < 0) return;
      if (self.el.contains(e.target)) return;
      for (var i = 0; i < self.levels.length; i++) if (self.levels[i].el.contains(e.target)) return;
      self.close(false);
    };
    doc.addEventListener('mousedown', this._onDocDown, true);
    this.render();
  }

  Object.defineProperty(MenuBar.prototype, 'isOpen', { get: function () { return this.openIndex >= 0; } });

  MenuBar.prototype.render = function () {
    this.close(false);
    var self = this, doc = this.doc, spec = this.getSpec();
    this.el.textContent = '';
    this.buttons = spec.map(function (m, i) {
      var b = GCSV.el(doc, 'button', {
        type: 'button', role: 'menuitem', 'aria-haspopup': 'menu', 'aria-expanded': 'false',
        'data-menu': m.id, id: 'gcsv-mb' + (++uid), tabindex: i === self.current ? '0' : '-1',
      });
      // Icona opcional (SVG generat per l'app, aria-hidden) a l'esquerra del text, que es manté.
      var svg = m.icon && GCSV.iconSVG ? GCSV.iconSVG(m.icon) : '';
      if (svg) {
        var ic = GCSV.el(doc, 'span', { class: 'mb-ico', 'aria-hidden': 'true' });
        ic.innerHTML = svg;
        b.appendChild(ic);
      }
      b.appendChild(GCSV.el(doc, 'span', { class: 'mb-label', text: m.label }));
      b.addEventListener('click', function () {
        if (self.openIndex === i) self.close(true); else self.open(i, 'first', true);
      });
      b.addEventListener('mouseenter', function () { if (self.openIndex >= 0 && self.openIndex !== i) self.open(i, null); });
      b.addEventListener('keydown', function (e) { self._barKey(e, i); });
      self.el.appendChild(b);
      return b;
    });
    if (this.current >= this.buttons.length) this.current = 0;
  };

  MenuBar.prototype._setCurrent = function (i) {
    this.current = i;
    this.buttons.forEach(function (b, k) { b.tabIndex = k === i ? 0 : -1; });
  };

  MenuBar.prototype.focusBar = function (i) {
    if (!this.buttons.length) return;
    if (i !== undefined) this._setCurrent(i);
    var a = this.doc.activeElement;
    if (this.openIndex < 0 && a && !this.el.contains(a) && !(a.closest && a.closest('.gcsv-menu'))) this.returnFocus = a;
    focusEl(this.buttons[this.current]);
  };

  function focusEl(n) { if (n) { try { n.focus({ preventScroll: true }); } catch (e) { n.focus(); } } }

  MenuBar.prototype._remember = function () {
    var a = this.doc.activeElement;
    if (this.openIndex < 0 && a && !this.el.contains(a) && a !== this.doc.body) this.returnFocus = a;
  };

  MenuBar.prototype._barKey = function (e, i) {
    var n = this.buttons.length, k = e.key;
    if (k === 'ArrowRight' || k === 'ArrowLeft' || k === 'Home' || k === 'End') {
      e.preventDefault();
      var j = k === 'ArrowRight' ? (i + 1) % n : k === 'ArrowLeft' ? (i - 1 + n) % n : k === 'Home' ? 0 : n - 1;
      var wasOpen = this.openIndex >= 0;
      this._setCurrent(j);
      if (wasOpen) this.open(j, 'first'); else focusEl(this.buttons[j]);
    } else if (k === 'ArrowDown' || k === 'Enter' || k === ' ') {
      e.preventDefault(); this.open(i, 'first');
    } else if (k === 'ArrowUp') {
      e.preventDefault(); this.open(i, 'last');
    } else if (k === 'Escape') {
      e.preventDefault();
      if (this.openIndex >= 0) { this.close(false); focusEl(this.buttons[i]); } else this._restore();
    }
  };

  MenuBar.prototype._restore = function () {
    var r = this.returnFocus;
    this.returnFocus = null;
    if (r && r.isConnected && !r.hidden) focusEl(r);
  };

  MenuBar.prototype.open = function (i, where, byMouse) {
    this._remember();
    this._closeLevels(0);
    if (this.openIndex >= 0 && this.buttons[this.openIndex]) this.buttons[this.openIndex].setAttribute('aria-expanded', 'false');
    var spec = this.getSpec()[i];
    if (!spec) return;
    this.openIndex = i;
    this._setCurrent(i);
    var btn = this.buttons[i];
    btn.setAttribute('aria-expanded', 'true');
    var lvl = this._build(spec.items, btn, 0);
    var r = btn.getBoundingClientRect();
    this._place(lvl.el, r.left, r.bottom + 6);
    if (where === 'first' || where === 'last') this._focusItem(0, where === 'first' ? this._first(0) : this._last(0));
    else focusEl(btn);
    if (byMouse && where === 'first') lvl.el.classList.add('by-mouse');
  };

  MenuBar.prototype._build = function (items, parentEl, depth) {
    var self = this, doc = this.doc;
    if (typeof items === 'function') items = items();
    var menu = GCSV.el(doc, 'div', { role: 'menu', class: 'gcsv-menu', 'aria-labelledby': parentEl.id || null });
    if (!parentEl.id) { parentEl.id = 'gcsv-mi' + (++uid); menu.setAttribute('aria-labelledby', parentEl.id); }
    var els = [], list = [];
    items.forEach(function (it) {
      if (it.sep) { menu.appendChild(GCSV.el(doc, 'div', { role: 'separator', class: 'mi-sep' })); return; }
      var role = it.checked === undefined ? 'menuitem' : (it.radio ? 'menuitemradio' : 'menuitemcheckbox');
      var disabled = !!(it.disabled || it.since);
      var e = GCSV.el(doc, 'div', {
        role: role, tabindex: '-1', class: 'mi', 'data-cmd': it.id,
        'aria-disabled': disabled ? 'true' : null,
        'aria-checked': it.checked === undefined ? null : String(!!it.checked),
        'aria-haspopup': it.submenu ? 'menu' : null, 'aria-expanded': it.submenu ? 'false' : null,
        title: it.since ? GCSV.t('menu.since', { v: it.since }) : null,
      }, [
        GCSV.el(doc, 'span', { class: 'mi-check', 'aria-hidden': 'true', text: it.checked ? (it.radio ? '●' : '✓') : '' }),
        GCSV.el(doc, 'span', { class: 'mi-label', text: it.label }),
        it.since ? GCSV.el(doc, 'span', { class: 'mi-ver', text: it.since }) : null,
        !it.since && it.key ? GCSV.el(doc, 'span', { class: 'mi-key', 'aria-hidden': 'true', text: it.key }) : null,
        !it.since && it.note ? GCSV.el(doc, 'span', { class: 'mi-key', text: it.note }) : null,
        it.submenu ? GCSV.el(doc, 'span', { class: 'mi-arrow', 'aria-hidden': 'true', text: '›' }) : null,
      ]);
      if (it.key && !it.since) e.setAttribute('aria-keyshortcuts', it.key.replace(/Ctrl/g, 'Control').replace(/Maj/g, 'Shift'));
      var idx = els.length;
      e.addEventListener('click', function (ev) { ev.stopPropagation(); self._activate(depth, idx); });
      e.addEventListener('mouseenter', function () {
        self._closeLevels(depth + 1);
        focusEl(e);
        if (it.submenu && !disabled) self._openSub(depth, idx, false);
      });
      e.addEventListener('keydown', function (ev) { self._menuKey(ev, depth, idx); });
      menu.appendChild(e);
      els.push(e); list.push(it);
    });
    var lvl = { el: menu, items: list, els: els, parent: parentEl };
    this.levels[depth] = lvl;
    doc.body.appendChild(menu);
    return lvl;
  };

  MenuBar.prototype._place = function (menu, x, y) {
    var win = this.doc.defaultView, w = menu.offsetWidth || 0, h = menu.offsetHeight || 0;
    var vw = win.innerWidth || 0, vh = win.innerHeight || 0;
    if (vw && x + w > vw - 8) x = Math.max(8, vw - 8 - w);
    if (vh && y + h > vh - 8) y = Math.max(8, vh - 8 - h);
    menu.style.left = Math.round(x) + 'px';
    menu.style.top = Math.round(y) + 'px';
  };

  MenuBar.prototype._first = function () { return 0; };
  MenuBar.prototype._last = function (d) { return this.levels[d].els.length - 1; };

  MenuBar.prototype._focusItem = function (d, i) {
    var l = this.levels[d];
    if (l && l.els[i]) focusEl(l.els[i]);
  };

  MenuBar.prototype._openSub = function (d, i, focusFirst) {
    var l = this.levels[d], it = l.items[i], e = l.els[i];
    this._closeLevels(d + 1);
    e.setAttribute('aria-expanded', 'true');
    var sub = this._build(it.submenu, e, d + 1);
    var r = e.getBoundingClientRect();
    this._place(sub.el, r.right + 2, r.top - 4);
    if (focusFirst) this._focusItem(d + 1, 0);
  };

  MenuBar.prototype._closeLevels = function (from) {
    for (var d = this.levels.length - 1; d >= from; d--) {
      var l = this.levels[d];
      if (l.el.parentNode) l.el.parentNode.removeChild(l.el);
      if (d > 0 && l.parent) l.parent.setAttribute('aria-expanded', 'false');
    }
    this.levels.length = Math.min(this.levels.length, from);
  };

  MenuBar.prototype.close = function (restore) {
    this._closeLevels(0);
    if (this.openIndex >= 0 && this.buttons[this.openIndex]) this.buttons[this.openIndex].setAttribute('aria-expanded', 'false');
    this.openIndex = -1;
    if (restore) this._restore();
  };

  MenuBar.prototype._activate = function (d, i) {
    var l = this.levels[d], it = l && l.items[i];
    if (!it || it.disabled || it.since) return;
    if (it.submenu) { this._openSub(d, i, true); return; }
    this.close(true);
    if (it.run) it.run();
  };

  MenuBar.prototype._menuKey = function (e, d, i) {
    var l = this.levels[d], n = l.els.length, k = e.key, it = l.items[i];
    var stop = function () { e.preventDefault(); e.stopPropagation(); };
    if (k === 'ArrowDown') { stop(); this._focusItem(d, (i + 1) % n); }
    else if (k === 'ArrowUp') { stop(); this._focusItem(d, (i - 1 + n) % n); }
    else if (k === 'Home') { stop(); this._focusItem(d, 0); }
    else if (k === 'End') { stop(); this._focusItem(d, n - 1); }
    else if (k === 'ArrowRight') {
      stop();
      if (it.submenu && !it.disabled && !it.since) this._openSub(d, i, true);
      else { var nb = this.buttons.length; this.open((this.openIndex + 1) % nb, 'first'); }
    } else if (k === 'ArrowLeft') {
      stop();
      if (d > 0) { this._closeLevels(d); focusEl(l.parent); }
      else { var nb2 = this.buttons.length; this.open((this.openIndex - 1 + nb2) % nb2, 'first'); }
    } else if (k === 'Enter' || k === ' ') { stop(); this._activate(d, i); }
    else if (k === 'Escape') {
      stop();
      if (d > 0) { this._closeLevels(d); focusEl(l.parent); }
      else { var b = this.buttons[this.openIndex]; this.close(false); focusEl(b); }
    } else if (k === 'Tab') {
      stop(); this.close(true);
    } else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var ch = k.toLocaleLowerCase();
      for (var s = 1; s <= n; s++) {
        var j = (i + s) % n;
        if (l.items[j].label.toLocaleLowerCase().charAt(0) === ch) { stop(); this._focusItem(d, j); break; }
      }
    }
  };

  GCSV.MenuBar = MenuBar;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
