var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Aplicació: munta la barra flotant, els menús, el panell dret, els indicadors, l'estat buit i
  // la graella, i porta el cicle de vida del fitxer (obrir, importar, editar, desar, tancar).
  //
  //   const app = GCSV.App.start(root, opts?)
  //     opts.window          finestra (per defecte la de root)
  //     opts.createWorker    () => Worker   (per defecte, worker des del Blob #gcsv-worker-src; si no
  //                          es pot crear, el mateix protocol a la pàgina: GCSV.inPageWorker)
  //     opts.recentStorage   {get, set} per als fitxers recents (per defecte IndexedDB; null = cap)
  //     opts.importDialog    (client, fileInfo, detected) => Promise<{encoding, opts}|null>
  //     opts.clipboard       {writeText, readText} (per defecte navigator.clipboard; null = cap)
  //     opts.regionStepCells només per als tests: cel·les per pas de les operacions en bloc
  //   app.doc     null | {name, file, handle, encoding, opts, detected, info}
  //   app.dirty, app.state {canUndo, canRedo}, app.grid, app.client, app.ready (recents carregats)
  //   app.open() / app.openFile(file, handle?) / app.openRecent(entry) / app.save() / app.close()
  //   app.undo() / app.redo() / app.run(commandId) / app.getChrome() -> {top, right, bottom, margin}
  //   0.3.0 T4: app.clearSelection() / app.copySelection() / app.cutSelection() / app.pasteText(text) /
  //     app.pasteFromClipboard(): sobre totes les parts de la selecció, una operació i un pas de desfer, amb
  //     l'avís de cel·les fora de la pantalla (vegeu la secció «operacions en bloc»).
  //
  //   app.cycleEncoding() / app.cycleSeparator()   0.2.0: tornen a interpretar els bytes que el worker
  //     ja té (sense tornar a llegir el fitxer) amb la codificació o el separador següent del cicle
  //     (GCSV.ENC_CYCLE / GCSV.SEP_CYCLE); amb canvis sense desar, primer es demana confirmació.
  //   app.splash  pantalla de benvinguda (GCSV.Splash), a cada inici si opts.splash !== false
  //   0.3.0 T5: app.saveAs() (Desa com…: diàleg d'exportació, avisos, File System Access API o descàrrega;
  //     un cop desat, el document passa a ser el fitxer nou amb el format triat), app.reinterpretDialog()
  //     (diàleg d'importació sobre els bytes de referència), app.encodingDialog() (quadre de codificació),
  //     app.setInvisibles(on) (Visualització › Caràcters invisibles) i app.showWhatsNew() (Ajuda › Què hi ha de nou).
  //     Amb canvis sense desar, reinterpretar (botons, indicadors, diàlegs) ofereix «Desa i continua»,
  //     «Descarta els canvis» o cancel·lar: mai no es perd res sense triar-ho.
  //     opts.saveAsDialog / opts.encodingDialog / opts.savePicker: substituts per als tests.
  //   0.4.0: tipus de columna. En obrir (o reinterpretar) un fitxer, el worker infereix els tipus en segon pla
  //     (inferTypes, per lots, començant per la primera columna visible) i l'app els posa a doc.info.columns[c].type
  //     / fmt (etiqueta de la capçalera, alineació, cel·les invàlides en vermell, panell). app.setColumnType(type,
  //     fmt?, cols?) (Columnes › Tipus, desplegable del panell), app.typeDialog(cols?) (Columnes › Tipus i format…,
  //     clic a l'etiqueta), app.normalizeColumns() (Columnes › Normalitza el format…: diàleg amb recomptes →
  //     avís de cel·les fora de la pantalla → UNA operació de regió, UN pas de desfer) i app.selectInvalid()
  //     (Dades › Selecciona les cel·les invàlides). Els canvis de tipus són passos de desfer de sessió: no
  //     embruten el fitxer ni es desen. opts.typeDialog / opts.normalizeDialog: substituts per als tests.
  //
  // Barra d'eines (0.2.0): una segona càpsula estreta just sota la barra flotant, amb els botons de
  // cicle de codificació i separador. Peu: signatura GCSV.APP_SIGNATURE() a baix a l'esquerra, a la
  // franja dels indicadors; els indicadors es centren a l'espai que queda a la seva dreta.
  // Si la pastilla dels indicadors no hi cap sencera al costat del peu (finestres estretes, panell
  // obert), passa a una fila pròpia damunt del peu (data-foot=stacked) i chrome.bottom = 92.
  // Zona segura: chrome.top = part inferior de la barra d'eines + 8 px; chrome.right = 12 + amplada del
  // panell (280 desplegat, 28 plegat) + 12; chrome.bottom = franja dels indicadors (52 px).
  // 0.3.0 (T3): barra de contingut (GCSV.ContentBar) de tota l'amplada damunt de la franja del peu:
  // chrome.bottom = franja (52 o 92) + alçada de la barra + 8, el panell s'acaba damunt seu
  // (--side-bottom) i la franja del peu té tota l'amplada (--band-right = 12). Indicador flotant del
  // text complet (GCSV.CellTip) i visor de fila flotant sota la cel·la activa (GCSV.RowViewer,
  // Ctrl+Maj+Intro, botó de la barra o Visualització › Visor de fila), editat amb grid.setValue.
  // Focus: F6 / Maj+F6 recorre barra → graella → panell; Esc a la graella amb una sola cel·la
  // seleccionada porta el focus al primer menú; Alt sol o F10 enfoca la barra de menús.

  var MARGIN = 12, GAP = 12, DEFAULT_TOP = 102, BOTTOM = 52, TOOLBAR_GAP = 6, TOOLBAR_H = 30;
  // Si els indicadors no hi caben al costat del peu, pugen a una segona fila (la franja inferior
  // creix) i res no queda retallat: 52 + 32 (pastilla) + 8.
  var BOTTOM_STACKED = 92, FOOT_GAP = 8;
  // Barra de contingut (0.3.0): tota l'amplada, damunt de la franja del peu; la graella sempre en
  // conserva GRID_MIN px. Amb la barra visible, el panell dret s'acaba damunt seu i la franja del peu
  // té tota l'amplada (els indicadors ja no s'han d'encabir al costat del panell).
  var CBAR_GAP = 8, GRID_MIN = 120;

  // Cicles dels botons de la barra d'eines (0.2.0). Les codificacions surten de GCSV.ENCODINGS i
  // se'n salten les que aquest navegador no pot descodificar.
  var ENC_ORDER = ['utf-8', 'windows-1252', 'cp850', 'utf-16le', 'utf-16be', 'iso-8859-1'];
  var OWN_DECODERS = { cp850: 1, cp437: 1, 'iso-8859-1': 1 }; // src/core/encoding.js, sense TextDecoder
  function encSupported(e) {
    if ((GCSV.ENCODINGS || []).indexOf(e) < 0) return false;
    if (OWN_DECODERS[e]) return true;
    try { new TextDecoder(e); return true; } catch (err) { return false; }
  }
  var ENC_CYCLE = ENC_ORDER.filter(encSupported);
  var SEP_CYCLE = ['\t', ',', ';', '|', ' '];
  function nextEncoding(cur) {
    var i = ENC_CYCLE.indexOf(cur);
    return ENC_CYCLE[(i + 1) % ENC_CYCLE.length]; // fora del cicle (p. ex. macintosh) -> la primera
  }
  function nextSeparator(seps) {
    var i = seps && seps.length === 1 ? SEP_CYCLE.indexOf(seps[0]) : -1;
    return SEP_CYCLE[(i + 1) % SEP_CYCLE.length]; // cap, diversos o un altre -> el primer (tabulador)
  }
  var SEP_SYMBOL = { '\t': '⇥', ' ': '␣' };
  function sepLabel(seps) {
    var t = GCSV.t;
    if (!seps || !seps.length) return { sym: '—', name: t('st.sep.none') };
    var names = seps.map(GCSV.sepName);
    return {
      sym: seps.map(function (x) { return SEP_SYMBOL[x] || x; }).join(' '),
      name: names.map(function (x, i) { return seps[i] === '|' ? t('tb.sep.pipe') : x.long; }).join(', '),
    };
  }
  function encName(e) { return GCSV.encodingLabel ? GCSV.encodingLabel(e) : e; }
  var PROGRESS_DELAY = 250; // ms: les operacions curtes no mostren el diàleg de progrés
  var COLINFO_DELAY = 120;

  // El mateix protocol del worker executat a la pàgina (respostes asíncrones, com un worker).
  function inPageWorker() {
    var w = { onmessage: null, onerror: null, onmessageerror: null, terminated: false };
    var handle = GCSV.createHandler(function (msg) {
      setTimeout(function () { if (!w.terminated && w.onmessage) w.onmessage({ data: msg }); }, 0);
    });
    w.postMessage = function (m) { setTimeout(function () { if (!w.terminated) handle(m); }, 0); };
    w.terminate = function () { w.terminated = true; };
    return w;
  }

  function blobWorkerFactory(doc, win) {
    var url = null;
    return function () {
      var src = doc.getElementById('gcsv-worker-src');
      if (src && typeof win.Worker === 'function' && win.Blob && win.URL && win.URL.createObjectURL) {
        try {
          if (!url) url = win.URL.createObjectURL(new win.Blob([src.textContent], { type: 'text/javascript' }));
          return new win.Worker(url);
        } catch (e) { /* cau al protocol a la pàgina */ }
      }
      return inPageWorker();
    };
  }

  function safeStore(win) {
    return {
      get: function (k) { try { return win.localStorage.getItem(k); } catch (e) { return null; } },
      set: function (k, v) { try { win.localStorage.setItem(k, v); } catch (e) { /* res */ } },
    };
  }

  function isField(n) {
    return !!n && (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.tagName === 'SELECT' || n.isContentEditable);
  }
  function focusEl(n) { if (n) { try { n.focus({ preventScroll: true }); } catch (e) { n.focus(); } } }
  function cancelled(err) { return !!err && err.message === 'cancelled'; }
  function errText(err) { return err && err.message ? err.message : String(err); }

  function App(root, opts) {
    var self = this;
    this.root = root;
    this.d = root.ownerDocument;
    this.win = opts.window || this.d.defaultView;
    this.opts = opts;
    this.store = safeStore(this.win);
    this.doc = null;
    this.dirty = false;
    this.state = { canUndo: false, canRedo: false };
    this.busy = false;
    this.workerGen = 0;
    this._userCancel = false;
    this._restoring = false;
    this._colSeq = 0;
    this._colTimer = 0;
    this._chrome = { top: DEFAULT_TOP, right: MARGIN + GCSV.SidePanel.WIDTH + GAP, bottom: BOTTOM, margin: MARGIN };

    // 0.5.3: la landing obre l'app amb ?lang=ca|en: val com si s'hagués triat al menú. El paràmetre es treu de
    // l'adreça perquè un canvi d'idioma posterior no es perdi en recarregar.
    var asked = null;
    try {
      var loc = this.win.location, q = /[?&]lang=(ca|en)(?=&|$)/.exec(loc.search);
      if (q) {
        asked = q[1];
        this.store.set('gcsv.lang', asked);
        this.win.history.replaceState(this.win.history.state, '', loc.pathname + loc.search.replace(/([?&])lang=(ca|en)(&|$)/, function (m, a, b, c) { return c ? a : ''; }) + loc.hash);
      }
    } catch (e) { /* sense adreça o historial: només compta l'idioma demanat */ }
    var lang = asked || this.store.get('gcsv.lang');
    GCSV.setLang(lang && GCSV.STRINGS[lang] ? lang : 'ca');
    this.d.documentElement.lang = GCSV.lang;
    var theme = this.store.get('gcsv.theme') || this.d.documentElement.getAttribute('data-theme');
    if (theme !== 'dark' && theme !== 'light') theme = this.win.matchMedia && this.win.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    this.d.documentElement.setAttribute('data-theme', theme);

    this._build();
    this.panel.setOpen(this.store.get('gcsv.panel') !== 'closed');

    this._workerFactory = opts.createWorker || blobWorkerFactory(this.d, this.win);
    this.client = new GCSV.WorkerClient(this._workerFactory, { onRespawn: function () { self._onRespawn(); } });
    this.grid = new GCSV.Grid(this.canvas, this.client, function () { return self.getChrome(); });
    this.grid.onActiveChange = function (cell) {
      self._updateStatus(); self._scheduleColumnInfo(cell.c); self._updateContent();
      if (self.rowViewer.isOpen) self.rowViewer.setRow(cell.r, cell.c, false);
    };
    this.grid.onSelectionChange = function () { self._updateStatus(); self._updateSelectionPanel(); };
    this.grid.onEdit = function (r, c, v) { return self._edit(r, c, v); };
    this.grid.onDelete = function () { self.clearSelection(); };
    this.grid.onTypeLabel = function (c) { self.typeDialog([c]); };
    this.grid.onMove = function (axis, iv, to) { self.moveItems(axis, iv, to); };
    // onViewChange arriba a cada dibuix: només si la vista ha canviat (desplaçament, zoom) s'amaga el
    // globus i es recol·loca el visor de fila (que tampoc no escriu res si la posició no canvia)
    this._lastView = '';
    this.grid.onViewChange = function (v) {
      self._updateZoom(v.zoom);
      var k = v.zoom + ',' + v.sx + ',' + v.sy;
      if (k === self._lastView) return;
      self._lastView = k;
      if (self.tip) self.tip.hide();
      if (self.rowViewer.isOpen) self.rowViewer.place();
    };
    this.tip = new GCSV.CellTip(this.grid, { fetch: function (r, c) { return self.client.call('cell', { r: r, c: c, max: GCSV.CellTip.MAX_CHARS }); } });
    this.root.appendChild(this.tip.el);
    this.grid.onSizesCommit = function (view) { self._pushView(view); };
    this._inv = this.store.get('gcsv.inv') === 'on';
    if (this._inv) this.setInvisibles(true);

    var storage = opts.recentStorage !== undefined ? opts.recentStorage
      : (typeof this.win.showOpenFilePicker === 'function' && this.win.indexedDB ? GCSV.idbRecentStorage(this.win.indexedDB) : null);
    this.recentEnabled = !!storage && typeof this.win.showOpenFilePicker === 'function';
    this.recent = storage ? new GCSV.RecentFiles(storage) : null;
    this.recentList = [];
    this.ready = this.recent ? this.recent.list().then(function (l) { self.recentList = l; }) : Promise.resolve();

    this._listen();
    this._layout();
    this._updateTitle();
    this._updateZoom(1);

    // Benvinguda a cada inici, amb els fitxers recents quan arriben de l'emmagatzematge
    this.splash.opts.recentEnabled = this.recentEnabled;
    if (opts.splash !== false) {
      this.splash.show();
      this.ready.then(function () { self.splash.setRecents(self.recentList); });
    }
  }

  // --- DOM ---
  App.prototype._build = function () {
    var d = this.d, el = GCSV.el, self = this, t = GCSV.t;
    var frag = d.createDocumentFragment();
    this.panel = new GCSV.SidePanel(d, { onToggle: function (open) { self._panelChanged(open); },
      onType: function (type) { self.setColumnType(type); }, onFormat: function () { self.typeDialog(); } });
    this.status = new GCSV.StatusPill(d, { onEnc: function () { self.cycleEncoding(); }, onSep: function () { self.cycleSeparator(); } });
    this.canvas = el(d, 'canvas', { class: 'gcsv-canvas' });
    var host = el(d, 'div', { class: 'gcsv-stage' }, [this.canvas]);

    this.logo = el(d, 'span', { class: 'logo', id: 'gcsv-logo', 'aria-hidden': 'true' });
    this.logo.innerHTML = GCSV.logoSVG(28); // SVG generat per l'app, sense dades externes
    this.fileName = el(d, 'span', { class: 'bar-file-name', 'data-role': 'filename' });
    this.dirtyDot = el(d, 'span', { class: 'bar-dirty', 'data-role': 'dirty', hidden: true, text: '•' });
    this.menubar = new GCSV.MenuBar(d, function () { return self._menuSpec(); });
    this.zoomOut = el(d, 'button', { type: 'button', class: 'zoom-btn', 'data-role': 'zoom-out', text: '−' });
    this.zoomPct = el(d, 'button', { type: 'button', class: 'zoom-pct', 'data-role': 'zoom-reset' });
    this.zoomIn = el(d, 'button', { type: 'button', class: 'zoom-btn', 'data-role': 'zoom-in', text: '+' });
    this.zoomOut.addEventListener('click', function () { self.run('zoomOut'); });
    this.zoomIn.addEventListener('click', function () { self.run('zoomIn'); });
    this.zoomPct.addEventListener('click', function () { self.run('zoomReset'); });
    this.zoomGroup = el(d, 'div', { class: 'bar-zoom', role: 'group' }, [this.zoomOut, this.zoomPct, this.zoomIn]);
    this.bar = el(d, 'header', { class: 'gcsv-bar', 'data-role': 'bar' }, [
      el(d, 'div', { class: 'bar-brand' }, [this.logo, el(d, 'span', { class: 'bar-name', text: 'guaitaCSVedit' })]),
      el(d, 'div', { class: 'bar-file' }, [this.fileName, this.dirtyDot]),
      this.menubar.el,
      this.zoomGroup,
    ]);

    this.emptyTitle = el(d, 'p', { class: 'empty-title' });
    this.emptyOpen = el(d, 'button', { type: 'button', class: 'primary', 'data-role': 'empty-open' });
    this.emptyKey = el(d, 'p', { class: 'empty-key' });
    this.emptyOpen.addEventListener('click', function () { self.open(); });
    var emptyLogo = el(d, 'div', { class: 'empty-logo', 'aria-hidden': 'true' });
    emptyLogo.innerHTML = GCSV.logoSVG(72);
    this.empty = el(d, 'section', { class: 'gcsv-empty', 'data-role': 'empty' }, [
      el(d, 'div', { class: 'empty-card' }, [emptyLogo, this.emptyTitle, this.emptyOpen, this.emptyKey]),
    ]);
    this.drop = el(d, 'div', { class: 'gcsv-drop', 'data-role': 'drop', hidden: true, 'aria-hidden': 'true' });

    // Barra d'eines: botons de cicle de codificació i separador (icona + valor actual)
    function tbButton(role, icon, onClick) {
      var ic = el(d, 'span', { class: 'tb-ico', 'aria-hidden': 'true' });
      ic.innerHTML = GCSV.iconSVG(icon); // SVG generat per l'app
      var sym = el(d, 'span', { class: 'tb-sym', 'aria-hidden': 'true' });
      var val = el(d, 'span', { class: 'tb-val' });
      var b = el(d, 'button', { type: 'button', class: 'tb-btn', 'data-role': role, disabled: true }, [ic, sym, val]);
      b.addEventListener('click', onClick);
      return { btn: b, sym: sym, val: val };
    }
    this.tbEnc = tbButton('tb-enc', 'encoding', function () { self.cycleEncoding(); });
    this.tbSep = tbButton('tb-sep', 'separator', function () { self.cycleSeparator(); });
    this.toolbar = el(d, 'div', { class: 'gcsv-toolbar', 'data-role': 'toolbar', role: 'group' }, [this.tbEnc.btn, this.tbSep.btn]);
    this.footer = el(d, 'footer', { class: 'gcsv-foot', 'data-role': 'footer' });
    this._cbarOn = this.store.get('gcsv.cbar') !== 'off';
    this._cbSeq = 0;
    this.cbar = new GCSV.ContentBar(d, {
      onRow: function () { self.toggleRowViewer(); },
      onResize: function () { self._layout(); },
      onResizeEnd: function (h) { self.store.set('gcsv.cbar.h', String(h)); },
    });
    var cbh = parseInt(this.store.get('gcsv.cbar.h'), 10);
    if (cbh > 0) this.cbar.height = cbh;
    this.rowViewer = new GCSV.RowViewer(d, {
      fetch: function (r, cols) { return self.client.call('rowValues', { r: r, cols: cols, max: GCSV.RowViewer.FIELD_MAX }).then(function (x) { return x.values; }); },
      columns: function () { return self.doc ? self.doc.info.columns || [] : []; },
      colCount: function () { return self.doc ? self.doc.info.colCount : 0; },
      anchor: function () {
        var a = self.grid.active, r = self.rowViewer.r >= 0 ? self.rowViewer.r : a.r;
        return { cell: self.grid.cellRect(r, a.c), data: self.grid.dataRect() };
      },
      onEdit: function (r, c, value, orig) { return self.grid.setValue(r, c, value, orig); },
      onClose: function () { focusEl(self.canvas); },
      onSave: function (shift) { if (shift) self.saveAs(); else self.save(); },
      onOpen: function () { self.open(); },
    });

    this.splash = new GCSV.Splash(d, {
      recentEnabled: false, // es fixa al constructor, quan se sap si hi ha recents
      onOpen: function () { self.open(); },
      onRecent: function (entry) { self.openRecent(entry); },
      // en tancar a l'inici (el focus era al body), el focus va al botó Obre o a la graella
      onClose: function () {
        var a = self.d.activeElement;
        if (a && a !== self.d.body) return;
        focusEl(self.empty.hidden ? self.canvas : self.emptyOpen);
      },
      onRemove: function (entry) {
        if (!self.recent) return [];
        return self.recent.remove(entry).then(function (l) { self.recentList = l; return l; });
      },
    });

    [host, this.empty, this.panel.el, this.cbar.el, this.rowViewer.el, this.status.el, this.status.tip, this.footer, this.bar, this.toolbar, this.drop, this.splash.el].forEach(function (n) { frag.appendChild(n); });
    this.root.insertBefore(frag, this.root.firstChild);

    var icon = d.querySelector('link[rel="icon"]');
    if (!icon) { icon = d.createElement('link'); icon.rel = 'icon'; d.head.appendChild(icon); }
    icon.href = GCSV.faviconDataURI();
    this._renderTexts(true);
    void t;
  };

  App.prototype._renderTexts = function (first) {
    var t = GCSV.t;
    this.bar.setAttribute('aria-label', t('bar.label'));
    this.menubar.el.setAttribute('aria-label', t('bar.menus'));
    if (!first) this.menubar.render();
    this.dirtyDot.title = t('bar.dirty');
    this.dirtyDot.setAttribute('aria-label', t('bar.dirty'));
    this.dirtyDot.setAttribute('role', 'img');
    this.zoomGroup.setAttribute('aria-label', t('zoom.label'));
    this.zoomOut.setAttribute('aria-label', t('cmd.zoomOut'));
    this.zoomOut.title = t('cmd.zoomOut');
    this.zoomIn.setAttribute('aria-label', t('cmd.zoomIn'));
    this.zoomIn.title = t('cmd.zoomIn');
    this.zoomPct.title = t('cmd.zoomReset');
    this.canvas.setAttribute('aria-label', t('grid.label'));
    this.emptyTitle.textContent = t('empty.title');
    this.emptyOpen.textContent = t('empty.open');
    this.emptyKey.textContent = t('empty.key');
    this.toolbar.setAttribute('aria-label', t('tb.label'));
    this.footer.textContent = GCSV.APP_SIGNATURE();
    this.footer.setAttribute('aria-label', t('foot.label'));
    this.splash.renderTexts();
    this._updateToolbar();
    this.panel.renderTexts();
    this.status.renderTexts();
    this.cbar.renderTexts();
    this.rowViewer.renderTexts();
    if (this.search) { this.search.renderTexts(); if (this._searchOpen() && this.doc) this._runSearch(); }
    if (this.grid) this.grid.refreshTheme(); // torna a dibuixar els noms de columna per defecte
  };

  // --- menús ---
  App.prototype._menuSpec = function () {
    var t = GCSV.t, self = this, has = !!this.doc;
    var theme = this.d.documentElement.getAttribute('data-theme');
    var acol = has && this.grid ? (this.doc.info.columns || [])[this.grid.active.c] : null, activeType = acol && acol.type;
    function key(s) { return s ? s.replace('Shift', t('key.shift')) : s; }
    function cmd(id, k, extra) {
      var it = { id: id, label: t('cmd.' + id), key: key(k), run: function () { self.run(id); } };
      if (extra) for (var x in extra) it[x] = extra[x];
      return it;
    }
    function later(id) { return { id: id, label: t('cmd.' + id), disabled: true, note: t('menu.later') }; } // sense versió assignada
    function soon(id, v, k) { return { id: id, label: t('cmd.' + id), since: v, key: key(k) }; }
    var SEP = { sep: true };
    var file = [cmd('open', 'Ctrl+O'), cmd('save', 'Ctrl+S', { disabled: !has }), cmd('saveAs', 'Ctrl+Shift+S', { disabled: !has }), SEP,
      cmd('reinterpret', null, { disabled: !has }), cmd('encoding', null, { disabled: !has })];
    if (this.recentEnabled) {
      file.push(SEP, { id: 'recent', label: t('cmd.recent'), submenu: function () {
        if (!self.recentList.length) return [{ id: 'recent-none', label: t('recent.none'), disabled: true }];
        return self.recentList.map(function (e, i) {
          var note = '';
          try { note = new Date(e.date).toLocaleDateString(GCSV.lang === 'en' ? 'en' : 'ca'); } catch (err) { /* res */ }
          return { id: 'recent:' + i, label: e.name, note: note, run: function () { self.openRecent(e); } };
        });
      } });
    }
    file.push(SEP, cmd('close', null, { disabled: !has }));
    return [
      { id: 'file', label: t('menu.file'), icon: 'file', items: file },
      { id: 'edit', label: t('menu.edit'), icon: 'edit', items: [
        cmd('undo', 'Ctrl+Z', { disabled: !has || !this.state.canUndo }), cmd('redo', 'Ctrl+Y', { disabled: !has || !this.state.canRedo }), SEP,
        cmd('cut', 'Ctrl+X', { disabled: !has }), cmd('copy', 'Ctrl+C', { disabled: !has }), cmd('paste', 'Ctrl+V', { disabled: !has }),
        cmd('clearCells', t('sc.delete.k'), { disabled: !has }), SEP,
        cmd('selectAll', 'Ctrl+A', { disabled: !has }), cmd('editCell', 'F2', { disabled: !has })] },
      { id: 'rows', label: t('menu.rows'), icon: 'rows', items: [
        cmd('rowInsertAbove', null, { disabled: !has }), cmd('rowInsertBelow', null, { disabled: !has }),
        cmd('rowDuplicate', null, { disabled: !has }), cmd('rowDelete', null, { disabled: !has }), SEP,
        cmd('rowUp', 'Alt+↑', { disabled: !has }), cmd('rowDown', 'Alt+↓', { disabled: !has })] },
      { id: 'columns', label: t('menu.columns'), icon: 'columns', items: [
        cmd('colInsertLeft', null, { disabled: !has }), cmd('colInsertRight', null, { disabled: !has }),
        cmd('colDuplicate', null, { disabled: !has }), cmd('colDelete', null, { disabled: !has }), cmd('colRename', null, { disabled: !has }), SEP,
        cmd('colLeft', 'Alt+←', { disabled: !has }), cmd('colRight', 'Alt+→', { disabled: !has }),
        cmd('colHide', null, { disabled: !has }), cmd('colShowAll', null, { disabled: !has || !this.grid.hiddenCols().length }), SEP,
        { id: 'colType', label: t('cmd.colType'), disabled: !has, submenu: function () {
          return GCSV.TYPES.map(function (ty) { return cmd('type-' + ty, null, { label: t('type.' + ty), checked: activeType === ty, radio: true }); });
        } },
        cmd('colFormat', null, { disabled: !has }), cmd('colNormalize', null, { disabled: !has || !activeType || activeType === 'text' }), SEP,
        cmd('colSplit', null, { disabled: !has }), later('colMerge'), later('colExtract')] },
      { id: 'data', label: t('menu.data'), icon: 'data', items: [cmd('sort', null, { disabled: !has }), cmd('filter', null, { disabled: !has }), cmd('clearFilters', null, { disabled: !has || !(this._filters && this._filters.length) }), cmd('transpose', null, { disabled: !has }), SEP, cmd('duplicates', null, { disabled: !has }), cmd('dupClear', null, { disabled: !has || !this._dupSpec }), cmd('selectInvalid', null, { disabled: !has })] },
      { id: 'clean', label: t('menu.clean'), icon: 'clean', items: ['case', 'spaces', 'punctuation', 'accents', 'blanks', 'fill'].map(function (id) { return cmd(id, null, { disabled: !has }); }) },
      { id: 'search', label: t('menu.search'), icon: 'search', items: [cmd('find', 'Ctrl+F', { disabled: !has }), cmd('replace', 'Ctrl+H', { disabled: !has }), cmd('findNext', 'F3', { disabled: !has }), cmd('findPrev', 'Shift+F3', { disabled: !has }), cmd('findAll', null, { disabled: !has })] },
      { id: 'view', label: t('menu.view'), icon: 'view', items: [
        { id: 'zoom', label: t('cmd.zoom'), submenu: [cmd('zoomIn', 'Ctrl++'), cmd('zoomOut', 'Ctrl+−'), cmd('zoomReset', 'Ctrl+0')] },
        { id: 'theme', label: t('cmd.theme'), submenu: [cmd('theme-dark', null, { checked: theme === 'dark', radio: true }), cmd('theme-light', null, { checked: theme === 'light', radio: true })] },
        { id: 'sizes', label: t('cmd.sizes'), disabled: !has, submenu: [
          cmd('colWider'), cmd('colNarrower'), cmd('colFit'), SEP, cmd('rowTaller'), cmd('rowShorter'), cmd('rowFit'), SEP, cmd('sizeReset')] },
        cmd('panel', null, { checked: this.panel.open }),
        cmd('contentBar', null, { checked: this._cbarOn }),
        cmd('rowViewer', t('key.rowViewer'), { disabled: !has, checked: !!this.rowViewer && this.rowViewer.isOpen }),
        cmd('invisibles', null, { checked: !!this._inv }),
        { id: 'lang', label: t('cmd.lang'), submenu: [cmd('lang-ca', null, { checked: GCSV.lang === 'ca', radio: true }), cmd('lang-en', null, { checked: GCSV.lang === 'en', radio: true })] }] },
      { id: 'help', label: t('menu.help'), icon: 'help', items: [soon('help', '1.0'), cmd('whatsNew'), cmd('shortcuts'), SEP, cmd('about')] },
    ];
  };

  App.prototype.run = function (id) {
    var g = this.grid;
    switch (id) {
      case 'open': return this.open();
      case 'save': return this.save();
      case 'saveAs': return this.saveAs();
      case 'reinterpret': return this.reinterpretDialog();
      case 'encoding': return this.encodingDialog();
      case 'invisibles': return this.setInvisibles(!this._inv);
      case 'whatsNew': return this.showWhatsNew();
      case 'close': return this.close();
      case 'undo': return this.undo();
      case 'redo': return this.redo();
      case 'selectAll': if (this.doc) { g.selectAll(); focusEl(this.canvas); } return;
      case 'editCell': if (this.doc) g.editActive(); return;
      case 'cut': return this.cutSelection();
      case 'copy': return this.copySelection();
      case 'paste': return this.pasteFromClipboard();
      case 'clearCells': return this.clearSelection();
      case 'rowInsertAbove': case 'rowInsertBelow': return this.insertItems('rows', id === 'rowInsertBelow');
      case 'colInsertLeft': case 'colInsertRight': return this.insertItems('cols', id === 'colInsertRight');
      case 'rowDuplicate': case 'colDuplicate': return this.duplicateItems(id === 'rowDuplicate' ? 'rows' : 'cols');
      case 'rowDelete': case 'colDelete': return this.deleteItems(id === 'rowDelete' ? 'rows' : 'cols');
      case 'rowUp': case 'rowDown': if (this.doc) g.moveSelection('rows', id === 'rowUp' ? -1 : 1); return;
      case 'colLeft': case 'colRight': if (this.doc) g.moveSelection('cols', id === 'colLeft' ? -1 : 1); return;
      case 'case': case 'spaces': case 'punctuation': case 'accents': case 'blanks': case 'fill': return this.cleanDialog(id);
      case 'colSplit': return this.splitDialog();
      case 'duplicates': return this.duplicatesDialog();
      case 'dupClear': return this.clearDupMarks();
      case 'colRename': return this.renameColumn();
      case 'transpose': return this.transposeDialog();
      case 'sort': return this.sortDialog();
      case 'filter': return this.filterDialog();
      case 'clearFilters': return this.clearFilters();
      case 'find': case 'replace': return this.openSearch(id === 'replace');
      case 'findNext': case 'findPrev': return this.findNext(id === 'findPrev' ? -1 : 1);
      case 'findAll': this.openSearch(false); return this.selectFound();
      case 'colHide': this.hideColumns(); return this._searchDirty();
      case 'colShowAll': if (this.doc) { g.setHiddenCols(null); this._searchDirty(); } return;
      case 'colFormat': return this.typeDialog();
      case 'colNormalize': return this.normalizeColumns();
      case 'selectInvalid': return this.selectInvalid();
      case 'type-text': case 'type-integer': case 'type-decimal': case 'type-datetime': case 'type-boolean': return this.setColumnType(id.slice(5));
      case 'colWider': case 'colNarrower': if (this.doc) g.resizeSelection('cols', id === 'colWider' ? 1 : -1); return;
      case 'rowTaller': case 'rowShorter': if (this.doc) g.resizeSelection('rows', id === 'rowTaller' ? 1 : -1); return;
      case 'colFit': return this.doc ? g.autofitSelection('cols') : undefined;
      case 'rowFit': return this.doc ? g.autofitSelection('rows') : undefined;
      case 'sizeReset': if (this.doc) g.resetSizes(); return;
      case 'zoomIn': g.setZoom(g.view.zoom * 1.25); return this._updateZoom(g.view.zoom);
      case 'zoomOut': g.setZoom(g.view.zoom / 1.25); return this._updateZoom(g.view.zoom);
      case 'zoomReset': g.setZoom(1); return this._updateZoom(g.view.zoom);
      case 'theme-dark': case 'theme-light': return this.setTheme(id.slice(6));
      case 'panel': this.panel.setOpen(!this.panel.open); return this._panelChanged(this.panel.open);
      case 'contentBar': return this.setContentBar(!this._cbarOn);
      case 'rowViewer': return this.toggleRowViewer();
      case 'lang-ca': case 'lang-en': return this.setLang(id.slice(5));
      case 'shortcuts': return this._showShortcuts();
      case 'about': return this._showAbout();
    }
  };

  App.prototype.setTheme = function (theme) {
    this.d.documentElement.setAttribute('data-theme', theme);
    this.store.set('gcsv.theme', theme);
  };

  App.prototype.setLang = function (lang) {
    if (!GCSV.setLang(lang)) return;
    this.d.documentElement.lang = lang;
    this.store.set('gcsv.lang', lang);
    this._renderTexts(false);
    this._layout();
  };

  App.prototype._panelChanged = function (open) {
    this.store.set('gcsv.panel', open ? 'open' : 'closed');
    this._layout();
  };

  // --- disposició i zona segura ---
  App.prototype.getChrome = function () {
    var c = this._chrome;
    return { top: c.top, right: c.right, bottom: c.bottom, margin: c.margin };
  };

  App.prototype._layout = function () {
    var s = this.d.documentElement.style;
    var r = this.bar.getBoundingClientRect();
    // la barra d'eines va just sota la barra flotant (que pot ocupar dues línies si és estreta)
    if (r.height > 0) s.setProperty('--bar-bottom', Math.ceil(r.bottom) + 'px');
    var tr = this.toolbar.getBoundingClientRect();
    var top = tr.height > 0 ? Math.ceil(tr.bottom) + 8 : r.height > 0 ? Math.ceil(r.bottom) + TOOLBAR_GAP + TOOLBAR_H + 8 : DEFAULT_TOP;
    var fw = Math.ceil(this.footer.getBoundingClientRect().width || 0);
    s.setProperty('--foot-w', fw + 'px');
    var right = MARGIN + (this._searchOpen() ? GCSV.SearchPanel.WIDTH : this.panel.width()) + GAP;
    var cb = this._cbarShown();
    this.cbar.el.hidden = !cb;
    // franja del peu: amb la barra de contingut, el panell no hi arriba i té tota l'amplada
    var bandRight = cb ? MARGIN : right;
    // amplada natural de la pastilla (scrollWidth inclou el que quedaria retallat)
    var pill = this.status.el.hidden ? 0 : (this.status.el.scrollWidth || 0);
    this._pillW = pill;
    var room = (this.win.innerWidth || 0) - bandRight - MARGIN - fw - FOOT_GAP;
    var stacked = pill > 0 && pill > room;
    var band = stacked ? BOTTOM_STACKED : BOTTOM, bottom = band;
    if (cb) {
      this.cbar.setMax((this.win.innerHeight || 0) - top - band - CBAR_GAP - GRID_MIN);
      this.cbar.el.style.height = this.cbar.height + 'px';
      bottom = band + this.cbar.height + CBAR_GAP;
    }
    s.setProperty('--band-right', bandRight + 'px');
    s.setProperty('--cbar-bottom', band + 'px');
    s.setProperty('--side-bottom', (cb ? bottom : MARGIN) + 'px');
    if (stacked) this.d.documentElement.setAttribute('data-foot', 'stacked');
    else this.d.documentElement.removeAttribute('data-foot');
    var prev = this._chrome;
    this._chrome = { top: top, right: right, bottom: bottom, margin: MARGIN };
    s.setProperty('--chrome-top', top + 'px');
    s.setProperty('--chrome-right', right + 'px');
    s.setProperty('--chrome-bottom', bottom + 'px');
    if (this.grid && (prev.top !== top || prev.right !== right || prev.bottom !== bottom)) this.grid.setZoom(this.grid.view.zoom);
    if (this.rowViewer && this.rowViewer.isOpen) this.rowViewer.place();
  };

  // --- barra de contingut i visor de fila (0.3.0) ---
  App.prototype._cbarShown = function () { return this._cbarOn && !!this.doc; };

  App.prototype.setContentBar = function (on) {
    this._cbarOn = !!on;
    this.store.set('gcsv.cbar', on ? 'on' : 'off');
    this._layout();
    this._updateContent();
  };

  // Valor complet de la cel·la activa, del worker (retallat a ContentBar.MAX_CHARS).
  // Amb retard curt (CBAR_DELAY): mantenir premuda una fletxa no fa una petició per pas.
  var CBAR_DELAY = 50;
  App.prototype._updateContent = function () {
    var d = this.doc, seq = ++this._cbSeq, self = this;
    this.win.clearTimeout(this._cbTimer);
    if (!d || !d.info.rowCount || !d.info.colCount) { this.cbar.clear(); return; }
    if (!this._cbarShown()) return;
    this._cbTimer = this.win.setTimeout(function () { self._fetchContent(d, seq); }, CBAR_DELAY);
  };
  App.prototype._fetchContent = function (d, seq) {
    var self = this;
    if (seq !== this._cbSeq || this.doc !== d) return;
    var a = this.grid.active, cols = d.info.columns || [];
    this.client.call('cell', { r: a.r, c: a.c, max: GCSV.ContentBar.MAX_CHARS + 1 }).then(function (res) {
      if (seq !== self._cbSeq || self.doc !== d) return;
      self.cbar.show({ row: a.r, col: a.c, name: (cols[a.c] || {}).name, value: res.value, length: res.length });
    }, function () { /* sense taula */ });
  };

  App.prototype.toggleRowViewer = function () {
    if (this.rowViewer.isOpen) { this.rowViewer.close(); return Promise.resolve(); }
    return this.openRowViewer();
  };

  App.prototype.openRowViewer = function () {
    var d = this.doc, self = this;
    if (!d || !d.info.rowCount || !d.info.colCount || GCSV.isModalOpen(this.d)) return Promise.resolve();
    this.tip.hide();
    return this.grid.commitEdit().then(function () {
      if (self.doc !== d) return;
      var a = self.grid.active;
      return self.rowViewer.isOpen ? self.rowViewer.setRow(a.r, a.c, true) : self.rowViewer.open(a.r, a.c);
    });
  };

  App.prototype._updateZoom = function (z) {
    var pct = Math.round(z * 100) + '%';
    if (this.zoomPct.textContent !== pct) {
      this.zoomPct.textContent = pct;
      this.zoomPct.setAttribute('aria-label', GCSV.t('zoom.value', { v: pct }));
    }
  };

  App.prototype._updateTitle = function () {
    var name = this.doc ? this.doc.name : '';
    var app = 'guaitaCSVedit ' + GCSV.APP_VERSION;
    this.d.title = this.doc ? (this.dirty ? '• ' : '') + app + ' — ' + name : app;
    this.fileName.textContent = name;
    this.dirtyDot.hidden = !this.dirty;
    this.empty.hidden = !!this.doc;
  };

  App.prototype._setDirty = function (dirty) {
    if (this.dirty === !!dirty) return;
    this.dirty = !!dirty;
    this._updateTitle();
  };

  App.prototype._updateStatus = function () {
    var d = this.doc;
    this._updateToolbar();
    if (!d) { this.status.update(null); return; }
    var seps = d.opts.separators || [], gs = this.grid.getSelection();
    this.status.update({
      // un sol rectangle (també el que queda després de treure'n part amb Ctrl+clic): el d'aquest
      rows: d.info.rowCount, cols: d.info.colCount, sel: gs.rects.length === 1 ? gs.rects[0] : this.grid.selection,
      selCells: gs.cellCount, selParts: gs.rects.length,
      filtered: this.grid.rows.hiddenCount() ? d.info.rowCount - this.grid.rows.hiddenCount() : null,
      encoding: d.encoding, separators: seps, lineEnding: d.detected.lineEnding,
      encNext: encName(nextEncoding(d.encoding)), sepNext: GCSV.sepName(nextSeparator(seps)).long,
    });
    // si el text dels indicadors canvia d'amplada, cal tornar a mirar si hi caben al costat del peu
    if ((this.status.el.scrollWidth || 0) !== this._pillW) this._layout();
  };

  // --- barra d'eines: cicles de codificació i separador ---
  App.prototype._updateToolbar = function () {
    if (!this.tbEnc) return;
    var t = GCSV.t, d = this.doc, e = this.tbEnc, p = this.tbSep;
    e.btn.disabled = p.btn.disabled = !d;
    if (!d) {
      e.sym.textContent = ''; e.val.textContent = '—';
      p.sym.textContent = ''; p.val.textContent = '—';
      [e.btn, p.btn].forEach(function (b, i) {
        var lbl = (i ? t('imp.separators') : t('imp.encoding')) + '. ' + t('tb.off');
        b.setAttribute('aria-label', lbl); b.title = lbl;
      });
      return;
    }
    var cur = encName(d.encoding), nxt = encName(nextEncoding(d.encoding));
    e.val.textContent = cur;
    var el = t('tb.enc', { v: cur, next: nxt });
    e.btn.setAttribute('aria-label', el); e.btn.title = el;
    var seps = d.opts.separators || [], lab = sepLabel(seps), nl = sepLabel([nextSeparator(seps)]);
    p.sym.textContent = lab.sym;
    p.val.textContent = lab.name;
    var sl = t('tb.sep', { v: lab.name, next: nl.sym + ' ' + nl.name });
    p.btn.setAttribute('aria-label', sl); p.btn.title = sl;
  };

  App.prototype.cycleEncoding = function () {
    if (!this.doc) return Promise.resolve(false);
    var d = this.doc, enc = nextEncoding(d.encoding), t = GCSV.t;
    return this._reinterpret(enc, d.opts, t('st.enc', { v: encName(enc) }));
  };

  App.prototype.cycleSeparator = function () {
    if (!this.doc) return Promise.resolve(false);
    var d = this.doc, sep = nextSeparator(d.opts.separators), t = GCSV.t, opts = {};
    for (var k in d.opts) opts[k] = d.opts[k];
    opts.separators = [sep];
    return this._reinterpret(d.encoding, opts, t('st.sep', { v: GCSV.sepName(sep).long }));
  };

  // Torna a importar els bytes que el worker ja té (no es torna a llegir el fitxer) amb una altra
  // codificació o unes altres opcions. Amb canvis sense desar, demana confirmació (es perden).
  // Si falla, s'avisa i es torna a la interpretació anterior. Resol true si s'ha aplicat.
  App.prototype._reinterpret = function (encoding, opts, flash, guarded) {
    if (!this.doc || this.busy) return Promise.resolve(false);
    var self = this, d = this.doc, t = GCSV.t, focus = this.d.activeElement;
    var guard = guarded ? this._flushEdits().then(function () { return true; }) : this._guardEdits(d);
    function apply(enc, o, info) {
      var nd = {};
      for (var k in d) nd[k] = d[k];
      nd.encoding = enc; nd.opts = o; nd.info = info;
      nd.format = null; delete nd.tableHeader; // una interpretació nova: el format és el de la importació
      self._setDoc(nd);
      // en fer clic (o Intro) al botó, el focus s'hi queda per poder continuar el cicle
      if (focus && focus.isConnected && (self.toolbar.contains(focus) || self.status.el.contains(focus))) focusEl(focus);
    }
    return guard.then(function (ok) {
      if (!ok || self.doc !== d || self.busy) return false;
      self.busy = true;
      return self._import(encoding, opts, t('prog.import', { name: d.name })).then(function (info) {
        self.busy = false;
        if (self.doc !== d) return false;
        apply(encoding, opts, info);
        if (flash) self.status.flash(flash);
        return true;
      });
    }).catch(function (err) {
      self.busy = false;
      if (cancelled(err)) return false; // _onRespawn recupera el fitxer amb la interpretació anterior
      return self._showError(t('err.reint.title'), err, t('err.open', { name: d.name })).then(function () {
        if (self.doc !== d) return false;
        self.busy = true;
        return self._import(d.encoding, d.opts, t('prog.import', { name: d.name })).then(function (info) {
          self.busy = false;
          if (self.doc === d) apply(d.encoding, d.opts, info);
          return false;
        }, function () {
          self.busy = false;
          return self._restore().then(function () { return false; });
        });
      });
    });
  };

  // 0.3.0: abans de reinterpretar amb canvis sense desar: «Desa i continua» (desa pel camí normal; després
  // els bytes de referència són els desats, així que no es perd res), «Descarta els canvis» o Cancel·la.
  // Resol true si es pot continuar.
  App.prototype._guardEdits = function (d) {
    var self = this, t = GCSV.t;
    return this._flushEdits().then(function () {
      if (self.doc !== d || !self.dirty) return true;
      return GCSV.modal({ doc: self.d, title: t('reint.title'), body: t('reint.msg', { name: d.name }), role: 'alertdialog',
        buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: t('reint.discard'), value: 'ok' }, { label: t('reint.save'), value: 'save', primary: true }] })
        .done.then(function (v) {
          if (v === 'ok') return true;
          if (v !== 'save') return false;
          return self.save().then(function () { return self.doc === d && !self.dirty; });
        });
    });
  };

  // Fitxer › Reinterpreta…: el diàleg d'importació amb els paràmetres actuals sobre els bytes de referència
  // (els del fitxer obert o, després d'un desat, els desats). Amb canvis sense desar, primer es pregunta.
  App.prototype.reinterpretDialog = function () {
    if (!this.doc || this.busy) return Promise.resolve(false);
    var self = this, d = this.doc, t = GCSV.t;
    return this._guardEdits(d).then(function (ok) {
      if (!ok || self.doc !== d || self.busy) return null;
      var dialog = self.opts.importDialog || GCSV.openImportDialog;
      return dialog(self.client, { name: d.name, size: d.detected.size || 0 }, d.detected,
        { encoding: d.encoding, opts: d.opts, title: t('reint.dlgTitle', { name: d.name }), okLabel: t('reint.ok') });
    }).then(function (choice) {
      if (!choice || self.doc !== d) return false;
      return self._reinterpret(choice.encoding, choice.opts, t('st.reint'), true);
    });
  };

  // Fitxer › Codificació…: quadre amb la mostra de cada codificació; aplica pel mateix camí que el botó.
  App.prototype.encodingDialog = function () {
    if (!this.doc || this.busy) return Promise.resolve(false);
    var self = this, d = this.doc, t = GCSV.t, dialog = this.opts.encodingDialog || GCSV.openEncodingDialog;
    return this._flushEdits().then(function () {
      if (self.doc !== d) return null;
      return dialog(self.d, self.client, { current: d.encoding, detected: d.detected.encoding, bom: !!d.detected.bom });
    }).then(function (enc) {
      if (!enc || self.doc !== d) return false;
      return self._reinterpret(enc, d.opts, t('st.enc', { v: encName(enc) }));
    });
  };

  // Visualització › Caràcters invisibles: graella, barra de contingut i visor de fila (es recorda).
  App.prototype.setInvisibles = function (on) {
    this._inv = !!on;
    this.store.set('gcsv.inv', on ? 'on' : 'off');
    this.grid.setInvisibles(on);
    this.cbar.setInvisibles(on);
    this.rowViewer.setInvisibles(on);
  };

  // Columnes de la selecció (parts disjuntes incloses) al panell Columna.
  App.prototype._updateSelectionPanel = function () {
    var d = this.doc;
    if (!d || !d.info.colCount) { this.panel.showSelection(null); return; }
    this.panel.showSelection(this.grid.getSelection().cols, d.info.columns || []);
  };

  App.prototype._scheduleColumnInfo = function (c, now) {
    var self = this, seq = ++this._colSeq;
    this.win.clearTimeout(this._colTimer);
    var d = this.doc;
    if (!d || !d.info.colCount) { this.panel.showColumn(null); return; }
    var go = function () {
      self.client.call('columnInfo', { c: c }).then(function (info) {
        if (seq !== self._colSeq || self.doc !== d) return;
        info.total = d.info.colCount;
        self.panel.showColumn(info, d.info.rowCount);
      }, function () { /* sense taula: el panell es queda com està */ });
    };
    if (now) go(); else this._colTimer = this.win.setTimeout(go, COLINFO_DELAY);
  };

  // --- teclat, arrossegar, sortir ---
  App.prototype._listen = function () {
    var self = this, win = this.win, d = this.d;
    win.addEventListener('keydown', function (e) { self._onKey(e); });
    // L'editor de cel·la atura la propagació de les tecles: Ctrl+O / Ctrl+S s'han de capturar abans.
    // Primer es confirma el text de l'editor (no es perd) i després passa pel flux normal
    // (Obre demana si es descarten els canvis; Desa inclou el valor confirmat).
    win.addEventListener('keydown', function (e) {
      var tg = e.target;
      if (!tg || !tg.classList || !tg.classList.contains('gcsv-cell-editor')) return;
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.isComposing) return;
      var k = e.key && e.key.toLowerCase();
      if (k !== 'o' && k !== 's' && k !== 'f' && k !== 'h') return;
      e.preventDefault();
      e.stopPropagation();
      if (GCSV.isModalOpen(d)) return;
      var shift = e.shiftKey;
      self.grid.commitEdit().then(function () {
        if (k === 'o') self.open();
        else if (k === 'f' || k === 'h') self.openSearch(k === 'h');
        else if (shift) self.saveAs();
        else self.save();
      });
    }, true);
    win.addEventListener('keyup', function (e) { self._onKeyUp(e); });
    win.addEventListener('mousedown', function () { self._altArmed = false; }, true);
    // Esc a la graella (sense editar, una sola cel·la): surt cap a la barra de menús.
    d.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || e.target !== self.canvas || GCSV.isModalOpen(d)) return;
      if (self.rowViewer.isOpen) { e.preventDefault(); e.stopImmediatePropagation(); self.rowViewer.close(); return; }
      if (self.grid.getSelection().single) { e.preventDefault(); e.stopImmediatePropagation(); self.menubar.focusBar(0); }
    }, true);
    // Enganxar: l'esdeveniment paste dona el text sense demanar permís (Ctrl+V amb el focus a la graella)
    d.addEventListener('paste', function (e) {
      if (!self.doc || GCSV.isModalOpen(d) || isField(e.target)) return;
      if (e.target !== self.canvas && d.activeElement !== self.canvas) return;
      var dt = e.clipboardData || self.win.clipboardData;
      var txt = dt && typeof dt.getData === 'function' ? dt.getData('text/plain') || dt.getData('text') : '';
      e.preventDefault();
      self.pasteText(txt || '');
    });
    win.addEventListener('beforeunload', function (e) { if (self.dirty) { e.preventDefault(); e.returnValue = ''; } });
    win.addEventListener('resize', function () { self._layout(); });
    if (typeof win.ResizeObserver === 'function') {
      var ro = new win.ResizeObserver(function () { self._layout(); });
      ro.observe(this.bar);
      ro.observe(this.footer); // canvia d'amplada quan carrega IBM Plex Mono
    }
    // --foot-w i l'encaix dels indicadors depenen de les fonts incrustades: es tornen a mesurar quan carreguen
    if (d.fonts) {
      if (d.fonts.ready && typeof d.fonts.ready.then === 'function') d.fonts.ready.then(function () { self._layout(); });
      if (typeof d.fonts.addEventListener === 'function') d.fonts.addEventListener('loadingdone', function () { self._layout(); });
    }
    function hasFiles(e) { var ty = e.dataTransfer && e.dataTransfer.types; return !!ty && Array.prototype.indexOf.call(ty, 'Files') >= 0; }
    win.addEventListener('dragover', function (e) {
      if (!hasFiles(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = GCSV.isModalOpen(d) ? 'none' : 'copy';
      self.drop.hidden = GCSV.isModalOpen(d);
    });
    win.addEventListener('dragleave', function (e) { if (!e.relatedTarget) self.drop.hidden = true; });
    win.addEventListener('drop', function (e) {
      var dt = e.dataTransfer;
      if (!dt) return;
      e.preventDefault();
      self.drop.hidden = true;
      if (GCSV.isModalOpen(d) || self.busy) return;
      self.splash.close(); // la benvinguda mai bloqueja un fitxer arrossegat
      var item = dt.items && dt.items[0];
      // s'ha de demanar dins el mateix esdeveniment; amb el handle, Desa escriu al fitxer
      var hp = item && item.kind === 'file' && typeof item.getAsFileSystemHandle === 'function' ? item.getAsFileSystemHandle() : null;
      var file = dt.files && dt.files[0];
      if (file || hp) self._openDropped(file || null, hp);
    });
  };

  App.prototype._onKey = function (e) {
    var k = e.key;
    if (k !== 'Alt') this._altArmed = false;
    if (e.defaultPrevented) return;
    var ctrl = e.ctrlKey || e.metaKey, lower = k && k.length === 1 ? k.toLowerCase() : k;
    if (GCSV.isModalOpen(this.d)) {
      if (ctrl && (lower === 's' || lower === 'o')) e.preventDefault(); // cap diàleg del navegador a sota
      return;
    }
    if (k === 'F6') { e.preventDefault(); this._cycleFocus(e.shiftKey ? -1 : 1); return; }
    if (k === 'F10' && !ctrl && !e.altKey && !e.shiftKey) { e.preventDefault(); this.menubar.focusBar(); return; }
    if (k === 'F3' && !ctrl && !e.altKey && this.doc) { e.preventDefault(); this.findNext(e.shiftKey ? -1 : 1); return; }
    if (k === 'Alt') { this._altArmed = !ctrl && !e.shiftKey; return; }
    if (!ctrl || e.altKey) return;
    if (k === 'Enter' && e.shiftKey && !e.isComposing) { e.preventDefault(); this.toggleRowViewer(); return; }
    if (lower === 'o') { e.preventDefault(); this.open(); return; }
    if ((lower === 'f' || lower === 'h') && !e.shiftKey && this.doc) { e.preventDefault(); this.openSearch(lower === 'h'); return; }
    if (lower === 's') {
      e.preventDefault();
      if (e.shiftKey) this.saveAs(); else this.save();
      return;
    }
    if (isField(e.target)) return;
    // la barra de contingut és text seleccionable: Ctrl+A i Ctrl+Z hi fan el que fa el navegador (revisió 0.3.0 m2)
    if (this.cbar && e.target && e.target.nodeType === 1 && this.cbar.el.contains(e.target)) return;
    // Ctrl+C / Ctrl+X a la graella (Ctrl+V arriba com a esdeveniment paste, amb el text del porta-retalls)
    if ((lower === 'c' || lower === 'x') && !e.shiftKey && e.target === this.canvas) {
      e.preventDefault();
      if (lower === 'c') this.copySelection(); else this.cutSelection();
      return;
    }
    if (lower === 'z') { e.preventDefault(); if (e.shiftKey) this.redo(); else this.undo(); }
    else if (lower === 'y') { e.preventDefault(); this.redo(); }
    else if (lower === 'a') { e.preventDefault(); this.run('selectAll'); }
    else if (k === '+' || k === '=') { e.preventDefault(); this.run('zoomIn'); }
    else if (k === '-') { e.preventDefault(); this.run('zoomOut'); }
    else if (k === '0') { e.preventDefault(); this.run('zoomReset'); }
  };

  App.prototype._onKeyUp = function (e) {
    if (e.key !== 'Alt' || !this._altArmed) return;
    this._altArmed = false;
    if (GCSV.isModalOpen(this.d)) return;
    e.preventDefault();
    var a = this.d.activeElement;
    if (this.menubar.isOpen || (a && this.menubar.el.contains(a))) this.menubar.close(true);
    else this.menubar.focusBar();
  };

  App.prototype._cycleFocus = function (dir) {
    var a = this.d.activeElement, cur = -1;
    if (a && (this.menubar.el.contains(a) || (a.closest && a.closest('.gcsv-menu')))) cur = 0;
    else if (a === this.canvas || (a && a.classList && a.classList.contains('gcsv-cell-editor'))) cur = 1;
    else if (a && (this.panel.el.contains(a) || (this.search && this.search.el.contains(a)))) cur = 2;
    var next = cur < 0 ? 0 : (cur + dir + 3) % 3;
    if (this.menubar.isOpen) this.menubar.close(false);
    if (next === 0) this.menubar.focusBar();
    else if (next === 1) focusEl(this.canvas);
    else focusEl(this._searchOpen() ? this.search.text : this.panel.focusTarget());
  };

  // --- obrir ---
  // Confirma el text pendent de l'editor de cel·la i del visor de fila i espera la resposta del worker
  // (setCell): abans de qualsevol acció que canviï la taula, perquè el punt de canvis sigui el real i
  // l'edició no arribi al worker després d'un load nou.
  App.prototype._flushEdits = function () {
    if (!this.doc) return Promise.resolve();
    var self = this;
    return Promise.resolve(this.grid.editing ? this.grid.commitEdit() : null)
      .then(function () { return self.rowViewer.commit(); })
      .then(function () {}, function () {});
  };

  App.prototype._guardUnsaved = function () {
    var self = this;
    return this._flushEdits().then(function () {
      if (!self.dirty || !self.doc) return true;
      var t = GCSV.t;
      return GCSV.confirmDialog(self.d, { title: t('unsaved.title'), message: t('unsaved.msg', { name: self.doc.name }), ok: t('unsaved.discard') });
    });
  };

  App.prototype.open = function () {
    if (this.busy) return Promise.resolve();
    var self = this;
    return this._guardUnsaved().then(function (ok) {
      if (!ok) return null;
      return GCSV.pickFile(self.win).then(function (pick) {
        if (pick) return self._openSource(pick.file, pick.handle);
      });
    }).catch(function (err) { return self._showError(GCSV.t('err.open.title'), err); });
  };

  App.prototype.openFile = function (file, handle) {
    var self = this;
    if (this.busy) return Promise.resolve();
    return this._guardUnsaved().then(function (ok) { if (ok) return self._openSource(file, handle || null); });
  };

  App.prototype._openDropped = function (file, hp) {
    var self = this;
    var src = hp ? Promise.resolve(hp).then(function (h) {
      if (h && h.kind === 'file') return h.getFile().then(function (f) { return { file: f, handle: h }; });
      return { file: file, handle: null };
    }).catch(function () { return { file: file, handle: null }; }) : Promise.resolve({ file: file, handle: null });
    return this._guardUnsaved().then(function (ok) {
      if (!ok) return;
      return src.then(function (s) { if (s.file) return self._openSource(s.file, s.handle); });
    });
  };

  App.prototype.openRecent = function (entry) {
    if (this.busy) return Promise.resolve();
    var self = this, t = GCSV.t, h = entry.handle;
    function drop(msgKey) {
      return self.recent.remove(entry).then(function (l) {
        self.recentList = l;
        return GCSV.alertDialog(self.d, t('recent.title'), t(msgKey, { name: entry.name }));
      });
    }
    return this._guardUnsaved().then(function (ok) {
      if (!ok) return;
      var q = h && typeof h.queryPermission === 'function' ? h.queryPermission({ mode: 'read' }) : 'granted';
      return Promise.resolve(q).then(function (p) {
        if (p === 'granted') return p;
        return h && typeof h.requestPermission === 'function' ? h.requestPermission({ mode: 'read' }) : 'denied';
      }).then(function (p) {
        if (p !== 'granted') return drop('recent.denied');
        return h.getFile().then(function (f) { return self._openSource(f, h); }, function (err) {
          if (err && err.name === 'NotFoundError') return drop('recent.missing');
          throw err;
        });
      });
    }).catch(function (err) { return self._showError(t('err.open.title'), err); });
  };

  // Barra de progrés que només apareix si l'operació dura més de PROGRESS_DELAY.
  App.prototype._progress = function (title, onCancel) {
    var self = this, dlg = null, frac = null, closed = false;
    var timer = this.win.setTimeout(function () {
      if (closed) return;
      dlg = GCSV.progressDialog(self.d, { title: title, onCancel: onCancel });
      dlg.set(frac);
    }, PROGRESS_DELAY);
    return {
      set: function (f) { frac = f; if (dlg) dlg.set(f); },
      close: function () { closed = true; self.win.clearTimeout(timer); if (dlg) dlg.close(); },
    };
  };

  App.prototype._cancel = function (id) {
    this._userCancel = true;
    if (!this.client.cancel(id)) this._userCancel = false;
  };

  // Llegeix el fitxer i el carrega al worker; retorna el resultat de `load`.
  App.prototype._load = function (file, title) {
    var self = this, prog = null, p = null;
    prog = this._progress(title, function () { if (p) self._cancel(p.id); });
    return file.arrayBuffer().then(function (bytes) {
      p = self.client.call('load', { bytes: bytes }, null, [bytes]);
      return p;
    }).then(function (r) { prog.close(); return r; }, function (e) { prog.close(); throw e; });
  };

  App.prototype._import = function (encoding, opts, title) {
    var self = this, p = null;
    var prog = this._progress(title, function () { if (p) self._cancel(p.id); });
    p = this.client.call('import', { encoding: encoding, opts: opts }, function (f) { prog.set(f); });
    return p.then(function (r) { prog.close(); return r; }, function (e) { prog.close(); throw e; });
  };

  App.prototype._heapLimit = function () {
    var m = this.win.performance && this.win.performance.memory;
    return (m && m.jsHeapSizeLimit) || 2 * 1024 * 1024 * 1024;
  };

  App.prototype._openSource = function (file, handle) {
    var self = this, t = GCSV.t, prev = this.doc, gen = this.workerGen;
    var size = file.size || 0, name = file.name || (handle && handle.name) || 'data.csv';
    var check = size * 6 > this._heapLimit()
      ? GCSV.confirmDialog(this.d, { title: t('big.title'), message: t('big.msg', { name: name, size: GCSV.formatSize(size) }), ok: t('big.ok') })
      : Promise.resolve(true);
    var detected = null, choice = null;
    return check.then(function (ok) {
      if (!ok) return;
      self.busy = true;
      return self._load(file, t('prog.read', { name: name })).then(function (det) {
        detected = det;
        var dialog = self.opts.importDialog || GCSV.openImportDialog;
        return dialog(self.client, { name: name, size: size }, det);
      }).then(function (c) {
        choice = c;
        if (!choice) { self.busy = false; return prev && gen === self.workerGen ? self._restore() : null; }
        return self._import(choice.encoding, choice.opts, t('prog.import', { name: name })).then(function (info) {
          self.busy = false;
          self._setDoc({ name: name, file: file, handle: handle || null, encoding: choice.encoding, opts: choice.opts, detected: detected, info: info });
          if (handle && self.recent) self.recent.add({ name: name, handle: handle }).then(function (l) { self.recentList = l; });
        });
      });
    }).catch(function (err) {
      self.busy = false;
      if (cancelled(err)) return; // _onRespawn recupera el fitxer anterior
      return self._showError(t('err.open.title'), err, t('err.open', { name: name })).then(function () {
        if (prev && gen === self.workerGen) return self._restore();
      });
    });
  };

  App.prototype._setDoc = function (d) {
    this.rowViewer.close(true); // abans de canviar de taula (el que calia ja s'ha confirmat a _flushEdits)
    this.tip.hide();
    this.doc = d;
    this.dirty = false;
    this.state = { canUndo: false, canRedo: false };
    this._filters = [];
    this.grid.filteredCols = new Set();
    this.grid.setTable(d.info);
    this._updateTitle();
    this._layout();
    this._updateContent();
    this._updateStatus();
    this._updateSelectionPanel();
    this._scheduleColumnInfo(0, true);
    this._startInfer(d);
    this._searchDirty(true);
    this._dupSpec = null;
    focusEl(this.canvas);
  };

  App.prototype._closeDoc = function () {
    this.closeSearch(true);
    this._dupSpec = null;
    this.rowViewer.close(true);
    this.tip.hide();
    this.doc = null;
    this.dirty = false;
    this.state = { canUndo: false, canRedo: false };
    this.grid.setTable({ rowCount: 0, colCount: 0, columns: [] });
    this.cbar.clear();
    this._layout();
    this.panel.showColumn(null);
    this.panel.showSelection(null);
    this._updateStatus();
    this._updateTitle();
  };

  App.prototype.close = function () {
    if (!this.doc || this.busy) return Promise.resolve();
    var self = this;
    return this._guardUnsaved().then(function (ok) { if (ok) self._closeDoc(); });
  };

  // Torna a llegir el fitxer obert del disc i el reimporta amb les mateixes opcions.
  App.prototype._restore = function () {
    var self = this, d = this.doc, t = GCSV.t;
    if (!d) return Promise.resolve();
    this._restoring = true;
    var src = d.handle ? d.handle.getFile() : Promise.resolve(d.file);
    return src.then(function (f) { return self._load(f, t('prog.read', { name: d.name })); }).then(function (det) {
      return self._import(d.encoding, d.opts, t('prog.import', { name: d.name })).then(function (info) {
        self._restoring = false;
        if (self.doc !== d) return;
        var nd = {};
        for (var k in d) nd[k] = d[k];
        nd.detected = det; nd.info = info;
        nd.format = null; delete nd.tableHeader;
        self._setDoc(nd);
      });
    }).catch(function (err) {
      self._restoring = false;
      if (self.doc !== d) return;
      self._closeDoc();
      if (cancelled(err)) return;
      return self._showError(t('err.open.title'), err, t('err.open', { name: d.name }));
    });
  };

  App.prototype._onRespawn = function () {
    var self = this, t = GCSV.t, user = this._userCancel, d = this.doc;
    this.workerGen++;
    this._userCancel = false;
    var lost = !user && this.dirty;
    if (!d) return;
    if (this._restoring) return; // la recuperació en curs ha fallat o s'ha cancel·lat: la tanca ella mateixa
    this._restore().then(function () {
      if (lost) return GCSV.alertDialog(self.d, t('crash.title'), t('crash.lost', { name: d.name }));
    });
  };

  // --- editar ---
  // Noms i nombre de columnes: si canvien, la clau dels duplicats marcats ja no és la mateixa.
  function colKey(d) { return d ? JSON.stringify((d.info.columns || []).map(function (c) { return c.name; })) : ''; }
  App.prototype._applyUndo = function (res, fromUndo) {
    var dupCols = res.structure && this._dupSpec ? colKey(this.doc) : '';
    this.state = { canUndo: !!res.canUndo, canRedo: !!res.canRedo };
    this._setDirty(res.dirty);
    if (res.view && (res.view.rows || res.view.cols)) this.grid.applySizes(res.view, res.view.state); // pas de mides (només de sessió)
    if (res.structure) this._applyStructure(res); // 0.5.0: files o columnes (també en desfer)
    if (res.structure || (res.changed && res.changed.length)) this._searchDirty(!!(res.structure && (res.rowOrder || res.colOrder || fromUndo || res.structure.header !== undefined)));
    if (res.structure || (res.changed && res.changed.length)) this._dupsDirty(!!(res.structure && dupCols !== colKey(this.doc)));
    if (res.types && res.types.length) this._applyTypes(res.types); // 0.4.0: canvi de tipus (també en desfer)
    if (res.changed && res.changed.length) {
      if (fromUndo) {
        this.grid.invalidate(res.changed);
        this.grid.goTo(res.changed[0].r, res.changed[0].c);
      }
      this._scheduleColumnInfo(this.grid.active.c);
      this._updateContent();
      this.rowViewer.refresh(res.changed);
    }
  };

  App.prototype._edit = function (r, c, value) {
    var self = this, d = this.doc;
    return this.client.call('setCell', { r: r, c: c, value: value }).then(function (res) {
      if (self.doc === d) self._applyUndo(res, false);
    }, function (err) {
      if (!cancelled(err) && self.doc === d && err.message !== 'worker error') return self._showError(GCSV.t('err.edit.title'), err);
    });
  };

  // Canvi de mides de files/columnes complet: un pas a la pila de desfer del worker (no embruta).
  App.prototype._pushView = function (view) {
    if (!this.doc) return Promise.resolve();
    var self = this, d = this.doc;
    return this.client.call('pushView', { view: view }).then(function (res) { if (self.doc === d) self._applyUndo(res, false); }, function () { /* sense taula */ });
  };

  App.prototype._undoRedo = function (type) {
    if (!this.doc || this.grid.resizing) return Promise.resolve(); // no enmig d'una arrossegada de mida
    var self = this, d = this.doc;
    return this.client.call(type).then(function (res) { if (self.doc === d) self._applyUndo(res, true); }, function () { /* sense taula */ });
  };
  App.prototype.undo = function () { return this._undoRedo('undo'); };
  App.prototype.redo = function () { return this._undoRedo('redo'); };

  // --- 0.3.0 T4: operacions en bloc sobre la selecció (buidar, retallar, copiar, enganxar) ---
  // Totes s'apliquen a TOTES les parts de la selecció (rectangles disjunts de grid.getSelection().rects,
  // mai cel·la a cel·la a la pàgina) com UNA sola operació del worker (region) i UN pas de desfer.
  // Avís obligatori (decisió de l'usuari): si alguna cel·la afectada no es veu, encara que sigui una de sola
  // molt avall, abans d'aplicar-ho es diu quantes se'n veuen i quantes no, on és la més llunyana i es pot
  // anar-hi (la selecció es conserva) i tornar a decidir. Si totes es veuen, no es demana res (Ctrl+Z ho desfà).
  // Una cel·la es veu si qualsevol part seva és dins la zona de dades i NO la tapa el visor de fila flotant
  // (grid.occludedCells). Al minimapa no es dibuixen valors: cap cel·la compta com a visible.
  // Copiar amb parts disjuntes: la graella de les files i columnes tocades (unió d'intervals), amb buits on
  // no hi ha selecció; màxim de cel·les i caràcters al worker. Retallar = copiar i buidar. Enganxar: un sol
  // valor omple tota la selecció; un bloc fa mosaic si la selecció és un sol rectangle múltiple del bloc;
  // si no, s'enganxa al cantó de dalt a l'esquerra de la part actual i, si no hi cap, es diu i només
  // s'enganxa el que hi cap si l'usuari ho tria (sense afegir files ni columnes, que arriben a la 0.4).
  // busy es posa a l'inici de cada operació (abans de confirmar l'editor, preparar el porta-retalls o
  // avisar): una altra operació que arribi mentrestant es refusa amb un missatge, mai en silenci.
  var fmtN = function (n) { return GCSV.formatInt ? GCSV.formatInt(n) : String(n); };

  App.prototype._clip = function () {
    if (this.opts.clipboard !== undefined) return this.opts.clipboard;
    var nav = this.win.navigator;
    return nav && nav.clipboard ? nav.clipboard : null;
  };

  // Zona visible efectiva per a l'avís: {vis, holes, minimap}.
  App.prototype._visibleArea = function () {
    var g = this.grid;
    if (g.isMinimap()) return { vis: { r0: 0, r1: -1, c0: 0, c1: -1 }, holes: [], minimap: true };
    var holes = [], rv = this.rowViewer.rect(), occ = rv ? g.occludedCells(rv) : null;
    if (occ) holes.push(occ);
    g.hiddenCols().forEach(function (c) { holes.push({ r0: 0, r1: g.info.rowCount - 1, c0: c, c1: c }); });
    return { vis: g.visibleCells(), holes: holes, minimap: false };
  };

  // Avís de cel·les que no es veuen. action: 'clear' | 'cut' | 'paste'. -> Promise<boolean>
  App.prototype._guardOffscreen = function (rects, action) {
    var self = this, t = GCSV.t, el = GCSV.el, doc = this.d;
    if (rects.length > 200000) { this.status.flash(t('filter.tooMany')); return Promise.resolve(false); } // límit del worker
    function ask(afterJump) {
      var area = self._visibleArea(), v = GCSV.selectionVisibility(rects, area.vis, area.holes);
      if (!v.hidden && !afterJump) return Promise.resolve(true);
      var act = t('bulk.ok.' + action);
      var body = [el(doc, 'p', { 'data-role': 'bulk-counts', text: t(v.total === 1 ? 'bulk.counts1' : 'bulk.counts', { action: act, n: fmtN(v.total), v: fmtN(v.visible), h: fmtN(v.hidden) }) })];
      if (area.minimap) body.push(el(doc, 'p', { 'data-role': 'bulk-minimap', text: t('bulk.minimap') }));
      var hiddenFar = !!v.farthest && self.grid.cols.isHidden(v.farthest.c);
      if (v.farthest) body.push(el(doc, 'p', { 'data-role': 'bulk-far', text: t(hiddenFar ? 'bulk.hiddenCol' : v.farthest.covered ? 'bulk.covered' : 'bulk.far', { col: self.grid.colName(v.farthest.c), row: fmtN(v.farthest.r + 1) }) }));
      else body.push(el(doc, 'p', { 'data-role': 'bulk-far', text: t('bulk.allVisible', { n: fmtN(v.total) }) }));
      body.push(el(doc, 'p', { class: 'muted', text: t('bulk.undoHint') }));
      var buttons = [{ label: t('dlg.cancel'), value: 'cancel' }];
      if (v.farthest) buttons.push({ label: t(area.minimap ? 'bulk.jumpZoom' : 'bulk.jump'), value: 'jump' }); // al minimapa canvia el zoom: es diu al botó
      buttons.push({ label: act, value: 'ok' }); // sense estil principal: el botó per defecte (focus) és Cancel·la
      var m = GCSV.modal({ doc: doc, title: t('bulk.title'), body: body, role: 'alertdialog', buttons: buttons, className: 'gcsv-bulk', initial: '[data-value="cancel"]' });
      m.el.setAttribute('data-role', 'bulk-warn');
      return m.done.then(function (val) {
        if (val === 'jump') {
          var f = v.farthest;
          if (area.minimap) self.grid.setZoom(1); // al minimapa no es veuen valors: torna al 100 %
          if (self.grid.cols.isHidden(f.c)) self.grid.setHiddenCols(null); // és oculta: es mostren les columnes
          else if (f.covered) self.rowViewer.close(); // la tapa el visor de fila: es tanca
          self.grid.revealCell(f.r, f.c);
          return ask(true);
        }
        return val === 'ok';
      });
    }
    return ask(false);
  };

  // Executa una operació region amb progrés (si dura més de PROGRESS_DELAY) i cancel·lació (la taula no
  // canvia). kind: 'clear' | 'cut' | 'paste'. busy ja és cert (el posa _bulk). -> Promise<resultat | null>
  App.prototype._runRegion = function (payload, kind) {
    var self = this, d = this.doc, t = GCSV.t, cancelAsked = false;
    if (this.opts.regionStepCells > 0) payload.stepCells = this.opts.regionStepCells; // només per als tests
    var prog = this._progress(t('bulk.prog.' + kind), function () { cancelAsked = true; self.client.call('cancelRegion').catch(function () {}); });
    return this.client.call('region', payload, function (f) { prog.set(f); }).then(function (res) {
      prog.close();
      if (self.doc !== d) return null;
      var inval = payload.rects.map(function (q) { return { r: q.r0, c: q.c0, r1: q.r1, c1: q.c1 }; });
      self.grid.invalidate(inval); // també si s'ha cancel·lat: la vista pot haver llegit un estat a mig fer
      if (res.cancelled) { self.status.flash(t('bulk.cancelled')); return res; }
      self._applyUndo(res, false);
      var n = res.cells, key = !n ? 'bulk.done.none' : 'bulk.done.' + (kind === 'cut' ? 'clear' : kind) + (n === 1 ? '1' : '');
      var msg = t(key, { n: fmtN(n) });
      if (kind === 'normalize') {
        if (res.invalid) msg += ' · ' + t('bulk.done.normInv', { n: fmtN(res.invalid) });
        if (res.lead0) msg += ' · ' + t('bulk.done.normLead0', { n: fmtN(res.lead0) });
        if (res.skipped - (res.lead0 || 0) > 0) msg += ' · ' + t('bulk.done.normSkip', { n: fmtN(res.skipped - (res.lead0 || 0)) });
      }
      // la cancel·lació ha arribat quan ja s'havia acabat: s'ha aplicat (i es diu), Ctrl+Z ho desfà
      if (cancelAsked && n) msg = t('bulk.tooLate', { msg: msg });
      if (res.dropped) msg += ' · ' + t('bulk.dropped', { n: fmtN(res.dropped) });
      self.status.flash(msg);
      return res;
    }, function (err) {
      prog.close();
      if (cancelled(err) || self.doc !== d) return null;
      return self._showError(t('err.edit.title'), err).then(function () { return null; });
    });
  };

  // Comença una operació en bloc: busy des d'ara fins al final de fn(). Si ja n'hi ha una, ho diu.
  App.prototype._bulk = function (fn) {
    var d = this.doc, self = this;
    if (!d || !d.info.rowCount || !d.info.colCount || GCSV.isModalOpen(this.d)) return Promise.resolve(null);
    if (this.busy) { this.status.flash(GCSV.t('bulk.busy')); return Promise.resolve(null); }
    this.busy = true;
    var end = function (v) { self.busy = false; return v; };
    return this._flushEdits().then(function () { return self.doc === d ? fn(d) : null; }).then(end, function (e) { end(); throw e; });
  };

  // Supr: buida totes les cel·les seleccionades.
  App.prototype.clearSelection = function () {
    var self = this;
    return this._bulk(function (d) {
      var rects = self.grid.getSelection().rects.slice();
      return self._guardOffscreen(rects, 'clear').then(function (ok) {
        return ok && self.doc === d ? self._runRegion({ rects: rects, block: [['']] }, 'clear') : null;
      });
    });
  };

  function execCopy(doc, text) {
    var ta = doc.createElement('textarea'), prev = doc.activeElement, ok = false;
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    doc.body.appendChild(ta);
    ta.select();
    try { ok = typeof doc.execCommand === 'function' && doc.execCommand('copy'); } catch (e) { ok = false; }
    doc.body.removeChild(ta);
    focusEl(prev);
    return ok;
  }

  // writeText; si no hi és o el navegador la rebutja, àrea de text temporal i execCommand('copy').
  App.prototype._writeClipboard = function (text) {
    var cb = this._clip(), doc = this.d;
    function fallback(err) {
      if (execCopy(doc, text)) return undefined;
      throw err || new Error(GCSV.t('clip.noApi'));
    }
    if (cb && typeof cb.writeText === 'function') return Promise.resolve().then(function () { return cb.writeText(text); }).then(null, fallback);
    return Promise.resolve().then(function () { return fallback(null); });
  };

  // Còpia sense busy (la fan copySelection i cutSelection). -> Promise<boolean>
  App.prototype._copy = function (d, rects) {
    var self = this, t = GCSV.t;
    return this.client.call('copy', { rects: rects }).then(function (res) {
      if (self.doc !== d) return false;
      if (res.tooBig) {
        return GCSV.alertDialog(self.d, t('clip.tooBig.title'), t('clip.tooBig', { n: fmtN(res.cells), max: fmtN(GCSV.COPY_MAX_CELLS), chars: fmtN(GCSV.COPY_MAX_MCHARS) })).then(function () { return false; });
      }
      return self._writeClipboard(res.text).then(function () {
        var one = res.rows * res.cols === 1;
        self.status.flash(t(one ? 'clip.copied1' : rects.length > 1 ? 'clip.copiedMulti' : 'clip.copied', { r: fmtN(res.rows), c: fmtN(res.cols), k: fmtN(rects.length) }));
        return true;
      });
    }).catch(function (err) {
      if (cancelled(err) || self.doc !== d) return false;
      return GCSV.alertDialog(self.d, t('clip.title'), t('clip.writeFail', { msg: errText(err) })).then(function () { return false; });
    });
  };

  // Ctrl+C: copia la selecció en TSV. -> Promise<boolean> (true si el text és al porta-retalls)
  App.prototype.copySelection = function () {
    var self = this;
    return this._bulk(function (d) { return self._copy(d, self.grid.getSelection().rects.slice()); }).then(function (v) { return !!v; });
  };

  // Ctrl+X: avís de cel·les que no es veuen, copia i, si ha anat bé, buida.
  App.prototype.cutSelection = function () {
    var self = this;
    return this._bulk(function (d) {
      var rects = self.grid.getSelection().rects.slice();
      return self._guardOffscreen(rects, 'cut').then(function (ok) {
        if (!ok || self.doc !== d) return null;
        return self._copy(d, rects).then(function (copied) {
          return copied && self.doc === d ? self._runRegion({ rects: rects, block: [['']] }, 'cut') : null;
        });
      });
    });
  };

  // Menú Edita › Enganxa: llegeix el porta-retalls (el navegador pot demanar permís).
  App.prototype.pasteFromClipboard = function () {
    if (!this.doc) return Promise.resolve(null);
    if (this.busy) { this.status.flash(GCSV.t('bulk.busy')); return Promise.resolve(null); }
    var self = this, t = GCSV.t, cb = this._clip();
    if (!cb || typeof cb.readText !== 'function') return GCSV.alertDialog(this.d, t('clip.title'), t('clip.readFail')).then(function () { return null; });
    return Promise.resolve().then(function () { return cb.readText(); }).then(function (txt) { return self.pasteText(txt || ''); }, function () {
      return GCSV.alertDialog(self.d, t('clip.title'), t('clip.readFail')).then(function () { return null; });
    });
  };

  // Enganxa text TSV a la selecció (regles a dalt). -> Promise<resultat | null>
  App.prototype.pasteText = function (text) {
    var self = this, t = GCSV.t, el = GCSV.el;
    if (this.doc && (typeof text !== 'string' || text === '')) { this.status.flash(t('clip.empty')); return Promise.resolve(null); }
    return this._bulk(function (d) {
      return self.client.call('clipPrepare', { text: text }).then(function (p) {
        if (!p || self.doc !== d) return null;
        if (p.tooBig) return GCSV.alertDialog(self.d, t('clip.title'), t('clip.pasteTooBig', { n: fmtN(p.cells), max: fmtN(GCSV.PASTE_MAX_CELLS) })).then(function () { return null; });
        if (p.suspect > 0) { // probablement una cometa sense tancar ha ajuntat files: es demana abans
          return GCSV.modal({ doc: self.d, role: 'alertdialog', title: t('clip.suspect.title'), initial: '[data-value="cancel"]',
            body: [el(self.d, 'p', { 'data-role': 'paste-suspect', text: t('clip.suspect', { n: fmtN(p.suspect), rows: fmtN(p.rows), cols: fmtN(p.cols) }) })],
            buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: t('clip.suspect.ok'), value: 'ok' }] }).done.then(function (v) {
            return v === 'ok' && self.doc === d ? place(p) : null;
          });
        }
        return place(p);
      });
      function place(p) {
        var gs = self.grid.getSelection(), rc = d.info.rowCount, cc = d.info.colCount;
        function go(rs, origin) {
          return self._guardOffscreen(rs, 'paste').then(function (ok) {
            return ok && self.doc === d ? self._runRegion({ rects: rs, clip: true, origin: origin }, 'paste') : null;
          });
        }
        if (p.single) { var rs = gs.rects.slice(); return go(rs, { r: rs[0].r0, c: rs[0].c0 }); }
        var one = gs.rects.length === 1 ? gs.rects[0] : null;
        if (one) {
          var H = one.r1 - one.r0 + 1, W = one.c1 - one.c0 + 1;
          if ((H > p.rows || W > p.cols) && H % p.rows === 0 && W % p.cols === 0) return go([one], { r: one.r0, c: one.c0 }); // mosaic
        }
        var part = self.grid.selection, r0 = part.r0, c0 = part.c0;
        // amb filtre, un bloc no s'enganxa a sobre de files amagades
        for (var hr = r0; hr <= Math.min(rc - 1, r0 + p.rows - 1); hr++) {
          if (self.grid.rows.isHidden(hr)) return GCSV.alertDialog(self.d, t('clip.title'), t('filter.paste')).then(function () { return null; });
        }
        var over = { rows: Math.max(0, r0 + p.rows - rc), cols: Math.max(0, c0 + p.cols - cc) };
        var target = { r0: r0, c0: c0, r1: Math.min(rc - 1, r0 + p.rows - 1), c1: Math.min(cc - 1, c0 + p.cols - 1) };
        var fits = over.rows || over.cols ? GCSV.modal({ doc: self.d, role: 'alertdialog', title: t('paste.beyond.title'), initial: '[data-value="cancel"]',
          body: [el(self.d, 'p', { 'data-role': 'paste-beyond', text: t('paste.beyond', { h: fmtN(p.rows), w: fmtN(p.cols), row: fmtN(r0 + 1), col: self.grid.colName(c0), rr: fmtN(over.rows), cc: fmtN(over.cols) }) })],
          buttons: [{ label: t('dlg.cancel'), value: 'cancel' }, { label: t('paste.beyond.ok'), value: 'ok' }] }).done.then(function (v) { return v === 'ok'; })
          : Promise.resolve(true);
        return fits.then(function (ok) { return ok && self.doc === d ? go([target], { r: r0, c: c0 }) : null; });
      }
    }).catch(function (err) {
      if (cancelled(err)) return null;
      return self._showError(t('err.edit.title'), err).then(function () { return null; });
    });
  };

  // --- 0.4.0: tipus de columna ---
  // Inferència en segon pla al worker (no alenteix l'obertura: la taula ja es veu mentre es fa).
  App.prototype._startInfer = function (d) {
    var self = this, first = Math.max(0, this.grid.visibleCells().c0);
    this._inferring = true;
    function batch(list) { if (self.doc === d && list && list.length) self._applyTypes(list); }
    this.client.call('inferTypes', { first: first }, function (p) { if (p && p.types) batch(p.types); }).then(function (res) {
      if (self.doc !== d) return;
      self._inferring = false;
      if (res && res.types) batch(res.types);
    }, function () { if (self.doc === d) self._inferring = false; });
  };

  // [{c, type, fmt, inferred}] -> doc.info.columns (la graella fa servir el mateix vector) i es redibuixa.
  App.prototype._applyTypes = function (list) {
    var d = this.doc;
    if (!d) return;
    var cols = d.info.columns || (d.info.columns = []), cs = [], a = this.grid.active.c, touched = false;
    for (var i = 0; i < list.length; i++) {
      var x = list[i];
      if (x.c < 0 || x.c >= d.info.colCount) continue;
      var col = cols[x.c] || (cols[x.c] = { name: null, width: 0 });
      col.type = x.type; col.fmt = x.fmt;
      cs.push(x.c);
      if (x.c === a) touched = true;
    }
    this.grid.typesChanged(cs);
    if (touched) this._scheduleColumnInfo(a);
  };

  // Columnes de la selecció (totes les tocades, parts disjuntes incloses), en ordre.
  App.prototype._selCols = function () {
    var out = [], iv = this.grid.getSelection().cols;
    for (var k = 0; k < iv.length; k++) for (var c = iv[k][0]; c <= iv[k][1]; c++) out.push(c);
    return out;
  };

  function typeName(type) { return GCSV.t('type.' + type); }

  // Columnes › Tipus, desplegable del panell: tipus de les columnes de la selecció (o de cols). Sense fmt, el
  // worker tria per a cada columna el format que més valors encaixa. Un pas de desfer que no embruta.
  App.prototype.setColumnType = function (type, fmt, cols) {
    var d = this.doc, self = this, t = GCSV.t;
    if (!d || !d.info.colCount) return Promise.resolve(null);
    cols = cols || this._selCols();
    var c0 = cols.indexOf(this.grid.active.c) >= 0 ? this.grid.active.c : cols[0];
    // revisió I3: al worker per passos de columnes; amb moltes columnes, progrés (si dura) i Cancel·la (cap canvi)
    var prog = this._progress(t('type.prog', { n: fmtN(cols.length) }), function () { self.client.call('cancelRegion').catch(function () {}); });
    return this.client.call('setType', { cols: cols, ctype: type, fmt: fmt || null }, function (f) { prog.set(f); }).then(function (res) {
      prog.close();
      if (self.doc !== d) return null;
      if (res.cancelled) { self.status.flash(t('bulk.cancelled')); return res; }
      self._applyUndo(res, false);
      if (!res.types.length) { self._scheduleColumnInfo(self.grid.active.c); self.status.flash(t('type.same')); return res; }
      self.status.flash(cols.length === 1 ? t('type.set1', { name: self.grid.colName(c0), type: typeName(type) }) : t('type.set', { n: fmtN(cols.length), type: typeName(type) }));
      return res;
    }, function (err) {
      prog.close();
      if (cancelled(err) || self.doc !== d) return null;
      return self._showError(t('err.edit.title'), err).then(function () { return null; });
    });
  };

  // Columnes › Tipus i format… i clic a l'etiqueta de tipus: diàleg amb el tipus i el format de la columna activa
  // (o de la primera de cols); s'aplica a totes les columnes de cols (per defecte, les de la selecció).
  App.prototype.typeDialog = function (cols) {
    var d = this.doc, self = this;
    if (!d || !d.info.colCount || GCSV.isModalOpen(this.d)) return Promise.resolve(null);
    cols = cols || this._selCols();
    var c0 = cols.indexOf(this.grid.active.c) >= 0 ? this.grid.active.c : cols[0], col = (d.info.columns || [])[c0] || {};
    var dialog = this.opts.typeDialog || GCSV.openTypeDialog, client = this.client;
    return this._flushEdits().then(function () {
      if (self.doc !== d) return null;
      return dialog(self.d, { type: col.type || 'text', fmt: col.fmt || null, name: self.grid.colName(c0), n: cols.length,
        suggest: function (type) { return client.call('suggestFormat', { c: c0, ctype: type }).then(function (r) { return r.fmt; }); },
        check: function (type, fmt) { return client.call('checkType', { c: c0, ctype: type, fmt: fmt }); } });
    }).then(function (ch) {
      if (!ch || self.doc !== d) return null;
      return self.setColumnType(ch.type, ch.fmt, cols);
    });
  };

  // Columnes › Normalitza el format…: reescriu els valors vàlids de les columnes seleccionades (senceres) al format
  // triat. Regla de la 0.4.0 (§6 bis): App._bulk + _guardOffscreen + UNA operació de regió al worker amb UN registre
  // de desfer. Les invàlides no es toquen i es compten al diàleg (que és la confirmació) i al missatge final.
  App.prototype.normalizeColumns = function () {
    var self = this, t = GCSV.t;
    return this._bulk(function (d) {
      var cols = self._selCols(), info = d.info.columns || [], type = null, mixed = false, pending = false, text = false;
      cols.forEach(function (c) {
        var ty = (info[c] || {}).type;
        if (!ty) pending = true;
        else if (ty === 'text') text = true;
        else if (type && ty !== type) mixed = true;
        else type = ty;
      });
      var why = pending ? 'norm.pending' : text || !type ? 'norm.noType' : mixed ? 'norm.mixed' : null;
      if (why) return GCSV.alertDialog(self.d, t('nd.title'), t(why)).then(function () { return null; });
      var a = self.grid.active.c, c0 = cols.indexOf(a) >= 0 ? a : cols[0];
      var names = cols.map(function (c) { return self.grid.colName(c); });
      var dialog = self.opts.normalizeDialog || GCSV.openNormalizeDialog;
      // revisió I2: el diàleg mostra com es llegeix l'origen (lectures de la columna activa) i deixa corregir-ho
      return self.client.call('sourceReadings', { c: c0 }).then(function (rd) {
        if (self.doc !== d) return null;
        return dialog(self.d, { type: type, fmt: info[c0].fmt, names: names, readings: rd,
          preview: function (sp) { return self.client.call('normalizePreview', { cols: cols, ctype: sp.ctype, source: sp.source, target: sp.target }); } });
      }).then(function (sp) {
        if (!sp || self.doc !== d) return null;
        var rects = self.grid.getSelection().cols.map(function (iv) { return { r0: 0, r1: d.info.rowCount - 1, c0: iv[0], c1: iv[1] }; });
        rects = self.grid.visibleRects(rects); // 0.5.1: les files filtrades no es toquen
        return self._guardOffscreen(rects, 'normalize').then(function (ok) {
          return ok && self.doc === d ? self._runRegion({ rects: rects, normalize: { ctype: sp.ctype, source: sp.source, target: sp.target } }, 'normalize') : null;
        });
      });
    });
  };

  // Dades › Selecciona les cel·les invàlides: de totes les columnes amb tipus, com a parts disjuntes de la selecció
  // (trams per columna, com a molt INVALID_PARTS parts). Al worker, per passos, amb progrés i cancel·lació.
  var INVALID_PARTS = 20000;
  App.prototype.selectInvalid = function () {
    var self = this, t = GCSV.t;
    return this._bulk(function (d) {
      var p = null, prog = self._progress(t('inv.prog'), function () { self.client.call('cancelRegion').catch(function () {}); });
      p = self.client.call('invalidRects', { max: INVALID_PARTS }, function (f) { prog.set(f); });
      return p.then(function (res) {
        prog.close();
        if (self.doc !== d) return null;
        var tail = self._inferring ? t('inv.pending') : '';
        if (res.cancelled) { self.status.flash(t('bulk.cancelled')); return res; }
        if (!res.cells) { self.status.flash(t('inv.none') + tail); return res; }
        self.grid.selectRects(res.rects);
        focusEl(self.canvas);
        if (res.truncated) {
          return GCSV.alertDialog(self.d, t('cmd.selectInvalid'), t('inv.cut', { n: fmtN(res.cells), p: fmtN(res.parts), k: fmtN(res.rects.length) }) + tail).then(function () { return res; });
        }
        self.status.flash((res.cells === 1 ? t('inv.sel1') : t('inv.sel', { n: fmtN(res.cells), k: fmtN(res.rects.length) })) + tail);
        return res;
      }, function (err) {
        prog.close();
        if (cancelled(err) || self.doc !== d) return null;
        return self._showError(t('err.edit.title'), err).then(function () { return null; });
      });
    });
  };

  // --- desar ---
  App.prototype.save = function () {
    if (this.doc && this.busy) { this.status.flash(GCSV.t('bulk.busy')); return Promise.resolve(); } // revisió 0.3.0 m4
    if (!this.doc || this.busy) return Promise.resolve();
    var self = this, d = this.doc, t = GCSV.t;
    this.busy = true;
    return this.client.call('save', { deferClean: true }).then(function (res) {
      return self._saveWarning(d, res).then(function (ok) { return ok ? res : null; });
    }).then(function (res) {
      if (!res) return;
      return self._write(d, res.bytes).then(function () { return self.client.call('saved'); }).then(function (r) {
        if (self.doc !== d) return;
        self._setDirty(r.dirty);
        self.status.flash(t('st.saved'));
      });
    }).catch(function (err) {
      if (cancelled(err)) return;
      return self._showError(t('err.save.title'), err, t('err.save', { name: d.name }));
    }).then(function () { self.busy = false; }, function () { self.busy = false; });
  };

  App.prototype._write = function (d, bytes) {
    if (d.handle && typeof d.handle.createWritable === 'function') return GCSV.writeToHandle(d.handle, bytes);
    var win = this.win;
    return new Promise(function (resolve) { GCSV.downloadBytes(win, bytes, d.name); resolve(); });
  };

  // Format actual del document (per defecte del diàleg Desa com…).
  App.prototype._currentFormat = function (d) {
    if (d.format) return { separator: d.format.out.separator, quote: d.format.out.quote, lineEnding: d.format.out.lineEnding, quotePolicy: d.format.out.quotePolicy,
      header: d.format.out.header, encoding: d.format.encoding, bom: d.format.bom };
    var o = d.opts, seps = o.separators || [];
    return { separator: seps.length ? seps[0] : ',', quote: o.quote === undefined || o.quote === null ? '"' : o.quote, lineEnding: 'keep', quotePolicy: 'needed',
      header: o.headerRows === 1, encoding: d.encoding, bom: !!(d.detected && d.detected.bom && d.detected.encoding === d.encoding) };
  };
  function tableHeader(d) { return d.tableHeader !== undefined ? d.tableHeader : d.opts.headerRows === 1; }

  // Tria on desar (Desa com…): showSaveFilePicker si hi és; si no, descàrrega amb el nom triat.
  // -> Promise<{handle, name} | null (cancel·lat)>
  App.prototype._pickTarget = function (name) {
    var win = this.win;
    if (this.opts.savePicker) return Promise.resolve(this.opts.savePicker(name));
    if (typeof win.showSaveFilePicker !== 'function') return Promise.resolve({ handle: null, name: name });
    var ext = (name.match(/\.[^.]+$/) || ['.csv'])[0].toLowerCase();
    var types = [{ description: 'CSV / TSV', accept: { 'text/plain': [ext === '.csv' || ext === '.tsv' || ext === '.txt' || ext === '.tab' ? ext : '.csv'] } }];
    return win.showSaveFilePicker({ suggestedName: name, types: types }).then(function (h) { return { handle: h, name: h.name || name }; }, function (e) {
      if (e && e.name === 'AbortError') return null;
      throw e;
    });
  };

  // Desa com… (Ctrl+Maj+S): diàleg d'exportació → worker save {adopt} → avisos → on desar → escriure →
  // saved. Un cop desat, el document és el fitxer nou: nom, handle, codificació, separador, delimitador i
  // final de línia triats; els desats següents (Ctrl+S) fan servir aquest format i reinterpretar parteix
  // dels bytes desats. Si es cancel·la en qualsevol pas, res no canvia.
  var GESTURE_MS = 3000; // showSaveFilePicker necessita un gest recent de l'usuari
  App.prototype.saveAs = function () {
    if (this.doc && this.busy) { this.status.flash(GCSV.t('bulk.busy')); return Promise.resolve(); } // revisió 0.3.0 m4
    if (!this.doc || this.busy) return Promise.resolve();
    var self = this, d = this.doc, t = GCSV.t, choice = null, res = null, t0 = 0, warned = false;
    var dialog = this.opts.saveAsDialog || GCSV.openSaveAsDialog;
    return this._flushEdits().then(function () {
      if (self.doc !== d || self.busy) return null;
      return dialog(self.d, self._currentFormat(d), { name: d.name, hasHeader: tableHeader(d), lineEnding: d.detected.lineEnding,
        hiddenRows: self.grid.rows.hiddenCount(), hiddenCols: self.grid.hiddenCols().length,
        multiSeparator: !d.format && (d.opts.separators || []).length > 1, noSeparator: !d.format && !(d.opts.separators || []).length, merged: !d.format && !!d.opts.mergeConsecutive });
    }).then(function (c) {
      if (!c || self.doc !== d || self.busy) return null;
      choice = c;
      self.busy = true;
      t0 = Date.now();
      // només el visible: és una exportació, el document obert no passa a ser aquest fitxer
      var omit = c.visibleRows || c.visibleCols ? { rows: c.visibleRows ? self.grid.rows.hidden() : null, cols: c.visibleCols ? self.grid.hiddenCols() : null } : null;
      return self.client.call('save', omit ? { out: c.out, encoding: c.encoding, bom: c.bom, omit: omit }
        : { out: c.out, encoding: c.encoding, bom: c.bom, deferClean: true, adopt: true }).then(function (r) {
        res = r;
        warned = self._hasWarnings(r);
        return self._saveWarning(d, r, { name: c.name, encoding: c.encoding });
      }).then(function (ok) {
        if (!ok) return null;
        // sense cap clic recent (desat llarg sense avisos), un clic més abans del selector del navegador
        var needGesture = !warned && !self.opts.savePicker && typeof self.win.showSaveFilePicker === 'function' && Date.now() - t0 > GESTURE_MS;
        return needGesture ? GCSV.confirmDialog(self.d, { title: t('sa.ready.title'), message: t('sa.ready.msg', { name: choice.name }), ok: t('sa.ready.ok') }) : true;
      }).then(function (ok) { return ok ? self._pickTarget(choice.name) : null; }).then(function (target) {
        if (!target) return null;
        if (omit) return self._exportVisible(d, target, res);
        var file = target.handle ? null : new self.win.File([res.bytes], target.name);
        var w = target.handle ? GCSV.writeToHandle(target.handle, res.bytes)
          : new Promise(function (resolve) { GCSV.downloadBytes(self.win, res.bytes, target.name); resolve(); });
        return w.then(function () { return self.client.call('saved'); }).then(function (r) {
          if (self.doc !== d) return;
          self._adoptFormat(d, target, res, choice, file);
          self._setDirty(r.dirty);
          self.status.flash(t('st.savedAs', { name: target.name }));
          if (target.handle && self.recent) self.recent.add({ name: target.name, handle: target.handle }).then(function (l) { self.recentList = l; });
        });
      });
    }).catch(function (err) {
      if (cancelled(err)) return;
      return self._showError(t('err.save.title'), err, t('err.save', { name: choice ? choice.name : d.name }));
    }).then(function () { self.busy = false; }, function () { self.busy = false; });
  };

  // Escriu una exportació parcial. Mai a sobre del fitxer obert: en perdria les files o columnes amagades.
  App.prototype._exportVisible = function (d, target, res) {
    var self = this, t = GCSV.t, h = target.handle;
    var same = h && d.handle ? (h.isSameEntry ? h.isSameEntry(d.handle) : Promise.resolve(h === d.handle)) : Promise.resolve(false);
    return Promise.resolve(same).then(function (isSame) {
      if (isSame) return GCSV.alertDialog(self.d, t('err.save.title'), t('sa.sameFile'));
      var w = h ? GCSV.writeToHandle(h, res.bytes)
        : new Promise(function (resolve) { GCSV.downloadBytes(self.win, res.bytes, target.name); resolve(); });
      return w.then(function () { self.status.flash(t('st.exported', { name: target.name })); });
    });
  };

  // El document passa a ser el fitxer desat amb Desa com… (la taula, la pila de desfer i les mides no canvien).
  // Es modifica el MATEIX objecte: les respostes del worker en curs (edicions, desfer, mides) es comproven amb
  // self.doc === d i no es poden perdre perquè el document hagi canviat d'identitat (revisió T5, I3).
  App.prototype._adoptFormat = function (d, target, res, choice, file) {
    var f = res.format, o = {}, k, det = {}, hdr = tableHeader(d);
    for (k in d.opts) o[k] = d.opts[k];
    o.separators = [f.out.separator]; o.quote = f.out.quote; o.mergeConsecutive = false;
    o.headerRows = f.out.header && hdr ? 1 : 0;
    for (k in d.detected) det[k] = d.detected[k];
    det.encoding = f.encoding; det.bom = f.bom; det.separator = f.out.separator; det.size = res.bytes.byteLength;
    if (f.out.lineEnding !== 'keep') det.lineEnding = f.out.lineEnding;
    d.name = target.name; d.handle = target.handle || null; d.file = file || null;
    d.encoding = f.encoding; d.opts = o; d.detected = det; d.format = f; d.tableHeader = hdr;
    this._updateTitle();
    this._updateStatus();
  };

  App.prototype._hasWarnings = function (res) {
    return !!((res.warnings && res.warnings.length) || res.unrepresentable > 0 || res.unquotable);
  };

  // Avisos abans de desar. o (Desa com…) = {name, encoding}. Resol true si cal desar igualment. «Ves a la
  // primera» cancel·la el desat i porta la cel·la activa a la primera cel·la afectada.
  App.prototype._saveWarning = function (d, res, o) {
    if (!this._hasWarnings(res)) return Promise.resolve(true);
    var t = GCSV.t, el = GCSV.el, doc = this.d, self = this, fmtN = GCSV.formatInt || String;
    var name = o ? o.name : d.name, enc = o ? o.encoding : (res.format ? res.format.encoding : d.encoding);
    var sep = res.format ? res.format.out.separator : (d.opts.separators || [])[0] || ',';
    var sepTxt = sep === '\t' ? t('imp.sep.tab') : '«' + sep + '»';
    var list = el(doc, 'ul', { class: 'gcsv-warn-list' }), first = null;
    function where(p) { return p ? (p.r < 0 ? t('warn.where.header', { col: self.grid.colName(p.c) }) : t('warn.where', { row: fmtN(p.r + 1), col: self.grid.colName(p.c) })) : ''; }
    (res.warnings || []).forEach(function (w) {
      list.appendChild(el(doc, 'li', { class: 'warn', 'data-warn': w, text: t('warn.' + w, { sep: sepTxt }) }));
    });
    if (res.unquotable) {
      first = first || res.unquotable.first;
      list.appendChild(el(doc, 'li', { class: 'warn', 'data-warn': 'unquotable', text: t(res.unquotable.cells === 1 ? 'warn.unquotable1' : 'warn.unquotable', { n: fmtN(res.unquotable.cells), sep: sepTxt, where: where(res.unquotable.first) }) }));
    }
    if (res.unrepresentable > 0) {
      var uc = res.unrepCells || { cells: 0, first: null };
      if (uc.first && !first) first = uc.first;
      list.appendChild(el(doc, 'li', { class: 'warn', 'data-warn': 'unrepresentable', text: uc.cells
        ? t(uc.cells === 1 ? 'warn.unrepCells1' : 'warn.unrepCells', { n: fmtN(res.unrepresentable), cells: fmtN(uc.cells), enc: GCSV.encodingLabel(enc), where: where(uc.first) })
        : t('warn.unrepresentable', { n: fmtN(res.unrepresentable), enc: GCSV.encodingLabel(enc) }) }));
    }
    var buttons = [{ label: t('dlg.cancel'), value: 'cancel' }];
    if (first) buttons.push({ label: t('warn.goto'), value: 'goto' });
    buttons.push({ label: t('warn.ok'), value: 'ok', primary: true });
    return GCSV.modal({ doc: doc, title: t('warn.title'), body: [el(doc, 'p', { text: t('warn.intro', { name: name }) }), list], role: 'alertdialog', buttons: buttons })
      .done.then(function (v) {
        if (v === 'goto' && first && self.doc === d) { self.grid.goTo(Math.max(0, first.r), first.c); focusEl(self.canvas); }
        return v === 'ok';
      });
  };

  App.prototype._showError = function (title, err, lead) {
    var t = GCSV.t, el = GCSV.el, doc = this.d;
    var body = [];
    if (lead) body.push(el(doc, 'p', { text: lead }));
    body.push(el(doc, 'p', { class: 'gcsv-error', text: t('err.detail', { msg: errText(err) }) }));
    return GCSV.modal({ doc: doc, title: title, body: body, role: 'alertdialog', buttons: [{ label: t('dlg.ok'), value: 'ok', primary: true }] }).done;
  };

  // --- Ajuda ---
  var SHORTCUTS = ['open', 'save', 'saveAs', 'undo', 'redo', 'edit', 'newline', 'commit', 'cancelEdit', 'escGrid', 'delete', 'clipboard', 'move', 'edge', 'extend', 'addSel', 'headers', 'wholeCols', 'wholeRows', 'find', 'next', 'selectAll', 'resize', 'tooltip', 'contentBar', 'rowViewer', 'zoom', 'f6', 'menus', 'menuKeys'];

  App.prototype._showShortcuts = function () {
    var t = GCSV.t, el = GCSV.el, doc = this.d;
    var tbody = el(doc, 'tbody');
    SHORTCUTS.forEach(function (id) {
      tbody.appendChild(el(doc, 'tr', null, [el(doc, 'th', { scope: 'row' }, [el(doc, 'kbd', { text: t('sc.' + id + '.k') })]), el(doc, 'td', { text: t('sc.' + id + '.d') })]));
    });
    var table = el(doc, 'table', { class: 'gcsv-shortcuts' }, [
      el(doc, 'thead', null, [el(doc, 'tr', null, [el(doc, 'th', { scope: 'col', text: t('sc.keys') }), el(doc, 'th', { scope: 'col', text: t('sc.action') })])]),
      tbody,
    ]);
    var wrap = el(doc, 'div', { class: 'gcsv-scroll', tabindex: '0' }, [table]);
    return GCSV.modal({ doc: doc, title: t('cmd.shortcuts'), body: wrap, className: 'gcsv-wide', buttons: [{ label: t('dlg.close'), value: 'ok', primary: true }] }).done;
  };

  // Llicència (0.3.1): «Llicència: AGPL-3.0-only» amb l'enllaç al text oficial (pestanya nova, sense opener ni
  // referer) i la nota de garantia i del fitxer LICENSE. Només nodes de text i atributs fixos (cap innerHTML).
  function licenseLine(doc) {
    var t = GCSV.t, el = GCSV.el;
    var a = el(doc, 'a', { href: GCSV.LICENSE_URL, target: '_blank', rel: 'noopener noreferrer', title: t('lic.linkTitle'), 'data-role': 'license-link', text: GCSV.LICENSE_ID });
    return el(doc, 'p', { class: 'gcsv-license', 'data-role': 'license' }, [t('lic.label'), a, '. ' + t('lic.note')]);
  }

  // Ajuda › Què hi ha de nou (0.3.0): resum de les novetats i dels canvis de comportament.
  // 0.4.0: primer les entrades de la 0.4.0 (new.v4.N), després la de la llicència de la 0.3.1 (new.0) amb la línia
  // de llicència i, al final, les de la 0.3.0.
  var NEWS = 8, NEWS_040 = 3, NEWS_05 = [[7, '0.8.0'], [6, '0.7.0'], [5, '0.6.0'], [4, '0.5.3'], [3, '0.5.2'], [2, '0.5.1'], [1, '0.5.0']];
  App.prototype.showWhatsNew = function () {
    var t = GCSV.t, el = GCSV.el, doc = this.d, items = [];
    NEWS_05.forEach(function (v) { items.push(el(doc, 'section', { class: 'news-item', 'data-version': v[1] }, [el(doc, 'h3', { text: t('new.v5.' + v[0] + '.h') }), el(doc, 'p', { text: t('new.v5.' + v[0] + '.p') })])); });
    for (var j = 1; j <= NEWS_040; j++) {
      items.push(el(doc, 'section', { class: 'news-item', 'data-version': '0.4.0' }, [el(doc, 'h3', { text: t('new.v4.' + j + '.h') }), el(doc, 'p', { text: t('new.v4.' + j + '.p') })]));
    }
    items.push(el(doc, 'section', { class: 'news-item' }, [el(doc, 'h3', { text: t('new.0.h') }), el(doc, 'p', { text: t('new.0.p') }), licenseLine(doc)]));
    for (var i = 1; i <= NEWS; i++) {
      items.push(el(doc, 'section', { class: 'news-item' }, [el(doc, 'h3', { text: t('new.' + i + '.h') }), el(doc, 'p', { text: t('new.' + i + '.p') })]));
    }
    var wrap = el(doc, 'div', { class: 'gcsv-scroll news', tabindex: '0', 'data-role': 'news', 'aria-label': t('new.title', { v: GCSV.APP_VERSION }) },
      [el(doc, 'p', { class: 'news-intro', text: t('new.intro', { v: GCSV.APP_VERSION }) })].concat(items));
    var m = GCSV.modal({ doc: doc, title: t('new.title', { v: GCSV.APP_VERSION }), body: wrap, className: 'gcsv-wide', buttons: [{ label: t('dlg.close'), value: 'ok', primary: true }] });
    m.el.setAttribute('data-role', 'whatsnew');
    return m.done;
  };

  App.prototype._showAbout = function () {
    var t = GCSV.t, el = GCSV.el, doc = this.d;
    var logo = el(doc, 'div', { class: 'about-logo', 'aria-hidden': 'true' });
    logo.innerHTML = GCSV.logoSVG(72);
    var head = el(doc, 'div', { class: 'about-head' }, [logo, el(doc, 'div', null, [
      el(doc, 'p', { class: 'about-name', text: 'guaitaCSVedit' }),
      el(doc, 'p', { class: 'about-ver mono', text: t('about.version', { v: GCSV.APP_VERSION }) }),
      el(doc, 'p', { text: t('about.desc') }),
    ])]);
    var body = [
      head,
      licenseLine(doc),
      el(doc, 'p', { text: '© 2026 ' + t('app.copyright') }),
      el(doc, 'h3', { text: t('about.fonts') }),
      el(doc, 'p', { text: t('about.fontsText') }),
      el(doc, 'pre', { class: 'about-ofl', tabindex: '0', 'aria-label': t('about.ofl'), text: GCSV.OFL_TEXT || '' }),
    ];
    return GCSV.modal({ doc: doc, title: t('about.title'), body: body, className: 'gcsv-wide gcsv-about', buttons: [{ label: t('dlg.close'), value: 'ok', primary: true }] }).done;
  };

  GCSV.COPY_MAX_CELLS = 2000000; GCSV.COPY_MAX_MCHARS = 32; // els mateixos límits que el worker (copy)
  GCSV.inPageWorker = inPageWorker;
  GCSV.AppProto = App.prototype; // ui/struct.js hi afegeix les operacions de files i columnes
  GCSV.ENC_CYCLE = ENC_CYCLE;
  GCSV.SEP_CYCLE = SEP_CYCLE;
  GCSV.nextEncoding = nextEncoding;
  GCSV.nextSeparator = nextSeparator;
  GCSV.App = { start: function (root, opts) { return new App(root, opts || {}); } };
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
