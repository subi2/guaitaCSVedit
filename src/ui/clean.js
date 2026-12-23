var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.7.0: menú Neteja (§5.8) i Columnes › Divideix. Cada ordre obre un diàleg amb l'abast, les opcions i la
  // previsualització abans → després (mapDialog.js); s'aplica com UNA operació de regió i UN pas de desfer, amb
  // l'avís de cel·les que no es veuen.
  var P = GCSV.AppProto;
  function fmtN(n) { return GCSV.formatInt ? GCSV.formatInt(n) : String(n); }

  // Controls amb etiqueta. Tots reben data-role = role.
  function kit(doc) {
    var el = GCSV.el, t = GCSV.t, n = 0;
    function field(key, input) { return el(doc, 'label', { class: 'cl-field' }, [el(doc, 'span', { text: t(key) }), input]); }
    return {
      select: function (role, key, list, value) {
        var s = el(doc, 'select', { class: 'gcsv-input', 'data-role': role }, list.map(function (o) { return el(doc, 'option', { value: o[0], text: o[1] }); }));
        if (value !== undefined) s.value = value;
        return { input: s, row: field(key, s), get: function () { return s.value; } };
      },
      text: function (role, key, value) {
        var i = el(doc, 'input', { type: 'text', class: 'gcsv-input mono', 'data-role': role, spellcheck: 'false', autocomplete: 'off' });
        i.value = value || '';
        return { input: i, row: field(key, i), get: function () { return i.value; } };
      },
      check: function (role, key, on) {
        var b = el(doc, 'input', { type: 'checkbox', 'data-role': role });
        b.checked = !!on;
        return { input: b, row: el(doc, 'label', { class: 'gcsv-check' }, [b, el(doc, 'span', { text: t(key) })]), get: function () { return b.checked; } };
      },
      note: function (key) { return el(doc, 'p', { class: 'muted cl-note', text: t(key) }); },
    };
  }

  // Abast: selecció (per defecte si té més d'una cel·la), columnes seleccionades o tot el fitxer.
  P._scopeRects = function (v) {
    var g = this.grid, i = this.doc.info, last = i.rowCount - 1;
    return this._visibleScope(v === 'all' ? [{ r0: 0, r1: last, c0: 0, c1: i.colCount - 1 }]
      : v === 'sel' ? g.getSelection().rects.slice() : g.getSelection().cols.map(function (iv) { return { r0: 0, r1: last, c0: iv[0], c1: iv[1] }; }));
  };

  var OPTIONS = {
    case: function (k) {
      var m = k.select('cl-mode', 'cl.case', ['upper', 'lower', 'title', 'first'].map(function (v) { return [v, GCSV.t('cl.case.' + v)]; }), 'upper');
      return { rows: [m.row], spec: function () { return { op: 'case', mode: m.get() }; } };
    },
    spaces: function (k) {
      var c = { trim: k.check('cl-trim', 'cl.trim', true), collapse: k.check('cl-collapse', 'cl.collapse', true), nbsp: k.check('cl-nbsp', 'cl.nbsp', true), breaks: k.check('cl-breaks', 'cl.breaks', false) };
      return { rows: [c.trim.row, c.collapse.row, c.nbsp.row, c.breaks.row],
        spec: function () { return { op: 'spaces', trim: c.trim.get(), collapse: c.collapse.get(), nbsp: c.nbsp.get(), breaks: c.breaks.get() }; } };
    },
    punctuation: function (k) {
      var m = k.select('cl-mode', 'cl.punct', ['quotes', 'dashes', 'remove', 'swap'].map(function (v) { return [v, GCSV.t('cl.punct.' + v)]; }), 'quotes');
      var keep = k.text('cl-keep', 'cl.keep', '·\'’-'), from = k.text('cl-from', 'cl.from', ''), to = k.text('cl-to', 'cl.to', ''), note = k.note('cl.punctNote');
      function sync() { var v = m.get(); keep.row.hidden = note.hidden = v !== 'remove'; from.row.hidden = to.row.hidden = v !== 'swap'; }
      m.input.addEventListener('change', sync); sync();
      return { rows: [m.row, keep.row, note, from.row, to.row], spec: function () {
        if (m.get() === 'swap' && !from.get()) throw new Error(GCSV.t('cl.err.from'));
        return { op: 'punct', mode: m.get(), keep: keep.get(), from: from.get(), to: to.get() };
      } };
    },
    accents: function (k) { return { rows: [k.note('cl.accentsNote')], spec: function () { return { op: 'accents' }; } }; },
    blanks: function (k) {
      var m = k.select('cl-mode', 'cl.blanks', ['above', 'fill', 'clear'].map(function (v) { return [v, GCSV.t('cl.blanks.' + v)]; }), 'above'), v = k.text('cl-value', 'cl.value', '');
      function sync() { v.row.hidden = m.get() === 'above'; }
      m.input.addEventListener('change', sync); sync();
      return { rows: [m.row, v.row], spec: function () {
        if (m.get() === 'above') return { fill: { above: true } };
        if (!v.get()) throw new Error(GCSV.t('cl.err.value'));
        return { op: 'blanks', mode: m.get(), value: v.get() };
      } };
    },
    fill: function (k, app) {
      var col = (app.doc.info.columns || [])[app.grid.active.c] || {}, date = col.type === 'datetime' && col.fmt ? col.fmt.date : 'dmy/';
      var m = k.select('cl-mode', 'cl.fill', ['value', 'number', 'date', 'text'].map(function (v) { return [v, GCSV.t('cl.fill.' + v)]; }), 'value');
      var start = k.text('cl-start', 'cl.start', ''), step = k.text('cl-step', 'cl.step', '1');
      var unit = k.select('cl-unit', 'cl.unit', ['day', 'month', 'year'].map(function (v) { return [v, GCSV.t('cl.unit.' + v)]; }), 'day');
      var df = k.select('cl-date', 'fmt.label.date', GCSV.DATE_FORMATS.map(function (v) { return [v, GCSV.t('fmt.date.' + v)]; }), date);
      function sync() { var v = m.get(); step.row.hidden = v === 'value'; unit.row.hidden = df.row.hidden = v !== 'date'; }
      m.input.addEventListener('change', sync); sync();
      return { rows: [m.row, start.row, step.row, unit.row, df.row], spec: function () {
        var s = { kind: m.get(), start: start.get(), step: step.get(), unit: unit.get(), date: df.get() };
        if (!s.start) throw new Error(GCSV.t('cl.err.start.' + s.kind));
        try { GCSV.series(s)(0); } catch (e) { throw new Error(GCSV.t(e.message === 'series: step' ? 'cl.err.step' : 'cl.err.start.' + s.kind)); }
        return { fill: { series: s } };
      } };
    },
  };

  P.cleanDialog = function (id) {
    var self = this;
    return this._bulk(function (d) {
      var t = GCSV.t, k = kit(self.d), sel = self.grid.getSelection();
      // omplir tot el fitxer amb un valor o una sèrie no és una neteja: la selecció és l'abast natural
      var scope = k.select('cl-scope', 'cl.scope', ['sel', 'cols', 'all'].map(function (v) { return [v, t('scope.' + v)]; }), id === 'fill' || sel.cellCount > 1 ? 'sel' : 'cols');
      var o = OPTIONS[id](k, self);
      return self._mapFlow(d, { title: t('cmd.' + id).replace('…', ''), ok: t('td.ok'), action: 'clean', fields: [scope.row].concat(o.rows),
        initial: '[data-role="cl-scope"]', spec: o.spec, rects: function () { return self._scopeRects(scope.get()); } });
    });
  };

  // Columnes › Divideix: la columna activa, sempre sencera (també les files filtrades: és un canvi d'estructura).
  P.splitDialog = function () {
    var self = this;
    return this._bulk(function (d) {
      var t = GCSV.t, k = kit(self.d), c = self.grid.active.c, ready = null;
      var by = k.text('sp-text', 'sp.by', ''), regex = k.check('sp-regex', 'sr.regex', false);
      var at = k.select('sp-at', 'sp.at', ['all', 'first', 'last'].map(function (v) { return [v, t('sp.at.' + v)]; }), 'all');
      var trim = k.check('sp-trim', 'sp.trim', true), keep = k.check('sp-keep', 'sp.keep', true);
      return GCSV.openMapDialog(self.d, { title: t('sp.title', { name: self.grid.colName(c) }), ok: t('sp.ok'), initial: '[data-role="sp-text"]',
        fields: [by.row, regex.row, at.row, trim.row, keep.row], note: t('sp.note'), head: ['sp.row', 'md.before', 'sp.parts'],
        cancel: function () { self._cancelScan(); },
        spec: function () {
          if (!by.get()) throw new Error(t('sp.err.by'));
          var s = { text: by.get(), regex: regex.get(), at: at.get(), trim: trim.get() };
          if (s.regex) { try { GCSV.compileSearch(s); } catch (e) { throw new Error(t('sr.badRegex', { msg: e.message })); } }
          return s;
        },
        preview: function (spec) {
          var p = !spec.regex ? Promise.resolve({ spec: spec })
            : self._evalPre('split', spec, [{ r0: 0, r1: d.info.rowCount - 1, c0: c, c1: c }]).then(function (pre) { return { pre: pre }; });
          return p.then(function (split) { return self.client.call('splitPreview', { c: c, split: split }).then(function (res) { ready = split; return res; }); });
        },
        show: function (res) {
          var many = res.count > GCSV.SPLIT_MAX_COLS;
          return { ok: res.rows > 0 && !many, error: many,
            text: many ? t('sp.many', { n: fmtN(res.count), max: fmtN(GCSV.SPLIT_MAX_COLS) }) : !res.rows ? t('sp.none') : t('sp.counts', { n: fmtN(res.count), r: fmtN(res.rows) }),
            rows: res.examples.map(function (x) { return [fmtN(x[0] + 1), [x[1]], x[2]]; }) };
        },
      }).then(function (v) {
        if (!v || self.doc !== d) return null;
        return self._structCall(d, 'split', { c: c, split: ready, keep: keep.get() }, function () { return t('sp.done', { n: fmtN(v.res.count) }); });
      });
    });
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
