(function () {
  'use strict';
  const { VTerm, F, COLOR_PALETTE, COLOR_RGB, encodeKey, encodeMouse, encodePaste } = window.VT;
  const { PromptSelection } = window.Prompt;

  // [up, right, down, left] for U+2500..U+257F: 0 none, 1 light, 2 heavy, 3 double; 'R' rounded, 'X' diagonal.
  const BOX = ('0101 0202 1010 2020 0101 0202 1010 2020 0101 0202 1010 2020 0110 0210 0120 0220 ' +
    '0011 0012 0021 0022 1100 1200 2100 2200 1001 1002 2001 2002 1110 1210 2110 1120 ' +
    '2120 2210 1220 2220 1011 1012 2011 1021 2021 2012 1022 2022 0111 0112 0211 0212 ' +
    '0121 0122 0221 0222 1101 1102 1201 1202 2101 2102 2201 2202 1111 1112 1211 1212 ' +
    '2111 1121 2121 2112 2211 1122 1221 2212 1222 2122 2221 2222 0101 0202 1010 2020 ' +
    '0303 3030 0310 0130 0330 0013 0031 0033 1300 3100 3300 1003 3001 3003 1310 3130 ' +
    '3330 1013 3031 3033 0313 0131 0333 1303 3101 3303 1313 3131 3333 R R R ' +
    'R X X X 0001 1000 0100 0010 0002 2000 0200 0020 0201 1020 0102 2010').split(' ');

  const WORD_DELIMS = ' \t()[]{}<>\'"`,;|│─';
  const URL_RE = /\b(?:https?|file):\/\/[^\s<>"'`\u0000-\u001f]+/g;
  const PATH_RE = /(?:[A-Za-z]:[\\/]|~[\\/]|\.{1,2}[\\/]|[\\/])?[\w.\-@+~$%]+(?:[\\/][\w.\-@+~$%]+)*(?::(\d+)(?::(\d+))?|\((\d+)(?:,(\d+))?\))?/g;

  function buildPalette(base) {
    const p = base.slice(0, 16);
    const lv = [0, 95, 135, 175, 215, 255];
    for (let r = 0; r < 6; r++) for (let g = 0; g < 6; g++) for (let b = 0; b < 6; b++) p.push(rgb(lv[r], lv[g], lv[b]));
    for (let i = 0; i < 24; i++) { const v = 8 + i * 10; p.push(rgb(v, v, v)); }
    return p;
  }
  function rgb(r, g, b) { return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1); }

  function trimUrl(u) {
    while (/[.,;:!?'")\]}>]$/.test(u)) {
      const last = u[u.length - 1];
      if (last === ')' && (u.split('(').length - 1) >= (u.split(')').length - 1)) break;
      u = u.slice(0, -1);
    }
    return u;
  }

  // Candidate links in a line of text: [{start, end, kind, text, line, col}]
  function findLinks(text) {
    const out = [];
    URL_RE.lastIndex = 0;
    let m;
    while ((m = URL_RE.exec(text))) {
      const u = trimUrl(m[0]);
      out.push({ start: m.index, end: m.index + u.length, kind: 'url', text: u });
    }
    PATH_RE.lastIndex = 0;
    while ((m = PATH_RE.exec(text))) {
      if (!m[0]) { PATH_RE.lastIndex++; continue; }
      let s = m[0];
      let start = m.index;
      if (out.some(l => start < l.end && start + s.length > l.start)) continue;
      const line = m[1] || m[3];
      const col = m[2] || m[4];
      let p = s.replace(/(?::\d+(?::\d+)?|\(\d+(?:,\d+)?\))$/, '');
      const trailing = /[.,;:!?)]+$/.exec(p);
      if (trailing && !line) { p = p.slice(0, -trailing[0].length); s = p; }
      if (!/[\\/]/.test(p) && !/\.[A-Za-z0-9]{1,10}$/.test(p)) continue;
      if (/^\d+(\.\d+)*$/.test(p) || p.length < 3) continue;
      out.push({ start, end: start + s.length, kind: 'path', text: p, line: line ? +line : 0, col: col ? +col : 0 });
    }
    return out;
  }

  class TerminalView {
    constructor(opts) {
      this.opts = opts;
      this.theme = opts.theme;
      this.palette = buildPalette(this.theme.palette);
      this.fontFamily = opts.font.family;
      this.fontSize = opts.font.size;
      this.lineHeight = opts.font.lineHeight;
      this.visible = true;
      this.focused = false;
      this.dead = false;
      this.colorCache = new Map();
      this.lastRows = [];
      this.lastKeys = [];
      this.needsFull = true;
      this.sel = null;
      this.hover = null;
      this.search = null;
      this.wheelAcc = 0;
      this.mouseDown = -1;
      this.lastMouseCell = null;
      this.statCache = new Map();
      this.cwd = opts.cwd || '';

      const el = this.el = document.createElement('div');
      el.className = 'term';
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'term-canvas';
      el.appendChild(this.canvas);
      this.ctx = this.canvas.getContext('2d', { alpha: false });

      const ta = this.ta = document.createElement('textarea');
      ta.className = 'term-input';
      ta.setAttribute('autocomplete', 'off');
      ta.setAttribute('autocorrect', 'off');
      ta.setAttribute('autocapitalize', 'off');
      ta.setAttribute('spellcheck', 'false');
      ta.setAttribute('aria-label', 'Terminal input');
      el.appendChild(ta);

      this.scrollbar = document.createElement('div');
      this.scrollbar.className = 'term-scrollbar';
      this.thumb = document.createElement('div');
      this.thumb.className = 'term-thumb';
      this.scrollbar.appendChild(this.thumb);
      el.appendChild(this.scrollbar);

      this.tooltip = document.createElement('div');
      this.tooltip.className = 'term-tooltip';
      el.appendChild(this.tooltip);

      this.vt = new VTerm({
        cols: 80, rows: 24,
        scrollback: opts.scrollback,
        colors: { fg: this.theme.foreground, bg: this.theme.background, cursor: this.theme.cursor },
        cellSize: () => ({ width: this.cellW / this.dpr, height: this.cellH / this.dpr }),
        onResponse: s => opts.onInput(s, true),
        onEvent: (k, v) => this.onVtEvent(k, v),
      });

      this.promptSel = new PromptSelection({ vt: this.vt, send: s => opts.onInput(s, false), changed: () => this.schedule() });

      this.measure();
      this.bind();
    }

    // ---------------------------------------------------------------- metrics and sizing

    measure() {
      this.dpr = window.devicePixelRatio || 1;
      const px = Math.max(6, this.fontSize) * this.dpr;
      this.fontPx = px + 'px';
      const ctx = this.ctx;
      ctx.font = this.fontPx + ' ' + this.fontFamily;
      const m = ctx.measureText('W');
      this.cellW = Math.max(1, Math.round(m.width));
      this.cellH = Math.max(1, Math.round(px * this.lineHeight));
      const asc = m.fontBoundingBoxAscent || px * 0.8;
      const desc = m.fontBoundingBoxDescent || px * 0.2;
      this.baseline = Math.round((this.cellH - (asc + desc)) / 2 + asc);
      this.lineW = Math.max(1, Math.round(this.cellH / 16));
      this.needsFull = true;
    }

    fit() {
      const style = getComputedStyle(this.el);
      const w = this.el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      const h = this.el.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
      if (w <= 0 || h <= 0) return false;
      if ((window.devicePixelRatio || 1) !== this.dpr) this.measure();
      const cols = Math.max(2, Math.floor((w * this.dpr) / this.cellW));
      const rows = Math.max(1, Math.floor((h * this.dpr) / this.cellH));
      const sizeChanged = this.vt.resize(cols, rows);
      const cw = cols * this.cellW, ch = rows * this.cellH;
      if (this.canvas.width !== cw || this.canvas.height !== ch) {
        this.canvas.width = cw;
        this.canvas.height = ch;
        this.canvas.style.width = cw / this.dpr + 'px';
        this.canvas.style.height = ch / this.dpr + 'px';
        this.needsFull = true;
      }
      if (sizeChanged) {
        this.lastRows = [];
        this.lastKeys = [];
        this.opts.onResize(cols, rows);
      }
      this.schedule();
      return sizeChanged;
    }

    get cols() { return this.vt.cols; }
    get rows() { return this.vt.rows; }

    setFont(size) {
      this.fontSize = size;
      this.measure();
      this.fit();
      this.schedule(true);
    }

    setVisible(v) {
      this.visible = v;
      if (v) { this.needsFull = true; this.fit(); this.schedule(true); }
    }

    // ---------------------------------------------------------------- output

    write(data) {
      this.vt.write(data);
      this.promptSel.noteOutput();
      if (this.search) this.search.stale = true;
      this.schedule();
    }

    notice(text) {
      this.vt.write('\x1b[0m\r\n\x1b[38;5;245m' + text.replace(/\n/g, '\r\n') + '\x1b[0m\r\n');
      this.schedule();
    }

    onVtEvent(kind, value) {
      if (kind === 'trim' && this.sel) {
        const first = this.vt.buf.trimmed;
        if (this.sel.b.line < first || this.sel.a.line < first) this.sel = null;
      }
      if (kind === 'cwd') {
        const p = parseCwd(value);
        if (p) this.cwd = p;
      }
      if (kind === 'clipboard') {
        try {
          const bytes = Uint8Array.from(atob(value), c => c.charCodeAt(0));
          this.opts.api.clipWrite(new TextDecoder().decode(bytes));
        } catch { }
      }
      if (kind === 'sync-end' || kind === 'buffer' || kind === 'cursor') this.schedule(kind === 'buffer');
      if (kind === 'mouse') this.updateCursorStyle();
      this.opts.onEvent(kind, value);
    }

    schedule(full) {
      if (full) this.needsFull = true;
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => this.render());
    }

    // ---------------------------------------------------------------- rendering

    color(c, fg) {
      if (c === 0) return fg ? this.theme.foreground : this.theme.background;
      if (c & COLOR_RGB) {
        let s = this.colorCache.get(c);
        if (!s) { s = '#' + ((c & 0xffffff) | 0x1000000).toString(16).slice(1); this.colorCache.set(c, s); }
        return s;
      }
      return this.palette[c & 0xff];
    }

    render() {
      this.raf = null;
      if (!this.visible) return;
      const vt = this.vt;
      if (vt.modes.sync && Date.now() - vt.syncSince < 250) { this.schedule(); return; }
      if (this.search && this.search.stale) this.refreshSearch(false);
      const top = vt.viewTop;
      const sel = this.normSel();
      const promptSpans = sel ? null : this.promptSel.spans();
      const cursor = this.cursorInfo();
      for (let y = 0; y < vt.rows; y++) {
        const idx = top + y;
        const row = vt.buf.lines[idx];
        if (!row) continue;
        const abs = vt.indexToAbs(idx);
        const selSpan = sel ? this.selSpan(sel, abs) : (promptSpans && promptSpans.get(y)) || null;
        const cur = cursor && cursor.y === y ? cursor : null;
        const link = this.hover ? this.hover.spans.find(s => s.abs === abs) : null;
        const hits = this.search ? this.search.byLine.get(abs) : null;
        const key = row.v + '|' + (selSpan ? selSpan.join('-') : '') + '|' + (cur ? cur.key : '') + '|' +
          (link ? link.from + '-' + link.to : '') + '|' + (hits ? hits.map(h => h.from + '-' + h.to + (h.current ? '*' : '')).join(',') : '');
        if (!this.needsFull && this.lastRows[y] === row && this.lastKeys[y] === key) continue;
        this.lastRows[y] = row;
        this.lastKeys[y] = key;
        this.drawRow(row, y, selSpan, cur, link, hits);
      }
      this.needsFull = false;
      this.updateScrollbar();
      this.placeInput();
    }

    cursorInfo() {
      const vt = this.vt;
      if (!vt.modes.cursorVisible || vt.scrollOffset > 0) return null;
      const b = vt.buf;
      const style = vt.modes.cursorStyle;
      const shape = style === 3 || style === 4 ? 'underline' : style === 5 || style === 6 ? 'bar' : 'block';
      const row = vt.buf.lines[vt.ybase + b.y];
      let x = b.x;
      if (row && (row.fl[x] & F.WIDE_CONT) && x > 0) x--;
      const wide = row && (row.fl[x] & F.WIDE) ? 2 : 1;
      return { x, y: b.y, shape, wide, focused: this.focused, key: x + ':' + shape + ':' + this.focused };
    }

    cellColors(row, x) {
      const fl = row.fl[x];
      let fg = this.color(row.fg[x], true);
      let bg = this.color(row.bg[x], false);
      if (fl & F.INVERSE) { const t = fg; fg = bg; bg = t; }
      return [fg, bg];
    }

    drawRow(row, y, selSpan, cursor, link, hits) {
      const ctx = this.ctx, cw = this.cellW, chh = this.cellH, cols = this.vt.cols;
      const py = y * chh;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, py, cols * cw, chh);
      ctx.clip();
      ctx.globalAlpha = 1;
      ctx.fillStyle = this.theme.background;
      ctx.fillRect(0, py, cols * cw, chh);

      const n = Math.min(cols, row.n);
      let x = 0;
      while (x < n) {
        const bg = this.cellColors(row, x)[1];
        let x2 = x + 1;
        while (x2 < n && this.cellColors(row, x2)[1] === bg) x2++;
        if (bg !== this.theme.background) { ctx.fillStyle = bg; ctx.fillRect(x * cw, py, (x2 - x) * cw, chh); }
        x = x2;
      }
      if (hits) {
        for (const h of hits) {
          ctx.fillStyle = h.current ? this.theme.searchCurrent : this.theme.searchMatch;
          ctx.fillRect(h.from * cw, py, (h.to - h.from) * cw, chh);
        }
      }
      if (selSpan) {
        ctx.fillStyle = this.theme.selection;
        ctx.fillRect(selSpan[0] * cw, py, (selSpan[1] - selSpan[0]) * cw, chh);
      }
      const blockCursor = cursor && cursor.shape === 'block' && cursor.focused;
      if (blockCursor) {
        ctx.fillStyle = this.theme.cursor;
        ctx.fillRect(cursor.x * cw, py, cursor.wide * cw, chh);
      }

      ctx.textBaseline = 'alphabetic';
      let lastFont = '';
      for (x = 0; x < n; x++) {
        const fl = row.fl[x];
        if (fl & F.WIDE_CONT) continue;
        const w = fl & F.WIDE ? 2 : 1;
        let fg = this.cellColors(row, x)[0];
        if (blockCursor && x === cursor.x) fg = this.theme.cursorText;
        const c = row.ch[x];
        const dim = fl & F.DIM;
        if (c !== ' ' && c !== '' && !(fl & F.HIDDEN)) {
          ctx.fillStyle = fg;
          ctx.globalAlpha = dim ? 0.55 : 1;
          const cp = c.codePointAt(0);
          if (!(c.length === 1 && cp >= 0x2500 && cp <= 0x259f && this.drawGlyph(cp, x * cw, py, cw, chh))) {
            const font = (fl & F.ITALIC ? 'italic ' : '') + (fl & F.BOLD ? 'bold ' : '') + this.fontPx + ' ' + this.fontFamily;
            if (font !== lastFont) { ctx.font = font; lastFont = font; }
            ctx.fillText(c, x * cw, py + this.baseline);
          }
        }
        const inLink = link && x >= link.from && x < link.to;
        if (fl & (F.UNDERLINE | F.DUNDERLINE | F.CURLY | F.STRIKE | F.OVERLINE) || inLink) {
          ctx.fillStyle = inLink ? this.theme.link : fg;
          ctx.globalAlpha = dim ? 0.55 : 1;
          const lw = this.lineW;
          const uy = py + chh - lw * 2;
          if (fl & (F.UNDERLINE | F.CURLY) || inLink) ctx.fillRect(x * cw, uy, w * cw, lw);
          if (fl & F.DUNDERLINE) { ctx.fillRect(x * cw, uy, w * cw, lw); ctx.fillRect(x * cw, uy - lw * 2, w * cw, lw); }
          if (fl & F.STRIKE) ctx.fillRect(x * cw, py + Math.round(chh / 2), w * cw, lw);
          if (fl & F.OVERLINE) ctx.fillRect(x * cw, py, w * cw, lw);
        }
      }
      ctx.globalAlpha = 1;
      if (cursor && !blockCursor) {
        ctx.fillStyle = this.theme.cursor;
        const cx = cursor.x * cw, lw = Math.max(1, Math.round(this.dpr * 2));
        if (cursor.shape === 'bar') ctx.fillRect(cx, py, lw, chh);
        else if (cursor.shape === 'underline') ctx.fillRect(cx, py + chh - lw, cursor.wide * cw, lw);
        else { ctx.strokeStyle = this.theme.cursor; ctx.lineWidth = Math.max(1, this.dpr); ctx.strokeRect(cx + 0.5 * ctx.lineWidth, py + 0.5 * ctx.lineWidth, cursor.wide * cw - ctx.lineWidth, chh - ctx.lineWidth); }
      }
      ctx.restore();
    }

    // Box drawing and block elements are drawn as shapes so they join seamlessly across cells.
    drawGlyph(cp, x, y, w, h) {
      const ctx = this.ctx;
      if (cp >= 0x2580) return this.drawBlock(cp, x, y, w, h);
      const spec = BOX[cp - 0x2500];
      if (!spec) return false;
      const lw = this.lineW, hw = Math.max(lw + 1, lw * 2);
      const cx = x + Math.floor(w / 2), cy = y + Math.floor(h / 2);
      if (spec === 'R' || spec === 'X') {
        ctx.save();
        ctx.strokeStyle = ctx.fillStyle;
        ctx.lineWidth = lw;
        ctx.beginPath();
        const lx = cx - Math.floor(lw / 2) + lw / 2, ly = cy - Math.floor(lw / 2) + lw / 2;
        if (cp === 0x256d) { ctx.moveTo(x + w, ly); ctx.quadraticCurveTo(lx, ly, lx, y + h); }
        else if (cp === 0x256e) { ctx.moveTo(x, ly); ctx.quadraticCurveTo(lx, ly, lx, y + h); }
        else if (cp === 0x256f) { ctx.moveTo(x, ly); ctx.quadraticCurveTo(lx, ly, lx, y); }
        else if (cp === 0x2570) { ctx.moveTo(x + w, ly); ctx.quadraticCurveTo(lx, ly, lx, y); }
        else {
          if (cp === 0x2571 || cp === 0x2573) { ctx.moveTo(x + w, y); ctx.lineTo(x, y + h); }
          if (cp === 0x2572 || cp === 0x2573) { ctx.moveTo(x, y); ctx.lineTo(x + w, y + h); }
        }
        ctx.stroke();
        ctx.restore();
        return true;
      }
      const seg = (dir, t) => {
        if (t === 0) return;
        if (t === 3) {
          const d = Math.max(1, lw);
          for (const o of [-d, d]) {
            if (dir === 0) ctx.fillRect(cx + o - Math.floor(lw / 2), y, lw, cy - y + d + lw);
            else if (dir === 2) ctx.fillRect(cx + o - Math.floor(lw / 2), cy - d, lw, y + h - cy + d);
            else if (dir === 3) ctx.fillRect(x, cy + o - Math.floor(lw / 2), cx - x + d + lw, lw);
            else ctx.fillRect(cx - d, cy + o - Math.floor(lw / 2), x + w - cx + d, lw);
          }
          return;
        }
        const th = t === 2 ? hw : lw;
        const s = Math.floor(th / 2);
        if (dir === 0) ctx.fillRect(cx - s, y, th, cy - y + th - s);
        else if (dir === 2) ctx.fillRect(cx - s, cy - s, th, y + h - (cy - s));
        else if (dir === 3) ctx.fillRect(x, cy - s, cx - x + th - s, th);
        else ctx.fillRect(cx - s, cy - s, x + w - (cx - s), th);
      };
      for (let d = 0; d < 4; d++) seg(d, +spec[d]);
      return true;
    }

    drawBlock(cp, x, y, w, h) {
      const ctx = this.ctx;
      const hw = Math.round(w / 2), hh = Math.round(h / 2);
      const rect = (rx, ry, rw, rh) => ctx.fillRect(rx, ry, rw, rh);
      if (cp === 0x2580) rect(x, y, w, hh);
      else if (cp >= 0x2581 && cp <= 0x2588) { const p = Math.round(h * (cp - 0x2580) / 8); rect(x, y + h - p, w, p); }
      else if (cp >= 0x2589 && cp <= 0x258f) { const p = Math.round(w * (0x2590 - cp) / 8); rect(x, y, p, h); }
      else if (cp === 0x2590) rect(x + hw, y, w - hw, h);
      else if (cp >= 0x2591 && cp <= 0x2593) {
        const a = ctx.globalAlpha;
        ctx.globalAlpha = a * (cp - 0x2590) / 4;
        rect(x, y, w, h);
        ctx.globalAlpha = a;
      }
      else if (cp === 0x2594) rect(x, y, w, Math.max(1, Math.round(h / 8)));
      else if (cp === 0x2595) { const p = Math.max(1, Math.round(w / 8)); rect(x + w - p, y, p, h); }
      else {
        const q = { 0x2596: 4, 0x2597: 8, 0x2598: 1, 0x2599: 13, 0x259a: 9, 0x259b: 7, 0x259c: 11, 0x259d: 2, 0x259e: 6, 0x259f: 14 }[cp];
        if (q == null) return false;
        if (q & 1) rect(x, y, hw, hh);
        if (q & 2) rect(x + hw, y, w - hw, hh);
        if (q & 4) rect(x, y + hh, hw, h - hh);
        if (q & 8) rect(x + hw, y + hh, w - hw, h - hh);
      }
      return true;
    }

    updateScrollbar() {
      const vt = this.vt;
      const total = vt.totalLines;
      if (vt.isAlt || total <= vt.rows) { this.scrollbar.style.display = 'none'; return; }
      this.scrollbar.style.display = '';
      const h = this.scrollbar.clientHeight;
      const th = Math.max(24, Math.round(h * vt.rows / total));
      const top = Math.round((h - th) * (vt.viewTop / Math.max(1, total - vt.rows)));
      this.thumb.style.height = th + 'px';
      this.thumb.style.transform = 'translateY(' + top + 'px)';
      this.scrollbar.classList.toggle('scrolled', vt.scrollOffset > 0);
    }

    placeInput() {
      const b = this.vt.buf;
      const left = this.canvas.offsetLeft + (b.x * this.cellW) / this.dpr;
      const top = this.canvas.offsetTop + (b.y * this.cellH) / this.dpr;
      this.ta.style.left = left + 'px';
      this.ta.style.top = top + 'px';
      this.ta.style.height = this.cellH / this.dpr + 'px';
      this.ta.style.fontSize = this.fontSize + 'px';
    }

    scrollTo(offset) {
      const vt = this.vt;
      const v = Math.max(0, Math.min(vt.ybase, Math.round(offset)));
      if (v === vt.scrollOffset) return;
      vt.scrollOffset = v;
      this.hideHover();
      this.schedule();
    }

    scrollBy(lines) { this.scrollTo(this.vt.scrollOffset - lines); }

    // ---------------------------------------------------------------- selection

    normSel() {
      const s = this.sel;
      if (!s) return null;
      let a = s.a, b = s.b;
      if (a.line > b.line || (a.line === b.line && a.col > b.col)) { const t = a; a = b; b = t; }
      return { a, b, block: s.block };
    }

    selSpan(sel, abs) {
      if (abs < sel.a.line || abs > sel.b.line) return null;
      if (sel.block) return [Math.min(sel.a.col, sel.b.col), Math.max(sel.a.col, sel.b.col) + 1];
      const from = abs === sel.a.line ? sel.a.col : 0;
      const to = abs === sel.b.line ? sel.b.col + 1 : this.vt.cols;
      return to > from ? [from, to] : null;
    }

    hasSelection() {
      const s = this.normSel();
      return !!s && (s.a.line !== s.b.line || s.a.col !== s.b.col || this.sel.word);
    }

    selectionText() {
      const s = this.normSel();
      if (!s) return '';
      return this.vt.textRange(s.a, s.b, s.block);
    }

    copySelection() {
      const text = this.selectionText();
      if (text) this.opts.api.clipWrite(text);
      this.sel = null;
      this.schedule();
      return !!text;
    }

    clearSelection() {
      if (!this.sel) return;
      this.sel = null;
      this.schedule();
    }

    selectAll() {
      const vt = this.vt;
      this.sel = { a: { line: vt.indexToAbs(0), col: 0 }, b: { line: vt.indexToAbs(vt.totalLines - 1), col: vt.cols - 1 }, block: false, word: true };
      this.schedule();
    }

    cellAt(e) {
      const r = this.canvas.getBoundingClientRect();
      const col = Math.floor(((e.clientX - r.left) * this.dpr) / this.cellW);
      const row = Math.floor(((e.clientY - r.top) * this.dpr) / this.cellH);
      return {
        col: Math.max(0, Math.min(this.vt.cols - 1, col)),
        row: Math.max(0, Math.min(this.vt.rows - 1, row)),
        rawRow: row,
      };
    }

    absAt(cell) { return this.vt.indexToAbs(this.vt.viewTop + cell.row); }

    wordAt(cell) {
      const vt = this.vt;
      const idx = vt.viewTop + cell.row;
      const ll = vt.logicalLine(idx);
      if (!ll) return null;
      let i = ll.map.findIndex(m => m.index === idx && m.col <= cell.col && cell.col < m.col + m.w);
      if (i < 0) return null;
      const isWord = ch => !WORD_DELIMS.includes(ch);
      if (!isWord(ll.text[i])) return { a: { line: vt.indexToAbs(idx), col: cell.col }, b: { line: vt.indexToAbs(idx), col: cell.col } };
      let s = i, e = i;
      while (s > 0 && isWord(ll.text[s - 1])) s--;
      while (e + 1 < ll.text.length && isWord(ll.text[e + 1])) e++;
      while (e > s && /[.,:;!?]/.test(ll.text[e])) e--;
      const ms = ll.map[s], me = ll.map[e];
      return { a: { line: vt.indexToAbs(ms.index), col: ms.col }, b: { line: vt.indexToAbs(me.index), col: me.col + me.w - 1 } };
    }

    // ---------------------------------------------------------------- links

    async linkAtCell(cell) {
      const vt = this.vt;
      const idx = vt.viewTop + cell.row;
      const uri = vt.linkAt(idx, cell.col);
      if (uri) {
        const row = vt.buf.lines[idx];
        const id = row.ln[cell.col];
        let from = cell.col, to = cell.col + 1;
        while (from > 0 && row.ln[from - 1] === id) from--;
        while (to < vt.cols && row.ln[to] === id) to++;
        return { target: uri, kind: 'osc8', spans: [{ abs: vt.indexToAbs(idx), from, to }] };
      }
      const ll = vt.logicalLine(idx);
      if (!ll) return null;
      const i = ll.map.findIndex(m => m.index === idx && m.col <= cell.col && cell.col < m.col + m.w);
      if (i < 0) return null;
      const link = findLinks(ll.text).find(l => i >= l.start && i < l.end);
      if (!link) return null;
      let target = link.text;
      if (link.kind === 'path') {
        target = await this.resolvePath(link.text);
        if (!target) return null;
      }
      const spans = [];
      for (let k = link.start; k < link.end; k++) {
        const m = ll.map[k];
        const abs = vt.indexToAbs(m.index);
        const last = spans[spans.length - 1];
        if (last && last.abs === abs) last.to = Math.max(last.to, m.col + m.w);
        else spans.push({ abs, from: m.col, to: m.col + m.w });
      }
      return { target, kind: link.kind, line: link.line, col: link.col, spans };
    }

    async resolvePath(p) {
      p = p.replace(/^["']|["']$/g, '');
      const cands = [];
      const home = this.opts.home;
      if (/^[A-Za-z]:[\\/]/.test(p)) cands.push(p);
      else if (/^\/[A-Za-z]\//.test(p)) cands.push(p[1].toUpperCase() + ':' + p.slice(2));
      else if (/^~[\\/]/.test(p)) cands.push(home + p.slice(1));
      else if (this.cwd) {
        const base = this.cwd.replace(/[\\/]+$/, '');
        cands.push(base + '\\' + p.replace(/^\.[\\/]/, ''));
        if (/^[ab][\\/]/.test(p)) cands.push(base + '\\' + p.slice(2));
      }
      for (const c of cands) {
        const norm = c.replace(/\//g, '\\');
        let st = this.statCache.get(norm);
        if (!st || Date.now() - st.at > 10000) {
          st = Object.assign(await this.opts.api.stat(norm), { at: Date.now() });
          this.statCache.set(norm, st);
          if (this.statCache.size > 500) this.statCache.delete(this.statCache.keys().next().value);
        }
        if (st.exists) return norm;
      }
      return null;
    }

    async updateHover(e) {
      const cell = this.cellAt(e);
      const key = cell.row + ':' + cell.col + ':' + this.vt.viewTop;
      if (this.hoverKey === key) { this.positionTooltip(e); return; }
      this.hoverKey = key;
      const seq = (this.hoverSeq = (this.hoverSeq || 0) + 1);
      const link = cell.rawRow >= 0 && cell.rawRow < this.vt.rows ? await this.linkAtCell(cell) : null;
      if (seq !== this.hoverSeq) return;
      this.hover = link;
      if (link) {
        const what = link.kind === 'path' ? 'open in editor' : 'follow link';
        this.tooltip.textContent = 'Ctrl+click to ' + what;
        this.tooltip.classList.add('show');
        this.positionTooltip(e);
      } else {
        this.tooltip.classList.remove('show');
      }
      this.updateCursorStyle(e.ctrlKey);
      this.schedule();
    }

    positionTooltip(e) {
      const r = this.el.getBoundingClientRect();
      const x = Math.min(e.clientX - r.left + 12, r.width - this.tooltip.offsetWidth - 8);
      const y = e.clientY - r.top + 18 > r.height - 30 ? e.clientY - r.top - 30 : e.clientY - r.top + 18;
      this.tooltip.style.transform = 'translate(' + Math.max(4, x) + 'px,' + y + 'px)';
    }

    hideHover() {
      this.hoverKey = null;
      if (this.hover) { this.hover = null; this.schedule(); }
      this.tooltip.classList.remove('show');
    }

    openLink(link) {
      if (link.kind === 'path') this.opts.api.openFile({ path: link.target, line: link.line, col: link.col });
      else if (/^file:\/\//i.test(link.target)) {
        let p = decodeURIComponent(link.target.replace(/^file:\/\/[^/]*\//i, ''));
        p = p.replace(/\//g, '\\');
        this.opts.api.openFile({ path: p });
      } else this.opts.api.openUrl(link.target);
    }

    updateCursorStyle(ctrl) {
      const mouseMode = this.vt.modes.mouse > 0;
      this.canvas.style.cursor = this.hover && ctrl ? 'pointer' : mouseMode ? 'default' : 'text';
    }

    // ---------------------------------------------------------------- search

    openSearch() {
      if (!this.searchBar) {
        const bar = this.searchBar = document.createElement('div');
        bar.className = 'term-search';
        bar.innerHTML = '<input type="text" placeholder="Find" spellcheck="false"><span class="count"></span>' +
          '<button class="prev" title="Previous (Shift+Enter)">↑</button><button class="next" title="Next (Enter)">↓</button><button class="close" title="Close (Esc)">✕</button>';
        this.el.appendChild(bar);
        const input = bar.querySelector('input');
        input.addEventListener('input', () => this.setSearch(input.value));
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter') { e.preventDefault(); this.searchStep(e.shiftKey ? -1 : 1); }
          else if (e.key === 'Escape') { e.preventDefault(); this.closeSearch(); }
          e.stopPropagation();
        });
        bar.querySelector('.prev').onclick = () => this.searchStep(-1);
        bar.querySelector('.next').onclick = () => this.searchStep(1);
        bar.querySelector('.close').onclick = () => this.closeSearch();
      }
      this.searchBar.classList.add('show');
      const input = this.searchBar.querySelector('input');
      const selected = this.hasSelection() ? this.selectionText() : '';
      if (selected && !selected.includes('\n')) input.value = selected;
      input.focus();
      input.select();
      this.setSearch(input.value);
    }

    closeSearch() {
      if (this.searchBar) this.searchBar.classList.remove('show');
      this.search = null;
      this.schedule(true);
      this.focus();
    }

    setSearch(q) {
      this.search = q ? { query: q, matches: [], current: -1, byLine: new Map(), stale: true } : null;
      if (this.search) this.refreshSearch(true);
      this.updateSearchCount();
      this.schedule(true);
    }

    refreshSearch(jump) {
      const s = this.search;
      if (!s) return;
      const now = Date.now();
      if (!jump && s.at && now - s.at < 300) { setTimeout(() => this.schedule(), 300); return; }
      s.at = now;
      s.stale = false;
      const prev = s.matches[s.current];
      s.matches = this.vt.find(s.query, /[A-Z]/.test(s.query));
      if (jump) {
        const viewBottom = this.vt.indexToAbs(this.vt.viewTop + this.vt.rows - 1);
        let idx = -1;
        for (let i = s.matches.length - 1; i >= 0; i--) if (s.matches[i].start.line <= viewBottom) { idx = i; break; }
        s.current = idx >= 0 ? idx : s.matches.length - 1;
      } else if (prev) {
        s.current = s.matches.findIndex(m => m.start.line === prev.start.line && m.start.col === prev.start.col);
      }
      this.indexSearch();
      if (jump) this.revealMatch();
      this.updateSearchCount();
    }

    indexSearch() {
      const s = this.search;
      s.byLine = new Map();
      s.matches.forEach((m, i) => {
        for (let line = m.start.line; line <= m.end.line; line++) {
          const from = line === m.start.line ? m.start.col : 0;
          const to = line === m.end.line ? m.end.col + 1 : this.vt.cols;
          if (!s.byLine.has(line)) s.byLine.set(line, []);
          s.byLine.get(line).push({ from, to, current: i === s.current });
        }
      });
    }

    searchStep(dir) {
      const s = this.search;
      if (!s || !s.matches.length) return;
      s.current = (s.current + dir + s.matches.length) % s.matches.length;
      this.indexSearch();
      this.revealMatch();
      this.updateSearchCount();
      this.schedule(true);
    }

    revealMatch() {
      const s = this.search;
      const m = s && s.matches[s.current];
      if (!m) return;
      const vt = this.vt;
      const idx = vt.absToIndex(m.start.line);
      if (idx >= vt.viewTop && idx < vt.viewTop + vt.rows) return;
      this.scrollTo(vt.ybase - (idx - Math.floor(vt.rows / 2)));
    }

    updateSearchCount() {
      if (!this.searchBar) return;
      const s = this.search;
      this.searchBar.querySelector('.count').textContent = s ? (s.matches.length ? (s.current + 1) + '/' + s.matches.length : 'No results') : '';
    }

    // ---------------------------------------------------------------- input

    focus() { this.ta.focus({ preventScroll: true }); }

    userInput(data) {
      if (this.dead) return;
      if (this.promptSel.busy) { this.promptSel.queue.push(() => this.userInput(data)); return; }
      if (this.sel) this.clearSelection();
      this.promptSel.clear();
      this.claudeSelects = false;
      if (this.vt.scrollOffset) this.scrollTo(0);
      this.promptSel.noteInput();
      this.opts.onInput(data, false);
    }

    // Like userInput, but replaces the text selected in Claude's prompt.
    insert(data) {
      const ps = this.promptSel;
      if (ps.sel) ps.waitForFrame(true);
      if (ps.busy) { ps.queue.push(() => this.insert(data)); return; }
      if (!this.dead && ps.active) ps.run(async () => { await ps.remove(); ps.send(data); });
      else this.userInput(data);
    }

    // Keys that select text in Claude's prompt or act on that selection. Returns true when the key was used.
    promptKey(e, ctrl, alt, shift) {
      const ps = this.promptSel;
      if (alt) return false;
      // After a mouse selection in the conversation, Claude extends that selection with the same keys.
      if (shift && !this.claudeSelects && ps.move(e.key, ctrl)) { this.clearSelection(); return true; }
      if (ctrl && !shift && isLetter(e, 'A')) {
        if (ps.selectAll()) { this.clearSelection(); return true; }
        const p = ps.prompt();
        if (p) this.selectAll();
        return !!p;
      }
      if (!ps.active) return false;
      const copy = async () => { const text = await ps.text(); if (text) this.opts.api.clipWrite(text); return !!text; };
      if (ctrl && isLetter(e, 'C')) ps.run(async () => { if (await copy()) ps.clear(); });
      else if (ctrl && !shift && isLetter(e, 'X')) ps.run(async () => { if (await copy()) await ps.remove(); });
      else if (e.key === 'Backspace' || e.key === 'Delete') ps.run(() => ps.remove());
      else if (e.key === 'Escape') ps.clear();
      else if (e.key === 'Enter' && shift && !ctrl) this.insert('\x1b\r');
      else return false;
      return true;
    }

    async paste() {
      const clip = await this.opts.api.clipRead();
      if (clip.text) { this.insert(encodePaste(clip.text, this.vt.modes)); return; }
      if (clip.hasImage) this.opts.onImagePaste(this);
    }

    pastePaths(paths) {
      const text = paths.map(p => (/\s/.test(p) ? '"' + p + '"' : p)).join(' ');
      if (text) this.insert(encodePaste(text, this.vt.modes));
    }

    sendMouse(kind, button, e) {
      const cell = this.cellAt(e);
      const s = encodeMouse(kind, button, cell.col, cell.row, { shift: e.shiftKey, alt: e.altKey, ctrl: e.ctrlKey }, this.vt.modes);
      if (s) this.opts.onInput(s, true);
      return cell;
    }

    mouseReporting(e) { return this.vt.modes.mouse > 0 && !e.shiftKey; }

    bind() {
      const ta = this.ta, canvas = this.canvas;

      ta.addEventListener('keydown', e => this.onKeyDown(e));
      ta.addEventListener('compositionstart', () => { this.composing = true; });
      ta.addEventListener('compositionend', () => {
        this.composing = false;
        const v = ta.value;
        ta.value = '';
        if (v) this.insert(v);
      });
      ta.addEventListener('input', e => {
        if (this.composing || e.isComposing) return;
        const v = ta.value;
        ta.value = '';
        if (v) this.insert(v.replace(/\n/g, '\r'));
      });
      // Ctrl+V is handled as a key, so this is a paste that Windows delivered directly.
      ta.addEventListener('paste', e => { e.preventDefault(); this.paste(); });
      ta.addEventListener('focus', () => {
        this.focused = true;
        if (this.vt.modes.focus) this.opts.onInput('\x1b[I', true);
        this.schedule();
        this.opts.onFocus && this.opts.onFocus(this);
      });
      ta.addEventListener('blur', () => {
        this.focused = false;
        if (this.vt.modes.focus) this.opts.onInput('\x1b[O', true);
        this.schedule();
      });

      this.el.addEventListener('mousedown', e => {
        if (e.target !== canvas && e.target !== this.el) return;
        this.onMouseDown(e);
      });
      this.el.addEventListener('contextmenu', e => e.preventDefault());
      canvas.addEventListener('mousemove', e => {
        if (this.mouseDown < 0 && !this.selecting) {
          if (this.vt.modes.mouse === 1003 && !e.shiftKey) this.reportMotion(e, 3);
          this.updateHover(e);
        }
      });
      canvas.addEventListener('mouseleave', () => this.hideHover());
      this.el.addEventListener('wheel', e => this.onWheel(e), { passive: false });

      window.addEventListener('keydown', e => { if (e.key === 'Control') this.updateCursorStyle(true); });
      window.addEventListener('keyup', e => { if (e.key === 'Control') this.updateCursorStyle(false); });

      this.thumb.addEventListener('mousedown', e => {
        e.preventDefault();
        e.stopPropagation();
        const startY = e.clientY;
        const startTop = this.vt.viewTop;
        const h = this.scrollbar.clientHeight;
        const move = ev => {
          const total = this.vt.totalLines;
          const lines = ((ev.clientY - startY) / h) * total;
          this.scrollTo(this.vt.ybase - (startTop + lines));
        };
        const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
      });
      this.scrollbar.addEventListener('mousedown', e => {
        if (e.target !== this.scrollbar) return;
        e.preventDefault();
        const r = this.thumb.getBoundingClientRect();
        this.scrollBy(e.clientY < r.top ? this.vt.rows - 1 : -(this.vt.rows - 1));
      });

      this.el.addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; });
      this.el.addEventListener('drop', e => {
        e.preventDefault();
        const paths = [];
        for (const f of e.dataTransfer.files) { const p = this.opts.api.pathForFile(f); if (p) paths.push(p); }
        if (paths.length) { this.pastePaths(paths); this.focus(); return; }
        const text = e.dataTransfer.getData('text/plain');
        if (text) { this.insert(encodePaste(text, this.vt.modes)); this.focus(); }
      });
    }

    onKeyDown(e) {
      if (this.opts.onAppKey(e, this)) { e.preventDefault(); e.stopPropagation(); return; }
      if (e.isComposing || e.keyCode === 229) return;
      const altGraph = e.getModifierState && e.getModifierState('AltGraph');
      const ctrl = e.ctrlKey && !altGraph, alt = e.altKey && !altGraph, shift = e.shiftKey;
      if (this.dead) { e.preventDefault(); this.opts.onDeadKey(e, this); return; }
      const seq = encodeKey({ key: e.key, code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift, meta: e.metaKey, altGraph }, this.vt.modes);
      if (shift || ctrl || this.promptSel.sel) this.promptSel.waitForFrame(!(shift && /^(Arrow|Home$|End$)/.test(e.key)));
      if (this.promptSel.busy) {
        if (seq != null || ctrl) { e.preventDefault(); this.promptSel.queue.push(() => this.onKeyDown(e)); }
        return;
      }
      if (this.promptKey(e, ctrl, alt, shift)) { e.preventDefault(); return; }
      if (ctrl && !alt && isLetter(e, 'C') && (shift || this.hasSelection())) { e.preventDefault(); this.copySelection(); return; }
      if ((ctrl && !alt && isLetter(e, 'V')) || (shift && !ctrl && !alt && e.key === 'Insert')) { e.preventDefault(); this.paste(); return; }
      if (shift && !ctrl && !alt && !this.vt.isAlt && (e.key === 'PageUp' || e.key === 'PageDown')) {
        e.preventDefault();
        this.scrollBy(e.key === 'PageUp' ? this.vt.rows - 1 : -(this.vt.rows - 1));
        return;
      }
      if (ctrl && shift && !alt && (e.key === 'Home' || e.key === 'End')) {
        e.preventDefault();
        this.scrollTo(e.key === 'Home' ? this.vt.ybase : 0);
        return;
      }
      if (ctrl && shift && !alt && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        this.scrollBy(e.key === 'ArrowUp' ? 1 : -1);
        return;
      }
      if (seq != null) { e.preventDefault(); this.userInput(seq); return; }
      if (ctrl && !alt && e.key.length === 1) e.preventDefault();
    }

    onMouseDown(e) {
      const ta = this.ta;
      this.promptSel.clear();
      this.claudeSelects = this.mouseReporting(e) && e.button === 0 && e.detail > 1;
      setTimeout(() => { if (document.activeElement !== ta && !(this.searchBar && this.searchBar.contains(document.activeElement))) this.focus(); }, 0);
      this.focus();
      if (e.button === 0 && e.ctrlKey && this.hover) {
        e.preventDefault();
        this.openLink(this.hover);
        return;
      }
      if (this.mouseReporting(e) && !this.dead) {
        e.preventDefault();
        const button = e.button === 1 ? 1 : e.button === 2 ? 2 : 0;
        this.mouseDown = button;
        this.lastMouseCell = this.sendMouse('down', button, e);
        const move = ev => {
          if (this.vt.modes.mouse < 1002) return;
          if (button === 0) this.claudeSelects = true;
          this.reportMotion(ev, button);
        };
        const up = ev => {
          window.removeEventListener('mousemove', move);
          window.removeEventListener('mouseup', up);
          this.sendMouse('up', button, ev);
          this.mouseDown = -1;
        };
        window.addEventListener('mousemove', move);
        window.addEventListener('mouseup', up);
        return;
      }
      if (e.button === 2) {
        e.preventDefault();
        if (this.hasSelection()) this.copySelection();
        else this.paste();
        return;
      }
      if (e.button !== 0) return;
      e.preventDefault();
      const cell = this.cellAt(e);
      const abs = this.absAt(cell);
      if (e.detail === 2) {
        const w = this.wordAt(cell);
        if (w) { this.sel = { a: w.a, b: w.b, block: false, word: true }; this.schedule(); }
        this.finishSelection();
        return;
      }
      if (e.detail >= 3) {
        const vt = this.vt;
        const ll = vt.logicalLine(vt.viewTop + cell.row);
        this.sel = { a: { line: vt.indexToAbs(ll.start), col: 0 }, b: { line: vt.indexToAbs(ll.end), col: vt.cols - 1 }, block: false, word: true };
        this.schedule();
        this.finishSelection();
        return;
      }
      if (e.shiftKey && this.sel) {
        this.sel.b = { line: abs, col: cell.col };
        this.schedule();
      } else {
        this.sel = null;
        this.selAnchor = { line: abs, col: cell.col, block: e.altKey };
        this.schedule();
      }
      this.selecting = true;
      this.hideHover();
      let autoScroll = null;
      const update = ev => {
        const c = this.cellAt(ev);
        if (!this.sel) {
          if (!this.selAnchor) return;
          const a = this.selAnchor;
          if (a.line === this.absAt(c) && a.col === c.col && c.rawRow === Math.max(0, Math.min(this.vt.rows - 1, c.rawRow))) return;
          this.sel = { a: { line: a.line, col: a.col }, b: { line: a.line, col: a.col }, block: a.block };
        }
        this.sel.b = { line: this.absAt(c), col: c.col };
        this.schedule();
      };
      const move = ev => {
        update(ev);
        const r = this.canvas.getBoundingClientRect();
        clearInterval(autoScroll);
        autoScroll = null;
        if (ev.clientY < r.top || ev.clientY > r.bottom) {
          const dir = ev.clientY < r.top ? 1 : -1;
          autoScroll = setInterval(() => { this.scrollBy(dir); update(ev); }, 50);
        }
      };
      const up = () => {
        clearInterval(autoScroll);
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', up);
        this.selecting = false;
        this.selAnchor = null;
        this.finishSelection();
      };
      window.addEventListener('mousemove', move);
      window.addEventListener('mouseup', up);
    }

    finishSelection() {
      if (this.opts.copyOnSelect && this.hasSelection()) {
        const text = this.selectionText();
        if (text) this.opts.api.clipWrite(text);
      }
    }

    reportMotion(e, button) {
      const cell = this.cellAt(e);
      if (this.lastMouseCell && this.lastMouseCell.col === cell.col && this.lastMouseCell.row === cell.row) return;
      this.lastMouseCell = cell;
      this.sendMouse('move', button, e);
    }

    onWheel(e) {
      e.preventDefault();
      if (e.ctrlKey) return;
      const vt = this.vt;
      const notch = e.deltaMode === 1 ? e.deltaY / 3 : e.deltaMode === 2 ? e.deltaY * 3 : e.deltaY / 100;
      if (this.mouseReporting(e) || (vt.isAlt && vt.modes.altScroll && !e.shiftKey)) {
        this.wheelAcc += notch;
        let n = Math.trunc(this.wheelAcc);
        if (!n) return;
        this.wheelAcc -= n;
        n = Math.max(-10, Math.min(10, n));
        for (let i = 0; i < Math.abs(n); i++) {
          if (this.mouseReporting(e)) this.sendMouse('down', n < 0 ? 64 : 65, e);
          else this.opts.onInput(n < 0 ? (vt.modes.appCursor ? '\x1bOA' : '\x1b[A') : (vt.modes.appCursor ? '\x1bOB' : '\x1b[B'), true);
        }
        return;
      }
      this.wheelAcc += notch * 3;
      const n = Math.trunc(this.wheelAcc);
      if (!n) return;
      this.wheelAcc -= n;
      this.scrollBy(-n);
    }

    setDead(dead) {
      this.dead = dead;
      if (dead) this.vt.modes.mouse = 0;
      this.updateCursorStyle();
    }

    dispose() {
      if (this.raf) cancelAnimationFrame(this.raf);
      this.el.remove();
    }
  }

  // Windows' clipboard history (Win+V) pastes with a Ctrl+V that has no physical key, so e.code is empty.
  function isLetter(e, letter) {
    return e.code ? e.code === 'Key' + letter : e.key.toUpperCase() === letter;
  }

  function parseCwd(v) {
    if (!v) return null;
    let p = v;
    const m = /^file:\/\/[^/]*\/(.*)$/i.exec(v);
    if (m) p = decodeURIComponent(m[1]);
    p = p.replace(/\//g, '\\');
    if (/^[A-Za-z]:/.test(p)) return p;
    return null;
  }

  window.TerminalView = TerminalView;
  window.findLinks = findLinks;
})();
