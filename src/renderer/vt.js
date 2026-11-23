// Terminal emulator core: VT parser and screen model. No DOM; also loaded by the Node tests.
(function (root) {
  'use strict';

  const WIDE = [
    [0x1100, 0x115F], [0x231A, 0x231B], [0x2329, 0x232A], [0x23E9, 0x23EC], [0x23F0, 0x23F0], [0x23F3, 0x23F3],
    [0x25FD, 0x25FE], [0x2614, 0x2615], [0x2648, 0x2653], [0x267F, 0x267F], [0x2693, 0x2693], [0x26A1, 0x26A1],
    [0x26AA, 0x26AB], [0x26BD, 0x26BE], [0x26C4, 0x26C5], [0x26CE, 0x26CE], [0x26D4, 0x26D4], [0x26EA, 0x26EA],
    [0x26F2, 0x26F3], [0x26F5, 0x26F5], [0x26FA, 0x26FA], [0x26FD, 0x26FD], [0x2705, 0x2705], [0x270A, 0x270B],
    [0x2728, 0x2728], [0x274C, 0x274C], [0x274E, 0x274E], [0x2753, 0x2755], [0x2757, 0x2757], [0x2795, 0x2797],
    [0x27B0, 0x27B0], [0x27BF, 0x27BF], [0x2B1B, 0x2B1C], [0x2B50, 0x2B50], [0x2B55, 0x2B55], [0x2E80, 0x303E],
    [0x3041, 0x33FF], [0x3400, 0x4DBF], [0x4E00, 0x9FFF], [0xA000, 0xA4CF], [0xA960, 0xA97F], [0xAC00, 0xD7A3],
    [0xF900, 0xFAFF], [0xFE10, 0xFE19], [0xFE30, 0xFE6F], [0xFF00, 0xFF60], [0xFFE0, 0xFFE6], [0x16FE0, 0x16FE4],
    [0x17000, 0x18AFF], [0x1B000, 0x1B2FF], [0x1F004, 0x1F004], [0x1F0CF, 0x1F0CF], [0x1F18E, 0x1F18E],
    [0x1F191, 0x1F19A], [0x1F200, 0x1F202], [0x1F210, 0x1F23B], [0x1F240, 0x1F248], [0x1F250, 0x1F251],
    [0x1F260, 0x1F265], [0x1F300, 0x1F320], [0x1F32D, 0x1F335], [0x1F337, 0x1F37C], [0x1F37E, 0x1F393],
    [0x1F3A0, 0x1F3CA], [0x1F3CF, 0x1F3D3], [0x1F3E0, 0x1F3F0], [0x1F3F4, 0x1F3F4], [0x1F3F8, 0x1F3FA],
    [0x1F400, 0x1F43E], [0x1F440, 0x1F440], [0x1F442, 0x1F4FC], [0x1F4FF, 0x1F53D], [0x1F54B, 0x1F54E],
    [0x1F550, 0x1F567], [0x1F57A, 0x1F57A], [0x1F595, 0x1F596], [0x1F5A4, 0x1F5A4], [0x1F5FB, 0x1F64F],
    [0x1F680, 0x1F6C5], [0x1F6CC, 0x1F6CC], [0x1F6D0, 0x1F6D2], [0x1F6D5, 0x1F6D7], [0x1F6DC, 0x1F6DF],
    [0x1F6EB, 0x1F6EC], [0x1F6F4, 0x1F6FC], [0x1F7E0, 0x1F7EB], [0x1F7F0, 0x1F7F0], [0x1F90C, 0x1F93A],
    [0x1F93C, 0x1F945], [0x1F947, 0x1F9FF], [0x1FA70, 0x1FAFF], [0x20000, 0x2FFFD], [0x30000, 0x3FFFD],
  ];
  const ZERO = [
    [0x0300, 0x036F], [0x0483, 0x0489], [0x0591, 0x05BD], [0x05BF, 0x05BF], [0x05C1, 0x05C2], [0x05C4, 0x05C5],
    [0x05C7, 0x05C7], [0x0610, 0x061A], [0x064B, 0x065F], [0x0670, 0x0670], [0x06D6, 0x06DC], [0x06DF, 0x06E4],
    [0x06E7, 0x06E8], [0x06EA, 0x06ED], [0x0E31, 0x0E31], [0x0E34, 0x0E3A], [0x0E47, 0x0E4E], [0x1160, 0x11FF],
    [0x1AB0, 0x1AFF], [0x1DC0, 0x1DFF], [0x200B, 0x200F], [0x2028, 0x202E], [0x2060, 0x2064], [0x20D0, 0x20FF],
    [0xFE00, 0xFE0F], [0xFE20, 0xFE2F], [0xFEFF, 0xFEFF], [0x1F3FB, 0x1F3FF], [0xE0000, 0xE007F], [0xE0100, 0xE01EF],
  ];

  function inRanges(cp, ranges) {
    let lo = 0, hi = ranges.length - 1;
    if (cp < ranges[0][0] || cp > ranges[hi][1]) return false;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cp > ranges[mid][1]) lo = mid + 1;
      else if (cp < ranges[mid][0]) hi = mid - 1;
      else return true;
    }
    return false;
  }

  function wcwidth(cp) {
    if (cp < 0x300) return 1;
    if (inRanges(cp, ZERO)) return 0;
    if (cp >= 0x1100 && inRanges(cp, WIDE)) return 2;
    return 1;
  }

  const F = {
    BOLD: 1, DIM: 2, ITALIC: 4, UNDERLINE: 8, BLINK: 16, INVERSE: 32, HIDDEN: 64, STRIKE: 128,
    WIDE: 256, WIDE_CONT: 512, DUNDERLINE: 1024, CURLY: 2048, OVERLINE: 4096,
  };
  const STYLE_MASK = ~(F.WIDE | F.WIDE_CONT) & 0xFFFF;
  const COLOR_PALETTE = 0x1000000;
  const COLOR_RGB = 0x2000000;

  const DEC_GRAPHICS = {
    '_': ' ', '`': '◆', 'a': '▒', 'b': '␉', 'c': '␌', 'd': '␍', 'e': '␊', 'f': '°', 'g': '±', 'h': '␤', 'i': '␋',
    'j': '┘', 'k': '┐', 'l': '┌', 'm': '└', 'n': '┼', 'o': '⎺', 'p': '⎻', 'q': '─', 'r': '⎼', 's': '⎽', 't': '├',
    'u': '┤', 'v': '┴', 'w': '┬', 'x': '│', 'y': '≤', 'z': '≥', '{': 'π', '|': '≠', '}': '£', '~': '·',
  };

  class Row {
    constructor(cols, bg) {
      this.n = cols;
      this.ch = new Array(cols).fill(' ');
      this.fg = new Uint32Array(cols);
      this.bg = new Uint32Array(cols);
      this.fl = new Uint16Array(cols);
      this.ln = new Uint16Array(cols);
      if (bg) this.bg.fill(bg);
      this.wrapped = false;
      this.v = 0;
    }

    ensure(cols) {
      if (cols <= this.n) return;
      const grow = (Old) => { const a = new Old.constructor(cols); a.set(Old); return a; };
      for (let i = this.n; i < cols; i++) this.ch.push(' ');
      this.fg = grow(this.fg);
      this.bg = grow(this.bg);
      this.fl = grow(this.fl);
      this.ln = grow(this.ln);
      this.n = cols;
    }

    blank(from, to, bg) {
      for (let i = from; i < to; i++) {
        this.ch[i] = ' ';
        this.fg[i] = 0;
        this.bg[i] = bg;
        this.fl[i] = 0;
        this.ln[i] = 0;
      }
      this.v++;
    }

    copyCell(to, from) {
      this.ch[to] = this.ch[from];
      this.fg[to] = this.fg[from];
      this.bg[to] = this.bg[from];
      this.fl[to] = this.fl[from];
      this.ln[to] = this.ln[from];
    }

    isBlank(cols) {
      for (let i = 0; i < cols; i++) if (this.ch[i] !== ' ' || this.bg[i] !== 0) return false;
      return true;
    }
  }

  class Buffer {
    constructor(cols, rows, scrollback) {
      this.lines = [];
      for (let i = 0; i < rows; i++) this.lines.push(new Row(cols, 0));
      this.scrollback = scrollback;
      this.x = 0;
      this.y = 0;
      this.top = 0;
      this.bottom = rows - 1;
      this.wrapPending = false;
      this.saved = null;
      this.trimmed = 0;
    }
  }

  class VTerm {
    constructor(opts) {
      opts = opts || {};
      this.cols = Math.max(2, opts.cols || 80);
      this.rows = Math.max(1, opts.rows || 24);
      this.scrollbackMax = opts.scrollback == null ? 10000 : opts.scrollback;
      this.colors = opts.colors || { fg: '#d4d4d4', bg: '#1e1e1e', cursor: '#d4d4d4' };
      this.cellSize = opts.cellSize || (() => ({ width: 9, height: 18 }));
      this.out = opts.onResponse || (() => {});
      this.ev = opts.onEvent || (() => {});

      this.main = new Buffer(this.cols, this.rows, this.scrollbackMax);
      this.alt = new Buffer(this.cols, this.rows, 0);
      this.buf = this.main;
      this.scrollOffset = 0;
      this.links = [null];
      this.linkIds = new Map();
      this.title = '';
      this.resetState();

      this.state = 0;
      this.params = [];
      this.cur = [];
      this.prefix = '';
      this.inter = '';
      this.oscBuf = '';
      this.strKind = '';
      this.pendingHigh = '';
      this.version = 0;
    }

    resetState() {
      this.attr = { fg: 0, bg: 0, fl: 0, ln: 0 };
      this.modes = {
        appCursor: false, appKeypad: false, autowrap: true, origin: false, insert: false, lnm: false,
        cursorVisible: true, cursorStyle: 0, bracketedPaste: false, mouse: 0, mouseSgr: false,
        focus: false, sync: false, altScroll: true,
      };
      this.syncSince = 0;
      this.charsets = ['B', 'B'];
      this.gl = 0;
      this.tabs = this.makeTabs(this.cols);
      this.main.top = 0; this.main.bottom = this.rows - 1;
      this.alt.top = 0; this.alt.bottom = this.rows - 1;
    }

    makeTabs(cols) {
      const t = new Uint8Array(cols);
      for (let i = 8; i < cols; i += 8) t[i] = 1;
      return t;
    }

    get isAlt() { return this.buf === this.alt; }
    get ybase() { return this.buf.lines.length - this.rows; }
    row(y) { return this.buf.lines[this.ybase + y]; }

    // ---------------------------------------------------------------- parser

    write(data) {
      if (this.pendingHigh) { data = this.pendingHigh + data; this.pendingHigh = ''; }
      const len = data.length;
      let i = 0;
      while (i < len) {
        let c = data.charCodeAt(i);
        if (this.state === 0) {
          if (c >= 0x20 && c !== 0x7f) {
            if (c >= 0xD800 && c <= 0xDBFF) {
              if (i + 1 >= len) { this.pendingHigh = data[i]; break; }
              const lo = data.charCodeAt(i + 1);
              if (lo >= 0xDC00 && lo <= 0xDFFF) { c = ((c - 0xD800) << 10) + (lo - 0xDC00) + 0x10000; i++; }
            }
            this.print(c);
            i++;
            continue;
          }
        }
        this.step(c, data, i);
        i++;
      }
      this.version++;
    }

    step(c, data, i) {
      if (this.state >= 4 && this.state <= 6) { this.stringByte(c, data, i); return; }
      if (c === 0x1b) { this.state = 1; this.inter = ''; return; }
      if (c === 0x18 || c === 0x1a) { this.state = 0; return; }
      if (c < 0x20) { this.control(c); return; }
      switch (this.state) {
        case 1:
          if (c >= 0x20 && c <= 0x2f) { this.inter += String.fromCharCode(c); return; }
          this.state = 0;
          this.escDispatch(String.fromCharCode(c));
          return;
        case 2: this.csiByte(c); return;
        case 3:
          if (c >= 0x40 && c <= 0x7e) this.state = 0;
          return;
      }
    }

    // OSC (4), DCS (5) and SOS/PM/APC (6) strings, terminated by BEL or ESC \.
    stringByte(c, data, i) {
      if (this.strEsc) {
        this.strEsc = false;
        if (c === 0x5c) { this.finishString(); this.state = 0; return; }
        this.finishString();
        this.state = 1; this.inter = '';
        this.step(c, data, i);
        return;
      }
      if (c === 0x1b) { this.strEsc = true; return; }
      if (c === 0x07 && this.state === 4) { this.finishString(); this.state = 0; return; }
      if (c === 0x18 || c === 0x1a) { this.oscBuf = ''; this.state = 0; return; }
      if (this.oscBuf.length < 4 * 1024 * 1024) this.oscBuf += String.fromCharCode(c);
    }

    finishString() {
      const s = this.oscBuf;
      this.oscBuf = '';
      if (this.state === 4) this.osc(s);
    }

    control(c) {
      const b = this.buf;
      switch (c) {
        case 0x07: this.ev('bell'); break;
        case 0x08:
          if (b.wrapPending) b.wrapPending = false;
          else if (b.x > 0) b.x--;
          break;
        case 0x09: this.tabForward(1); break;
        case 0x0a: case 0x0b: case 0x0c:
          this.index();
          if (this.modes.lnm) b.x = 0;
          break;
        case 0x0d: b.x = 0; b.wrapPending = false; break;
        case 0x0e: this.gl = 1; break;
        case 0x0f: this.gl = 0; break;
      }
    }

    csiByte(c) {
      if (c >= 0x30 && c <= 0x3f) {
        if (this.inter) { this.state = 3; return; }
        if (c >= 0x3c) {
          if (this.params.length === 0 && this.cur.length === 0 && !this.numStarted && !this.prefix) this.prefix = String.fromCharCode(c);
          else this.state = 3;
          return;
        }
        if (c === 0x3b) { this.pushParam(); return; }
        if (c === 0x3a) { this.cur.push(this.num); this.num = -1; this.numStarted = true; return; }
        this.num = (this.num < 0 ? 0 : this.num) * 10 + (c - 0x30);
        if (this.num > 99999) this.num = 99999;
        this.numStarted = true;
        return;
      }
      if (c >= 0x20 && c <= 0x2f) { this.inter += String.fromCharCode(c); return; }
      if (c >= 0x40 && c <= 0x7e) {
        if (this.numStarted || this.params.length) this.pushParam();
        this.state = 0;
        if (this.params.length <= 32) this.csiDispatch(String.fromCharCode(c));
        return;
      }
      this.state = 3;
    }

    pushParam() {
      if (this.cur.length) { this.cur.push(this.num); this.params.push(this.cur); }
      else this.params.push(this.num);
      this.cur = [];
      this.num = -1;
      this.numStarted = false;
    }

    escDispatch(f) {
      const inter = this.inter;
      if (inter === '') {
        switch (f) {
          case '[': this.state = 2; this.params = []; this.cur = []; this.num = -1; this.numStarted = false; this.prefix = ''; this.inter = ''; return;
          case ']': this.state = 4; this.oscBuf = ''; this.strEsc = false; return;
          case 'P': this.state = 5; this.oscBuf = ''; this.strEsc = false; return;
          case 'X': case '^': case '_': this.state = 6; this.oscBuf = ''; this.strEsc = false; return;
          case '7': this.saveCursor(); return;
          case '8': this.restoreCursor(); return;
          case 'D': this.index(); return;
          case 'E': this.buf.x = 0; this.index(); return;
          case 'H': this.tabs[this.buf.x] = 1; return;
          case 'M': this.reverseIndex(); return;
          case 'c': this.fullReset(); return;
          case '=': this.modes.appKeypad = true; return;
          case '>': this.modes.appKeypad = false; return;
          case '\\': return;
        }
        return;
      }
      if (inter === '(' || inter === ')') { this.charsets[inter === '(' ? 0 : 1] = f; return; }
      if (inter === '#' && f === '8') {
        for (let y = 0; y < this.rows; y++) {
          const r = this.row(y);
          for (let x = 0; x < this.cols; x++) { r.ch[x] = 'E'; r.fg[x] = 0; r.bg[x] = 0; r.fl[x] = 0; r.ln[x] = 0; }
          r.v++;
        }
      }
    }

    p(i, def) {
      const v = this.params[i];
      const n = Array.isArray(v) ? v[0] : v;
      return n == null || n < 0 ? def : n;
    }
    p1(i) { const n = this.p(i, 1); return n === 0 ? 1 : n; }

    csiDispatch(f) {
      const b = this.buf;
      const pre = this.prefix;
      const inter = this.inter;

      if (pre === '?') {
        if (inter === '' && (f === 'h' || f === 'l')) { for (let k = 0; k < Math.max(1, this.params.length); k++) this.decMode(this.p(k, 0), f === 'h'); return; }
        if (inter === '$' && f === 'p') { this.reportDecMode(this.p(0, 0)); return; }
        if (inter === '' && f === 'J') { this.eraseDisplay(this.p(0, 0)); return; }
        if (inter === '' && f === 'K') { this.eraseLine(this.p(0, 0)); return; }
        if (inter === '' && f === 'n' && this.p(0, 0) === 6) { this.out('\x1b[?' + this.reportY() + ';' + (b.x + 1) + 'R'); return; }
        return;
      }
      if (pre === '>') {
        if (f === 'c') this.out('\x1b[>0;10;1c');
        else if (f === 'q') this.out('\x1bP>|ClaudeTerminal(1.0)\x1b\\');
        return;
      }
      if (pre !== '') return;

      if (inter === ' ') {
        if (f === 'q') { this.modes.cursorStyle = this.p(0, 0); this.ev('cursor'); }
        return;
      }
      if (inter === '!') { if (f === 'p') this.softReset(); return; }
      if (inter === '$') { if (f === 'p') this.out('\x1b[' + this.p(0, 0) + ';0$y'); return; }
      if (inter !== '') return;

      switch (f) {
        case '@': this.insertChars(this.p1(0)); break;
        case 'A': this.cursorUp(this.p1(0)); break;
        case 'B': case 'e': this.cursorDown(this.p1(0)); break;
        case 'C': case 'a': this.moveTo(b.x + this.p1(0), b.y); break;
        case 'D': this.moveTo(Math.min(b.x, this.cols - 1) - this.p1(0), b.y); break;
        case 'E': this.cursorDown(this.p1(0)); b.x = 0; break;
        case 'F': this.cursorUp(this.p1(0)); b.x = 0; break;
        case 'G': case '`': this.moveTo(this.p1(0) - 1, b.y); break;
        case 'H': case 'f': this.cup(this.p1(0) - 1, this.p1(1) - 1); break;
        case 'I': this.tabForward(this.p1(0)); break;
        case 'J': this.eraseDisplay(this.p(0, 0)); break;
        case 'K': this.eraseLine(this.p(0, 0)); break;
        case 'L': this.insertLines(this.p1(0)); break;
        case 'M': this.deleteLines(this.p1(0)); break;
        case 'P': this.deleteChars(this.p1(0)); break;
        case 'S': this.scrollUp(this.p1(0)); break;
        case 'T': if (this.params.length <= 1) this.scrollDown(this.p1(0)); break;
        case 'X': this.eraseChars(this.p1(0)); break;
        case 'Z': this.tabBackward(this.p1(0)); break;
        case 'b': this.repeatLast(this.p1(0)); break;
        case 'c': if (this.p(0, 0) === 0) this.out('\x1b[?62;22c'); break;
        case 'd': this.cup(this.p1(0) - 1, 0, true); break;
        case 'g': { const m = this.p(0, 0); if (m === 0) this.tabs[b.x] = 0; else if (m === 3) this.tabs.fill(0); break; }
        case 'h': case 'l': for (let k = 0; k < Math.max(1, this.params.length); k++) this.ansiMode(this.p(k, 0), f === 'h'); break;
        case 'm': this.sgr(); break;
        case 'n': {
          const m = this.p(0, 0);
          if (m === 5) this.out('\x1b[0n');
          else if (m === 6) this.out('\x1b[' + this.reportY() + ';' + (Math.min(b.x, this.cols - 1) + 1) + 'R');
          break;
        }
        case 'r': {
          const top = this.p1(0) - 1;
          const bottom = Math.min(this.p(1, this.rows) || this.rows, this.rows) - 1;
          if (top < bottom) { b.top = top; b.bottom = bottom; this.cup(0, 0); }
          break;
        }
        case 's': this.saveCursor(); break;
        case 'u': if (this.params.length === 0) this.restoreCursor(); break;
        case 't': this.windowOp(this.p(0, 0)); break;
      }
    }

    reportY() { return this.buf.y + 1 - (this.modes.origin ? this.buf.top : 0); }

    windowOp(op) {
      const cs = this.cellSize();
      if (op === 18) this.out('\x1b[8;' + this.rows + ';' + this.cols + 't');
      else if (op === 14) this.out('\x1b[4;' + Math.round(cs.height * this.rows) + ';' + Math.round(cs.width * this.cols) + 't');
      else if (op === 16) this.out('\x1b[6;' + Math.round(cs.height) + ';' + Math.round(cs.width) + 't');
    }

    decMode(mode, on) {
      const m = this.modes;
      switch (mode) {
        case 1: m.appCursor = on; break;
        case 6: m.origin = on; this.cup(0, 0); break;
        case 7: m.autowrap = on; break;
        case 25: m.cursorVisible = on; this.ev('cursor'); break;
        case 47: case 1047: this.setAlt(on, false, mode === 1047); break;
        case 1049: this.setAlt(on, true, true); break;
        case 1048: if (on) this.saveCursor(); else this.restoreCursor(); break;
        case 9: case 1000: case 1002: case 1003:
          m.mouse = on ? mode : (m.mouse === mode ? 0 : m.mouse);
          this.ev('mouse');
          break;
        case 1006: m.mouseSgr = on; break;
        case 1004: m.focus = on; break;
        case 1007: m.altScroll = on; break;
        case 2004: m.bracketedPaste = on; break;
        case 2026:
          m.sync = on;
          this.syncSince = on ? Date.now() : 0;
          if (!on) this.ev('sync-end');
          break;
      }
    }

    reportDecMode(mode) {
      const m = this.modes;
      const map = {
        1: m.appCursor, 6: m.origin, 7: m.autowrap, 25: m.cursorVisible, 1049: this.isAlt, 1047: this.isAlt, 47: this.isAlt,
        1000: m.mouse === 1000, 1002: m.mouse === 1002, 1003: m.mouse === 1003, 1006: m.mouseSgr, 1004: m.focus,
        2004: m.bracketedPaste, 2026: m.sync, 1007: m.altScroll,
      };
      const state = mode in map ? (map[mode] ? 1 : 2) : 0;
      this.out('\x1b[?' + mode + ';' + state + '$y');
    }

    ansiMode(mode, on) {
      if (mode === 4) this.modes.insert = on;
      else if (mode === 20) this.modes.lnm = on;
    }

    setAlt(on, saveRestore, clear) {
      if (on === this.isAlt) {
        if (on && clear) this.clearBuffer(this.alt);
        return;
      }
      if (on) {
        if (saveRestore) this.saveCursor();
        const x = this.buf.x, y = this.buf.y;
        this.buf = this.alt;
        if (clear) this.clearBuffer(this.alt);
        this.alt.x = x; this.alt.y = y;
        this.alt.top = 0; this.alt.bottom = this.rows - 1;
      } else {
        if (clear) this.clearBuffer(this.alt);
        this.buf = this.main;
        if (saveRestore) this.restoreCursor();
      }
      this.scrollOffset = 0;
      this.ev('buffer');
    }

    clearBuffer(b) {
      for (const r of b.lines) { r.blank(0, r.n, 0); r.wrapped = false; }
    }

    saveCursor() {
      const b = this.buf;
      b.saved = { x: b.x, y: b.y, attr: Object.assign({}, this.attr), origin: this.modes.origin, wrap: b.wrapPending, charsets: this.charsets.slice(), gl: this.gl };
    }

    restoreCursor() {
      const b = this.buf;
      const s = b.saved;
      if (!s) { b.x = 0; b.y = 0; b.wrapPending = false; return; }
      b.x = Math.min(s.x, this.cols - 1);
      b.y = Math.min(s.y, this.rows - 1);
      this.attr = Object.assign({}, s.attr);
      this.modes.origin = s.origin;
      b.wrapPending = s.wrap && b.x === this.cols - 1;
      this.charsets = s.charsets.slice();
      this.gl = s.gl;
    }

    softReset() {
      const m = this.modes;
      m.cursorVisible = true; m.origin = false; m.autowrap = true; m.insert = false; m.appCursor = false; m.appKeypad = false;
      this.attr = { fg: 0, bg: 0, fl: 0, ln: 0 };
      this.buf.top = 0; this.buf.bottom = this.rows - 1;
      this.charsets = ['B', 'B']; this.gl = 0;
      this.buf.saved = null;
    }

    fullReset() {
      this.main = new Buffer(this.cols, this.rows, this.scrollbackMax);
      this.alt = new Buffer(this.cols, this.rows, 0);
      this.buf = this.main;
      this.scrollOffset = 0;
      this.resetState();
      this.links = [null];
      this.linkIds = new Map();
      this.ev('buffer');
      this.ev('mouse');
      this.ev('cursor');
    }

    // ---------------------------------------------------------------- SGR

    sgr() {
      const ps = this.params.length ? this.params : [0];
      const a = this.attr;
      for (let i = 0; i < ps.length; i++) {
        const raw = ps[i];
        if (Array.isArray(raw)) {
          const n = raw[0];
          if (n === 38 || n === 48 || n === 58) {
            const color = this.extColor(raw.slice(1), true);
            if (n === 38) a.fg = color; else if (n === 48) a.bg = color;
          } else if (n === 4) {
            a.fl &= ~(F.UNDERLINE | F.DUNDERLINE | F.CURLY);
            const s = raw[1] < 0 ? 1 : raw[1];
            if (s === 1 || s === 4 || s === 5) a.fl |= F.UNDERLINE;
            else if (s === 2) a.fl |= F.DUNDERLINE;
            else if (s === 3) a.fl |= F.CURLY;
          }
          continue;
        }
        const n = raw < 0 ? 0 : raw;
        if (n === 0) { a.fg = 0; a.bg = 0; a.fl = 0; }
        else if (n === 1) a.fl |= F.BOLD;
        else if (n === 2) a.fl |= F.DIM;
        else if (n === 3) a.fl |= F.ITALIC;
        else if (n === 4) { a.fl &= ~(F.DUNDERLINE | F.CURLY); a.fl |= F.UNDERLINE; }
        else if (n === 5 || n === 6) a.fl |= F.BLINK;
        else if (n === 7) a.fl |= F.INVERSE;
        else if (n === 8) a.fl |= F.HIDDEN;
        else if (n === 9) a.fl |= F.STRIKE;
        else if (n === 21) { a.fl &= ~(F.UNDERLINE | F.CURLY); a.fl |= F.DUNDERLINE; }
        else if (n === 22) a.fl &= ~(F.BOLD | F.DIM);
        else if (n === 23) a.fl &= ~F.ITALIC;
        else if (n === 24) a.fl &= ~(F.UNDERLINE | F.DUNDERLINE | F.CURLY);
        else if (n === 25) a.fl &= ~F.BLINK;
        else if (n === 27) a.fl &= ~F.INVERSE;
        else if (n === 28) a.fl &= ~F.HIDDEN;
        else if (n === 29) a.fl &= ~F.STRIKE;
        else if (n >= 30 && n <= 37) a.fg = COLOR_PALETTE | (n - 30);
        else if (n === 38 || n === 48 || n === 58) {
          const rest = [];
          for (let k = i + 1; k < ps.length; k++) rest.push(Array.isArray(ps[k]) ? ps[k][0] : ps[k]);
          const mode = rest[0];
          const used = mode === 5 ? 2 : mode === 2 ? 4 : 1;
          const color = this.extColor(rest, false);
          if (n === 38) a.fg = color; else if (n === 48) a.bg = color;
          i += used;
        }
        else if (n === 39) a.fg = 0;
        else if (n >= 40 && n <= 47) a.bg = COLOR_PALETTE | (n - 40);
        else if (n === 49) a.bg = 0;
        else if (n === 53) a.fl |= F.OVERLINE;
        else if (n === 55) a.fl &= ~F.OVERLINE;
        else if (n >= 90 && n <= 97) a.fg = COLOR_PALETTE | (n - 90 + 8);
        else if (n >= 100 && n <= 107) a.bg = COLOR_PALETTE | (n - 100 + 8);
      }
    }

    extColor(v, colon) {
      const c = (k) => { const n = v[k]; return n == null || n < 0 ? 0 : Math.min(255, n); };
      if (v[0] === 5) return COLOR_PALETTE | c(1);
      if (v[0] === 2) {
        // The colon form may carry a colour-space id before r:g:b.
        const off = colon && v.length >= 5 ? 2 : 1;
        return COLOR_RGB | (c(off) << 16) | (c(off + 1) << 8) | c(off + 2);
      }
      return 0;
    }

    // ---------------------------------------------------------------- OSC

    osc(s) {
      const semi = s.indexOf(';');
      const code = semi < 0 ? s : s.slice(0, semi);
      const arg = semi < 0 ? '' : s.slice(semi + 1);
      switch (code) {
        case '0': case '2': this.title = arg; this.ev('title', arg); break;
        case '7': this.ev('cwd', arg); break;
        case '8': {
          const k = arg.indexOf(';');
          const uri = k < 0 ? '' : arg.slice(k + 1);
          if (!uri) { this.attr.ln = 0; break; }
          let id = this.linkIds.get(uri);
          if (id == null) {
            if (this.links.length >= 65535) { this.links = [null]; this.linkIds.clear(); }
            id = this.links.length;
            this.links.push(uri);
            this.linkIds.set(uri, id);
          }
          this.attr.ln = id;
          break;
        }
        case '9': {
          if (arg.startsWith('4;')) {
            const parts = arg.split(';');
            this.ev('progress', { state: +parts[1] || 0, value: +parts[2] || 0 });
          } else if (arg.startsWith('9;')) {
            this.ev('cwd', arg.slice(2).replace(/^"|"$/g, ''));
          } else {
            this.ev('notify', { title: '', body: arg });
          }
          break;
        }
        case '777': {
          const parts = arg.split(';');
          if (parts[0] === 'notify') this.ev('notify', { title: parts[1] || '', body: parts.slice(2).join(';') });
          break;
        }
        case '10': case '11': case '12':
          if (arg === '?') {
            const color = code === '10' ? this.colors.fg : code === '11' ? this.colors.bg : this.colors.cursor;
            this.out('\x1b]' + code + ';' + toXColor(color) + '\x1b\\');
          }
          break;
        case '52': {
          const k = arg.indexOf(';');
          const payload = k < 0 ? '' : arg.slice(k + 1);
          if (payload && payload !== '?') this.ev('clipboard', payload);
          break;
        }
      }
    }

    // ---------------------------------------------------------------- printing

    print(cp) {
      const b = this.buf;
      if (cp < 0x7f && this.charsets[this.gl] === '0') {
        const m = DEC_GRAPHICS[String.fromCharCode(cp)];
        if (m) cp = m.codePointAt(0);
      }
      const w = wcwidth(cp);
      const ch = String.fromCodePoint(cp);
      this.lastChar = cp;
      if (w === 0) {
        let x = b.wrapPending ? this.cols - 1 : b.x - 1;
        if (x < 0) return;
        const r = this.row(b.y);
        if ((r.fl[x] & F.WIDE_CONT) && x > 0) x--;
        r.ch[x] += ch;
        r.v++;
        return;
      }
      if (b.wrapPending && this.modes.autowrap) this.wrapLine();
      if (w === 2 && b.x >= this.cols - 1) {
        if (this.modes.autowrap) {
          const r = this.row(b.y);
          this.cleanWide(r, b.x, 1);
          r.blank(b.x, this.cols, this.attr.bg);
          this.wrapLine();
        } else {
          b.x = this.cols - 2;
        }
      }
      const r = this.row(b.y);
      const x = b.x;
      if (this.modes.insert) this.shiftRight(r, x, w);
      this.cleanWide(r, x, w);
      const a = this.attr;
      r.ch[x] = ch; r.fg[x] = a.fg; r.bg[x] = a.bg; r.fl[x] = (a.fl & STYLE_MASK) | (w === 2 ? F.WIDE : 0); r.ln[x] = a.ln;
      if (w === 2) { r.ch[x + 1] = ''; r.fg[x + 1] = a.fg; r.bg[x + 1] = a.bg; r.fl[x + 1] = (a.fl & STYLE_MASK) | F.WIDE_CONT; r.ln[x + 1] = a.ln; }
      r.v++;
      b.x += w;
      if (b.x >= this.cols) { b.x = this.cols - 1; b.wrapPending = this.modes.autowrap; }
    }

    repeatLast(n) {
      if (this.lastChar == null) return;
      for (let i = 0; i < Math.min(n, 65535); i++) this.print(this.lastChar);
    }

    // Overwriting half of a wide character must blank its other half.
    cleanWide(r, x, w) {
      if (x > 0 && (r.fl[x] & F.WIDE_CONT)) { r.ch[x - 1] = ' '; r.fl[x - 1] &= ~F.WIDE; }
      const end = x + w - 1;
      if (end + 1 < this.cols && (r.fl[end] & F.WIDE)) { r.ch[end + 1] = ' '; r.fl[end + 1] &= ~F.WIDE_CONT; }
      if (end + 1 < r.n && (r.fl[end + 1] & F.WIDE_CONT) && !(r.fl[end] & F.WIDE)) { r.ch[end + 1] = ' '; r.fl[end + 1] &= ~F.WIDE_CONT; }
    }

    wrapLine() {
      const b = this.buf;
      b.wrapPending = false;
      b.x = 0;
      this.index();
      this.row(b.y).wrapped = true;
    }

    // ---------------------------------------------------------------- cursor and scrolling

    index() {
      const b = this.buf;
      b.wrapPending = false;
      if (b.y === b.bottom) this.scrollUp(1);
      else if (b.y < this.rows - 1) b.y++;
    }

    reverseIndex() {
      const b = this.buf;
      b.wrapPending = false;
      if (b.y === b.top) this.scrollDown(1);
      else if (b.y > 0) b.y--;
    }

    newRow() { return new Row(this.cols, this.attr.bg); }

    scrollUp(n) {
      const b = this.buf;
      n = Math.min(n, b.bottom - b.top + 1);
      const base = this.ybase;
      if (b === this.main && b.top === 0 && b.bottom === this.rows - 1) {
        for (let i = 0; i < n; i++) b.lines.push(this.newRow());
        let trimmed = 0;
        const excess = b.lines.length - this.rows - this.scrollbackMax;
        if (excess > 0) { b.lines.splice(0, excess); b.trimmed += excess; trimmed = excess; }
        if (this.scrollOffset > 0) this.scrollOffset = Math.min(this.scrollOffset + n, this.ybase);
        if (trimmed) this.ev('trim', trimmed);
      } else {
        for (let i = 0; i < n; i++) {
          b.lines.splice(base + b.top, 1);
          b.lines.splice(base + b.bottom, 0, this.newRow());
        }
      }
    }

    scrollDown(n) {
      const b = this.buf;
      n = Math.min(n, b.bottom - b.top + 1);
      const base = this.ybase;
      for (let i = 0; i < n; i++) {
        b.lines.splice(base + b.bottom, 1);
        b.lines.splice(base + b.top, 0, this.newRow());
      }
    }

    moveTo(x, y) {
      const b = this.buf;
      b.x = Math.max(0, Math.min(this.cols - 1, x));
      b.y = Math.max(0, Math.min(this.rows - 1, y));
      b.wrapPending = false;
    }

    cup(row, col, keepX) {
      const b = this.buf;
      let y = row;
      let minY = 0, maxY = this.rows - 1;
      if (this.modes.origin) { y += b.top; minY = b.top; maxY = b.bottom; }
      b.y = Math.max(minY, Math.min(maxY, y));
      b.x = Math.max(0, Math.min(this.cols - 1, keepX ? b.x : col));
      b.wrapPending = false;
    }

    cursorUp(n) {
      const b = this.buf;
      const limit = b.y >= b.top ? b.top : 0;
      b.y = Math.max(limit, b.y - n);
      b.wrapPending = false;
    }

    cursorDown(n) {
      const b = this.buf;
      const limit = b.y <= b.bottom ? b.bottom : this.rows - 1;
      b.y = Math.min(limit, b.y + n);
      b.wrapPending = false;
    }

    tabForward(n) {
      const b = this.buf;
      let x = b.x;
      while (n-- > 0) {
        x++;
        while (x < this.cols - 1 && !this.tabs[x]) x++;
        if (x >= this.cols - 1) { x = this.cols - 1; break; }
      }
      b.x = x;
      b.wrapPending = false;
    }

    tabBackward(n) {
      const b = this.buf;
      let x = b.x;
      while (n-- > 0 && x > 0) {
        x--;
        while (x > 0 && !this.tabs[x]) x--;
      }
      b.x = x;
      b.wrapPending = false;
    }

    // ---------------------------------------------------------------- editing

    clearCells(r, from, to) {
      from = Math.max(0, from);
      to = Math.min(this.cols, to);
      if (from >= to) return;
      if (from > 0 && (r.fl[from] & F.WIDE_CONT)) { r.ch[from - 1] = ' '; r.fl[from - 1] &= ~F.WIDE; }
      if (to < this.cols && (r.fl[to] & F.WIDE_CONT)) { r.ch[to] = ' '; r.fl[to] &= ~F.WIDE_CONT; }
      r.blank(from, to, this.attr.bg);
    }

    eraseDisplay(mode) {
      const b = this.buf;
      if (mode === 0) {
        this.clearCells(this.row(b.y), b.x, this.cols);
        for (let y = b.y + 1; y < this.rows; y++) { const r = this.row(y); this.clearCells(r, 0, this.cols); r.wrapped = false; }
      } else if (mode === 1) {
        for (let y = 0; y < b.y; y++) { const r = this.row(y); this.clearCells(r, 0, this.cols); r.wrapped = false; }
        this.clearCells(this.row(b.y), 0, b.x + 1);
      } else if (mode === 2) {
        for (let y = 0; y < this.rows; y++) { const r = this.row(y); this.clearCells(r, 0, this.cols); r.wrapped = false; }
      } else if (mode === 3 && b === this.main) {
        const n = this.ybase;
        if (n > 0) { b.lines.splice(0, n); b.trimmed += n; this.scrollOffset = 0; this.ev('trim', n); }
      }
      b.wrapPending = false;
    }

    eraseLine(mode) {
      const b = this.buf;
      const r = this.row(b.y);
      if (mode === 0) this.clearCells(r, b.x, this.cols);
      else if (mode === 1) this.clearCells(r, 0, b.x + 1);
      else if (mode === 2) this.clearCells(r, 0, this.cols);
      b.wrapPending = false;
    }

    eraseChars(n) {
      const b = this.buf;
      this.clearCells(this.row(b.y), b.x, b.x + n);
      b.wrapPending = false;
    }

    shiftRight(r, x, n) {
      for (let i = this.cols - 1; i >= x + n; i--) r.copyCell(i, i - n);
      if ((r.fl[this.cols - 1] & F.WIDE)) { r.ch[this.cols - 1] = ' '; r.fl[this.cols - 1] &= ~F.WIDE; }
    }

    insertChars(n) {
      const b = this.buf;
      const r = this.row(b.y);
      n = Math.min(n, this.cols - b.x);
      if (r.fl[b.x] & F.WIDE_CONT) { r.ch[b.x - 1] = ' '; r.fl[b.x - 1] &= ~F.WIDE; r.ch[b.x] = ' '; r.fl[b.x] &= ~F.WIDE_CONT; }
      this.shiftRight(r, b.x, n);
      r.blank(b.x, b.x + n, this.attr.bg);
      b.wrapPending = false;
    }

    deleteChars(n) {
      const b = this.buf;
      const r = this.row(b.y);
      n = Math.min(n, this.cols - b.x);
      if (r.fl[b.x] & F.WIDE_CONT) { r.ch[b.x - 1] = ' '; r.fl[b.x - 1] &= ~F.WIDE; }
      for (let i = b.x; i < this.cols - n; i++) r.copyCell(i, i + n);
      r.blank(this.cols - n, this.cols, this.attr.bg);
      if (r.fl[b.x] & F.WIDE_CONT) { r.ch[b.x] = ' '; r.fl[b.x] &= ~F.WIDE_CONT; }
      b.wrapPending = false;
    }

    insertLines(n) {
      const b = this.buf;
      if (b.y < b.top || b.y > b.bottom) return;
      n = Math.min(n, b.bottom - b.y + 1);
      const base = this.ybase;
      for (let i = 0; i < n; i++) {
        b.lines.splice(base + b.bottom, 1);
        b.lines.splice(base + b.y, 0, this.newRow());
      }
      b.x = 0;
      b.wrapPending = false;
    }

    deleteLines(n) {
      const b = this.buf;
      if (b.y < b.top || b.y > b.bottom) return;
      n = Math.min(n, b.bottom - b.y + 1);
      const base = this.ybase;
      for (let i = 0; i < n; i++) {
        b.lines.splice(base + b.y, 1);
        b.lines.splice(base + b.bottom, 0, this.newRow());
      }
      b.x = 0;
      b.wrapPending = false;
    }

    // ---------------------------------------------------------------- resize

    resize(cols, rows) {
      cols = Math.max(2, cols | 0);
      rows = Math.max(1, rows | 0);
      if (cols === this.cols && rows === this.rows) return false;
      const oldCols = this.cols;
      for (const b of [this.main, this.alt]) {
        const firstScreen = b.lines.length - this.rows;
        for (let i = 0; i < b.lines.length; i++) {
          const r = b.lines[i];
          r.ensure(cols);
          if (cols < oldCols && i >= firstScreen) {
            if (r.fl[cols - 1] & F.WIDE) { r.ch[cols - 1] = ' '; r.fl[cols - 1] &= ~F.WIDE; }
            r.blank(cols, r.n, 0);
          }
        }
        this.resizeRows(b, rows, cols);
        b.x = Math.min(b.x, cols - 1);
        b.top = 0;
        b.bottom = rows - 1;
        b.wrapPending = false;
        if (b.saved) { b.saved.x = Math.min(b.saved.x, cols - 1); b.saved.y = Math.min(b.saved.y, rows - 1); }
      }
      this.cols = cols;
      this.rows = rows;
      this.tabs = this.makeTabs(cols);
      this.scrollOffset = Math.min(this.scrollOffset, this.ybase);
      this.version++;
      return true;
    }

    resizeRows(b, rows, cols) {
      const old = this.rows;
      if (rows < old) {
        let remove = old - rows;
        // Drop blank rows below the cursor first; whatever is left scrolls off the top.
        let bottomY = old - 1;
        while (remove > 0 && bottomY > b.y && b.lines[b.lines.length - 1].isBlank(cols)) {
          b.lines.pop();
          remove--;
          bottomY--;
        }
        if (remove > 0) {
          b.y = Math.max(0, b.y - remove);
          if (b === this.alt) b.lines.splice(0, remove);
        }
        if (b === this.main) {
          const excess = b.lines.length - rows - this.scrollbackMax;
          if (excess > 0) { b.lines.splice(0, excess); b.trimmed += excess; this.ev('trim', excess); }
        }
        b.y = Math.min(b.y, rows - 1);
      } else if (rows > old) {
        for (let i = old; i < rows; i++) b.lines.push(new Row(cols, 0));
      }
    }

    // ---------------------------------------------------------------- reading

    get totalLines() { return this.buf.lines.length; }
    get viewTop() { return this.ybase - this.scrollOffset; }
    lineAt(index) { return this.buf.lines[index]; }
    absToIndex(abs) { return abs - this.buf.trimmed; }
    indexToAbs(i) { return i + this.buf.trimmed; }

    rowText(r, from, to) {
      let s = '';
      for (let x = from; x < to; x++) {
        if (r.fl[x] & F.WIDE_CONT) continue;
        s += r.ch[x] || ' ';
      }
      return s;
    }

    // Text between two absolute positions; wrapped rows join without a newline.
    textRange(a, b, block) {
      const startI = this.absToIndex(a.line), endI = this.absToIndex(b.line);
      const out = [];
      for (let i = Math.max(0, startI); i <= endI && i < this.buf.lines.length; i++) {
        const r = this.buf.lines[i];
        let from = 0, to = this.cols;
        if (block) { from = Math.min(a.col, b.col); to = Math.max(a.col, b.col) + 1; }
        else {
          if (i === startI) from = a.col;
          if (i === endI) to = b.col + 1;
        }
        let s = this.rowText(r, from, Math.min(to, this.cols));
        const next = this.buf.lines[i + 1];
        const joined = !block && i < endI && next && next.wrapped;
        if (!joined) s = s.replace(/\s+$/, '');
        out.push(s + (i < endI ? (joined ? '' : '\n') : ''));
      }
      return out.join('').replace(/\r?\n/g, '\r\n');
    }

    // The logical (unwrapped) line containing buffer index i, with a code-unit-to-cell map.
    logicalLine(i) {
      const lines = this.buf.lines;
      if (i < 0 || i >= lines.length) return null;
      let start = i;
      while (start > 0 && lines[start].wrapped) start--;
      let end = i;
      while (end + 1 < lines.length && lines[end + 1].wrapped) end++;
      let text = '';
      const map = [];
      for (let k = start; k <= end; k++) {
        const r = lines[k];
        for (let x = 0; x < this.cols; x++) {
          if (r.fl[x] & F.WIDE_CONT) continue;
          const s = r.ch[x] || ' ';
          const w = (r.fl[x] & F.WIDE) ? 2 : 1;
          for (let u = 0; u < s.length; u++) map.push({ index: k, col: x, w });
          text += s;
        }
      }
      return { text, map, start, end };
    }

    linkAt(index, col) {
      const r = this.buf.lines[index];
      if (!r || col >= r.n) return null;
      const id = r.ln[col];
      return id ? this.links[id] : null;
    }

    find(query, caseSensitive) {
      const res = [];
      if (!query) return res;
      const q = caseSensitive ? query : query.toLowerCase();
      const lines = this.buf.lines;
      let i = 0;
      while (i < lines.length) {
        const ll = this.logicalLine(i);
        const text = caseSensitive ? ll.text : ll.text.toLowerCase();
        let at = text.indexOf(q);
        while (at >= 0) {
          const s = ll.map[at], e = ll.map[at + q.length - 1];
          res.push({ start: { line: this.indexToAbs(s.index), col: s.col }, end: { line: this.indexToAbs(e.index), col: e.col + e.w - 1 } });
          at = text.indexOf(q, at + Math.max(1, q.length));
        }
        i = ll.end + 1;
      }
      return res;
    }
  }

  function toXColor(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
    if (!m) return 'rgb:0000/0000/0000';
    return 'rgb:' + m[1] + m[1] + '/' + m[2] + m[2] + '/' + m[3] + m[3];
  }

  // ---------------------------------------------------------------- input encoding

  const SPECIAL = {
    ArrowUp: 'A', ArrowDown: 'B', ArrowRight: 'C', ArrowLeft: 'D', Home: 'H', End: 'F',
  };
  const TILDE = { Insert: 2, Delete: 3, PageUp: 5, PageDown: 6, F5: 15, F6: 17, F7: 18, F8: 19, F9: 20, F10: 21, F11: 23, F12: 24 };
  const SS3F = { F1: 'P', F2: 'Q', F3: 'R', F4: 'S' };

  // Returns the bytes for a key event, or null when the key produces text through normal input.
  function encodeKey(e, modes) {
    const shift = !!e.shift, alt = !!e.alt && !e.altGraph, ctrl = !!e.ctrl && !e.altGraph;
    const mod = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
    const key = e.key;
    if (SPECIAL[key]) {
      const f = SPECIAL[key];
      if (mod > 1) return '\x1b[1;' + mod + f;
      return (modes.appCursor ? '\x1bO' : '\x1b[') + f;
    }
    if (TILDE[key] != null) return '\x1b[' + TILDE[key] + (mod > 1 ? ';' + mod : '') + '~';
    if (SS3F[key]) return mod > 1 ? '\x1b[1;' + mod + SS3F[key] : '\x1bO' + SS3F[key];
    switch (key) {
      case 'Enter':
        if (shift && !ctrl && !alt) return '\x1b\r';
        if (ctrl && !alt) return '\n';
        return alt ? '\x1b\r' : '\r';
      case 'Tab': return shift ? '\x1b[Z' : (alt ? '\x1b\t' : '\t');
      case 'Backspace': return ctrl ? (alt ? '\x1b\x08' : '\x08') : (alt ? '\x1b\x7f' : '\x7f');
      case 'Escape': return alt ? '\x1b\x1b' : '\x1b';
    }
    if (key.length === 1 || (key.length === 2 && key.codePointAt(0) > 0xffff)) {
      if (ctrl) {
        let c = null;
        const code = e.code || '';
        let k = key.toLowerCase();
        if (/^Key[A-Z]$/.test(code)) k = code.slice(3).toLowerCase();
        if (k >= 'a' && k <= 'z') c = String.fromCharCode(k.charCodeAt(0) - 96);
        else if (k === ' ' || k === '@' || code === 'Digit2') c = '\x00';
        else if (k === '[' || code === 'Digit3') c = '\x1b';
        else if (k === '\\' || code === 'Digit4') c = '\x1c';
        else if (k === ']' || code === 'Digit5') c = '\x1d';
        else if (k === '^' || code === 'Digit6') c = '\x1e';
        else if (k === '_' || k === '-' || code === 'Digit7' || code === 'Minus' || code === 'Slash') c = '\x1f';
        else if (code === 'Digit8') c = '\x7f';
        if (c != null) return (alt ? '\x1b' : '') + c;
        return null;
      }
      if (alt) {
        let k = key;
        if (/^Key[A-Z]$/.test(e.code || '') && !/^[a-zA-Z]$/.test(key)) k = shift ? e.code.slice(3) : e.code.slice(3).toLowerCase();
        return '\x1b' + k;
      }
      return null;
    }
    return null;
  }

  // SGR (1006) or legacy X10 encoding; button: 0 left, 1 middle, 2 right, 3 release (legacy), 64/65 wheel.
  function encodeMouse(kind, button, col, row, mods, modes) {
    let b = button;
    if (kind === 'move') b += 32;
    if (mods.shift) b += 4;
    if (mods.alt) b += 8;
    if (mods.ctrl) b += 16;
    if (modes.mouseSgr) return '\x1b[<' + b + ';' + (col + 1) + ';' + (row + 1) + (kind === 'up' ? 'm' : 'M');
    if (kind === 'up') b = 3 + (b & ~3);
    const cx = col + 33, cy = row + 33;
    if (cx > 255 || cy > 255) return '';
    return '\x1b[M' + String.fromCharCode(b + 32) + String.fromCharCode(cx) + String.fromCharCode(cy);
  }

  function encodePaste(text, modes) {
    let t = text.replace(/\r\n?/g, '\n').replace(/\n/g, '\r');
    if (modes.bracketedPaste) {
      t = t.replace(/\x1b\[20[01]~/g, '');
      return '\x1b[200~' + t + '\x1b[201~';
    }
    return t;
  }

  const api = { VTerm, Row, F, COLOR_PALETTE, COLOR_RGB, wcwidth, encodeKey, encodeMouse, encodePaste };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.VT = api;
})(typeof window !== 'undefined' ? window : globalThis);
