// Writes runtime.json from the installed Electron package and builds dist/ClaudeTerminalSetup.exe.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { buildIcons } = require('../src/icon');
const { cscPath, launcherCscArgs } = require('../src/launcher-build');

const ROOT = path.join(__dirname, '..');
const electronPkg = require(path.join(ROOT, 'node_modules', 'electron', 'package.json'));
const checksums = require(path.join(ROOT, 'node_modules', 'electron', 'checksums.json'));

const version = electronPkg.version;
const sha256 = checksums['electron-v' + version + '-win32-x64.zip'];
if (!sha256) throw new Error('No checksum for Electron ' + version + ' win32-x64');
const runtime = JSON.stringify({ electron: version, sha256 }, null, 2) + '\n';
const runtimeFile = path.join(ROOT, 'runtime.json');
if (!fs.existsSync(runtimeFile) || fs.readFileSync(runtimeFile, 'utf8') !== runtime) fs.writeFileSync(runtimeFile, runtime);
console.log('runtime.json: Electron ' + version);

const { png, ico } = buildIcons();
fs.mkdirSync(path.join(ROOT, 'assets'), { recursive: true });
fs.writeFileSync(path.join(ROOT, 'assets', 'icon.png'), png);
fs.writeFileSync(path.join(ROOT, 'assets', 'icon.ico'), ico);

const out = path.join(ROOT, 'dist', 'ClaudeTerminalSetup.exe');
fs.mkdirSync(path.dirname(out), { recursive: true });
execFileSync(cscPath(), launcherCscArgs(out, path.join(ROOT, 'assets', 'icon.ico')), { stdio: 'inherit', windowsHide: true });
console.log('Built ' + out);
