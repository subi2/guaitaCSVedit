var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // 0x80-0xFF de CP437 i CP850 (TextDecoder no les suporta).
  var CP437_HIGH =
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐' +
    '└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0';
  var CP850_HIGH =
    'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐' +
    '└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0';

  var ENCODINGS = ['utf-8', 'utf-16le', 'utf-16be', 'windows-1252', 'iso-8859-1', 'iso-8859-15', 'macintosh', 'cp850', 'cp437'];
  var OTHER_LABELS = [
    'iso-8859-2', 'iso-8859-3', 'iso-8859-4', 'iso-8859-5', 'iso-8859-6', 'iso-8859-7', 'iso-8859-8',
    'iso-8859-10', 'iso-8859-13', 'iso-8859-14', 'iso-8859-16',
    'windows-1250', 'windows-1251', 'windows-1253', 'windows-1254', 'windows-1255', 'windows-1256',
    'windows-1257', 'windows-1258', 'windows-874', 'ibm866', 'koi8-r', 'koi8-u', 'x-mac-cyrillic',
    'gbk', 'gb18030', 'big5', 'euc-jp', 'iso-2022-jp', 'shift_jis', 'euc-kr',
  ];

  var TABLES = { cp850: CP850_HIGH, cp437: CP437_HIGH };
  var reverseCache = {};

  function otherEncodings() {
    return OTHER_LABELS.filter(function (l) {
      try { new TextDecoder(l); return true; } catch (e) { return false; }
    });
  }

  // Descodifica un byte sol (monobyte) a una cadena d'un caràcter.
  function singleByteString(enc) {
    if (TABLES[enc] || enc === 'iso-8859-1') {
      var all = new Uint8Array(256), j;
      for (j = 0; j < 256; j++) all[j] = j;
      return decode(all, enc);
    }
    // Byte a byte: en multibyte un byte sol no forma caràcter (dona U+FFFD).
    var td = new TextDecoder(enc), out = '', i;
    for (i = 0; i < 256; i++) out += td.decode(Uint8Array.of(i));
    return out;
  }

  function decode(bytes, encoding) {
    var i, t, s;
    if (TABLES[encoding]) {
      t = TABLES[encoding];
      // Troços per no passar-se d'arguments a fromCharCode ni crear milions de cadenes petites.
      var CH = 32768, parts = [];
      for (var o = 0; o < bytes.length; o += CH) {
        var n = Math.min(CH, bytes.length - o), codes = new Array(n);
        for (i = 0; i < n; i++) {
          var b = bytes[o + i];
          codes[i] = b < 128 ? b : t.charCodeAt(b - 128);
        }
        parts.push(String.fromCharCode.apply(null, codes));
      }
      return parts.join('');
    }
    if (encoding === 'iso-8859-1') {
      // WHATWG mapeja iso-8859-1 a windows-1252; aquí és llatí-1 pur.
      var CH2 = 32768, ps = [];
      for (var p = 0; p < bytes.length; p += CH2) ps.push(String.fromCharCode.apply(null, bytes.subarray(p, p + CH2)));
      return ps.join('');
    }
    // TextDecoder treu el BOM d'UTF-8 i UTF-16 per defecte (ignoreBOM:false).
    return new TextDecoder(encoding).decode(bytes);
  }

  function reverseMap(enc) {
    if (reverseCache[enc]) return reverseCache[enc];
    var s = singleByteString(enc), m = new Map();
    var bad = 0, i;
    for (i = 128; i < 256; i++) if (s.charCodeAt(i) === 0xfffd) bad++;
    if (bad >= 64) throw new Error('encode: codificació multibyte no suportada: ' + enc);
    for (i = 255; i >= 0; i--) if (s.charCodeAt(i) !== 0xfffd) m.set(s.charCodeAt(i), i); // el byte més baix guanya si hi ha duplicats
    reverseCache[enc] = m;
    return m;
  }

  function encode(text, encoding, withBom) {
    var i, c, out, k, unrep = 0;
    if (encoding === 'utf-8') {
      var body = new TextEncoder().encode(text);
      if (!withBom) return { bytes: body, unrepresentable: 0 };
      out = new Uint8Array(body.length + 3);
      out[0] = 0xef; out[1] = 0xbb; out[2] = 0xbf; out.set(body, 3);
      return { bytes: out, unrepresentable: 0 };
    }
    if (encoding === 'utf-16le' || encoding === 'utf-16be') {
      var le = encoding === 'utf-16le', off = withBom ? 2 : 0;
      out = new Uint8Array(off + text.length * 2);
      if (withBom) { out[0] = le ? 0xff : 0xfe; out[1] = le ? 0xfe : 0xff; }
      for (i = 0, k = off; i < text.length; i++, k += 2) {
        c = text.charCodeAt(i);
        var c2 = -1;
        if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
          c2 = text.charCodeAt(++i); // parell suplent vàlid: s'escriuen les dues unitats
        } else if (c >= 0xd800 && c <= 0xdfff) { c = 0x3f; unrep++; } // suplent solt
        if (le) { out[k] = c & 255; out[k + 1] = c >> 8; } else { out[k] = c >> 8; out[k + 1] = c & 255; }
        if (c2 >= 0) {
          k += 2;
          if (le) { out[k] = c2 & 255; out[k + 1] = c2 >> 8; } else { out[k] = c2 >> 8; out[k + 1] = c2 & 255; }
        }
      }
      return { bytes: out, unrepresentable: unrep };
    }
    // Monobyte: BOM sense sentit.
    var map = reverseMap(encoding);
    out = new Uint8Array(text.length); // un byte per unitat UTF-16 com a màxim
    k = 0;
    for (i = 0; i < text.length; i++) {
      c = text.charCodeAt(i);
      if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
        i++; out[k++] = 0x3f; unrep++; continue;
      }
      var b = map.get(c);
      if (b === undefined) { b = 0x3f; unrep++; }
      out[k++] = b;
    }
    return { bytes: out.slice(0, k), unrepresentable: unrep };
  }

  // Codificacions en què es pot escriure: UTF-8, UTF-16 i les monobyte (les multibyte només es llegeixen).
  function canEncode(enc) {
    if (enc === 'utf-8' || enc === 'utf-16le' || enc === 'utf-16be') return true;
    try { reverseMap(enc); return true; } catch (e) { return false; }
  }

  // true si algun caràcter de s no es pot escriure en enc (es desaria com a «?»).
  var LONE = /[\ud800-\udbff](?![\udc00-\udfff])|(^|[^\ud800-\udbff])[\udc00-\udfff]/;
  function unencodable(s, enc) {
    if (enc === 'utf-8') return false;
    if (enc === 'utf-16le' || enc === 'utf-16be') return LONE.test(s);
    var map = reverseMap(enc);
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      if (c < 128 && map.get(c) === c) continue;
      if (!map.has(c)) return true;
    }
    return false;
  }

  // Mostra per al quadre de codificació: les mateixes línies (les primeres amb caràcters no ASCII a la
  // codificació actual) descodificades amb cada codificació de la llista.
  //   -> [{encoding, lines: [string], bad: U+FFFD a la mostra}]   (les que no es poden descodificar, fora)
  var SAMPLE_BYTES = 262144, LINE_CHARS = 160;
  function encodingSamples(bytes, current, list, maxLines) {
    maxLines = maxLines || 6;
    var cut = bytes.length > SAMPLE_BYTES, sample = cut ? bytes.subarray(0, SAMPLE_BYTES) : bytes;
    function linesOf(enc) {
      var ls = decode(sample, enc).split(/\r\n|\n|\r/);
      if (cut && ls.length > 1) ls.pop(); // l'última pot estar tallada
      return ls;
    }
    function pick(ls) {
      var out = [];
      for (var i = 0; i < ls.length && out.length < maxLines; i++) if (/[^\x00-\x7f]/.test(ls[i])) out.push(i);
      for (var j = 0; j < ls.length && out.length < maxLines; j++) if (out.indexOf(j) < 0) out.push(j);
      return out.sort(function (a, b) { return a - b; });
    }
    var base = null;
    try { base = linesOf(current); } catch (e) { base = null; }
    var idx = base ? pick(base) : null, res = [];
    list.forEach(function (enc) {
      var ls;
      try { ls = linesOf(enc); } catch (e) { return; }
      var use = idx && base && ls.length === base.length ? idx : pick(ls), bad = 0;
      for (var k = 0; k < ls.length; k++) { var m = ls[k].match(/\ufffd/g); if (m) bad += m.length; }
      res.push({ encoding: enc, bad: bad, lines: use.map(function (i) { var x = ls[i] || ''; return x.length > LINE_CHARS ? x.slice(0, LINE_CHARS) + '…' : x; }) });
    });
    return res;
  }

  function nulPattern(bytes) {
    var n = Math.min(bytes.length, 4096), even = 0, odd = 0, i;
    if (n < 2) return null;
    for (i = 0; i < n; i++) if (bytes[i] === 0) { if (i & 1) odd++; else even++; }
    var slots = n >> 1;
    if (odd >= slots * 0.3 && odd >= even) return 'utf-16le';
    if (even >= slots * 0.3) return 'utf-16be';
    return null;
  }

  function validUtf8(bytes) {
    var SAMPLE = 65536;
    try {
      if (bytes.length <= SAMPLE) {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        return true;
      }
      // stream:true tolera una seqüència multibyte tallada al límit de la mostra.
      new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, SAMPLE), { stream: true });
      new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return true;
    } catch (e) { return false; }
  }

  var LETTER = /\p{L}/u;
  var TYPO_1252 = { 0x80: 1, 0x85: 1, 0x91: 1, 0x92: 1, 0x93: 1, 0x94: 1, 0x95: 1, 0x96: 1, 0x97: 1, 0x99: 1 };

  // CP850 si n'hi ha >= 3 de sospitosos (lletra accentuada en CP850, no lletra en 1252)
  // i en CP850 hi ha una proporció de lletres més alta que en 1252.
  function looksCp850(bytes) {
    var t1252 = new TextDecoder('windows-1252'), n = Math.min(bytes.length, 65536);
    var suspicious = 0, high = 0, letters850 = 0, letters1252 = 0, b, c850, c1252;
    for (var i = 0; i < n; i++) {
      b = bytes[i];
      if (b < 0x80) continue;
      high++;
      c850 = CP850_HIGH.charAt(b - 128);
      c1252 = t1252.decode(bytes.subarray(i, i + 1));
      var l850 = LETTER.test(c850), l1252 = LETTER.test(c1252);
      if (l850) letters850++;
      if (l1252) letters1252++;
      // Puntuació tipogràfica de 1252 (€ … ' ' " " • – —  ™) és habitual: no és prova de CP850.
      if (b <= 0xa5 && l850 && !l1252 && !TYPO_1252[b]) suspicious++;
    }
    return suspicious >= 3 && letters850 / high > letters1252 / high;
  }

  function detectEncoding(bytes) {
    var n = bytes.length;
    if (n >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { encoding: 'utf-8', bom: true, bomLength: 3 };
    if (n >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: 'utf-16le', bom: true, bomLength: 2 };
    if (n >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: 'utf-16be', bom: true, bomLength: 2 };
    var u16 = nulPattern(bytes);
    if (u16) return { encoding: u16, bom: false, bomLength: 0 };
    if (validUtf8(bytes)) return { encoding: 'utf-8', bom: false, bomLength: 0 };
    return { encoding: looksCp850(bytes) ? 'cp850' : 'windows-1252', bom: false, bomLength: 0 };
  }

  GCSV.ENCODINGS = ENCODINGS;
  GCSV.otherEncodings = otherEncodings;
  GCSV.detectEncoding = detectEncoding;
  GCSV.decode = decode;
  GCSV.encode = encode;
  GCSV.canEncode = canEncode;
  GCSV.unencodable = unencodable;
  GCSV.encodingSamples = encodingSamples;
  GCSV.CP437_HIGH = CP437_HIGH;
  GCSV.CP850_HIGH = CP850_HIGH;
})();
if (typeof module !== 'undefined') module.exports = GCSV;
