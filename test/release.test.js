const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const pkg = require(path.join(ROOT, 'package.json'));
const runtime = JSON.parse(fs.readFileSync(path.join(ROOT, 'runtime.json'), 'utf8'));

assert.strictEqual(runtime.electron, pkg.dependencies.electron, 'runtime.json must name the Electron version in package.json (run npm run build)');
assert.match(runtime.sha256, /^[0-9a-f]{64}$/);
const checksumsFile = path.join(ROOT, 'node_modules', 'electron', 'checksums.json');
if (fs.existsSync(checksumsFile)) {
  const sums = JSON.parse(fs.readFileSync(checksumsFile, 'utf8'));
  assert.strictEqual(runtime.sha256, sums['electron-v' + runtime.electron + '-win32-x64.zip'], 'runtime.json checksum must match Electron\'s published checksum');
}
console.log('ok   runtime.json matches Electron ' + runtime.electron);
