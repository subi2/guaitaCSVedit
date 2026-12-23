var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Caràcters invisibles (0.3.0, Visualització › Caràcters invisibles): marques visibles per a tabuladors,
  // espais al principi o al final, espais no separables, caràcters d'amplada zero, salts de línia (CR/LF)
  // i caràcters de control. Es calcula en dibuixar, només per a les cel·les visibles (res per cel·la).
  //
  //   GCSV.hasInvisibles(s) -> bool                         (camí ràpid: la majoria de cel·les no en tenen)
  //   GCSV.invisibleSegments(s, max?) -> [{t, k, br}]       (DOM: barra de contingut i visor de fila)
  //     t = text (o la marca), k = null | 'ws' (tab, espai a la vora, CR, LF) | 'alert' (no separable,
  //     amplada zero, control), br = després de la marca hi va un salt de línia real.
  //   GCSV.markInvisibles(s, keepBreaks) -> cadena per al canvas: cada caràcter de marca és un punt d'ús
  //     privat (U+E000 + i: 'ws', U+E100 + i: 'alert', i = posició a INVIS_GLYPHS). Amb keepBreaks, després
  //     de la marca d'un salt de línia es conserva el salt (files altes); si no, la fila queda en una línia.
  //   GCSV.markRuns(m) -> [[text, 0 | 1 | 2]]  (0 text normal, 1 'ws', 2 'alert'), descodificat.
  // Marques: tab →, espai a la vora ·, LF ¶, CR ←, no separables °, amplada zero ¦, U+2028/2029 ¶,
  // controls C0 en notació ^X (^@, ^A…; DEL ^?), C1 com a <85>.

  var INVIS_GLYPHS = '→·°¦¶←^<>?@[\\]_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  var RE = /[\x00-\x1f\x7f-\x9f\u00a0\u00ad\u1680\u180e\u2000-\u200f\u2028-\u202f\u205f-\u2064\u2066-\u206f\u3000\ufeff]/;
  var MAX = 100000;

  function hasInvisibles(s) {
    if (!s) return false;
    return s.charCodeAt(0) === 32 || s.charCodeAt(s.length - 1) === 32 || RE.test(s);
  }

  function hex2(c) { var h = c.toString(16).toUpperCase(); return h.length < 2 ? '0' + h : h; }

  // Marca d'un caràcter (sense els espais de la vora, que decideix qui crida): {g, k} | null
  function markOf(c) {
    if (c === 9) return { g: '→', k: 'ws' };
    if (c === 10) return { g: '¶', k: 'ws', br: true };
    if (c === 13) return { g: '←', k: 'ws', br: true };
    if (c < 32) return { g: '^' + String.fromCharCode(c + 64), k: 'alert' };
    if (c === 127) return { g: '^?', k: 'alert' };
    if (c >= 0x80 && c <= 0x9f) return { g: '<' + hex2(c) + '>', k: 'alert' };
    if (c === 0x2028 || c === 0x2029) return { g: '¶', k: 'alert', br: true };
    if (c === 0xa0 || c === 0x1680 || c === 0x202f || c === 0x205f || c === 0x3000 || (c >= 0x2000 && c <= 0x200a)) return { g: '°', k: 'alert' };
    if (c === 0xad || c === 0x180e || (c >= 0x200b && c <= 0x200f) || (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2060 && c <= 0x2064) || (c >= 0x2066 && c <= 0x206f) || c === 0xfeff) return { g: '¦', k: 'alert' };
    return null;
  }

  // Recorre s i crida emit(text, k, br) amb trossos de text normal i marques.
  function walk(s, max, emit) {
    var n = Math.min(s.length, max), lead = 0, trail = s.length, i, run = 0;
    while (lead < n && s.charCodeAt(lead) === 32) lead++;
    while (trail > lead && s.charCodeAt(trail - 1) === 32) trail--;
    for (i = 0; i < n; i++) {
      var c = s.charCodeAt(i), m = null;
      if (c === 32 && (i < lead || i >= trail)) m = { g: '·', k: 'ws' };
      else if (c === 13 && s.charCodeAt(i + 1) === 10) { // CRLF: una marca ←¶ i un sol salt
        if (i > run) emit(s.slice(run, i), null, false);
        emit('←¶', 'ws', true); i++; run = i + 1; continue;
      } else if (c >= 32 && c < 127) m = null;
      else m = markOf(c);
      if (!m) continue;
      if (i > run) emit(s.slice(run, i), null, false);
      emit(m.g, m.k, !!m.br);
      run = i + 1;
    }
    if (n > run) emit(s.slice(run, n), null, false);
  }

  function invisibleSegments(s, max) {
    var out = [];
    walk(String(s), max || MAX, function (t, k, br) { out.push({ t: t, k: k, br: br }); });
    return out;
  }

  function enc(g, k) {
    var base = k === 'alert' ? 0xe100 : 0xe000, o = '';
    for (var i = 0; i < g.length; i++) { var p = INVIS_GLYPHS.indexOf(g.charAt(i)); o += p < 0 ? g.charAt(i) : String.fromCharCode(base + p); }
    return o;
  }

  function markInvisibles(s, keepBreaks) {
    var parts = [];
    walk(String(s), MAX, function (t, k, br) {
      if (!k) { parts.push(t); return; }
      parts.push(enc(t, k));
      if (br && keepBreaks) parts.push('\n');
    });
    return parts.join('');
  }

  function markRuns(m) {
    var out = [], cur = '', kind = 0;
    for (var i = 0; i < m.length; i++) {
      var c = m.charCodeAt(i), k = 0, ch = m.charAt(i);
      if (c >= 0xe000 && c < 0xe000 + INVIS_GLYPHS.length) { k = 1; ch = INVIS_GLYPHS.charAt(c - 0xe000); }
      else if (c >= 0xe100 && c < 0xe100 + INVIS_GLYPHS.length) { k = 2; ch = INVIS_GLYPHS.charAt(c - 0xe100); }
      if (k !== kind && cur) { out.push([cur, kind]); cur = ''; }
      kind = k; cur += ch;
    }
    if (cur) out.push([cur, kind]);
    return out;
  }

  GCSV.hasInvisibles = hasInvisibles;
  GCSV.invisibleSegments = invisibleSegments;
  GCSV.markInvisibles = markInvisibles;
  GCSV.markRuns = markRuns;
  GCSV.INVIS_GLYPHS = INVIS_GLYPHS;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
