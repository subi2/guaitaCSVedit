var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  var CHUNK = 1 << 20;
  var ENDINGS = { CRLF: '\r\n', LF: '\n', CR: '\r' };
  var CODE_ENDING = ['\r\n', '\n', '\r', ''];

  function importOpts(t) { return (t.meta && t.meta.opts) || {}; }

  function defaultOutputOptions(t) {
    var o = importOpts(t), seps = o.separators || [];
    return {
      separator: seps.length ? seps[0] : ',',
      quote: o.quote === undefined || o.quote === null ? '"' : o.quote,
      lineEnding: 'keep', quotePolicy: 'needed',
      header: o.headerRows === 1,
    };
  }

  // Avisos abans de desar. o (opcional) = opcions de sortida: amb o.explicit (Desa com…, o un format ja
  // adoptat) no s'avisa de diversos separadors ni de separadors consecutius (el format l'ha triat l'usuari).
  // commentCollision: sense delimitador de sortida, alguna cel·la de la primera columna comença pel prefix
  // de comentari (editada o que anava entre cometes a l'original: totes dues es llegirien com a comentari).
  function saveWarnings(t, o) {
    var io = importOpts(t), w = [];
    var explicit = !!(o && o.explicit);
    if (!explicit && (io.separators || []).length > 1) w.push('multiSeparator');
    if (!explicit && io.mergeConsecutive) w.push('mergedSeparators');
    var pre = io.commentPrefix, q = o && o.quote !== undefined ? o.quote : io.quote;
    if (pre && !q && t.colCount > 0) {
      for (var r = 0; r < t.rowCount; r++) {
        if (t.getCell(r, 0).indexOf(pre) === 0) { w.push('commentCollision'); break; }
      }
    }
    return w;
  }

  // Número per a la política de cometes «només text»: enters, decimals (punt o coma), signe i exponent.
  var NUMERIC = /^[+-]?(\d+([.,]\d*)?|[.,]\d+)([eE][+-]?\d+)?$/;

  // o = {separator, quote, lineEnding, quotePolicy: 'needed'|'all'|'text', header, explicit?}
  // stats (opcional) s'omple mentre s'escriu: unquotable / firstUnquotable (sense delimitador, cel·les amb el
  // separador o un salt de línia, que trencarien l'estructura; r = -1 és la capçalera).
  // Fidelitat (R3): amb el mateix separador i delimitador que l'original, les cel·les no editades s'escriuen
  // tal qual (amb cometes si en tenien). Si el format canvia (separador o delimitador; amb o.explicit, també
  // si l'original no en tenia), una cel·la no editada només rep cometes si el valor ho necessita.
  function serializer(t, o, stats) {
    var meta = t.meta, q = o.quote ? o.quote.charAt(0) : '', sep = o.separator;
    var orig = importOpts(t), origSeps = orig.separators || [];
    var origQ = orig.quote === undefined || orig.quote === null ? '"' : (orig.quote ? orig.quote.charAt(0) : '');
    // Sense separadors d'origen cada fila és una sola cel·la i mai s'escriu cap separador:
    // les cel·les no editades es mantenen tal qual (fidelitat byte a byte).
    var sepChanged = o.explicit ? origSeps.indexOf(sep) < 0 : origSeps.length > 0 && origSeps.indexOf(sep) < 0;
    var fmtChanged = sepChanged || q !== origQ;
    var all = o.quotePolicy === 'all', textOnly = o.quotePolicy === 'text';
    var explicit = o.lineEnding && o.lineEnding !== 'keep' ? ENDINGS[o.lineEnding] : null;
    var qq = q + q, pre = orig.commentPrefix || null;
    // Sense delimitador, el separador d'una cel·la trenca l'estructura si se'n fa servir algun: amb un format
    // triat o si l'original en tenia (també a les files d'un sol camp, que en reobrir es partirien).
    var sepMatters = !!o.explicit || origSeps.length > 0;
    var st = stats || {};
    st.unquotable = 0; st.firstUnquotable = null;

    function quoteIt(s) { return q + (s.indexOf(q) >= 0 ? s.split(q).join(qq) : s) + q; }
    function needsQuote(s) {
      return s.indexOf(sep) >= 0 || s.indexOf(q) >= 0 || s.indexOf('\n') >= 0 || s.indexOf('\r') >= 0;
    }
    function bare(s, r, c, w) {
      if ((sepMatters && s.indexOf(sep) >= 0) || s.indexOf('\n') >= 0 || s.indexOf('\r') >= 0) {
        if (!st.unquotable) st.firstUnquotable = { r: r, c: c };
        st.unquotable++;
      }
      return s;
    }
    function isText(s) { return s !== '' && !NUMERIC.test(s); }
    function cell(r, c, w) {
      var s = t.getCell(r, c);
      if (!q) return bare(s, r, c, w);
      if (all) return quoteIt(s);
      var lead = c === 0 && pre && s.indexOf(pre) === 0;
      if (textOnly) return isText(s) || needsQuote(s) || lead ? quoteIt(s) : s;
      if (t.isEdited(r, c)) return needsQuote(s) || lead ? quoteIt(s) : s;
      if (t.isQuoted(r, c)) return quoteIt(s);
      if (fmtChanged && needsQuote(s)) return quoteIt(s);
      return s;
    }
    function headerCell(c, w) {
      var col = t.columns[c], s = col.name === null ? '' : col.name;
      if (!q) return bare(s, -1, c, w);
      if (all || col.nameQuoted || (col.nameEdited && needsQuote(s))) return quoteIt(s);
      if (textOnly && (isText(s) || needsQuote(s))) return quoteIt(s);
      if (fmtChanged && needsQuote(s)) return quoteIt(s);
      return s;
    }
    // Amb un final de línia triat, també el preàmbul i els comentaris el fan servir (cap fitxer barrejat).
    function lines(raw) { return explicit === null || !raw ? raw : raw.replace(/\r\n|\r|\n/g, explicit); }
    function rowEnd(r, last) {
      if (explicit !== null) return last && !meta.trailingNewline ? '' : explicit;
      if (t.rowEnding) return CODE_ENDING[t.rowEnding[r]];
      return last && !meta.trailingNewline ? '' : (ENDINGS[meta.lineEnding] || '\n');
    }

    return function* () {
      var buf = '', rc = t.rowCount, cc = t.colCount, comments = meta.comments || [], ci = 0, r, c;
      var hasHeader = meta.header !== null && o.header;
      var hdrLast = false;
      // La capçalera és l'última unitat només si no hi ha files ni comentaris posteriors.
      if (hasHeader) {
        hdrLast = rc === 0;
        for (var k = 0; k < comments.length; k++) if (!comments[k].beforeHeader) hdrLast = false;
      }
      buf += lines(meta.preamble || '');
      // Comentaris abans de la capçalera.
      while (ci < comments.length && comments[ci].beforeHeader) { buf += lines(comments[ci].raw); ci++; }
      if (hasHeader) {
        var hw = t.headerWidth, parts = new Array(hw);
        for (c = 0; c < hw; c++) parts[c] = headerCell(c, hw);
        var he = explicit !== null ? (hdrLast && !meta.trailingNewline ? '' : explicit) : meta.headerLineEnding;
        buf += parts.join(sep) + he;
      } else {
        // Sense capçalera escrita: si el fitxer en tenia, els comentaris d'abans continuen al seu lloc.
      }
      for (r = 0; r < rc; r++) {
        while (ci < comments.length && comments[ci].index <= r) { buf += lines(comments[ci].raw); ci++; }
        var w = t.rowWidth[r];
        for (c = cc - 1; c >= w; c--) if (t.columns[c].idx[r] !== 0) break;
        if (c + 1 > w) w = c + 1;
        var fields = new Array(w);
        for (c = 0; c < w; c++) fields[c] = cell(r, c, w);
        buf += fields.join(sep) + rowEnd(r, r === rc - 1 && ci >= comments.length);
        if (buf.length >= CHUNK) { yield buf; buf = ''; }
      }
      while (ci < comments.length) { buf += lines(comments[ci].raw); ci++; }
      if (buf.length) yield buf;
    };
  }

  function serialize(t, o, stats) { return serializer(t, o, stats)(); }

  // Codifica troç a troç (els troços acaben en límit de fila, sense partir parells suplents).
  // -> {bytes, unrepresentable (caràcters), stats (vegeu serializer)}
  function saveBytes(t, o, encoding, withBom) {
    var outs = [], total = 0, unrep = 0, first = true, stats = {}, g = serialize(t, o, stats), n = g.next(), e;
    while (!n.done) {
      e = GCSV.encode(n.value, encoding, first && !!withBom);
      first = false; outs.push(e.bytes); total += e.bytes.length; unrep += e.unrepresentable;
      n = g.next();
    }
    if (first) { var z = GCSV.encode('', encoding, !!withBom); z.stats = stats; return z; }
    var bytes = new Uint8Array(total), off = 0;
    for (var i = 0; i < outs.length; i++) { bytes.set(outs[i], off); off += outs[i].length; }
    return { bytes: bytes, unrepresentable: unrep, stats: stats };
  }

  // Cel·les (i noms de columna, r = -1) que la codificació no pot representar: només es crida quan
  // saveBytes n'ha trobat (unrepresentable > 0). -> {cells, first: {r, c} | null}
  function unrepresentableCells(t, o, encoding) {
    var n = 0, first = null, r, c;
    function hit(s, rr, cc) { if (s && GCSV.unencodable(s, encoding)) { if (!n) first = { r: rr, c: cc }; n++; } }
    if (t.meta.header !== null && o.header) for (c = 0; c < t.headerWidth; c++) hit(t.columns[c].name, -1, c);
    for (r = 0; r < t.rowCount; r++) for (c = 0; c < t.colCount; c++) hit(t.getCell(r, c), r, c);
    return { cells: n, first: first };
  }

  GCSV.defaultOutputOptions = defaultOutputOptions;
  GCSV.saveWarnings = saveWarnings;
  GCSV.serialize = serialize;
  GCSV.saveBytes = saveBytes;
  GCSV.unrepresentableCells = unrepresentableCells;
  GCSV.isNumericValue = function (s) { return NUMERIC.test(s); };
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
