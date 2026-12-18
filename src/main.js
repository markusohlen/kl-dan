'use strict';

const { app, BrowserWindow, ipcMain, Notification, clipboard, shell, dialog, Menu, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');
const { StringDecoder } = require('string_decoder');
const { buildIcons } = require('./icon');
const { LAUNCHER_SRC, cscPath, launcherCscArgs } = require('./launcher-build');
const { listTools, toolCommand, createTool } = require('./tools');
const { USAGE_ARGS, readUsage } = require('./usage');
const { latestReleaseTag } = require('./releases');

const ROOT = path.join(__dirname, '..');
const HOST_SRC = path.join(ROOT, 'host', 'ConptyHost.cs');
const HOST_EXE = path.join(ROOT, 'bin', 'ctermhost.exe');
const ICON_DIR = path.join(ROOT, 'assets');
const ICON_PNG = path.join(ICON_DIR, 'icon.png');
const ICON_ICO = path.join(ICON_DIR, 'icon.ico');
const DEBUG = process.env.CLAUDE_TERM_DEBUG === '1';
const PROFILE = (process.env.CLAUDE_TERM_PROFILE || '').replace(/[^\w-]/g, '');
// Set by the installed launcher (launcher/Launcher.cs); absent when running from a development checkout.
const LAUNCHER = process.env.CLAUDE_TERM_LAUNCHER && fs.existsSync(process.env.CLAUDE_TERM_LAUNCHER) ? process.env.CLAUDE_TERM_LAUNCHER : null;
// Windows shows one Start entry per app ID, and Electron creates its own "Electron" shortcut for notifications
// when none carries the ID, so a development copy must not share the installed app's ID.
const APP_ID = LAUNCHER ? 'Kladan' : 'Kladan.Dev';

app.setName('Klådan');
if (PROFILE) app.setPath('userData', path.join(app.getPath('appData'), 'Klådan ' + PROFILE));
app.setAppUserModelId(APP_ID);
// Toast notifications need a Start Menu shortcut carrying the app ID and this CLSID; a fixed value keeps it stable across runs.
const TOAST_CLSID = LAUNCHER ? '{8E2C4B1A-5D3F-4A6E-9B7C-1F2E3D4C5B6A}' : '{3B9D2E7F-6A1C-4F8B-A2D5-7E4C1B9F0D3E}';
app.setToastActivatorCLSID(TOAST_CLSID);
if (DEBUG) app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

if (process.argv.includes('--install-shortcut')) {
  app.whenReady().then(() => { installShortcut(); app.quit(); });
  return;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
  return;
}

const USER = app.getPath('userData');
const SETTINGS_FILE = path.join(USER, 'settings.json');
const STATE_FILE = path.join(USER, 'state.json');
const HOOKS_FILE = path.join(USER, 'claude-hooks.json');
const UPDATE_FILE = path.join(USER, 'update.json');
const CLIP_DIR = path.join(os.tmpdir(), 'kladan');
const SHARED_TOOLS = path.join(ROOT, 'tools');
const MY_TOOLS = path.join(USER, 'tools');

function detectProjectRoots() {
  const home = os.homedir();
  const candidates = [
    'C:\\Dev', 'C:\\Source', 'C:\\Src', 'C:\\Repos', 'C:\\Projects', 'C:\\Code', 'C:\\Git',
    'D:\\Dev', 'D:\\Source', 'D:\\Repos', 'D:\\Projects', 'D:\\Code',
    path.join(home, 'source', 'repos'), path.join(home, 'repos'), path.join(home, 'Projects'),
    path.join(home, 'Documents', 'GitHub'), path.join(home, 'dev'), path.join(home, 'code'),
  ];
  const found = [];
  const seen = new Set();
  for (const c of candidates) {
    let real;
    try { if (!fs.statSync(c).isDirectory()) continue; real = fs.realpathSync.native(c); } catch { continue; }
    if (seen.has(real.toLowerCase())) continue;
    seen.add(real.toLowerCase());
    found.push(real);
  }
  return found.length ? found : [home];
}

const DEFAULT_SETTINGS = {
  fontFamily: "'Cascadia Mono', 'Cascadia Code', Consolas, monospace",
  fontSize: 14,
  lineHeight: 1.2,
  projectRoots: detectProjectRoots(),
  shell: '',
  claudeCommand: '',
  claudeArgs: [],
  claudeFullscreen: true,
  scrollback: 10000,
  notifications: true,
  usageBar: true,
  usageCheckMinutes: 5,
  copyOnSelect: false,
  confirmQuit: true,
  theme: {},
};

let settings = DEFAULT_SETTINGS;
let win = null;
let hookPort = 0;
const hookToken = crypto.randomBytes(24).toString('hex');
const panes = new Map();
let busyCount = 0;
let pendingState = null;
let stateTimer = null;
let claudePath = null;
let shellCommand = null;
let vscodeFound = false;
let gitPath = null;
let quitting = false;
let relaunchForUpdate = false;
let updateInfo = null;
let updateChecking = false;
let usage = null;
let usageAskedAt = 0;
let usageAsking = false;
let usageSupported = true;
const toasts = new Set();

// ------------------------------------------------------------------ setup

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function writeJsonAtomic(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

function loadSettings() {
  fs.mkdirSync(USER, { recursive: true });
  const user = readJson(SETTINGS_FILE, null);
  if (!user) writeJsonAtomic(SETTINGS_FILE, DEFAULT_SETTINGS);
  settings = Object.assign({}, DEFAULT_SETTINGS, user || {});
  settings.theme = Object.assign({}, (user && user.theme) || {});
}

// A running exe can be renamed but not overwritten, so a new build is swapped in by renaming.
function swapInto(target, built) {
  const old = target + '.old';
  try { fs.rmSync(old, { force: true }); } catch { }
  if (fs.existsSync(target)) fs.renameSync(target, old);
  fs.renameSync(built, target);
  try { fs.rmSync(old, { force: true }); } catch { }
}

function ensureHost() {
  const srcTime = fs.statSync(HOST_SRC).mtimeMs;
  if (fs.existsSync(HOST_EXE) && fs.statSync(HOST_EXE).mtimeMs >= srcTime) return;
  fs.mkdirSync(path.dirname(HOST_EXE), { recursive: true });
  const built = HOST_EXE + '.new.exe';
  execFileSync(cscPath(), ['/nologo', '/target:winexe', '/optimize+', '/out:' + built, HOST_SRC], { windowsHide: true, stdio: 'pipe' });
  swapInto(HOST_EXE, built);
}

// The installed launcher rebuilds itself from the repo's launcher/Launcher.cs whenever that source changes.
function ensureLauncher() {
  if (!LAUNCHER) return;
  const hash = crypto.createHash('sha256').update(fs.readFileSync(LAUNCHER_SRC)).update(fs.readFileSync(ICON_ICO)).digest('hex');
  const stamp = LAUNCHER + '.source';
  if (fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === hash) return;
  const built = LAUNCHER + '.new.exe';
  execFile(cscPath(), launcherCscArgs(built, ICON_ICO), { windowsHide: true }, err => {
    if (err) { console.error('launcher build failed', err); return; }
    try { swapInto(LAUNCHER, built); fs.writeFileSync(stamp, hash); } catch (e) { console.error('launcher swap failed', e); }
  });
}

const PROGRAMS_DIR = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
const PINNED_DIR = path.join(app.getPath('appData'), 'Microsoft', 'Internet Explorer', 'Quick Launch', 'User Pinned', 'TaskBar');
const samePath = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

function readLink(file) {
  try { return fs.existsSync(file) ? shell.readShortcutLink(file) : null; } catch { return null; }
}

function launcherShortcut() {
  return {
    target: LAUNCHER,
    args: '',
    cwd: path.dirname(LAUNCHER),
    description: 'Terminal built for Claude Code',
    icon: LAUNCHER,
    iconIndex: 0,
    appUserModelId: APP_ID,
    toastActivatorClsid: TOAST_CLSID,
  };
}

function ensureInstalledShortcut() {
  if (!LAUNCHER || PROFILE) return;
  const lnk = path.join(PROGRAMS_DIR, 'Klådan.lnk');
  const cur = readLink(lnk);
  if (cur && samePath(cur.target, LAUNCHER) && !cur.args && cur.appUserModelId === APP_ID &&
    String(cur.toastActivatorClsid).toUpperCase() === TOAST_CLSID) return;
  shell.writeShortcutLink(lnk, 'create', launcherShortcut());
}

// The shortcut of ours that Windows should list for APP_ID, if there is one.
function ownShortcut() {
  if (PROFILE) return null;
  const lnk = path.join(PROGRAMS_DIR, LAUNCHER ? 'Klådan.lnk' : 'Klådan (dev).lnk');
  const cur = readLink(lnk);
  return cur && cur.appUserModelId === APP_ID ? lnk : null;
}

// Electron keeps "<exe product name>.lnk" (Electron.lnk) in the Start Menu for toast notifications and recreates it
// at every start, pointing at the bare electron.exe with no app and no icon. Windows lists one Start entry per app ID,
// so that shortcut hides ours, and taskbar pins made from it open an empty Electron window. Electron also registers
// the bare electron.exe as the COM server that starts the app from a notification. Once Electron has done this,
// remove its shortcut (ours carries the same app ID and CLSID), repair pins made from it, and register the launcher.
function repairElectronShortcuts() {
  if (!ownShortcut()) return;
  if (LAUNCHER) {
    for (const f of fs.existsSync(PINNED_DIR) ? fs.readdirSync(PINNED_DIR) : []) {
      const file = path.join(PINNED_DIR, f);
      const cur = f.toLowerCase().endsWith('.lnk') ? readLink(file) : null;
      if (cur && cur.appUserModelId === APP_ID && path.basename(cur.target).toLowerCase() === 'electron.exe') {
        try { shell.writeShortcutLink(file, 'create', launcherShortcut()); } catch (e) { console.error('pin', e); }
      }
    }
  }
  const stray = path.join(PROGRAMS_DIR, 'Electron.lnk');
  const serverKey = () => 'HKCU\\Software\\Classes\\CLSID\\' + app.toastActivatorCLSID + '\\LocalServer32';
  let shortcutDone = false;
  let serverDone = !LAUNCHER;
  let tries = 0;
  const step = () => {
    if (!shortcutDone) {
      const cur = readLink(stray);
      if (cur && cur.appUserModelId === APP_ID && samePath(cur.target, process.execPath)) {
        try { fs.unlinkSync(stray); shortcutDone = true; } catch (e) { console.error('stray shortcut', e); }
      }
    }
    if (!serverDone) {
      execFile('reg', ['query', serverKey(), '/ve'], { windowsHide: true }, (err, stdout) => {
        if (err || !String(stdout).toLowerCase().includes(process.execPath.toLowerCase())) return;
        serverDone = true;
        execFile('reg', ['add', serverKey(), '/ve', '/d', '"' + LAUNCHER + '"', '/f'], { windowsHide: true }, e => { if (e) console.error('activator', e); });
      });
    }
    if ((!shortcutDone || !serverDone) && ++tries < 40) setTimeout(step, 500);
  };
  // Creating the notification presenter is what makes Electron write both, so do it now rather than at the first toast.
  Notification.isSupported();
  setTimeout(step, 500);
}

// ------------------------------------------------------------------ updates (installed copies only)

const today = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

function git(args, timeout) {
  return new Promise(resolve => {
    const env = Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' });
    execFile(gitPath, ['-C', ROOT, ...args], { windowsHide: true, timeout, env }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout || '').trim(), err: String(stderr || '').trim() }));
  });
}

