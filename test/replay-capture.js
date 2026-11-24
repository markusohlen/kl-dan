// Replays a pane capture (saved by Ctrl+Shift+L into %TEMP%\claude-terminal\captures) through the emulator
// and prints the resulting screen next to the screen the app showed when the capture was taken.
//
//   node test/replay-capture.js <capture.jsonl>
const fs = require('fs');
const path = require('path');
const { VTerm } = require('../src/renderer/vt.js');

const file = process.argv[2];
if (!file) { console.error('usage: node test/replay-capture.js <capture.jsonl>'); process.exit(2); }
const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const header = lines.shift();
const shown = (lines[lines.length - 1] && lines[lines.length - 1].screen) ? lines.pop().screen : null;
const first = header.size || (lines.find(e => e.size) || {}).size || [80, 24];
const vt = new VTerm({ cols: first[0], rows: first[1], scrollback: 1000, onResponse: () => {}, onEvent: () => {} });
console.log(path.basename(file) + ': pane ' + header.pane + (header.truncated ? ' (recording starts mid-stream)' : ' (complete recording)'));
for (const e of lines) {
  if (e.size) vt.resize(e.size[0], e.size[1]);
  else if (e.d) vt.write(e.d);
}
const replayed = [];
for (let y = 0; y < vt.rows; y++) replayed.push(vt.rowText(vt.row(y), 0, vt.cols));
let diffs = 0;
for (let y = 0; y < replayed.length; y++) {
  const a = replayed[y].trimEnd();
  const b = shown ? (shown[y] || '').trimEnd() : a;
  console.log((a === b ? '  ' : '≠ ') + String(y).padStart(3) + ' |' + a);
  if (a !== b) { diffs++; console.log('      shown |' + b); }
}
console.log(shown ? diffs + ' rows differ from what the app showed' : 'no screen saved');
