const { spawn } = require('child_process');
const path = require('path');
const assert = require('assert');

const HOST = path.join(__dirname, '..', 'bin', 'ctermhost.exe');

function frame(type, payload) {
  const header = Buffer.alloc(5);
  header[0] = type;
  header.writeInt32LE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function start(cmd, cols = 80, rows = 24, cwd = process.cwd()) {
  const proc = spawn(HOST, ['run', String(cols), String(rows), cwd, cmd], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let out = '';
  let err = '';
  proc.stdout.on('data', d => { out += d.toString('utf8'); });
  proc.stderr.on('data', d => { err += d.toString('utf8'); });
  const exited = new Promise(resolve => proc.on('exit', code => resolve(code)));
  return {
    proc, exited,
    get out() { return out; },
    get err() { return err; },
    write: s => proc.stdin.write(frame(0, Buffer.from(s, 'utf8'))),
    resize: (c, r) => { const b = Buffer.alloc(4); b.writeInt16LE(c, 0); b.writeInt16LE(r, 2); proc.stdin.write(frame(1, b)); },
    close: () => proc.stdin.write(frame(2, Buffer.alloc(0))),
  };
}

const wait = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await wait(50); }
  return false;
}

(async () => {
  {
    const t = start('cmd.exe /d /c echo hello-from-conpty & exit 7');
    const code = await t.exited;
    assert.strictEqual(code, 7, 'exit code is passed through');
    assert.ok(t.out.includes('hello-from-conpty'), 'output arrives: ' + JSON.stringify(t.out));
    console.log('ok  one-shot command, output and exit code');
  }
  {
    const t = start('powershell.exe -NoLogo -NoProfile', 100, 30);
    assert.ok(await waitFor(() => t.out.includes('PS ')), 'prompt shows');
    // PSReadLine discards keys typed before it finishes loading, as in any terminal.
    await wait(1500);
    t.write("[Console]::WindowWidth.ToString() + 'x' + [Console]::WindowHeight\r");
    assert.ok(await waitFor(() => t.out.includes('100x30')), 'initial size: ' + JSON.stringify(t.out.slice(-300)));
    t.resize(120, 40);
    await wait(300);
    t.write("'w=' + [Console]::WindowWidth + ',h=' + [Console]::WindowHeight\r");
    assert.ok(await waitFor(() => t.out.includes('w=120,h=40')), 'resize applied');
    t.write("'åäö ÅÄÖ ✓ ' + 'end'\r");
    assert.ok(await waitFor(() => t.out.includes('åäö ÅÄÖ ✓ end')), 'unicode round trip: ' + JSON.stringify(t.out.slice(-300)));
    t.write('exit 3\r');
    assert.strictEqual(await t.exited, 3);
    console.log('ok  interactive input, resize, unicode, exit');
  }
  {
    const t = start('powershell.exe -NoLogo -NoProfile');
    assert.ok(await waitFor(() => t.out.includes('PS ')));
    t.close();
    const code = await Promise.race([t.exited, wait(5000).then(() => 'timeout')]);
    assert.notStrictEqual(code, 'timeout', 'close message ends the session');
    console.log('ok  close message ends the session (code ' + code + ')');
  }
  {
    const t = start('powershell.exe -NoLogo -NoProfile');
    assert.ok(await waitFor(() => t.out.includes('PS ')));
    t.proc.stdin.end();
    const code = await Promise.race([t.exited, wait(5000).then(() => 'timeout')]);
    assert.notStrictEqual(code, 'timeout', 'stdin EOF ends the session');
    console.log('ok  stdin EOF ends the session');
  }
  {
    const t = start('this-command-does-not-exist.exe');
    const code = await t.exited;
    assert.strictEqual(code, 1);
    assert.ok(t.err.includes('Could not start'), t.err);
    console.log('ok  missing command reports an error');
  }
})().catch(e => { console.error('FAIL', e.message); process.exit(1); });