function canUpdate() {
  return !!(LAUNCHER && gitPath && fs.existsSync(path.join(ROOT, '.git')));
}

async function checkForUpdate() {
  if (!canUpdate() || updateChecking) return;
  updateChecking = true;
  try {
    const check = await findReleaseUpdate();
    try { writeJsonAtomic(UPDATE_FILE, { lastCheck: today(), ok: check.ok, error: check.error }); } catch { }
    if (!check.update) return;
    updateInfo = check.update;
    toRenderer('update', updateInfo);
  } finally {
    updateChecking = false;
  }
}

// Installed copies run the latest GitHub release, so an update is any latest release other than the one checked out,
// even an older one: whatever is marked Latest is what should run.
async function findReleaseUpdate() {
  const remote = await git(['remote', 'get-url', 'origin'], 15000);
  if (!remote.ok) return { ok: false, error: remote.err };
  let tag;
  try { tag = await latestReleaseTag(remote.out); } catch (e) { return { ok: false, error: e.message }; }
  const tagRef = 'refs/tags/' + tag;
  const fetch = await git(['fetch', '--quiet', '--no-tags', 'origin', '+' + tagRef + ':' + tagRef], 120000);
  if (!fetch.ok) return { ok: false, error: fetch.err };
  const head = (await git(['rev-parse', 'HEAD'], 15000)).out;
  const release = (await git(['rev-parse', tagRef + '^{commit}'], 15000)).out;
  if (!release || release === head) return { ok: true };
  const range = 'HEAD..' + tagRef;
  const count = parseInt((await git(['rev-list', '--count', range], 15000)).out, 10) || 0;
  const log = await git(['log', '--format=%s', '-n', '8', range], 15000);
  return { ok: true, update: { version: tag, count, subjects: log.out.split('\n').filter(Boolean) } };
}

