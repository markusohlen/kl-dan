const assert = require('assert');
const { VTerm } = require('../src/renderer/vt.js');
const { PromptSelection, findPrompt } = require('../src/renderer/prompt.js');

let failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}

// Behaves like Claude Code's prompt: same box, wrapping, scrolling and keys.
class FakeClaude {
  constructor(text, opts = {}) {
    this.cols = opts.cols || 40;
    this.max = opts.max || 6;
    this.vt = new VTerm({ cols: this.cols, rows: 14, scrollback: 10, onResponse: () => { }, onEvent: () => { } });
    this.units = [];
    this.pos = 0;
    this.sent = [];
    this.insert(text);
    this.sel = new PromptSelection({ vt: this.vt, send: d => { this.sent.push(d); setTimeout(() => { this.input(d); this.draw(); }, 1); }, timeout: 150 });
    this.draw();
  }
  insert(text) {
    const u = text.match(/\[Pasted text #\d+[^\]]*\]|[^]/g) || [];
    this.units.splice(this.pos, 0, ...u);
    this.pos += u.length;
  }
  get text() { return this.units.join(''); }
  layout() {
    const width = this.cols - 4;
    const rows = [];
    let start = 0;
    const line = (from, to) => {
      let s = from;
      for (;;) {
        let len = 0, e = s, space = -1;
        while (e < to && len + this.units[e].length <= width) { len += this.units[e].length; e++; if (this.units[e - 1] === ' ') space = e; }
        if (e < to && this.units[e] === ' ') e++;
        else if (e < to && space > s) e = space;
        rows.push({ from: s, to: e });
        s = e;
        if (s >= to) break;
      }
    };
    for (let i = 0; i <= this.units.length; i++) if (i === this.units.length || this.units[i] === '\n') { line(start, i); start = i + 1; }
    return rows;
  }
  where(rows) {
    let r = rows.length - 1;
    while (r > 0 && rows[r].from > this.pos) r--;
    return r;
  }
  draw() {
    const rows = this.layout();
    const cr = this.where(rows);
    this.off = Math.max(0, Math.min(this.off || 0, rows.length - this.max));
    if (cr < this.off) this.off = cr;
    if (cr >= this.off + this.max) this.off = cr - this.max + 1;
    const shown = rows.slice(this.off, this.off + this.max);
    const below = rows.length - this.off - shown.length;
    const rule = (arrow, n) => ((n ? '─── ' + arrow + ' ' + n + ' more ' : '') + '─'.repeat(this.cols)).slice(0, this.cols);
    const content = shown.map((r, i) => (this.off + i === 0 ? '❯ ' : '  ') + this.units.slice(r.from, r.to).join(''));
    if (!this.units.length) content[0] = '❯ \x1b[2mTry "fix the build"\x1b[22m';
    const col = 3 + this.units.slice(rows[cr].from, this.pos).join('').length;
    this.vt.write('\x1b[2J\x1b[H' + ['  some output', rule('↑', this.off), ...content, rule('↓', below), '  ? for shortcuts'].join('\r\n') +
      '\x1b[' + (3 + cr - this.off) + ';' + col + 'H');
    this.sel && this.sel.noteOutput();
  }
  input(data) {
    if (/^[\x00-\x1a]{20,}$/.test(data)) throw new Error('Claude would take this for a paste');
    for (const k of data.match(/\x1b\[[\d;]*[A-Z~]|[^]/g)) {
      const rows = this.layout(), r = this.where(rows);
      const word = c => c !== undefined && /\S/.test(c);
      const col = this.pos - rows[r].from;
      const end = i => Math.max(rows[i].from, i + 1 < rows.length && rows[i].to === rows[i + 1].from ? rows[i].to - 1 : rows[i].to);
      if (k === '\x1b[D') this.pos = Math.max(0, this.pos - 1);
      else if (k === '\x1b[C') this.pos = Math.min(this.units.length, this.pos + 1);
      else if (k === '\x1b[1;5D') { while (this.pos && !word(this.units[this.pos - 1])) this.pos--; while (word(this.units[this.pos - 1])) this.pos--; }
      else if (k === '\x1b[1;5C') { while (this.pos < this.units.length && !word(this.units[this.pos])) this.pos++; while (word(this.units[this.pos])) this.pos++; }
      else if (k === '\x1b[H') this.pos = rows[r].from;
      else if (k === '\x1b[F') this.pos = end(r);
      else if (k === '\x1b[A') { if (!r) throw new Error('went into the history'); this.pos = Math.min(rows[r - 1].from + col, end(r - 1)); }
      else if (k === '\x1b[B') { if (r === rows.length - 1) throw new Error('went into the history'); this.pos = Math.min(rows[r + 1].from + col, end(r + 1)); }
      else if (k === '\x1b[3~') this.units.splice(this.pos, 1);
      else if (k === '\x0b') { let e = this.pos; while (e < this.units.length && this.units[e] !== '\n') e++; this.units.splice(this.pos, Math.max(1, e - this.pos)); }
      else if (k === '\x15') { let s = this.pos; while (s > 0 && this.units[s - 1] !== '\n') s--; if (s === this.pos && s) s--; this.units.splice(s, this.pos - s); this.pos = s; }
      else this.insert(k);
    }
  }
  async press(...keys) {
    for (const k of keys) {
      const ctrl = k.startsWith('^');
      assert.ok(this.sel.move(k.replace('^', ''), ctrl), k + ' was not used');
      await settle();
    }
  }
  async remove() { await this.sel.run(() => this.sel.remove()); await settle(); }
}
const settle = () => new Promise(r => setTimeout(r, 12));
const PARA = 'The quick brown fox jumps over the lazy dog and then runs all the way back home again before dinner.';

(async () => {
  await test('finds the prompt box and ignores the placeholder', () => {
    const c = new FakeClaude('hello');
    const p = findPrompt(c.vt);
    assert.deepStrictEqual([p.total, p.above, p.empty, p.cursor], [1, 0, false, { row: 0, col: 7 }]);
    assert.strictEqual(findPrompt(new FakeClaude('').vt).empty, true);
  });

  await test('is not confused by a shell prompt or a menu', () => {
    const vt = new VTerm({ cols: 40, rows: 6, scrollback: 10, onResponse: () => { }, onEvent: () => { } });
    vt.write('❯ git status');
    assert.strictEqual(findPrompt(vt), null);
    vt.write('\x1b[2J\x1b[H' + '─'.repeat(40) + '\r\n  Allow this?\r\n❯ 1. Yes\r\n  2. No');
    assert.strictEqual(findPrompt(vt), null);
  });

  await test('keys are left to Claude when the prompt is empty', () => {
    const c = new FakeClaude('');
    assert.strictEqual(c.sel.move('ArrowLeft', false), false);
    assert.strictEqual(c.sel.selectAll(), false);
    assert.deepStrictEqual(c.sent, []);
  });

  await test('Shift+Left selects characters and highlights them', async () => {
    const c = new FakeClaude('one two');
    await c.press('ArrowLeft', 'ArrowLeft');
    assert.deepStrictEqual([...c.sel.spans()], [[2, [7, 9]]]);
    assert.strictEqual(await c.sel.text(), 'wo');
    await c.press('ArrowRight', 'ArrowRight');
    assert.strictEqual(c.sel.active, false);
  });

  await test('Ctrl+Shift+Left selects and deletes whole words', async () => {
    const c = new FakeClaude('one two three');
    await c.press('^ArrowLeft', '^ArrowLeft');
    assert.strictEqual(await c.sel.text(), 'two three');
    await c.remove();
    assert.strictEqual(c.text, 'one ');
  });

  await test('selecting forwards deletes the same text', async () => {
    const c = new FakeClaude('one two three');
    c.pos = 4; c.draw();
    await c.press('^ArrowRight');
    await c.remove();
    assert.strictEqual(c.text, 'one  three');
  });

  await test('a selection across wrapped rows and line breaks is copied and deleted exactly', async () => {
    const text = 'first  \n' + PARA + '\n\n  indented\nlast';
    const all = [...text];
    for (const [a, b] of [[3, 40], [5, 112], [20, 75], [108, text.length], [0, text.length], [43, 44], [44, 80]]) {
      for (const [from, to] of [[a, b], [b, a]]) {
        const c = new FakeClaude(text, { max: 12 });
        c.pos = from; c.draw();
        c.sel.begin(c.sel.prompt(), false);
        c.pos = to; c.draw();
        await c.remove();
        assert.strictEqual(c.text, all.slice(0, a).join('') + all.slice(b).join(''), from + ' to ' + to);
      }
    }
    const c = new FakeClaude(text, { max: 12 });
    c.sel.selectAll();
    assert.strictEqual(await c.sel.text(), text.replace('first  ', 'first').replace(/\n/g, '\r\n'));
  });

  await test('a word longer than the row stays in one piece', async () => {
    const c = new FakeClaude('see https://example.com/' + 'a'.repeat(60) + ' now');
    c.sel.selectAll();
    assert.strictEqual(await c.sel.text(), c.text);
  });

  await test('Ctrl+A then delete empties a prompt taller than its box', async () => {
    const text = Array.from({ length: 30 }, (_, i) => 'line ' + i).join('\n');
    const c = new FakeClaude(text);
    c.sel.selectAll();
    assert.strictEqual(await c.sel.text(), text.replace(/\n/g, '\r\n'));
    await c.remove();
    assert.strictEqual(c.text, '');
  });

  await test('selecting to the start and end of a tall prompt', async () => {
    const lines = Array.from({ length: 20 }, (_, i) => 'line ' + i);
    const c = new FakeClaude(lines.join('\n'));
    await c.press('^Home');
    assert.strictEqual(c.pos, 0);
    assert.strictEqual(await c.sel.text(), lines.join('\r\n'));
    const d = new FakeClaude(lines.join('\n'));
    d.pos = 7; d.draw();
    await d.press('^End');
    await d.remove();
    assert.strictEqual(d.text, 'line 0\n');
  });

  await test('Shift+Up and Shift+Down never reach the history', async () => {
    const c = new FakeClaude('one two\nthree');
    await c.press('ArrowUp');
    assert.strictEqual(await c.sel.text(), 'wo\r\nthree');
    await c.press('ArrowUp', 'ArrowUp');
    assert.strictEqual(c.pos, 0);
    await c.press('ArrowDown', 'ArrowDown', 'ArrowDown');
    assert.strictEqual(c.pos, c.units.length);
  });

  await test('rapid Shift+Up waits for the cursor instead of reaching the history', async () => {
    const c = new FakeClaude('one\ntwo');
    const up = () => { if (c.sel.busy) c.sel.defer(up); else c.sel.move('ArrowUp', false); };
    for (let i = 0; i < 5; i++) up();
    await new Promise(r => setTimeout(r, 900));
    assert.strictEqual(c.pos, 0);
    assert.strictEqual(await c.sel.text(), 'one\r\ntwo');
  });

  await test('input that has to wait twice keeps its order', async () => {
    const c = new FakeClaude('one two');
    const type = ch => {
      c.sel.waitForFrame(true);
      if (c.sel.busy) c.sel.defer(() => type(ch));
      else if (c.sel.active) c.sel.run(async () => { await c.sel.remove(); c.sel.send(ch); });
      else c.sel.send(ch);
    };
    c.sel.run(() => settle());
    c.sel.defer(() => c.sel.move('ArrowLeft', true));
    for (const ch of 'xyz') type(ch);
    await new Promise(r => setTimeout(r, 400));
    assert.strictEqual(c.text, 'one xyz');
  });

  await test('pasted-text chips count as one character', async () => {
    for (const text of ['ab [Pasted text #1 +12 lines] cd', 'some words before it [Pasted text #1 +12 lines] cd']) {
      const c = new FakeClaude(text);
      c.sel.begin(c.sel.prompt(), false);
      c.pos = 1; c.draw();
      await c.remove();
      assert.strictEqual(c.text, text[0]);
    }
  });

  await test('nothing is deleted when the cursor does not go where it should', async () => {
    const c = new FakeClaude('one two three');
    await c.press('^ArrowLeft');
    c.input = () => { };
    await c.remove();
    assert.ok(!c.sent.some(s => s.includes('\x1b[3~')));
    assert.strictEqual(c.sel.sel, null);
  });

  await test('the anchor waits for text that is not on screen yet', async () => {
    const c = new FakeClaude('one');
    for (const ch of ' two') c.sel.send(ch);
    assert.ok(c.sel.move('ArrowLeft', true));
    assert.strictEqual(c.sel.busy, true);
    await new Promise(r => setTimeout(r, 120));
    assert.strictEqual(await c.sel.text(), 'two');
  });

  if (failed) { console.log(failed + ' failed'); process.exit(1); }
})();
