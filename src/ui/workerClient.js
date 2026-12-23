var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Client del worker amb promeses.
  //   new WorkerClient(factory: () => Worker, opts?: {onRespawn?: () => void})
  //   call(type, payload?, onProgress?, transfer?) -> Promise
  //     El missatge enviat és {...payload, id, type}. La promesa duu l'id a la propietat
  //     `.id` (p. ex. `const p = client.call('import', ...); client.cancel(p.id)`).
  //     onProgress(fracció) rep els {id, progress}. transfer: buffers a transferir.
  //   cancel(id): si l'id és pendent, acaba el worker (un import síncron no es pot interrompre
  //     de cap altra manera), rebutja TOTES les crides pendents amb Error('cancelled'), crea un
  //     worker nou amb la factoria i crida onRespawn (l'app ha de tornar a enviar `load`).
  //     Si l'id ja no és pendent, no fa res i retorna false.
  function WorkerClient(factory, opts) {
    this._factory = factory;
    this._onRespawn = (opts && opts.onRespawn) || null;
    this._pending = new Map();
    this._nextId = 1;
    this._spawn();
  }

  WorkerClient.prototype._spawn = function () {
    var self = this, w = this._factory();
    this._worker = w;
    w.onmessage = function (e) {
      if (self._worker !== w) return; // worker antic
      var m = e.data, p = self._pending.get(m.id);
      if (!p) return;
      if ('ok' in m) {
        self._pending.delete(m.id);
        if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error));
      } else if ('progress' in m && p.onProgress) {
        p.onProgress(m.progress);
      }
    };
    // Error no controlat o resposta no deserialitzable: l'estat del worker és desconegut,
    // així que es rebutgen les crides, es reinicia el worker i s'avisa l'app (onRespawn).
    function broken(msg) {
      return function (e) {
        if (self._worker !== w) return;
        w.terminate();
        self._rejectAll(new Error((e && e.message) || msg));
        self._spawn();
        if (self._onRespawn) self._onRespawn();
      };
    }
    w.onerror = broken('worker error');
    w.onmessageerror = broken('worker message error');
  };

  WorkerClient.prototype._rejectAll = function (err) {
    var all = Array.from(this._pending.values());
    this._pending.clear();
    for (var i = 0; i < all.length; i++) all[i].reject(err);
  };

  WorkerClient.prototype.call = function (type, payload, onProgress, transfer) {
    var id = this._nextId++, self = this;
    var p = new Promise(function (resolve, reject) {
      self._pending.set(id, { resolve: resolve, reject: reject, onProgress: onProgress || null });
    });
    p.id = id;
    try {
      this._worker.postMessage(Object.assign({}, payload, { id: id, type: type }), transfer || []);
    } catch (e) {
      var pend = this._pending.get(id);
      this._pending.delete(id);
      pend.reject(e);
    }
    return p;
  };

  WorkerClient.prototype.cancel = function (id) {
    if (!this._pending.has(id)) return false;
    var old = this._worker;
    old.terminate();
    this._rejectAll(new Error('cancelled'));
    this._spawn();
    if (this._onRespawn) this._onRespawn();
    return true;
  };

  GCSV.WorkerClient = WorkerClient;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
