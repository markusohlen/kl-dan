const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { VTerm, F, COLOR_PALETTE, COLOR_RGB, encodeKey, encodeMouse, encodePaste, wcwidth } = require('../src/renderer/vt.js');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}

function term(cols = 20, rows = 5, extra = {}) {
  const responses = [];
  const events = [];
  const t = new VTerm(Object.assign({ cols, rows, scrollback: 100, onResponse: s => responses.push(s), onEvent: (k, v) => events.push([k, v]) }, extra));
  t.responses = responses;
  t.events = events;
  return t;
}
const screen = t => { const out = []; for (let y = 0; y < t.rows; y++) out.push(t.rowText(t.row(y), 0, t.cols).replace(/\s+$/, '')); return out; };

test('plain text and CRLF', () => {
  const t = term();
  t.write('hello\r\nworld');
  assert.deepStrictEqual(screen(t).slice(0, 2), ['hello', 'world']);
  assert.strictEqual(t.buf.x, 5);
});

test('autowrap marks the continuation row', () => {
  const t = term(5, 3);
  t.write('abcdefg');
  assert.deepStrictEqual(screen(t).slice(0, 2), ['abcde', 'fg']);
  assert.strictEqual(t.row(1).wrapped, true);
  assert.strictEqual(t.textRange({ line: 0, col: 0 }, { line: 1, col: 4 }), 'abcdefg');
});

test('pending wrap: CR after a full line stays on the same row', () => {
  const t = term(5, 3);
  t.write('abcde\rX');
  assert.deepStrictEqual(screen(t)[0], 'Xbcde');
  assert.strictEqual(t.buf.y, 0);
});

test('scrolling pushes into scrollback', () => {
  const t = term(10, 3);
  t.write('1\r\n2\r\n3\r\n4\r\n5');
  assert.deepStrictEqual(screen(t), ['3', '4', '5']);
  assert.strictEqual(t.totalLines, 5);
  assert.strictEqual(t.rowText(t.lineAt(0), 0, 10).trim(), '1');
});

test('scrollback is capped', () => {
  const t = term(10, 3);
  for (let i = 0; i < 250; i++) t.write(i + '\r\n');
  assert.strictEqual(t.totalLines, 103);
  assert.ok(t.buf.trimmed > 0);
});

test('cursor movement and erase', () => {
  const t = term(10, 3);
  t.write('abcdefghij\x1b[1;3H\x1b[K');
  assert.strictEqual(screen(t)[0], 'ab');
  t.write('\x1b[2;1Hxyz\x1b[2;2H\x1b[1K');
  assert.strictEqual(screen(t)[1], '  z');
  t.write('\x1b[2J');
  assert.deepStrictEqual(screen(t), ['', '', '']);
});

test('SGR colours: palette, 256, truecolor (semicolon and colon)', () => {
  const t = term();
  t.write('\x1b[31;1ma\x1b[38;5;196mb\x1b[38;2;10;20;30mc\x1b[38:2::1:2:3md\x1b[48:5:4me\x1b[0mf');
  const r = t.row(0);
  assert.strictEqual(r.fg[0], COLOR_PALETTE | 1);
  assert.ok(r.fl[0] & F.BOLD);
  assert.strictEqual(r.fg[1], COLOR_PALETTE | 196);
  assert.strictEqual(r.fg[2], COLOR_RGB | (10 << 16) | (20 << 8) | 30);
  assert.strictEqual(r.fg[3], COLOR_RGB | (1 << 16) | (2 << 8) | 3);
  assert.strictEqual(r.bg[4], COLOR_PALETTE | 4);
  assert.strictEqual(r.fg[5], 0);
  assert.strictEqual(r.fl[5], 0);
});

test('erase uses the current background (BCE)', () => {
  const t = term(5, 2);
  t.write('\x1b[44m\x1b[2J');
  assert.strictEqual(t.row(1).bg[3], COLOR_PALETTE | 4);
});

