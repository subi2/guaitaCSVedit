var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';
  // Entrada del worker. Aquest fitxer també es carrega a la pàgina: només instal·la
  // onmessage dins d'un WorkerGlobalScope. El build concatena en ordre alfabètic (entry.js
  // abans de handlers.js), per això el handler es crea de manera mandrosa al primer missatge.
  if (typeof WorkerGlobalScope !== 'undefined' && typeof self !== 'undefined' && self instanceof WorkerGlobalScope) {
    var handle = null;
    self.onmessage = function (e) {
      if (!handle) handle = GCSV.createHandler(function (msg, transfer) { self.postMessage(msg, transfer || []); });
      handle(e.data);
    };
  }
})();