// The launcher fetches on every start; while running, check once each morning.
function scheduleUpdates() {
  if (!canUpdate()) return;
  if (process.env.CLAUDE_TERM_FETCH === 'ok') {
    try { writeJsonAtomic(UPDATE_FILE, { lastCheck: today(), ok: true }); } catch { }
  } else {
    setTimeout(checkForUpdate, 15000);
  }
  setInterval(() => {
    if (updateInfo || new Date().getHours() < 6) return;
    if (readJson(UPDATE_FILE, {}).lastCheck !== today()) checkForUpdate();
  }, 10 * 60 * 1000);
}

function ensureIcons() {
  const srcTime = fs.statSync(path.join(__dirname, 'icon.js')).mtimeMs;
  const fresh = f => fs.existsSync(f) && fs.statSync(f).mtimeMs >= srcTime;
  if (fresh(ICON_PNG) && fresh(ICON_ICO)) return;
  const { png, ico } = buildIcons();
  fs.mkdirSync(ICON_DIR, { recursive: true });
  fs.writeFileSync(ICON_PNG, png);
  fs.writeFileSync(ICON_ICO, ico);
}

function installShortcut() {
  ensureIcons();
  const programs = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs');
  const options = {
    target: process.execPath,
    args: '"' + ROOT + '"',
    cwd: ROOT,
    description: 'Terminal built for Claude Code',
    icon: ICON_ICO,
    iconIndex: 0,
    appUserModelId: APP_ID,
    toastActivatorClsid: TOAST_CLSID,
  };
  const lnk = path.join(programs, 'Klådan (dev).lnk');
  const ok = shell.writeShortcutLink(lnk, fs.existsSync(lnk) ? 'replace' : 'create', options);
  console.log(ok ? 'Shortcut written: ' + lnk : 'Could not write shortcut: ' + lnk);
}

