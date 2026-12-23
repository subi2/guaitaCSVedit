var GCSV = globalThis.GCSV || (globalThis.GCSV = {});
(function () {
  'use strict';

  // Dibuix de la graella al canvas. Pur respecte del ctx: no llegeix el DOM ni l'estat global
  // (tret de GCSV.t per al nom per defecte de les columnes).
  //
  //   GCSV.drawGrid(ctx, state)
  //     state = {
  //       view: {zoom, sx, sy}, sz: zona segura, range: {r0,r1,c0,c1} (extrems inclosos),
  //       rowCount, vw, vh: mida del viewport en píxels CSS, dpr,
  //       cells(r, c) -> string | undefined (undefined = encara no carregada),
  //       density: null | {step, get(r, c) -> 0 | 1 | undefined}  (mode minimapa),
  //       columns: [{name}],
  //       cols: GCSV.Axis d'amplades a zoom 1 (o, per compatibilitat, colX: sumes prefix),
  //       rows: GCSV.Axis d'alçades a zoom 1 (opcional; per defecte rowCount files de ROW_H),
  //       active: {r, c},
  //       selection: GCSV.Selection (parts disjuntes) o un sol rectangle {r0,r1,c0,c1},
  //       theme: {bg, panel, surface, text, muted, line, accent, selLine?, inv?, invAlert?},  (selLine: contorn de la selecció)
  //       invisibles: bool (0.3.0: marques dels caràcters invisibles, GCSV.markInvisibles, només a les cel·les
  //         visibles i en mode text; colors --inv i --inv-alert)
  //       invalid(r, c) -> bool (0.4.0, opcional): cel·la invàlida per al tipus de la columna: fons --invalid
  //         translúcid i text --invalid-text (contrast AA sobre aquest fons als dos temes: 5,9 fosc, 5,0 clar), amb el text original; al minimapa,
  //         l'estat 2 de la densitat es pinta amb --invalid (prioritat: selecció > invàlida > valor > buida)
  //     }
  //   0.4.0: columns[c].type (si ja s'ha inferit) dona l'etiqueta de tipus a la dreta de la capçalera
  //   (GCSV.typeLabelBox, la mateixa geometria que fa servir la graella per al clic) i l'alineació: enter i
  //   decimal a la dreta (les invàlides, a l'esquerra), la resta a l'esquerra; sense tipus encara, com abans
  //   (els valors que semblen números, a la dreta).
  //   Ordre de capes: fons → cel·les (text o densitat) → selecció (farciment accent al 14% de cada
  //   rectangle disjunt, contorn --sel-line de cada part) → capçalera de columnes clavada a sz.top
  //   → números de fila clavats a sz.left → cantonada. Les capçaleres de files/columnes
  //   seleccionades es ressalten: senceres amb accent al 32% i una vora de --sel-line de 2 px;
  //   tocades amb accent al 14%. El text de la capçalera continua amb --text (contrast als dos temes).
  //   Files més altes que ROW_H (0.3.0): tantes línies senceres com hi caben, amb la MATEIXA mida de
  //   lletra, ajustades per paraules (GCSV.wrapText) i amb «…» a l'última si no hi cap tot. Files més
  //   baixes que ROW_H: el text (i el número de fila) es retalla al rectangle de la fila.

  var NUM_RE = /^-?[\d.,\s]+$/;
  var PAD = 6; // farciment horitzontal del text a zoom 1
  var MIN_TEXT_PX = 4; // per sota d'aquesta alçada de fila a la pantalla no es dibuixa text
  var MONO = "'IBM Plex Mono', ui-monospace, monospace";
  var SANS = "'IBM Plex Sans', system-ui, sans-serif";

  function ellipsize(s, maxChars) {
    if (s.length <= maxChars) return s;
    if (maxChars <= 0) return '';
    return s.slice(0, maxChars - 1) + '…';
  }

  // Text amb marques de caràcters invisibles (punts d'ús privat de GCSV.markInvisibles): el text normal amb
  // th.text i les marques amb th.inv / th.invAlert. right: x és la vora dreta.
  function fillMarked(ctx, m, x, y, right, th) {
    var runs = GCSV.markRuns(m), i, w = [], total = 0;
    for (i = 0; i < runs.length; i++) { w[i] = ctx.measureText(runs[i][0]).width; total += w[i]; }
    var align = ctx.textAlign, x0 = right ? x - total : x;
    ctx.textAlign = 'left';
    for (i = 0; i < runs.length; i++) {
      var k = runs[i][1];
      ctx.fillStyle = k === 2 ? th.invAlert || th.accent : k === 1 ? th.inv || th.muted : th.text;
      ctx.fillText(runs[i][0], x0, y);
      x0 += w[i];
    }
    ctx.fillStyle = th.text;
    ctx.textAlign = align;
  }

  // 0.4.0: etiqueta de tipus de la capçalera, a la dreta de la columna (coordenades de pantalla). null si la
  // columna és massa estreta per a l'etiqueta i una mica de nom. La graella fa servir la mateixa caixa per al clic.
  var TL_PX = 10, TL_PAD = 4;
  function typeLabelBox(x, w, z, label) {
    var lw = (label.length * TL_PX * 0.62 + 2 * TL_PAD) * z;
    if (w < lw + 30 * z) return null;
    var x1 = x + w - 4 * z;
    return { x0: x1 - lw, x1: x1, w: lw };
  }

  function oneLine(s) { return s.indexOf('\n') < 0 && s.indexOf('\r') < 0 ? s : s.replace(/\r\n|\r|\n/g, ' '); }

  // Adaptador d'un sol rectangle (API anterior) a la interfície de GCSV.Selection que fa servir el dibuix.
  function rectSelection(q, rowCount, colCount) {
    var ok = q && q.r1 >= q.r0 && q.c1 >= q.c0, list = ok ? [q] : [];
    return {
      get: function () { return { rects: list, ranges: list, single: ok && q.r0 === q.r1 && q.c0 === q.c1, all: ok && q.r0 === 0 && q.c0 === 0 && q.r1 === rowCount - 1 && q.c1 === colCount - 1 }; },
      intersects: function (r0, r1, c0, c1) { return ok && !(r1 < q.r0 || q.r1 < r0 || c1 < q.c0 || q.c1 < c0); },
      rowState: function (r) { return ok && r >= q.r0 && r <= q.r1 ? (q.c0 === 0 && q.c1 === colCount - 1 ? 2 : 1) : 0; },
      colState: function (c) { return ok && c >= q.c0 && c <= q.c1 ? (q.r0 === 0 && q.r1 === rowCount - 1 ? 2 : 1) : 0; },
    };
  }

  function drawGrid(ctx, st) {
    var v = st.view, z = v.zoom, sz = st.sz, th = st.theme, dpr = st.dpr || 1;
    var cols = st.cols || GCSV.axisFromPrefix(st.colX);
    var rows = st.rows || new GCSV.Axis(st.rowCount, GCSV.ROW_H);
    var rowCount = rows.n, colCount = cols.n;
    var rg = st.range, vw = st.vw, vh = st.vh;
    var ROW_H = GCSV.ROW_H, HEADER_H = GCSV.HEADER_H;
    var mode = GCSV.lod(Math.round(z * 1e4) / 1e4);
    var rhw = GCSV.rowHeaderWidth(rowCount, z);
    var ox = sz.left + rhw, oy = sz.top + HEADER_H * z;
    var lineH = ROW_H * z, hdrH = HEADER_H * z;
    function X(c) { return ox + (cols.offset(c) - v.sx) * z; }   // vora esquerra de la columna c
    function Y(r) { return oy + (rows.offset(r) - v.sy) * z; }   // vora superior de la fila r
    // Text retallat al rectangle (files més baixes que ROW_H).
    function clipped(y, x, w, h, s, tx, ty, marked, right) {
      ctx.save(); ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
      if (marked) fillMarked(ctx, s, tx, ty, right, th); else ctx.fillText(s, tx, ty);
      ctx.restore();
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = th.bg;
    ctx.fillRect(0, 0, vw, vh);

    var hasRows = rg.r1 >= rg.r0 && rowCount > 0, hasCols = rg.c1 >= rg.c0 && colCount > 0;
    var sel = st.selection && typeof st.selection.get === 'function' ? st.selection
      : rectSelection(st.selection, rowCount, colCount);

    // --- cel·les ---
    if (hasRows && hasCols) {
      if (mode === 'text') {
        var fontPx = 13 * z;
        ctx.font = fontPx + 'px ' + MONO;
        ctx.textBaseline = 'middle';
        var chW = ctx.measureText('0').width || fontPx * 0.6;
        ctx.fillStyle = th.text;
        var inv = !!st.invisibles, badAt = st.invalid || null;
        for (var c = rg.c0; c <= rg.c1; c++) {
          var x0 = X(c), w = cols.size(c) * z;
          if (!w) continue; // columna oculta
          var maxChars = Math.floor((w - 2 * PAD * z) / chW);
          var ctype = (st.columns[c] || {}).type, numCol = ctype === 'integer' || ctype === 'decimal';
          for (var r = rows.next(rg.r0); r <= rg.r1; r = rows.next(r + 1)) {
            var s = st.cells(r, c), mk = st.mark ? st.mark(r, c) : 0;
            if (mk) { // 0.6.0: coincidència de cerca (blau) o duplicada (ambre)
              ctx.globalAlpha = mk === 3 ? 0.32 : 0.24; ctx.fillStyle = mk === 3 ? th.search || '#3E63DD' : th.dup || '#F5A524';
              ctx.fillRect(x0, Y(r), w, rows.size(r) * z);
              ctx.globalAlpha = 1; ctx.fillStyle = th.text;
            }
            if (s === undefined || s === '') continue;
            var rh = rows.size(r), rpx = rh * z;
            if (rpx < MIN_TEXT_PX) continue; // massa baixa per llegir-hi res
            var bad = !!(badAt && ctype && ctype !== 'text' && badAt(r, c));
            // alineació: pel tipus de la columna (0.4.0); sense tipus encara, pel valor original
            var isNum = ctype ? numCol && !bad : NUM_RE.test(s);
            if (bad) {
              ctx.globalAlpha = 0.16; ctx.fillStyle = th.invalid || '#E5484D';
              ctx.fillRect(x0, Y(r), w, rpx);
              ctx.globalAlpha = 1; ctx.fillStyle = th.invalidText || th.text;
            }
            var tx0 = isNum ? x0 + w - PAD * z : x0 + PAD * z;
            ctx.textAlign = isNum ? 'right' : 'left';
            var nLines = Math.floor(rh / ROW_H + 1e-9);
            var marked = inv && GCSV.hasInvisibles(s);
            if (nLines >= 2) {
              // fila alta: més línies de la mateixa lletra, ajustades per paraules, amb «…» al final
              var wl = GCSV.wrapText(marked ? GCSV.markInvisibles(s, true) : s, maxChars, nLines).lines, y0 = Y(r);
              for (var li = 0; li < wl.length; li++) {
                if (!wl[li]) continue;
                if (marked) fillMarked(ctx, wl[li], tx0, y0 + (li + 0.5) * lineH, isNum, th);
                else ctx.fillText(wl[li], tx0, y0 + (li + 0.5) * lineH);
              }
              if (bad) ctx.fillStyle = th.text;
              continue;
            }
            s = ellipsize(marked ? GCSV.markInvisibles(s, false) : oneLine(s), maxChars);
            if (s) {
              var y = Y(r) + Math.min(lineH, rpx) / 2;
              if (rh < ROW_H) clipped(Y(r), x0, w, rpx, s, tx0, y, marked, isNum); // fila baixa: es retalla, no desborda
              else if (marked) fillMarked(ctx, s, tx0, y, isNum, th);
              else ctx.fillText(s, tx0, y);
            }
            if (bad) ctx.fillStyle = th.text;
          }
        }
        // línies de la graella
        ctx.strokeStyle = th.line;
        ctx.lineWidth = 1 / dpr;
        ctx.beginPath();
        var yTop = Y(rg.r0), yBot = Y(rg.r1 + 1), xL = X(rg.c0), xR = X(rg.c1 + 1);
        for (var cc = rg.c0; cc <= rg.c1 + 1; cc++) { var lx = X(cc); ctx.moveTo(lx, yTop); ctx.lineTo(lx, yBot); }
        for (var rr = rows.next(rg.r0); rr <= rg.r1 + 1; rr = rows.next(rr + 1)) { var ly = Y(rr); ctx.moveTo(xL, ly); ctx.lineTo(xR, ly); }
        ctx.stroke();
      } else if (st.density) {
        var d = st.density, step = d.step || 1;
        var ra = Math.floor(rg.r0 / step) * step, ca = Math.floor(rg.c0 / step) * step;
        for (var dc = ca; dc <= rg.c1; dc += step) {
          var dce = Math.min(colCount, dc + step);
          var dx = X(dc), dw = X(dce) - dx;
          for (var dr = rows.next(ra); dr <= rg.r1; dr = rows.next(dr + step)) {
            var stt = d.get(dr, dc);
            if (!stt) continue;
            var dre = Math.min(rowCount, dr + step);
            var inSel = sel.intersects(dr, dre - 1, dc, dce - 1);
            if (inSel) { ctx.globalAlpha = 1; ctx.fillStyle = th.accent; }
            else if (stt === 2) { ctx.globalAlpha = 0.9; ctx.fillStyle = th.invalid || '#E5484D'; }
            else if (stt === 3 || stt === 4) { ctx.globalAlpha = 0.9; ctx.fillStyle = stt === 3 ? th.search || '#3E63DD' : th.dup || '#F5A524'; }
            else { ctx.globalAlpha = 0.55; ctx.fillStyle = th.muted; }
            var dy = Y(dr);
            ctx.fillRect(dx, dy, dw, Y(dre) - dy);
          }
        }
        ctx.globalAlpha = 1;
      }
    }

    // --- selecció ---
    // Cada rectangle es retalla a l'interval visible (que ja cobreix tot el viewport): les vores
    // retallades queden fora de la pantalla i les coordenades no es disparen amb taules enormes.
    function clip(q) {
      var r0 = Math.max(q.r0, rg.r0), r1 = Math.min(q.r1, rg.r1), c0 = Math.max(q.c0, rg.c0), c1 = Math.min(q.c1, rg.c1);
      if (r1 < r0 || c1 < c0) return null;
      var x0 = q.c0 < rg.c0 ? Math.min(0, X(c0)) - 4 : X(c0), x1 = q.c1 > rg.c1 ? Math.max(vw, X(c1 + 1)) + 4 : X(c1 + 1);
      var y0 = q.r0 < rg.r0 ? Math.min(0, Y(r0)) - 4 : Y(r0), y1 = q.r1 > rg.r1 ? Math.max(vh, Y(r1 + 1)) + 4 : Y(r1 + 1);
      return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    if (hasRows && hasCols) {
      var sg = sel.get(), k, b;
      ctx.fillStyle = th.accent;
      ctx.globalAlpha = 0.14;
      for (k = 0; k < sg.rects.length; k++) { b = clip(sg.rects[k]); if (b) ctx.fillRect(b.x, b.y, b.w, b.h); }
      ctx.globalAlpha = 1;
      ctx.strokeStyle = th.selLine || th.accent;
      ctx.lineWidth = Math.max(1, 2 * Math.min(1, z));
      for (k = 0; k < sg.ranges.length; k++) { b = clip(sg.ranges[k]); if (b) ctx.strokeRect(b.x, b.y, b.w, b.h); }
      var a = st.active;
      if (a && sg.ranges.length && !sg.single && a.r >= rg.r0 && a.r <= rg.r1 && a.c >= rg.c0 && a.c <= rg.c1) {
        ctx.lineWidth = 1;
        ctx.strokeRect(X(a.c), Y(a.r), cols.size(a.c) * z, rows.size(a.r) * z);
      }
    }

    var showText = mode === 'text';

    // --- capçalera de columnes (clavada a sz.top) ---
    ctx.fillStyle = th.panel;
    ctx.fillRect(ox, sz.top, Math.max(0, vw - ox), hdrH);
    if (hasCols) {
      ctx.strokeStyle = th.line;
      ctx.lineWidth = 1 / dpr;
      ctx.beginPath();
      ctx.moveTo(ox, sz.top + hdrH); ctx.lineTo(vw, sz.top + hdrH);
      for (var hc = rg.c0; hc <= rg.c1 + 1; hc++) {
        var hx = X(hc);
        if (hx < ox) continue;
        ctx.moveTo(hx, sz.top); ctx.lineTo(hx, sz.top + hdrH);
      }
      ctx.stroke();
      // ressalt de les columnes seleccionades
      for (var sc = rg.c0; sc <= rg.c1; sc++) {
        var cst = sel.colState(sc);
        if (!cst) continue;
        var scx = Math.max(ox, X(sc)), scw = X(sc + 1) - scx;
        if (scw <= 0) continue;
        ctx.fillStyle = th.accent;
        ctx.globalAlpha = cst === 2 ? 0.32 : 0.14;
        ctx.fillRect(scx, sz.top, scw, hdrH);
        ctx.globalAlpha = 1;
        if (cst === 2) { ctx.fillStyle = th.selLine || th.accent; ctx.fillRect(scx, sz.top + hdrH - 2, scw, 2); }
      }
      if (showText) {
        var hPx = 12 * z;
        ctx.font = '500 ' + hPx + 'px ' + SANS;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'left';
        var hChW = ctx.measureText('0').width || hPx * 0.6;
        for (var tc = rg.c0; tc <= rg.c1; tc++) {
          var tx = X(tc), tw = cols.size(tc) * z;
          if (!tw) { // columna oculta: marca a la capçalera
            if (tx >= ox) { ctx.fillStyle = th.selLine || th.accent; ctx.fillRect(tx - 1.5, sz.top, 3, hdrH); }
            continue;
          }
          if (tx + tw <= ox) continue;
          var col = st.columns[tc] || {};
          var name = col.name != null ? String(col.name) : GCSV.t('col.default', { n: tc + 1 });
          var tl = col.type && GCSV.TYPE_LABEL ? GCSV.TYPE_LABEL[col.type] : null;
          var box = tl ? typeLabelBox(tx, tw, z, tl) : null;
          var label = ellipsize(oneLine(name), Math.floor((tw - 2 * PAD * z - (box ? box.w + 2 * z : 0)) / hChW));
          var active = (st.active && st.active.c === tc) || sel.colState(tc) > 0;
          if (st.filtered && st.filtered.has(tc)) { ctx.fillStyle = th.selLine || th.accent; ctx.fillRect(Math.max(tx, ox), sz.top, tw, 3); }
          if (label) {
            ctx.fillStyle = active ? th.text : th.muted;
            ctx.fillText(label, Math.max(tx, ox) + PAD * z, sz.top + hdrH / 2);
          }
          if (box && box.x0 >= ox) {
            // etiqueta de tipus (0.4.0): càpsula amb el fons de superfície i el text atenuat; clic = tipus i format
            var bh = 14 * z, by = sz.top + (hdrH - bh) / 2;
            ctx.fillStyle = th.surface || th.bg;
            ctx.fillRect(box.x0, by, box.w, bh);
            ctx.strokeStyle = th.line;
            ctx.lineWidth = 1 / dpr;
            ctx.strokeRect(box.x0, by, box.w, bh);
            ctx.font = TL_PX * z + 'px ' + MONO;
            ctx.fillStyle = col.type === 'text' ? th.muted : th.text;
            ctx.fillText(tl, box.x0 + TL_PAD * z, sz.top + hdrH / 2);
            ctx.font = '500 ' + hPx + 'px ' + SANS;
          }
        }
      }
    }

    // --- números de fila (clavats a sz.left) ---
    ctx.fillStyle = th.panel;
    ctx.fillRect(sz.left, oy, rhw, Math.max(0, vh - oy));
    if (hasRows) {
      ctx.strokeStyle = th.line;
      ctx.lineWidth = 1 / dpr;
      ctx.beginPath();
      ctx.moveTo(ox, oy); ctx.lineTo(ox, vh);
      ctx.stroke();
      // ressalt de les files seleccionades
      for (var sr = rows.next(rg.r0); sr <= rg.r1; sr = rows.next(sr + 1)) {
        var rst = sel.rowState(sr);
        if (!rst) continue;
        var sry = Math.max(oy, Y(sr)), srh = Y(sr + 1) - sry;
        if (srh <= 0) continue;
        ctx.fillStyle = th.accent;
        ctx.globalAlpha = rst === 2 ? 0.32 : 0.14;
        ctx.fillRect(sz.left, sry, rhw, srh);
        ctx.globalAlpha = 1;
        if (rst === 2) { ctx.fillStyle = th.selLine || th.accent; ctx.fillRect(ox - 2, sry, 2, srh); }
      }
      if (showText) {
        var nPx = 11 * z;
        ctx.font = nPx + 'px ' + MONO;
        ctx.textBaseline = 'middle';
        ctx.textAlign = 'right';
        for (var nr = rows.next(rg.r0); nr <= rg.r1; nr = rows.next(nr + 1)) {
          var nh = rows.size(nr), npx = nh * z;
          if (npx < MIN_TEXT_PX) continue;
          var ny = Y(nr) + Math.min(lineH, npx) / 2;
          if (ny < oy) continue;
          ctx.fillStyle = (st.active && st.active.r === nr) || sel.rowState(nr) > 0 ? th.text : th.muted;
          if (nh < ROW_H) clipped(Y(nr), sz.left, rhw, npx, String(nr + 1), ox - PAD * z, ny);
          else ctx.fillText(String(nr + 1), ox - PAD * z, ny);
        }
      }
    }

    // --- cantonada ---
    ctx.fillStyle = th.panel;
    ctx.fillRect(sz.left, sz.top, rhw, hdrH);
    if (hasRows && hasCols && sel.get().all) {
      ctx.fillStyle = th.accent;
      ctx.globalAlpha = 0.32;
      ctx.fillRect(sz.left, sz.top, rhw, hdrH);
      ctx.globalAlpha = 1;
    }
  }

  GCSV.drawGrid = drawGrid;
  GCSV.FONT_MONO = MONO; GCSV.FONT_SANS = SANS; GCSV.CELL_PAD = PAD;
  GCSV.isNumericText = function (s) { return NUM_RE.test(s); };
  GCSV.typeLabelBox = typeLabelBox;
  if (typeof module !== 'undefined' && module.exports) module.exports = GCSV;
})();