test('wide characters take two cells and wrap as a unit', () => {
  const t = term(5, 3);
  t.write('ab漢字');
  assert.strictEqual(t.row(0).ch[2], '漢');
  assert.ok(t.row(0).fl[2] & F.WIDE);
  assert.ok(t.row(0).fl[3] & F.WIDE_CONT);
  assert.strictEqual(t.row(1).ch[0], '字');
  assert.strictEqual(wcwidth('😀'.codePointAt(0)), 2);
  assert.strictEqual(wcwidth('⏺'.codePointAt(0)), 1);
  assert.strictEqual(wcwidth('●'.codePointAt(0)), 1);
});

test('surrogate pair split across writes', () => {
  const t = term();
  const s = '😀';
  t.write(s[0]);
  t.write(s[1] + 'x');
  assert.strictEqual(t.row(0).ch[0], '😀');
  assert.strictEqual(t.row(0).ch[2], 'x');
});

test('combining marks attach to the previous cell', () => {
  const t = term();
  t.write('éx');
  assert.strictEqual(t.row(0).ch[0], 'é');
  assert.strictEqual(t.row(0).ch[1], 'x');
});

test('overwriting half of a wide char blanks the other half', () => {
  const t = term();
  t.write('漢\x1b[1;2Hx');
  assert.strictEqual(t.row(0).ch[0], ' ');
  assert.strictEqual(t.row(0).ch[1], 'x');
});

test('scroll region with index and reverse index', () => {
  const t = term(5, 5);
  t.write('a\r\nb\r\nc\r\nd\r\ne\x1b[2;4r\x1b[4;1H\n');
  assert.deepStrictEqual(screen(t), ['a', 'c', 'd', '', 'e']);
  t.write('\x1b[2;1H\x1bM');
  assert.deepStrictEqual(screen(t), ['a', '', 'c', 'd', 'e']);
  assert.strictEqual(t.totalLines, 5, 'region scroll does not touch scrollback');
});

test('insert/delete lines and chars', () => {
  const t = term(6, 4);
  t.write('abcdef\r\n123456\x1b[1;3H\x1b[2@');
  assert.strictEqual(screen(t)[0], 'ab  cd');
  t.write('\x1b[2P');
  assert.strictEqual(screen(t)[0], 'abcd');
  t.write('\x1b[1;1H\x1b[L');
  assert.deepStrictEqual(screen(t).slice(0, 3), ['', 'abcd', '123456']);
  t.write('\x1b[M');
  assert.deepStrictEqual(screen(t).slice(0, 2), ['abcd', '123456']);
});

test('alternate screen 1049 saves and restores the main screen', () => {
  const t = term(10, 3);
  t.write('main\x1b[?1049h');
  assert.ok(t.isAlt);
  t.write('\x1b[Halt');
  assert.strictEqual(screen(t)[0], 'alt');
  t.write('\x1b[?1049l');
  assert.ok(!t.isAlt);
  assert.strictEqual(screen(t)[0], 'main');
  assert.strictEqual(t.buf.x, 4);
});

test('modes: bracketed paste, mouse, focus, sync, app cursor', () => {
  const t = term();
  t.write('\x1b[?2004h\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1004h\x1b[?2026h\x1b[?1h');
  assert.ok(t.modes.bracketedPaste && t.modes.mouseSgr && t.modes.focus && t.modes.sync && t.modes.appCursor);
  assert.strictEqual(t.modes.mouse, 1003);
  t.write('\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l\x1b[?2026l');
  assert.strictEqual(t.modes.mouse, 0);
  assert.ok(!t.modes.sync);
});

test('device queries are answered', () => {
  const t = term();
  t.write('ab\x1b[6n\x1b[c\x1b[>0q\x1b]11;?\x07\x1b[?2026$p\x1b[18t');
  assert.deepStrictEqual(t.responses, ['\x1b[1;3R', '\x1b[?62;22c', '\x1bP>|ClaudeTerminal(1.0)\x1b\\', '\x1b]11;rgb:1e1e/1e1e/1e1e\x1b\\', '\x1b[?2026;2$y', '\x1b[8;5;20t']);
});

