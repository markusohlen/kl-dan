// Drives a running app started with CLAUDE_TERM_DEBUG=1.
//   node test/drive.js exec "<js>"        evaluate in the renderer, print JSON
//   node test/drive.js shot <file.png>    screenshot of the window
//   node test/drive.js key <KeyCode> [mod,mod] [char]
//   node test/drive.js mouse '<json>'     raw sendInputEvent payload
const fs = require('fs');
const path = require('path');
const http = require('http');

const profile = process.env.CLAUDE_TERM_PROFILE ? ' ' + process.env.CLAUDE_TERM_PROFILE : '';
const cfg = JSON.parse(fs.readFileSync(path.join(process.env.APPDATA, 'Claude Terminal' + profile, 'debug.json'), 'utf8'));

function request(method, url, body) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: cfg.port, method, path: url, headers: { 'X-Token': cfg.token } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

(async () => {
  const [cmd, a, b, c] = process.argv.slice(2);
  let r;
  if (cmd === 'exec') r = await request('POST', '/debug/exec', a);
  else if (cmd === 'execf') r = await request('POST', '/debug/exec', fs.readFileSync(a, 'utf8'));
  else if (cmd === 'shot') { r = await request('GET', '/debug/shot'); if (r.status === 200) { fs.writeFileSync(a, r.body); console.log('saved ' + a); return; } }
  else if (cmd === 'key') r = await request('POST', '/debug/key', JSON.stringify({ keyCode: a, modifiers: b ? b.split(',').filter(Boolean) : [], char: c }));
  else if (cmd === 'mouse') r = await request('POST', '/debug/mouse', a);
  else if (cmd === 'update-check') r = await request('POST', '/debug/update-check');
  else throw new Error('unknown command');
  console.log(r.status === 200 ? r.body.toString() : 'HTTP ' + r.status + ': ' + r.body.toString());
})().catch(e => { console.error(e.message); process.exit(1); });
