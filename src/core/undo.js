var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Pila de desfer amb pressupost de memòria. Cada registre és {undo(t), redo(t), bytes}.
  // En superar el pressupost es descarten els passos més antics (sempre es conserva l'últim).
  // onDrop(n, registres) avisa dels descartats.
  function UndoStack(budgetBytes) {
    this.budget = budgetBytes === undefined ? 512 * 1048576 : budgetBytes;
    this.recs = [];
    this.head = 0;      // primer registre viu
    this.pos = 0;       // recs[head..pos) es poden desfer; recs[pos..] es poden refer
    this.total = 0;     // bytes dels registres vius
    this.onDrop = null;
    this.onRemove = null;   // cada registre que surt de la pila (refer descartat, descartat o eliminat)
    this.preferDrop = null; // predicat: en passar del pressupost, aquests registres surten abans (els més antics)
  }
  Object.defineProperty(UndoStack.prototype, 'canUndo', { get: function () { return this.pos > this.head; } });
  Object.defineProperty(UndoStack.prototype, 'canRedo', { get: function () { return this.pos < this.recs.length; } });

  UndoStack.prototype.push = function (rec) {
    for (var i = this.pos; i < this.recs.length; i++) { this.total -= this.recs[i].bytes; if (this.onRemove) this.onRemove(this.recs[i]); }
    this.recs.length = this.pos;
    this.recs.push(rec);
    this.pos++;
    this.total += rec.bytes;
    var self = this;
    if (this.total > this.budget && this.preferDrop) this.removeOldest(this.preferDrop, function () { return self.total <= self.budget; });
    var dropped = [];
    // un registre «preferit» (p. ex. de mides) mai fa sortir els altres: només els seus semblants
    var mayDrop = !(this.preferDrop && this.preferDrop(rec));
    while (mayDrop && this.total > this.budget && this.pos - this.head > 1) {
      this.total -= this.recs[this.head].bytes;
      dropped.push(this.recs[this.head]);
      if (this.onRemove) this.onRemove(this.recs[this.head]);
      this.recs[this.head++] = null;
    }
    if (this.head > 4096 && this.head * 2 > this.recs.length) {
      this.recs = this.recs.slice(this.head);
      this.pos -= this.head; this.head = 0;
    }
    if (dropped.length && this.onDrop) this.onDrop(dropped.length, dropped);
  };

  // Treu els registres més antics que compleixen pred (mai l'últim desfet possible) fins que enough()
  // és cert. No avisa onDrop: qui fa servir preferDrop decideix què vol dir treure'ls.
  UndoStack.prototype.removeOldest = function (pred, enough) {
    var keep = [], removed = 0, last = this.pos - 1;
    for (var i = this.head; i < this.recs.length; i++) {
      var r = this.recs[i];
      if (i < last && pred(r) && !enough()) {
        this.total -= r.bytes; removed++;
        if (this.onRemove) this.onRemove(r);
      } else keep.push(r);
    }
    if (!removed) return 0;
    this.pos = this.pos - this.head - removed;
    this.recs = keep; this.head = 0;
    return removed;
  };

  UndoStack.prototype.undo = function (t) {
    if (!this.canUndo) return null;
    return this.recs[--this.pos].undo(t);
  };
  UndoStack.prototype.redo = function (t) {
    if (!this.canRedo) return null;
    return this.recs[this.pos++].redo(t);
  };
  UndoStack.prototype.clear = function () {
    this.recs = []; this.head = 0; this.pos = 0; this.total = 0;
  };

  GCSV.UndoStack = UndoStack;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