test('kitty keyboard query gets no answer (stay on legacy keys)', () => {
  const t = term();
  t.write('\x1b[?u\x1b[>1u\x1b[<u\x1b[>4;2m');
  assert.deepStrictEqual(t.responses, []);
  assert.deepStrictEqual(screen(t)[0], '');
});

test('OSC: title, hyperlink, notifications, progress, clipboard, split across writes', () => {
  const t = term();
  t.write('\x1b]0;my ti');
  t.write('tle\x1b\\');
  assert.strictEqual(t.title, 'my title');
  t.write('\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\ x');
  assert.strictEqual(t.linkAt(t.ybase, 0), 'https://example.com');
  assert.strictEqual(t.linkAt(t.ybase, 5), null);
  t.write('\x1b]9;hello\x07\x1b]777;notify;T;B\x07\x1b]9;4;1;50\x07\x1b]52;c;aGk=\x07');
  const kinds = t.events.map(e => e[0]);
  assert.ok(kinds.includes('notify') && kinds.includes('progress') && kinds.includes('clipboard'));
  assert.deepStrictEqual(t.events.find(e => e[0] === 'progress')[1], { state: 1, value: 50 });
});

test('unknown and malformed sequences are swallowed', () => {
  const t = term();
  t.write('a\x1bP1$r\x1b\\b\x1b_Gf=1;xyz\x1b\\c\x1b[?9001h\x1b[8;24;80td\x1b[?1;2;3;4;5;6;7;8;9;10;11;12;13;14;15;16;17;18;19;20;21;22;23;24;25;26;27;28;29;30;31;32;33;34me');
  assert.strictEqual(screen(t)[0], 'abcde');
});

test('DEC special graphics charset', () => {
  const t = term();
  t.write('\x1b(0lqk\x1b(Bq');
  assert.strictEqual(screen(t)[0], '┌─┐q');
});

test('resize: shrinking rows keeps the cursor row and moves the top into scrollback', () => {
  const t = term(10, 5);
  t.write('1\r\n2\r\n3\r\n4\r\n5');
  t.resize(10, 3);
  assert.deepStrictEqual(screen(t), ['3', '4', '5']);
  assert.strictEqual(t.buf.y, 2);
  t.resize(10, 5);
  assert.deepStrictEqual(screen(t), ['3', '4', '5', '', '']);
});

test('resize: shrinking rows drops blank rows below the cursor first', () => {
  const t = term(10, 5);
  t.write('a\r\nb');
  t.resize(10, 3);
  assert.deepStrictEqual(screen(t), ['a', 'b', '']);
  assert.strictEqual(t.totalLines, 3);
});

test('resize: columns clamp the cursor and clear stale cells', () => {
  const t = term(10, 2);
  t.write('0123456789');
  t.resize(5, 2);
  assert.strictEqual(t.buf.x, 4);
  t.resize(10, 2);
  assert.strictEqual(screen(t)[0], '01234');
});

test('alt screen resize keeps row count consistent', () => {
  const t = term(10, 5);
  t.write('\x1b[?1049h\x1b[5;1Hbottom');
  t.resize(10, 3);
  assert.strictEqual(t.buf.lines.length, 3);
  assert.strictEqual(screen(t)[2], 'bottom');
  t.write('\x1b[?1049l');
  assert.strictEqual(t.main.lines.length >= 3, true);
});

test('find across wrapped lines', () => {
  const t = term(5, 3);
  t.write('xxhello there');
  const hits = t.find('hello');
  assert.strictEqual(hits.length, 1);
  assert.deepStrictEqual(hits[0].start, { line: 0, col: 2 });
  assert.deepStrictEqual(hits[0].end, { line: 1, col: 1 });
});

