var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0.3.0 (T4): porta-retalls en TSV, compatible amb Excel, LibreOffice i guaitaXLSX.
  //
  //   GCSV.tsvField(s)            un camp: entre cometes (amb "" per a cada ") si conté tabulador, salt de
  //                               línia o comença amb una cometa; si no, tal qual
  //   GCSV.parseTSV(text, maxCells?) -> {block: [[string]] (rectangular), rows, cols, suspect} | {tooBig: true, cells}
  //     Files separades per \r\n, \n o \r; camps per tabulador. Un camp que comença amb " és entre cometes
  //     ("" = "), i pot contenir tabuladors i salts de línia. Un sol final de línia al final del text no crea cap fila.
  //     Les files curtes s'omplen amb '' fins a l'amplada màxima (com Excel). Text buit: [['']].
  //     La cometa de tancament ha d'anar seguida d'un tabulador, d'un final de línia o del final del text (una
  //     cometa solta a dins és literal). Un camp que comença amb " sense cap cometa de tancament així més
  //     endavant es llegeix sense cometes (no s'empassa la resta del text). Si la cometa de tancament és
  //     molt més avall no es pot saber si era volguda: suspect compta els camps entre cometes de diverses línies
  //     amb tabuladors o amb alguna cometa solta sense doblar (probablement files ajuntades), i l'app n'avisa
  //     abans d'enganxar. Cost O(n + camps · log cometes), resultat idèntic al de la versió 67647b3.

  var PASTE_MAX_CELLS = 5000000;

  function tsvField(s) {
    if (s.indexOf('\t') < 0 && s.indexOf('\n') < 0 && s.indexOf('\r') < 0 && s.charCodeAt(0) !== 34) return s;
    return '"' + s.split('"').join('""') + '"';
  }

  function parseTSV(text, maxCells) {
    var cap = maxCells > 0 ? maxCells : PASTE_MAX_CELLS;
    var n = text.length;
    if (n && text.charCodeAt(n - 1) === 10) n--;
    if (n && text.charCodeAt(n - 1) === 13) n--;
    var rows = [], row = [], i = 0, width = 0, cells = 0, suspect = 0, ch;
    // Una cometa inicial sense cometa de tancament no obre cap camp entre cometes: el camp es llegeix tal qual
    // i no s'empassa la resta del text. closes(j): mirant des de j, saltant els parells "" (escapats) i les
    // cometes soltes, hi ha alguna " seguida d'un tabulador, d'un final de línia o del final del text?
    // Resultat exacte (respecta la paritat dels parells) i lineal: es calcula una vegada per a cada cometa,
    // de dreta a esquerra (close[t] = posició de tancament que troba una cerca que arriba a la cometa t, o -1).
    var qpos = [];
    for (var qk = text.indexOf('"'); qk >= 0 && qk < n; qk = text.indexOf('"', qk + 1)) qpos.push(qk);
    var Q = qpos.length, close = new Int32Array(Q);
    for (var t = Q - 1; t >= 0; t--) {
      var qq = qpos[t];
      if (qq + 1 < n && text.charCodeAt(qq + 1) === 34) close[t] = t + 2 < Q ? close[t + 2] : -1; // parell: la t+1 és qq+1
      else if (endsField(qq + 1)) close[t] = qq;
      else close[t] = t + 1 < Q ? close[t + 1] : -1;
    }
    function closes(j) {
      var lo = 0, hi = Q; // primera cometa a la posició >= j
      while (lo < hi) { var mid = (lo + hi) >> 1; if (qpos[mid] < j) lo = mid + 1; else hi = mid; }
      return lo < Q && close[lo] >= 0;
    }
    function endsField(k) { if (k >= n) return true; var x = text.charCodeAt(k); return x === 9 || x === 10 || x === 13; }
    function endRow() {
      rows.push(row);
      if (row.length > width) width = row.length;
      row = [];
    }
    for (;;) {
      var v;
      var open = i < n && text.charCodeAt(i) === 34 && closes(i + 1);
      if (open) {
        var buf = '', j = i + 1, stray = false;
        for (;;) {
          var q = text.indexOf('"', j);
          if (q < 0 || q >= n) { buf += text.slice(j, n); i = n; break; }
          buf += text.slice(j, q);
          if (q + 1 < n && text.charCodeAt(q + 1) === 34) { buf += '"'; j = q + 2; continue; }
          if (!endsField(q + 1)) { buf += '"'; j = q + 1; stray = true; continue; } // cometa solta dins del camp: literal
          i = q + 1;
          break;
        }
        // text després de la cometa de tancament, fins al separador
        var k = i;
        while (k < n && (ch = text.charCodeAt(k)) !== 9 && ch !== 10 && ch !== 13) k++;
        v = buf + text.slice(i, k);
        // sospitós: un camp de diverses línies amb tabuladors (files ajuntades) o amb una cometa solta sense
        // doblar (Excel les dobla sempre: probablement una cometa inicial sense tancar)
        if ((v.indexOf('\n') >= 0 || v.indexOf('\r') >= 0) && (stray || v.indexOf('\t') >= 0)) suspect++;
        i = k;
      } else {
        var e = i;
        while (e < n && (ch = text.charCodeAt(e)) !== 9 && ch !== 10 && ch !== 13) e++;
        v = text.slice(i, e);
        i = e;
      }
      row.push(v);
      if (++cells > cap) return { tooBig: true, cells: cells };
      if (i >= n) { endRow(); break; }
      ch = text.charCodeAt(i);
      if (ch === 9) { i++; continue; }
      if (ch === 13 && text.charCodeAt(i + 1) === 10) i++;
      i++;
      endRow();
    }
    if (rows.length * width > cap) return { tooBig: true, cells: rows.length * width };
    for (var r = 0; r < rows.length; r++) while (rows[r].length < width) rows[r].push('');
    return { block: rows, rows: rows.length, cols: width, suspect: suspect };
  }

  GCSV.PASTE_MAX_CELLS = PASTE_MAX_CELLS;
  GCSV.tsvField = tsvField;
  GCSV.parseTSV = parseTSV;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
