var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Icones pròpies de l'app (dibuixades a mà per a guaitaCSVedit; cap joc d'icones de tercers).
  // Totes en una graella de 16×16, traç de 1,5 px amb currentColor: segueixen el color del text i,
  // per tant, el tema. Es marquen aria-hidden i focusable=false: el text del botó és l'etiqueta.
  //
  //   GCSV.ICONS[id]        cos SVG (camins) de cada icona
  //   GCSV.iconSVG(id, size = 16) -> string   SVG complet, o '' si l'id no existeix

  // Espai de noms SVG (identificador, no és cap recurs extern); partit perquè el fitxer final no contingui cap URL.
  var NS = 'http:' + '//www.w3.org/2000/svg';

  var ICONS = {
    // Fitxer: full amb el cantó doblegat
    file: '<path d="M4 1.75h5l3.25 3.25v9.25H4z"/><path d="M9 1.75V5h3.25"/>',
    // Edita: llapis en diagonal
    edit: '<path d="M10.5 2.5l3 3-7.75 7.75H2.75v-3z"/><path d="M9 4l3 3"/>',
    // Files: tres barres horitzontals dins un marc
    rows: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M2 6.25h12M2 9.75h12"/>',
    // Columnes: marc amb dues divisions verticals
    columns: '<rect x="2" y="2.5" width="12" height="11" rx="1.5"/><path d="M6 2.5v11M10 2.5v11"/>',
    // Dades: embut de filtre / ordenació
    data: '<path d="M2.5 3h11l-4.25 5v4.5l-2.5 1.25V8z"/>',
    // Neteja: escombra
    clean: '<path d="M11.5 1.75L8 7.5"/><path d="M5.75 7.25l4.5 2.5-1.5 4.5H2.5z"/><path d="M5 11.25l-.75 3"/>',
    // Cerca: lupa
    search: '<circle cx="7" cy="7" r="4.25"/><path d="M10.25 10.25l3.5 3.5"/>',
    // Visualització: ull
    view: '<path d="M1.5 8s2.5-4.5 6.5-4.5S14.5 8 14.5 8s-2.5 4.5-6.5 4.5S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.75"/>',
    // Ajuda: cercle amb interrogant
    help: '<circle cx="8" cy="8" r="6.25"/><path d="M6.25 6.25a1.75 1.75 0 1 1 2.5 1.6c-.5.25-.75.6-.75 1.15v.5"/><path d="M8 11.5v.25"/>',
    // Codificació: «Aa» amb una fletxa de canvi
    encoding: '<path d="M1.75 12.5L4.5 3.5l2.75 9M2.75 9.5h3.5"/><path d="M9.5 6.5h4.75l-1.75-1.75M14.25 10.5H9.5l1.75 1.75"/>',
    // Separador: dues cel·les i un punt i coma al mig
    separator: '<rect x="1.75" y="4" width="4" height="8" rx="1"/><rect x="10.25" y="4" width="4" height="8" rx="1"/><path d="M8 6.25v.25M8 9.25l-.5 2"/>',
    // Fitxer recent (pantalla de benvinguda): full amb una graella
    recent: '<path d="M4 1.75h5l3.25 3.25v9.25H4z"/><path d="M9 1.75V5h3.25M6 8h4.5M6 10.75h4.5M8.25 8v5"/>',
  };

  function iconSVG(id, size) {
    var body = ICONS[id];
    if (!body) return '';
    var s = size || 16;
    return '<svg xmlns="' + NS + '" width="' + s + '" height="' + s + '" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
      'stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + body + '</svg>';
  }

  GCSV.ICONS = ICONS;
  GCSV.iconSVG = iconSVG;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
