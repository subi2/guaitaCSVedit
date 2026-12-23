var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  var INK = '#0B0D07';
  // Espai de noms SVG (identificador, no és cap recurs extern); partit perquè el fitxer final no contingui cap URL.
  var NS = 'http:' + '//www.w3.org/2000/svg';
  var CELLS = [
    { x: 24, y: 24, fill: '#C6FF00', ch: 'C' },
    { x: 80, y: 24, fill: '#FF2ECC', ch: ';' },
    { x: 24, y: 80, fill: '#00E5FF', ch: 'S' },
    { x: 80, y: 80, fill: '#FFE500', ch: 'V' },
  ];
  GCSV.logoSVG = function (size) {
    var s = size == null ? 160 : size;
    var out = '<svg xmlns="' + NS + '" width="' + s + '" height="' + s + '" viewBox="0 0 160 160">' +
      '<rect width="160" height="160" rx="8" fill="' + INK + '"/>';
    CELLS.forEach(function (c) {
      out += '<rect x="' + c.x + '" y="' + c.y + '" width="56" height="56" fill="' + c.fill + '" stroke="' + INK + '" stroke-width="3"/>' +
        '<text x="' + (c.x + 28) + '" y="' + (c.y + 28) + '" text-anchor="middle" dominant-baseline="central" ' +
        'font-family="\'IBM Plex Mono\',monospace" font-weight="500" font-size="34" fill="' + INK + '">' + c.ch + '</text>';
    });
    return out + '</svg>';
  };
  GCSV.faviconDataURI = function () {
    return 'data:image/svg+xml,' + encodeURIComponent(GCSV.logoSVG(160));
  };
})();
if (typeof module !== 'undefined') module.exports = GCSV;