test('logical line maps text back to cells', () => {
  const t = term(5, 3);
  t.write('ab漢cdefg');
  const ll = t.logicalLine(1);
  assert.strictEqual(ll.text.replace(/\s+$/, ''), 'ab漢cdefg');
  assert.deepStrictEqual(ll.map[2], { index: 0, col: 2, w: 2 });
  assert.deepStrictEqual(ll.map[3], { index: 0, col: 4, w: 1 });
  assert.deepStrictEqual(ll.map[4], { index: 1, col: 0, w: 1 });
});

test('key encoding', () => {
  const m = { appCursor: false };
  assert.strictEqual(encodeKey({ key: 'ArrowUp' }, m), '\x1b[A');
  assert.strictEqual(encodeKey({ key: 'ArrowUp' }, { appCursor: true }), '\x1bOA');
  assert.strictEqual(encodeKey({ key: 'ArrowLeft', ctrl: true }, m), '\x1b[1;5D');
  assert.strictEqual(encodeKey({ key: 'Enter', shift: true }, m), '\x1b\r');
  assert.strictEqual(encodeKey({ key: 'Tab', shift: true }, m), '\x1b[Z');
  assert.strictEqual(encodeKey({ key: 'c', code: 'KeyC', ctrl: true }, m), '\x03');
  assert.strictEqual(encodeKey({ key: 'Backspace' }, m), '\x7f');
  assert.strictEqual(encodeKey({ key: 'Backspace', ctrl: true }, m), '\x08');
  assert.strictEqual(encodeKey({ key: 'Delete' }, m), '\x1b[3~');
  assert.strictEqual(encodeKey({ key: 'F5', shift: true }, m), '\x1b[15;2~');
  assert.strictEqual(encodeKey({ key: 'b', code: 'KeyB', alt: true }, m), '\x1bb');
  assert.strictEqual(encodeKey({ key: '$', code: 'Digit4', ctrl: true, alt: true, altGraph: true }, m), null, 'AltGr text goes through input');
  assert.strictEqual(encodeKey({ key: 'å' }, m), null);
});

test('mouse and paste encoding', () => {
  assert.strictEqual(encodeMouse('down', 0, 4, 2, {}, { mouseSgr: true }), '\x1b[<0;5;3M');
  assert.strictEqual(encodeMouse('up', 0, 4, 2, {}, { mouseSgr: true }), '\x1b[<0;5;3m');
  assert.strictEqual(encodeMouse('down', 64, 0, 0, {}, { mouseSgr: true }), '\x1b[<64;1;1M');
  assert.strictEqual(encodeMouse('move', 3, 1, 1, {}, { mouseSgr: true }), '\x1b[<35;2;2M');
  assert.strictEqual(encodePaste('a\r\nb\nc', { bracketedPaste: true }), '\x1b[200~a\rb\rc\x1b[201~');
  assert.strictEqual(encodePaste('x\x1b[201~y', { bracketedPaste: true }), '\x1b[200~xy\x1b[201~');
});

test('replay of a real Claude Code session through ConPTY', () => {
  const raw = fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-session.bin')).toString('utf8');
  const t = term(100, 30);
  const cut = raw.indexOf('\x1b[8;24;80t');
  assert.ok(cut > 0);
  t.write(raw.slice(0, cut));
  assert.ok(t.isAlt, 'Claude runs on the alternate screen');
  const s = screen(t).join('\n');
  assert.ok(s.includes('Claude Code v2.1.329'), s);
  assert.ok(s.includes('hello wörld $[x]{y}@'), 'typed text is shown');
  assert.strictEqual(t.modes.mouse, 1003);
  assert.ok(t.modes.mouseSgr && t.modes.bracketedPaste);
  t.resize(80, 24);
  t.write(raw.slice(cut));
  assert.ok(!t.isAlt, 'back on the main screen after exit');
  assert.strictEqual(t.modes.mouse, 0);
  assert.ok(!t.modes.bracketedPaste);
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