// Searched in JS rather than with where.exe, whose output uses the OEM codepage and mangles non-ASCII paths.
function which(name) {
  const dirs = (process.env.PATH || '').split(';').map(d => d.trim().replace(/^"|"$/g, '')).filter(Boolean);
  const exts = ['.exe', '.cmd', '.bat', '.com'];
  for (const ext of exts) {
    for (const dir of dirs) {
      const full = path.join(dir, name + ext);
      try { if (fs.statSync(full).isFile()) return full; } catch { }
    }
  }
  return null;
}

function resolveCommands() {
  claudePath = settings.claudeCommand || which('claude');
  if (!claudePath) {
    const local = path.join(os.homedir(), '.local', 'bin', 'claude.exe');
    if (fs.existsSync(local)) claudePath = local;
  }
  vscodeFound = !!which('code');
  gitPath = which('git');
  if (settings.shell) shellCommand = settings.shell;
  else {
    const pwsh = which('pwsh');
    shellCommand = pwsh ? quoteArg(pwsh) + ' -NoLogo' : 'powershell.exe -NoLogo';
  }
}

function writeHooksFile() {
  const exe = HOST_EXE.replace(/\\/g, '/');
  const command = (/\s/.test(exe) ? '"' + exe + '"' : exe) + ' hook';
  const entry = [{ hooks: [{ type: 'command', command, timeout: 10 }] }];
  const config = { hooks: {} };
  for (const ev of ['SessionStart', 'UserPromptSubmit', 'Notification', 'Stop', 'SessionEnd']) config.hooks[ev] = entry;
  writeJsonAtomic(HOOKS_FILE, config);
}

