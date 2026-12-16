// Keyboard selection in Claude's prompt box.
//
// Claude's prompt has no selection of its own, so the terminal keeps one: it remembers where the selection
// started (the anchor) and lets Claude move the cursor, which is always the other end. Shells such as PowerShell
// select text themselves and never get here, because findPrompt only recognises Claude's box.
(function (root) {
  const { F } = typeof module !== 'undefined' && module.exports ? require('./vt.js') : root.VT;

  const INDENT = 2;       // "❯ " on the first row, two spaces on the others
  const WRAP_MARGIN = 4;  // Claude wraps its prompt this many columns before the pane's width
  const LEFT = '\x1b[D', RIGHT = '\x1b[C', UP = '\x1b[A', DOWN = '\x1b[B', HOME = '\x1b[H', END = '\x1b[F';
  const WORD_LEFT = '\x1b[1;5D', WORD_RIGHT = '\x1b[1;5C', DELETE = '\x1b[3~';
  const KILL_AFTER = '\x0b', KILL_BEFORE = '\x15';
  const RULE = /^──.*─$/;

  function readRow(vt, y) {
    const r = vt.row(y);
    const cells = [];
    let end = 0;
    for (let x = 0; x < vt.cols; x++) {
      if (r.fl[x] & F.WIDE_CONT) continue;
      const ch = r.ch[x] || ' ';
      const w = r.fl[x] & F.WIDE ? 2 : 1;
      cells.push({ col: x, ch, dim: !!(r.fl[x] & F.DIM) });
      if (ch.trim()) end = x + w;
    }
    return { cells, end };
  }

  const textOf = (row, from, to) => row.cells.filter(c => c.col >= from && c.col < to).map(c => c.ch).join('');
  const countCells = (row, from, to) => row.cells.filter(c => c.col >= from && c.col < to).length;
  const before = (a, b) => a.row < b.row || (a.row === b.row && a.col < b.col);
  const same = (a, b) => a.row === b.row && a.col === b.col;

  // Claude's prompt box around the cursor, or null. Rows are numbered from the start of the prompt, including
  // the ones a tall prompt has scrolled out of its box ("─── ↑ 15 more ───").
  function findPrompt(vt) {
    if (!vt.modes.cursorVisible || vt.scrollOffset > 0) return null;
    const cy = vt.buf.y;
    const rows = new Map();
    const row = y => { if (!rows.has(y)) rows.set(y, readRow(vt, y)); return rows.get(y); };
    const text = y => textOf(row(y), 0, row(y).end);
    const inside = y => /^(\s\s|$)/.test(text(y));
    let top = cy;
    while (top > 0 && inside(top)) top--;
    if (!RULE.test(text(top))) {
      if (top === 0 || !/^\S(\s|$)/.test(text(top)) || !RULE.test(text(top - 1))) return null;
      top--;
    }
    let bottom = cy + 1;
    while (bottom < vt.rows && inside(bottom)) bottom++;
    if (bottom >= vt.rows || top >= cy || !RULE.test(text(bottom))) return null;
    const hidden = (y, arrow) => { const m = new RegExp(arrow + ' (\\d+) more').exec(text(y)); return m ? +m[1] : 0; };
    const above = hidden(top, '↑'), below = hidden(bottom, '↓');
    if (!above && inside(top + 1)) return null;
    const p = { top: top + 1, above, rows: [], cursor: { row: above + cy - top - 1, col: vt.buf.x } };
    for (let y = top + 1; y < bottom; y++) p.rows.push(row(y));
    p.total = above + p.rows.length + below;
    const last = p.rows[cy - top - 1];
    // Dim text at the cursor is a suggestion, not something that was typed.
    const typed = last.cells.filter(c => c.ch.trim() && !(c.dim && c.col >= p.cursor.col)).pop();
    if (!typed || typed.col < p.cursor.col) last.end = p.cursor.col;
    for (const r of p.rows) r.end = Math.max(INDENT, r.end);
    p.empty = p.total === 1 && last.end <= INDENT;
    return p;
  }

  // Columns taken by "[Pasted text #1 +12 lines]" and the like, which Claude moves over and deletes as one character.
  function chips(p, row) {
    const r = p.rows[row - p.above];
    const t = textOf(r, 0, r.end);
    const colAt = i => { let n = 0; for (const c of r.cells) { if (n >= i) return c.col; n += c.ch.length; } return r.end; };
    const spans = [];
    for (const m of t.matchAll(/\[[A-Z][\w ]* #\d+[^\[\]]*\]/g)) spans.push([colAt(m.index), colAt(m.index + m[0].length)]);
    const prev = p.rows[row - p.above - 1], next = p.rows[row - p.above + 1];
    const opened = /\[(Pasted|Image)\b[^\[\]]*$/;
    const closed = /^\s*[^\[\]]*\]/;
    const tail = closed.exec(t);
    if (tail && prev && opened.test(textOf(prev, 0, prev.end))) spans.unshift([INDENT, colAt(tail[0].length)]);
    const head = opened.exec(t);
    if (head && next && closed.test(textOf(next, 0, next.end))) spans.push([colAt(head.index), r.end]);
    return spans;
  }

  // The next key presses on the way from the cursor to the target, and how to tell that Claude has handled them.
  function step(p, target) {
    const cur = p.cursor;
    const r = p.rows[cur.row - p.above];
    const moved = c => !same(c, cur);
    if (before(target, cur)) {
      const lo = target.row === cur.row ? target.col : INDENT;
      const chip = chips(p, cur.row).filter(s => s[1] > lo && s[1] <= cur.col).pop();
      if (chip && chip[1] === cur.col) return { key: LEFT, n: 1, done: moved };
      const to = chip ? chip[1] : lo;
      const n = countCells(r, to, cur.col);
      if (chip || target.row === cur.row) return { key: LEFT, n, done: c => same(c, { row: cur.row, col: to }) };
      return { key: LEFT, n: n + 1, done: c => c.row === cur.row - 1 };
    }
    const hi = target.row === cur.row ? target.col : r.end;
    const chip = chips(p, cur.row).find(s => s[0] >= cur.col && s[0] < hi);
    if (chip && chip[0] === cur.col) return { key: RIGHT, n: 1, done: moved };
    const to = chip ? chip[0] : hi;
    const n = countCells(r, cur.col, to);
    if (!n) return { key: RIGHT, n: 1, done: moved };
    return { key: RIGHT, n, done: c => same(c, { row: cur.row, col: to }) || (to === r.end && same(c, { row: cur.row + 1, col: INDENT })) };
  }

  // Joins prompt rows, telling a line break the user typed from one Claude's wrapping added.
  function joinRows(parts, cols) {
    const width = cols - WRAP_MARGIN;
    let out = '';
    parts.forEach((part, i) => {
      out += part.text;
      const next = parts[i + 1];
      if (!next) return;
      const len = part.row.end - INDENT;
      const word = /^\S*/.exec(textOf(next.row, INDENT, next.row.end))[0].length;
      const tail = /\S*$/.exec(textOf(part.row, INDENT, part.row.end))[0].length;
      if (!len || !word || len + 1 + word <= width) out = out.replace(/ +$/, '') + '\r\n';
      else if (len < width || tail + word <= width) out = out.replace(/ $/, '') + ' ';
    });
    return out;
  }

  const MOVES = {
    ArrowLeft: (p, ctrl) => ctrl ? WORD_LEFT : LEFT,
    ArrowRight: (p, ctrl) => ctrl ? WORD_RIGHT : RIGHT,
    Home: (p, ctrl) => (ctrl ? UP.repeat(p.cursor.row) : '') + HOME,
    End: (p, ctrl) => (ctrl ? DOWN.repeat(p.total - 1 - p.cursor.row) : '') + END,
    // Up on the first row and Down on the last would replace the prompt with one from the history.
    ArrowUp: (p, ctrl) => ctrl ? null : p.cursor.row > 0 ? UP : HOME,
    ArrowDown: (p, ctrl) => ctrl ? null : p.cursor.row < p.total - 1 ? DOWN : END,
  };

  class PromptSelection {
    constructor(opts) {
      this.vt = opts.vt;
      this.send = data => { this.sentAt = Date.now(); this.echoed = false; opts.send(data); };
      this.changed = opts.changed || (() => { });
      this.timeout = opts.timeout || 800;
      this.sel = null;
      this.busy = false;
      this.queue = [];
      this.echoed = true;
    }

    noteInput() { this.sentAt = Date.now(); this.echoed = false; }
    noteOutput() { this.echoed = true; }

    prompt() {
      if (this.vt.modes.sync) return null;
      const p = findPrompt(this.vt);
      if (p && this.sel) p.rows.forEach((r, i) => this.sel.seen.set(p.above + i, r));
      return p;
    }

    current() {
      if (!this.sel) return null;
      const p = this.prompt();
      if (!p || p.total !== this.sel.total || this.vt.cols !== this.sel.cols) return null;
      const a = this.sel.anchor, c = p.cursor;
      if (this.sel.all) return { p, from: { row: 0, col: INDENT }, to: { row: p.total - 1, col: Infinity } };
      if (same(a, c)) return null;
      return before(a, c) ? { p, from: a, to: c } : { p, from: c, to: a };
    }

    get active() { return !!this.current(); }

    clear() {
      if (!this.sel) return;
      this.sel = null;
      this.changed();
    }

    begin(p, all) {
      this.sel = { all, anchor: p.cursor, total: p.total, cols: this.vt.cols, seen: new Map() };
      p.rows.forEach((r, i) => this.sel.seen.set(p.above + i, r));
      this.changed();
    }

    // Screen rows to highlight: a map from row to [from, to) columns.
    spans() {
      const s = this.current();
      if (!s) return null;
      const out = new Map();
      s.p.rows.forEach((r, i) => {
        const row = s.p.above + i;
        if (row < s.from.row || row > s.to.row) return;
        const from = row === s.from.row ? s.from.col : INDENT;
        const to = row === s.to.row ? Math.min(s.to.col, r.end) : r.end + 1;
        if (to > from) out.set(s.p.top + i, [from, Math.min(to, this.vt.cols)]);
      });
      return out;
    }

    // Runs a job that has to wait for Claude; input that arrives meanwhile is queued so it stays in order.
    async run(job) {
      this.busy = true;
      try { await job(); }
      finally {
        this.busy = false;
        while (this.queue.length && !this.busy) {
          const next = this.queue.shift();
          this.draining = true;
          try { next(); } finally { this.draining = false; }
        }
      }
    }

    // Keeps input for when the current job is done. Input that was already next in line stays first.
    defer(input) {
      if (this.draining) this.queue.unshift(input);
      else this.queue.push(input);
    }

    // The prompt cannot be read while Claude is halfway through drawing a frame, so hold input until it is done.
    // With cursorToo, also until the cursor has followed the last selecting key.
    waitForFrame(cursorToo) {
      const unsettled = () => {
        if (this.vt.modes.sync) return true;
        if (!cursorToo || !this.sel || !this.movedFrom || Date.now() - this.sentAt > 250) return false;
        const p = this.prompt();
        return !!p && same(p.cursor, this.movedFrom);
      };
      if (this.busy || !unsettled()) return;
      this.run(async () => {
        const end = Date.now() + 250;
        while (unsettled() && Date.now() < end) await new Promise(r => setTimeout(r, 2));
      });
    }

    async until(test, timeout) {
      const end = Date.now() + (timeout || this.timeout);
      for (;;) {
        const p = this.prompt();
        if (p && test(p)) return p;
        if (Date.now() > end) return null;
        await new Promise(r => setTimeout(r, 4));
      }
    }

    // Waits until text typed a moment ago is on screen: Claude has answered and the cursor has stopped moving.
    settled() {
      let at = null, since = 0;
      return this.until(p => {
        if (!at || !same(p.cursor, at)) { at = p.cursor; since = Date.now(); }
        return this.echoed && Date.now() - since >= 40;
      }, 400);
    }

    // Selects with a key such as Shift+Left. Returns false when Claude should get the key instead.
    move(key, ctrl) {
      const p = this.prompt();
      if (!p || p.empty || !MOVES[key] || !MOVES[key](p, ctrl)) return false;
      const go = q => {
        if (!this.sel || this.sel.all || q.total !== this.sel.total || this.vt.cols !== this.sel.cols) this.begin(q, false);
        this.send(MOVES[key](q, ctrl));
        this.movedFrom = q.cursor;
        // The next Up or Down depends on which row this one reaches.
        if (/^Arrow(Up|Down)$/.test(key)) return this.until(r => !same(r.cursor, q.cursor), 150);
      };
      // The anchor must come after text that was typed just before.
      if (!(this.sel && !this.sel.all) && Date.now() - this.sentAt < 150) {
        this.run(async () => { const q = await this.settled() || this.prompt(); if (q) await go(q); });
      } else this.run(() => go(p));
      return true;
    }

    selectAll() {
      const p = this.prompt();
      if (!p || p.empty) return false;
      this.begin(p, true);
      return true;
    }

    // Moves the cursor to the target and returns how many characters it passed, or null if Claude's cursor
    // did not go where it should.
    async walk(target) {
      let p = this.prompt();
      if (!p) return null;
      const back = before(target, p.cursor);
      let count = 0;
      while (!same(p.cursor, target)) {
        if (before(target, p.cursor) !== back) return null;
        const s = step(p, target);
        this.send(s.key.repeat(s.n));
        count += s.n;
        p = await this.until(q => s.done(q.cursor));
        if (!p) return null;
      }
      return count;
    }

    async remove() {
      const s = this.current();
      if (!s) { this.clear(); return; }
      if (this.sel.all) {
        this.clear();
        // Claude takes a long run of plain control characters for pasted text, so a key sequence goes between them.
        const n = 2 * s.p.total + 2;
        this.send((KILL_AFTER + DELETE).repeat(n) + (KILL_BEFORE + DELETE).repeat(n));
        return;
      }
      const anchor = this.sel.anchor;
      const back = before(anchor, s.p.cursor);
      const n = await this.walk(anchor);
      this.clear();
      if (n) this.send((back ? '' : LEFT.repeat(n)) + DELETE.repeat(n));
    }

    async text() {
      const s = this.current();
      if (!s) return '';
      const { from, to } = s;
      const seen = this.sel.seen;
      const missing = () => { for (let r = from.row; r <= to.row; r++) if (!seen.has(r)) return true; return false; };
      for (const [key, dir, goal] of [[UP, -1, from.row], [DOWN, 1, to.row]]) {
        while (missing()) {
          const p = this.prompt();
          if (!p) return '';
          const left = (goal - p.cursor.row) * dir;
          if (left <= 0) break;
          const n = Math.min(left, Math.max(1, p.rows.length - 1));
          this.send(key.repeat(n));
          if (!await this.until(q => q.cursor.row === p.cursor.row + n * dir)) return '';
        }
      }
      if (missing()) return '';
      const parts = [];
      for (let r = from.row; r <= to.row; r++) {
        const row = seen.get(r);
        parts.push({ row, text: textOf(row, r === from.row ? from.col : INDENT, r === to.row ? Math.min(to.col, row.end) : row.end) });
      }
      return joinRows(parts, this.vt.cols);
    }
  }

  const api = { PromptSelection, findPrompt, joinRows };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Prompt = api;
})(typeof window !== 'undefined' ? window : globalThis);
