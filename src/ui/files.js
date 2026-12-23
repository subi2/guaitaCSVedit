var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Fitxers: triar, escriure, descarregar i fitxers recents.
  //
  //   GCSV.pickFile(win) -> Promise<{file, handle|null} | null>
  //     showOpenFilePicker si hi és (Chromium); si no, un <input type=file> ocult. null = cancel·lat.
  //   GCSV.writeToHandle(handle, bytes: ArrayBuffer) -> Promise   (createWritable; abort si falla)
  //   GCSV.downloadBytes(win, bytes, name)   descàrrega amb un enllaç blob: (es revoca després)
  //   GCSV.RecentFiles(storage, max = 10)
  //     storage = {get() -> Promise<entries>, set(entries) -> Promise}
  //     list() / add({name, handle}) / remove(entry); entrades {id, name, date (ms), handle} (remove per id),
  //     la més nova primer, sense duplicats (isSameEntry o, si no n'hi ha, el nom). Mai el contingut.
  //     Si l'emmagatzematge falla, list() dona [] i add/remove no llancen.
  //   GCSV.idbRecentStorage(indexedDB) -> storage   (base 'gcsv', magatzem 'recent', clau 'list')

  var ACCEPT = '.csv,.tsv,.tab,.txt,text/csv,text/tab-separated-values,text/plain';
  var PICKER_TYPES = [{
    description: 'CSV / TSV',
    accept: { 'text/csv': ['.csv'], 'text/tab-separated-values': ['.tsv', '.tab'], 'text/plain': ['.txt'] },
  }];

  function pickFile(win) {
    if (typeof win.showOpenFilePicker === 'function') {
      return win.showOpenFilePicker({ types: PICKER_TYPES, multiple: false }).then(function (hs) {
        var h = hs && hs[0];
        if (!h) return null;
        return h.getFile().then(function (f) { return { file: f, handle: h }; });
      }, function (e) {
        if (e && e.name === 'AbortError') return null;
        throw e;
      });
    }
    return new Promise(function (resolve) {
      var doc = win.document;
      var input = doc.createElement('input');
      input.type = 'file';
      input.accept = ACCEPT;
      input.hidden = true;
      var settled = false;
      function done(v) {
        if (settled) return;
        settled = true;
        if (input.parentNode) input.parentNode.removeChild(input);
        resolve(v);
      }
      input.addEventListener('change', function () {
        var f = input.files && input.files[0];
        done(f ? { file: f, handle: null } : null);
      });
      input.addEventListener('cancel', function () { done(null); });
      doc.body.appendChild(input);
      input.click();
    });
  }

  function writeToHandle(handle, bytes) {
    return handle.createWritable().then(function (w) {
      return Promise.resolve(w.write(bytes)).then(function () { return w.close(); }, function (e) {
        var ab = w.abort ? Promise.resolve(w.abort()).catch(function () {}) : Promise.resolve();
        return ab.then(function () { throw e; });
      });
    });
  }

  function downloadBytes(win, bytes, name) {
    var doc = win.document;
    var url = win.URL.createObjectURL(new win.Blob([bytes], { type: 'application/octet-stream' }));
    var a = doc.createElement('a');
    a.href = url;
    a.download = name;
    a.hidden = true;
    doc.body.appendChild(a);
    try { a.click(); } finally {
      a.parentNode.removeChild(a);
      win.setTimeout(function () { win.URL.revokeObjectURL(url); }, 100);
    }
  }

  function RecentFiles(storage, max) {
    this.storage = storage;
    this.max = max || 10;
  }
  RecentFiles.prototype.list = function () {
    return Promise.resolve().then(this.storage.get.bind(this.storage)).then(function (l) { return Array.isArray(l) ? l : []; }, function () { return []; });
  };
  function same(a, b) {
    if (a.handle && b.handle && typeof a.handle.isSameEntry === 'function') {
      return Promise.resolve(a.handle.isSameEntry(b.handle)).catch(function () { return false; });
    }
    return Promise.resolve(a.name === b.name);
  }
  RecentFiles.prototype._save = function (list) {
    var st = this.storage;
    return Promise.resolve().then(function () { return st.set(list); }).then(function () { return list; }, function () { return list; });
  };
  RecentFiles.prototype.add = function (entry) {
    var self = this, e = { id: Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10), name: entry.name, date: Date.now(), handle: entry.handle };
    return this.list().then(function (list) {
      return Promise.all(list.map(function (x) { return same(e, x); })).then(function (eq) {
        var rest = list.filter(function (x, i) { return !eq[i]; });
        return self._save([e].concat(rest).slice(0, self.max));
      });
    });
  };
  RecentFiles.prototype.remove = function (entry) {
    var self = this;
    return this.list().then(function (list) {
      // IndexedDB retorna còpies noves: es compara per una clau estable (id; les entrades antigues
      // sense id, per nom + data), mai per identitat.
      return self._save(list.filter(function (x) {
        if (x === entry) return false;
        if (x.id !== undefined || entry.id !== undefined) return x.id !== entry.id;
        return !(x.name === entry.name && x.date === entry.date);
      }));
    });
  };

  function idbRecentStorage(idb) {
    if (!idb) return null;
    var dbp = null;
    function db() {
      if (!dbp) dbp = new Promise(function (resolve, reject) {
        var req = idb.open('gcsv', 1);
        req.onupgradeneeded = function () { req.result.createObjectStore('recent'); };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { reject(req.error); };
      });
      return dbp;
    }
    function tx(mode, fn) {
      return db().then(function (d) {
        return new Promise(function (resolve, reject) {
          var t = d.transaction('recent', mode), st = t.objectStore('recent'), r = fn(st);
          t.oncomplete = function () { resolve(r && r.result); };
          t.onerror = t.onabort = function () { reject(t.error); };
        });
      });
    }
    return {
      get: function () { return tx('readonly', function (st) { return st.get('list'); }).then(function (v) { return v || []; }); },
      set: function (list) { return tx('readwrite', function (st) { st.put(list, 'list'); }); },
    };
  }

  GCSV.pickFile = pickFile;
  GCSV.writeToHandle = writeToHandle;
  GCSV.downloadBytes = downloadBytes;
  GCSV.RecentFiles = RecentFiles;
  GCSV.idbRecentStorage = idbRecentStorage;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