// CommandLineToArgvW quoting.
function quoteArg(a) {
  a = String(a);
  if (a && !/[\s"]/.test(a)) return a;
  let r = '"';
  let bs = 0;
  for (const ch of a) {
    if (ch === '\\') { bs++; continue; }
    if (ch === '"') { r += '\\'.repeat(bs * 2 + 1) + '"'; bs = 0; continue; }
    r += '\\'.repeat(bs) + ch;
    bs = 0;
  }
  return r + '\\'.repeat(bs * 2) + '"';
}

function commandLine(exe, args) {
  const parts = [quoteArg(exe), ...args.map(quoteArg)].join(' ');
  return /\.(cmd|bat)$/i.test(exe) ? 'cmd.exe /d /s /c "' + parts + '"' : parts;
}

function claudeEnv() {
  const env = Object.assign({}, process.env);
  // Started from inside a Claude Code session (e.g. while developing): don't leak its session markers into new sessions.
  if (env.CLAUDECODE) {
    const agentOnly = ['NO_COLOR', 'GIT_TERMINAL_PROMPT', 'GIT_EDITOR', 'GIT_ASKPASS', 'NoDefaultCurrentDirectoryInExePath'];
    for (const k of Object.keys(env)) if (k === 'CLAUDECODE' || k.startsWith('CLAUDE_') || agentOnly.includes(k)) delete env[k];
  }
  for (const k of Object.keys(env)) if (k.startsWith('ELECTRON_') || k.startsWith('CLAUDE_TERM_')) delete env[k];
  return env;
}

function paneEnv(id) {
  const env = claudeEnv();
  env.CLAUDE_TERM_PORT = String(hookPort);
  env.CLAUDE_TERM_TOKEN = hookToken;
  env.CLAUDE_TERM_PANE = id;
  env.COLORTERM = 'truecolor';
  if (settings.claudeFullscreen) env.CLAUDE_CODE_NO_FLICKER = '1';
  else delete env.CLAUDE_CODE_NO_FLICKER;
  return env;
}

// ------------------------------------------------------------------ panes

function frame(type, payload) {
  const h = Buffer.alloc(5);
  h[0] = type;
  h.writeInt32LE(payload.length, 1);
  return Buffer.concat([h, payload]);
}

function sendFrame(p, type, payload) {
  if (!p.proc || p.closed) return;
  try { p.proc.stdin.write(frame(type, payload)); } catch { }
}

function toRenderer(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

// Each pane keeps the tail of its output and size changes, so a garbled screen can be saved and replayed (Ctrl+Shift+L).
const RECORD_LIMIT = 4 * 1024 * 1024;
const CAPTURE_DIR = path.join(os.tmpdir(), 'kladan', 'captures');

function record(p, entry) {
  entry.t = Date.now();
  const size = entry.d ? entry.d.length : 16;
  p.rec.push(entry);
  p.recSize += size;
  while (p.recSize > RECORD_LIMIT && p.rec.length > 1) {
    const old = p.rec.shift();
    p.recSize -= old.d ? old.d.length : 16;
    p.recDropped = true;
    if (old.size) p.headSize = old.size;
  }
}

function saveCapture(p, screen) {
  fs.mkdirSync(CAPTURE_DIR, { recursive: true });
  const old = fs.readdirSync(CAPTURE_DIR).filter(f => f.endsWith('.jsonl')).sort();
  for (const f of old.slice(0, Math.max(0, old.length - 4))) { try { fs.unlinkSync(path.join(CAPTURE_DIR, f)); } catch { } }
  const file = path.join(CAPTURE_DIR, 'capture-' + new Date().toISOString().replace(/[:.]/g, '-') + '.jsonl');
  const lines = [JSON.stringify({ pane: p.id, kind: p.kind, started: p.started, truncated: !!p.recDropped, size: p.headSize || null })];
  for (const e of p.rec) lines.push(JSON.stringify(e));
  lines.push(JSON.stringify({ t: Date.now(), screen }));
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

function flushPane(p) {
  p.timer = null;
  if (!p.out) return;
  const data = p.out;
  p.out = '';
  record(p, { d: data });
  p.unacked += data.length;
  toRenderer('pty:data', p.id, data);
  if (!p.paused && p.unacked > 4 * 1024 * 1024) { p.paused = true; p.proc.stdout.pause(); }
}

function spawnPane(opts) {
  const id = String(opts.id);
  if (panes.has(id)) killPane(id);
  let cmd;
  if (opts.kind === 'claude') {
    if (!claudePath) return { ok: false, error: 'Claude Code (claude.exe) was not found on PATH. Set "claudeCommand" in settings.' };
    const args = ['--settings', HOOKS_FILE];
    if (opts.resume) args.push('--resume', String(opts.resume));
    else if (opts.continue) args.push('--continue');
    for (const a of settings.claudeArgs || []) args.push(String(a));
    cmd = commandLine(claudePath, args);
  } else if (opts.kind === 'tool') {
    const tool = allTools().find(t => t.id === opts.tool);
    if (!tool) return { ok: false, error: 'This tool no longer exists.' };
    if (tool.error) return { ok: false, error: tool.error };
    const { exe, args } = toolCommand(tool, opts.toolValues);
    cmd = commandLine(exe, args);
  } else {
    cmd = shellCommand;
  }
  const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : os.homedir();
  const cols = Math.max(2, Math.min(1000, opts.cols | 0 || 100));
  const rows = Math.max(1, Math.min(500, opts.rows | 0 || 30));
  let proc;
  try {
    proc = spawn(HOST_EXE, ['run', String(cols), String(rows), cwd, cmd], {
      cwd, env: paneEnv(id), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
  } catch (e) {
    return { ok: false, error: e.message };
  }
  const p = { id, kind: opts.kind, proc, out: '', timer: null, unacked: 0, paused: false, closed: false, err: '', rec: [], recSize: 0, started: Date.now() };
  record(p, { size: [cols, rows] });
  panes.set(id, p);
  const decoder = new StringDecoder('utf8');
  proc.stdout.on('data', chunk => {
    p.out += decoder.write(chunk);
    if (!p.timer) p.timer = setTimeout(() => flushPane(p), 4);
  });
  proc.stderr.on('data', chunk => { p.err += chunk.toString('utf8'); });
  proc.stdin.on('error', () => { });
  proc.on('error', e => { p.err += e.message; });
  proc.on('close', code => {
    p.out += decoder.end();
    if (p.timer) clearTimeout(p.timer);
    flushPane(p);
    p.closed = true;
    if (panes.get(id) === p) panes.delete(id);
    toRenderer('pty:exit', id, code, p.err.replace(/^ctermhost: /, '').trim());
  });
  return { ok: true, cwd };
}

function killPane(id) {
  const p = panes.get(id);
  if (!p) return;
  panes.delete(id);
  sendFrame(p, 2, Buffer.alloc(0));
  try { p.proc.stdin.end(); } catch { }
  const proc = p.proc;
  setTimeout(() => { if (proc.exitCode === null) { try { proc.kill(); } catch { } } }, 4000);
}

ipcMain.handle('pty:spawn', (_e, opts) => spawnPane(opts || {}));
ipcMain.on('pty:write', (_e, id, data) => {
  const p = panes.get(String(id));
  if (p && typeof data === 'string' && data) sendFrame(p, 0, Buffer.from(data, 'utf8'));
});
ipcMain.on('pty:resize', (_e, id, cols, rows) => {
  const p = panes.get(String(id));
  if (!p) return;
  const c = Math.max(2, Math.min(1000, cols | 0));
  const r = Math.max(1, Math.min(500, rows | 0));
  const b = Buffer.alloc(4);
  b.writeInt16LE(c, 0);
  b.writeInt16LE(r, 2);
  // Output still queued for the renderer was produced at the old size; send it first so the recording keeps the order.
  if (p.timer) { clearTimeout(p.timer); flushPane(p); }
  record(p, { size: [c, r] });
  sendFrame(p, 1, b);
});
ipcMain.handle('pty:capture', (_e, id, screen) => {
  const p = panes.get(String(id));
  if (!p) return null;
  try { return saveCapture(p, Array.isArray(screen) ? screen.map(String) : []); } catch (e) { console.error('capture', e); return null; }
});
ipcMain.on('pty:kill', (_e, id) => killPane(String(id)));
ipcMain.on('pty:ack', (_e, id, n) => {
  const p = panes.get(String(id));
  if (!p) return;
  p.unacked = Math.max(0, p.unacked - (n | 0));
  if (p.paused && p.unacked < 512 * 1024) { p.paused = false; p.proc.stdout.resume(); }
});

// ------------------------------------------------------------------ plan usage

const MINUTE = 60 * 1000;

function refreshUsage(maxAge) {
  if (!settings.usageBar || !claudePath || !usageSupported || usageAsking) return;
  const now = Date.now();
  const wasReset = usage && usage.limits.some(l => l.resetsAt && l.resetsAt <= now && l.resetsAt > usageAskedAt);
  if (!wasReset && now - usageAskedAt < maxAge) return;
  usageAskedAt = now;
  usageAsking = true;
  const script = /\.(cmd|bat)$/i.test(claudePath);
  const file = script ? 'cmd.exe' : claudePath;
  const args = script ? ['/d', '/s', '/c', '"' + [claudePath, ...USAGE_ARGS].map(quoteArg).join(' ') + '"'] : USAGE_ARGS;
  const options = { cwd: USER, env: claudeEnv(), windowsHide: true, windowsVerbatimArguments: script, timeout: 30000 };
  const child = execFile(file, args, options, (err, stdout) => {
    usageAsking = false;
    if (err) { console.error('usage', err.message); return; }
    try {
      const next = readUsage(stdout, Date.now());
      // Asking again would cost tokens every time.
      if (!next) { usageSupported = false; console.error('usage: this Claude Code version has no /usage for scripts'); return; }
      if (!next.limits.length) return;
      usage = next;
      toRenderer('usage', usage);
    } catch (e) { console.error('usage', e.message); }
  });
  child.stdin.on('error', () => { });
  child.stdin.end();
}

function scheduleUsage() {
  const minutes = Math.max(1, Number(settings.usageCheckMinutes) || DEFAULT_SETTINGS.usageCheckMinutes);
  refreshUsage(0);
  setInterval(() => { if (busyCount > 0 || (win && win.isFocused())) refreshUsage(minutes * MINUTE); }, 10 * 1000);
}

ipcMain.on('usage:refresh', (_e, force) => refreshUsage(force ? 5000 : MINUTE));

// ------------------------------------------------------------------ hook + debug server

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function startServer() {
  return new Promise(resolve => {
    const server = http.createServer(async (req, res) => {
      const done = (code, body, type) => { res.writeHead(code, { 'Content-Type': type || 'text/plain' }); res.end(body); };
      try {
        if (req.headers['x-token'] !== hookToken) return done(403, 'forbidden');
        if (req.method === 'POST' && req.url === '/hook') {
          const body = await readBody(req, 1024 * 1024);
          let payload = {};
          try { payload = JSON.parse(body); } catch { }
          toRenderer('hook', String(req.headers['x-pane'] || ''), payload);
          if (payload && payload.hook_event_name === 'Stop') refreshUsage(MINUTE);
          return done(200, 'ok');
        }
        if (DEBUG && req.method === 'POST' && req.url === '/debug/exec') {
          const code = await readBody(req, 1024 * 1024);
          const result = await win.webContents.executeJavaScript(code, true);
          return done(200, JSON.stringify(result === undefined ? null : result), 'application/json');
        }
        if (DEBUG && req.method === 'GET' && req.url === '/debug/shot') {
          win.webContents.invalidate();
          await new Promise(r => setTimeout(r, 120));
          const img = await win.webContents.capturePage();
          return done(200, img.toPNG(), 'image/png');
        }
        if (DEBUG && req.method === 'POST' && req.url === '/debug/key') {
          const ev = JSON.parse(await readBody(req, 65536));
          win.focus();
          win.webContents.sendInputEvent({ type: 'keyDown', keyCode: ev.keyCode, modifiers: ev.modifiers || [] });
          if (ev.char) win.webContents.sendInputEvent({ type: 'char', keyCode: ev.char, modifiers: ev.modifiers || [] });
          win.webContents.sendInputEvent({ type: 'keyUp', keyCode: ev.keyCode, modifiers: ev.modifiers || [] });
          return done(200, 'ok');
        }
        if (DEBUG && req.method === 'POST' && req.url === '/debug/update-check') {
          await checkForUpdate();
          return done(200, JSON.stringify({ canUpdate: canUpdate(), updateInfo }), 'application/json');
        }
        if (DEBUG && req.method === 'POST' && req.url === '/debug/mouse') {
          const ev = JSON.parse(await readBody(req, 65536));
          win.webContents.sendInputEvent(ev);
          return done(200, 'ok');
        }
        done(404, 'not found');
      } catch (e) {
        done(500, String(e && e.stack || e));
      }
    });
    server.listen(0, '127.0.0.1', () => {
      hookPort = server.address().port;
      if (DEBUG) writeJsonAtomic(path.join(USER, 'debug.json'), { port: hookPort, token: hookToken });
      resolve();
    });
  });
}

// ------------------------------------------------------------------ app IPC

function listProjects() {
  const out = [];
  const seen = new Set();
  for (const root of settings.projectRoots || []) {
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name.startsWith('$')) continue;
      const full = path.join(root, e.name);
      const key = full.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ name: e.name, path: full });
    }
  }
  out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return out;
}

function themeBackground() {
  return (settings.theme && settings.theme.background) || '#181818';
}

ipcMain.handle('app:init', () => ({
  settings,
  state: readJson(STATE_FILE, null),
  home: os.homedir(),
  locale: app.getSystemLocale(),
  claudeFound: !!claudePath,
  settingsFile: SETTINGS_FILE,
  debug: DEBUG,
  update: updateInfo,
  usage,
}));

ipcMain.on('update:restart', () => {
  if (!win || !LAUNCHER) return;
  relaunchForUpdate = true;
  win.close();
});

ipcMain.on('state:save', (_e, state) => {
  pendingState = state;
  if (!stateTimer) stateTimer = setTimeout(flushState, 400);
});

function flushState() {
  if (stateTimer) { clearTimeout(stateTimer); stateTimer = null; }
  if (!pendingState) return;
  const state = pendingState;
  pendingState = null;
  if (win && !win.isDestroyed()) {
    const b = win.getNormalBounds();
    state.window = { x: b.x, y: b.y, width: b.width, height: b.height, maximized: win.isMaximized() };
  }
  try { writeJsonAtomic(STATE_FILE, state); } catch { }
}

ipcMain.handle('projects:list', () => ({ roots: settings.projectRoots || [], projects: listProjects() }));
ipcMain.handle('settings:setProjectRoots', (_e, roots) => {
  if (!Array.isArray(roots)) return { error: 'Invalid folder list.' };
  let file = {};
  if (fs.existsSync(SETTINGS_FILE)) {
    try { file = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); } catch (e) {
      return { error: 'settings.json has a syntax error, so it was not changed: ' + e.message };
    }
  }
  const clean = [];
  const seen = new Set();
  for (const r of roots) {
    if (typeof r !== 'string' || !r.trim()) continue;
    const full = path.resolve(r.trim());
    if (seen.has(full.toLowerCase())) continue;
    seen.add(full.toLowerCase());
    clean.push(full);
  }
  file.projectRoots = clean;
  writeJsonAtomic(SETTINGS_FILE, file);
  settings.projectRoots = clean;
  return { roots: clean };
});
function allTools() {
  return listTools([{ source: 'mine', dir: MY_TOOLS }, { source: 'shared', dir: SHARED_TOOLS }]);
}

ipcMain.handle('tools:list', () => {
  fs.mkdirSync(MY_TOOLS, { recursive: true });
  // The installed copy is a clone that updates itself, so its shared tools are edited in a development checkout instead.
  const tools = allTools().map(t => Object.assign(t, { editable: t.source === 'mine' || !LAUNCHER }));
  return { folder: MY_TOOLS, tools };
});
ipcMain.handle('tools:create', (_e, name) => {
  try { return { dir: createTool(MY_TOOLS, name) }; } catch (e) { return { error: e.message }; }
});
ipcMain.handle('dialog:pickFolder', async (_e, start) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: start || undefined });
  return r.canceled ? null : r.filePaths[0];
});
ipcMain.handle('fs:stat', (_e, p) => {
  try {
    const st = fs.statSync(String(p));
    return { exists: true, isDir: st.isDirectory() };
  } catch {
    return { exists: false, isDir: false };
  }
});
ipcMain.on('open:file', (_e, target) => {
  if (!target || typeof target.path !== 'string') return;
  let st;
  try { st = fs.statSync(target.path); } catch { return; }
  if (st.isDirectory()) { shell.openPath(target.path); return; }
  if (vscodeFound) {
    const p = target.path.replace(/\\/g, '/');
    const suffix = target.line ? ':' + target.line + (target.col ? ':' + target.col : '') : '';
    shell.openExternal('vscode://file/' + encodeURI(p).replace(/#/g, '%23').replace(/\?/g, '%3F') + suffix);
  } else {
    shell.openPath(target.path);
  }
});
ipcMain.on('open:url', (_e, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) shell.openExternal(url);
});
ipcMain.on('open:settings', () => shell.openPath(SETTINGS_FILE));
ipcMain.handle('clip:read', async () => {
  const text = await clipboard.readText().catch(() => '');
  const hasImage = !text && await clipboard.has('image/png').catch(() => false);
  return { text, hasImage };
});
ipcMain.on('clip:write', (_e, text) => { if (typeof text === 'string') clipboard.writeText(text).catch(() => { }); });
ipcMain.handle('clip:saveImage', async () => {
  const items = await clipboard.read().catch(() => []);
  const item = items.find(i => i.types.includes('image/png'));
  if (!item) return null;
  const blob = await item.getType('image/png');
  const data = Buffer.from(await blob.arrayBuffer());
  if (!data.length) return null;
  fs.mkdirSync(CLIP_DIR, { recursive: true });
  const file = path.join(CLIP_DIR, 'clipboard-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png');
  fs.writeFileSync(file, data);
  return file;
});
ipcMain.on('notify', (_e, n) => {
  if (!settings.notifications || !Notification.isSupported() || !n) return;
  const toast = new Notification({ title: String(n.title || 'Klådan'), body: String(n.body || ''), icon: ICON_PNG, silent: false });
  toasts.add(toast);
  toast.on('click', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
    toRenderer('focus-pane', n.paneId);
  });
  toast.on('close', () => toasts.delete(toast));
  setTimeout(() => toasts.delete(toast), 60000);
  toast.show();
});
ipcMain.on('win:attention', (_e, on) => { if (win && !win.isFocused()) win.flashFrame(!!on); });
ipcMain.on('win:title', (_e, title) => { if (win && typeof title === 'string') win.setTitle(title); });
ipcMain.on('state:busy', (_e, n) => { busyCount = n | 0; });

