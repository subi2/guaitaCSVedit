var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Ajust de text en línies per a files més altes que l'alçada per defecte (lletra monoespaiada:
  // es compta en caràcters). Es fa servir al dibuix (pàgina) i a l'ajust automàtic (worker).
  //   GCSV.wrapText(s, maxChars, maxLines) -> {lines: [string], more: bool}
  //     Talla per espais quan pot (si no, tall dur), respecta els salts de línia del valor i, si no
  //     hi cap tot, l'última línia acaba amb «…».
  //   GCSV.lineCount(s, maxChars, cap) -> línies que ocuparia (1..cap)
  //   GCSV.longestLine(s) -> caràcters de la línia física més llarga

  function wrapText(s, max, maxLines) {
    max = Math.max(1, max | 0); maxLines = Math.max(1, maxLines | 0);
    s = String(s);
    // cada línia consumeix com a molt max + 1 caràcters: la resta no cal dividir-la (cel·les enormes)
    var lim = maxLines * (max + 1) + 2, trunc = s.length > lim;
    if (trunc) s = s.slice(0, lim);
    var out = [], more = false, hard = s.split(/\r\n|\r|\n/);
    outer:
    for (var h = 0; h < hard.length; h++) {
      var L = hard[h];
      if (out.length >= maxLines) { more = true; break; }
      if (L.length <= max) { out.push(L); continue; }
      var i = 0;
      while (i < L.length) {
        if (out.length >= maxLines) { more = true; break outer; }
        if (L.length - i <= max) { out.push(L.slice(i)); break; }
        var cut = L.lastIndexOf(' ', i + max);
        if (cut > i) { out.push(L.slice(i, cut)); i = cut + 1; } else { out.push(L.slice(i, i + max)); i += max; }
      }
    }
    if (trunc && !more) more = true;
    if (more) {
      var last = out[out.length - 1];
      out[out.length - 1] = (last.length >= max ? last.slice(0, max - 1) : last) + '…';
    }
    return { lines: out, more: more };
  }

  function lineCount(s, max, cap) {
    if (s.length <= max && s.indexOf('\n') < 0 && s.indexOf('\r') < 0) return 1;
    return wrapText(s, max, cap).lines.length;
  }

  function longestLine(s) {
    if (s.indexOf('\n') < 0 && s.indexOf('\r') < 0) return s.length;
    var parts = s.split(/\r\n|\r|\n/), m = 0;
    for (var i = 0; i < parts.length; i++) if (parts[i].length > m) m = parts[i].length;
    return m;
  }

  GCSV.wrapText = wrapText;
  GCSV.lineCount = lineCount;
  GCSV.longestLine = longestLine;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
