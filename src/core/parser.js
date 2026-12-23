var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  var PROGRESS_STEP = 1048576;

  // Representació dels camps (important per a la fidelitat byte a byte, spec §5.5 bis):
  //  - Camp canònic entre cometes: la cometa d'obertura és el primer caràcter del camp i la
  //    de tancament va seguida directament d'un separador, d'un final de línia o del final del
  //    text. El valor és el contingut amb les cometes dobles desdoblades; quoted = true.
  //  - Qualsevol altre camp que contingui cometes que no es puguin reescriure idèntics
  //    (espais abans o després de les cometes, text després de la cometa de tancament, cometa
  //    no tancada) es guarda tal qual, text cru verbatim, amb quoted = false.
  //  - Camp sense cometes: el text tal qual (espais inclosos).
  function parseCore(text, opts, sink, onProgress, maxRows) {
    var n = text.length;
    var quote = opts.quote ? opts.quote.charAt(0) : '';
    var quoteCode = quote ? quote.charCodeAt(0) : -1;
    var prefix = opts.commentPrefix ? opts.commentPrefix : null;
    var merge = !!opts.mergeConsecutive;
    var headerWanted = opts.headerRows === 1;
    var skipRows = Math.max(0, opts.skipRows | 0);

    // Taula de separadors per primer caràcter, el més llarg primer.
    var seps = (opts.separators || []).filter(function (s) { return s && !/[\r\n]/.test(s); });
    seps.sort(function (a, b) { return b.length - a.length; });
    var byFirst = {}, special = new Uint8Array(65536), i;
    for (i = 0; i < seps.length; i++) {
      var fc = seps[i].charCodeAt(0);
      (byFirst[fc] || (byFirst[fc] = [])).push(seps[i]);
      special[fc] = 1;
    }
    special[10] = 1; special[13] = 1;

    function sepAt(p) {
      var list = byFirst[text.charCodeAt(p)];
      if (!list) return 0;
      for (var j = 0; j < list.length; j++) if (text.startsWith(list[j], p)) return list[j].length;
      return 0;
    }

    var counts = { CRLF: 0, LF: 0, CR: 0 };
    function noteEnding(e) { if (e === '\r\n') counts.CRLF++; else if (e === '\n') counts.LF++; else if (e === '\r') counts.CR++; }
    function endingAt(p) {
      var c = text.charCodeAt(p);
      if (c === 13) return text.charCodeAt(p + 1) === 10 ? '\r\n' : '\r';
      if (c === 10) return '\n';
      return '';
    }
    // Final de la línia física que comença a p (posició del primer caràcter de final de línia o n).
    function lineEnd(p) {
      while (p < n) { var c = text.charCodeAt(p); if (c === 10 || c === 13) return p; p++; }
      return n;
    }

    var meta = {
      header: null, headerQuoted: [], headerLineEnding: '', preamble: '', comments: [],
      lineEnding: 'LF', mixedEndings: false, trailingNewline: false,
      irregularRows: 0, firstIrregular: -1, unclosedQuote: false,
    };

    var pos = 0, k, preEnding = '';
    // Preàmbul: les skipRows primeres línies físiques, tal qual.
    for (k = 0; k < skipRows && pos < n; k++) {
      var le = lineEnd(pos), e = endingAt(le);
      noteEnding(e);
      pos = le + e.length; preEnding = e;
    }
    meta.preamble = text.slice(0, pos);

    var dataRows = 0, width = -1, headerDone = !headerWanted, stopped = false;
    var nextProgress = PROGRESS_STEP, lastEnding = preEnding;

    while (pos < n) {
      // Línia de comentari (només a l'inici de registre).
      if (prefix && text.startsWith(prefix, pos)) {
        var cle = lineEnd(pos), ce = endingAt(cle);
        noteEnding(ce);
        var cend = cle + ce.length;
        meta.comments.push({ index: dataRows, raw: text.slice(pos, cend), beforeHeader: !headerDone });
        pos = cend; lastEnding = ce;
        continue;
      }

      var fields = [], quoted = [], ending = '';
      for (;;) { // camps del registre
        var start = pos, p = pos, value, isQuoted = false;
        if (quoteCode >= 0) {
          while (p < n) {
            var bc = text.charCodeAt(p);
            if ((bc === 32 || bc === 9) && !sepAt(p)) p++; else break;
          }
        }
        if (quoteCode >= 0 && p < n && text.charCodeAt(p) === quoteCode) {
          // Camp entre cometes: busca la cometa de tancament (les dobles són literals).
          var j = p + 1, close = -1;
          for (;;) {
            var idx = text.indexOf(quote, j);
            if (idx < 0) break;
            if (text.charCodeAt(idx + 1) === quoteCode) { j = idx + 2; continue; }
            close = idx; break;
          }
          if (close < 0) {
            meta.unclosedQuote = true;
            value = text.slice(start); pos = n; // crua verbatim fins al final
          } else {
            var after = close + 1, canonical = (p === start);
            if (canonical) {
              var cc = after < n ? text.charCodeAt(after) : 10;
              canonical = after >= n || cc === 10 || cc === 13 || sepAt(after) > 0;
            }
            if (canonical) {
              value = text.slice(p + 1, close);
              if (value.indexOf(quote + quote) >= 0) value = value.split(quote + quote).join(quote);
              isQuoted = true; pos = after;
            } else {
              // No canònic: continua fins al separador o final de línia i guarda el text cru.
              var t = after;
              while (t < n && !(special[text.charCodeAt(t)] && (text.charCodeAt(t) === 10 || text.charCodeAt(t) === 13 || sepAt(t)))) t++;
              value = text.slice(start, t); pos = t;
            }
          }
        } else {
          var q2 = pos;
          while (q2 < n && !(special[text.charCodeAt(q2)] && (text.charCodeAt(q2) === 10 || text.charCodeAt(q2) === 13 || sepAt(q2)))) q2++;
          value = text.slice(pos, q2); pos = q2;
        }
        fields.push(value); quoted.push(isQuoted);

        if (pos >= n) break;
        var sl = sepAt(pos);
        if (sl > 0 && text.charCodeAt(pos) !== 10 && text.charCodeAt(pos) !== 13) {
          pos += sl;
          if (merge) { var m; while (pos < n && (m = sepAt(pos)) > 0) pos += m; }
          continue; // camp següent (pot ser buit al final del text)
        }
        ending = endingAt(pos); pos += ending.length;
        break;
      }
      noteEnding(ending); lastEnding = ending;

      if (!headerDone) {
        meta.header = fields; meta.headerQuoted = quoted; meta.headerLineEnding = ending;
        width = fields.length; headerDone = true;
      } else {
        if (width < 0) width = fields.length;
        if (fields.length !== width) {
          meta.irregularRows++;
          if (meta.firstIrregular < 0) meta.firstIrregular = dataRows;
        }
        sink.addRow(fields, quoted, ending);
        dataRows++;
        if (maxRows && dataRows >= maxRows) { stopped = true; break; }
      }
      if (onProgress && pos >= nextProgress) {
        onProgress(pos / n);
        nextProgress = pos + PROGRESS_STEP;
      }
    }

    var kinds = (counts.CRLF > 0) + (counts.LF > 0) + (counts.CR > 0);
    meta.mixedEndings = kinds > 1;
    meta.lineEnding = counts.CRLF >= counts.LF && counts.CRLF >= counts.CR && counts.CRLF > 0 ? 'CRLF'
      : (counts.LF >= counts.CR ? 'LF' : 'CR');
    meta.trailingNewline = !stopped && n > 0 && lastEnding !== '';
    if (onProgress && !stopped) onProgress(1);
    return meta;
  }

  function parseInto(text, opts, sink, onProgress) {
    var meta = parseCore(text, opts, sink, onProgress, 0);
    return meta;
  }

  function parsePreview(text, opts, maxRows) {
    if (maxRows === undefined) maxRows = 200;
    var rows = [];
    var meta = parseCore(text, opts, { addRow: function (f) { rows.push(f); } }, null, maxRows > 0 ? maxRows : 0);
    return {
      header: meta.header || [], rows: rows,
      irregularRows: meta.irregularRows, unclosedQuote: meta.unclosedQuote,
    };
  }

  GCSV.parseInto = parseInto;
  GCSV.parsePreview = parsePreview;
})();
if (typeof module !== 'undefined') module.exports = GCSV;