// ------------------------------------------------------------------ window

function validBounds(b) {
  if (!b || !b.width || !b.height) return null;
  const visible = screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return b.x < a.x + a.width - 50 && b.x + b.width > a.x + 50 && b.y < a.y + a.height - 50 && b.y + 30 > a.y;
  });
  return visible ? b : null;
}

function createWindow() {
  const state = readJson(STATE_FILE, null);
  const bounds = validBounds(state && state.window);
  win = new BrowserWindow({
    width: bounds ? bounds.width : 1280,
    height: bounds ? bounds.height : 820,
    x: bounds ? bounds.x : undefined,
    y: bounds ? bounds.y : undefined,
    minWidth: 400,
    minHeight: 250,
    title: 'Klådan',
    backgroundColor: themeBackground(),
    icon: nativeImage.createFromPath(ICON_PNG),
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      backgroundThrottling: false,
    },
  });
  // The taskbar takes its button and pin icon from these window properties, not from the window icon.
  win.setAppDetails({
    appId: APP_ID,
    appIconPath: LAUNCHER || ICON_ICO,
    appIconIndex: 0,
    relaunchCommand: LAUNCHER ? '"' + LAUNCHER + '"' : '"' + process.execPath + '" "' + ROOT + '"',
    relaunchDisplayName: 'Klådan',
  });
  if (state && state.window && state.window.maximized) win.maximize();
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('focus', () => { win.flashFrame(false); toRenderer('win:focus', true); });
  win.on('blur', () => toRenderer('win:focus', false));
  win.on('close', e => {
    if (quitting) return;
    if (settings.confirmQuit && busyCount > 0) {
      const choice = dialog.showMessageBoxSync(win, {
        type: 'question',
        buttons: ['Quit', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Klådan',
        message: busyCount === 1 ? '1 pane is still working.' : busyCount + ' panes are still working.',
        detail: 'Quitting stops them. Claude panes reopen with their conversation next time.',
      });
      if (choice !== 0) { e.preventDefault(); relaunchForUpdate = false; return; }
    }
    quitting = true;
    if (relaunchForUpdate) app.relaunch({ execPath: LAUNCHER, args: [] });
    flushState();
    for (const id of [...panes.keys()]) killPane(id);
  });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

// Chromium moves switches ahead of positional arguments, so the folder is taken as any existing directory argument.
function openFolderArg(argv, cwd) {
  for (const a of argv.slice(1)) {
    if (!a || a.startsWith('-')) continue;
    const full = path.resolve(cwd || process.cwd(), a);
    if (full.toLowerCase() === ROOT.toLowerCase()) continue;
    try { if (fs.statSync(full).isDirectory()) return full; } catch { }
  }
  return null;
}

app.on('second-instance', (_e, argv, cwd) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  const dir = openFolderArg(argv, cwd);
  if (dir) toRenderer('open-folder', dir);
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  loadSettings();
  try {
    ensureHost();
  } catch (e) {
    dialog.showErrorBox('Klådan', 'Could not build the console host (bin\\ctermhost.exe):\n\n' + (e.stderr ? e.stderr.toString() : e.message));
    app.quit();
    return;
  }
  ensureIcons();
  resolveCommands();
  writeHooksFile();
  await startServer();
  createWindow();
  try { ensureInstalledShortcut(); } catch (e) { console.error('shortcut', e); }
  try { repairElectronShortcuts(); } catch (e) { console.error('electron shortcut', e); }
  try { ensureLauncher(); } catch (e) { console.error('launcher', e); }
  scheduleUpdates();
  scheduleUsage();
  const dir = openFolderArg(process.argv);
  if (dir) win.webContents.once('did-finish-load', () => setTimeout(() => toRenderer('open-folder', dir), 300));
});

app.on('window-all-closed', () => app.quit());
