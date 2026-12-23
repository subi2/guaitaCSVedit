var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  var CANDIDATES = ['\t', ',', ';', '|', ' '];
  var SNIFF_RECORDS = 500;
  var SNIFF_CHARS = 2000000;
  var ENDING_CHARS = 4000000;

  // Separador més probable: el de nombre de camps més constant (>1) a les primeres 500 línies.
  // Retorna null si cap candidat dona més d'un camp de manera prou constant.
  function detectSeparator(text) {
    var n = Math.min(text.length, SNIFF_CHARS), truncated = text.length > SNIFF_CHARS;
    var nc = CANDIDATES.length, i, k;
    var cur = new Array(nc), hist = [];
    for (k = 0; k < nc; k++) { cur[k] = 0; hist.push(new Map()); }
    var records = 0, recLen = 0, inQ = false, prevStart = true, lastRecStart = 0;

    function endRecord() {
      if (recLen > 0) {
        for (var j = 0; j < nc; j++) {
          var f = cur[j] + 1;
          hist[j].set(f, (hist[j].get(f) || 0) + 1);
          cur[j] = 0;
        }
        records++;
      } else { for (var q = 0; q < nc; q++) cur[q] = 0; }
      recLen = 0; prevStart = true;
    }

    for (i = 0; i < n && records < SNIFF_RECORDS; i++) {
      var c = text.charCodeAt(i);
      if (inQ) {
        recLen++;
        if (c === 34) inQ = false;
        continue;
      }
      if (c === 10 || c === 13) {
        if (c === 13 && text.charCodeAt(i + 1) === 10) i++;
        endRecord(); lastRecStart = i + 1;
        continue;
      }
      recLen++;
      if (c === 34 && prevStart) { inQ = true; prevStart = false; continue; }
      prevStart = false;
      for (k = 0; k < nc; k++) {
        if (c === CANDIDATES[k].charCodeAt(0)) { cur[k]++; prevStart = true; break; }
      }
    }
    // Registre final sense salt de línia (però no si el text s'ha truncat a mig registre).
    if (records < SNIFF_RECORDS && !truncated && recLen > 0) endRecord();
    if (records === 0) return null;

    function best(allowSpace) {
      var bestK = -1, bestShare = 0, bestM = 0;
      for (k = 0; k < (allowSpace ? nc : nc - 1); k++) {
        var m = 0, mc = 0;
        hist[k].forEach(function (cnt, fields) {
          if (fields > 1 && (cnt > mc || (cnt === mc && fields > m))) { m = fields; mc = cnt; }
        });
        if (!m) continue;
        var share = mc / records;
        var min = k === nc - 1 ? 0.95 : 0.8;
        if (share < min) continue;
        if (share > bestShare + 1e-9 || (Math.abs(share - bestShare) <= 1e-9 && m > bestM)) {
          bestK = k; bestShare = share; bestM = m;
        }
      }
      return bestK;
    }
    var b = best(false);
    if (b < 0) b = best(true);
    return b < 0 ? null : CANDIDATES[b];
  }

  // Final de línia predominant (CRLF, LF o CR); LF si no n'hi ha cap.
  function detectLineEnding(text) {
    var n = Math.min(text.length, ENDING_CHARS), crlf = 0, lf = 0, cr = 0, i;
    for (i = 0; i < n; i++) {
      var c = text.charCodeAt(i);
      if (c === 13) {
        if (text.charCodeAt(i + 1) === 10) { crlf++; i++; } else cr++;
      } else if (c === 10) lf++;
    }
    if (crlf >= lf && crlf >= cr && crlf > 0) return 'CRLF';
    if (lf >= cr) return 'LF';
    return 'CR';
  }

  GCSV.SEPARATOR_CANDIDATES = CANDIDATES;
  GCSV.detectSeparator = detectSeparator;
  GCSV.detectLineEnding = detectLineEnding;
})();
if (typeof module !== 'undefined') module.exports = GCSV;
