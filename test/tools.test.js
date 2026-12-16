const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { listTools, toolCommand, createTool } = require('../src/tools');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-terminal-tools-'));
const list = () => listTools([{ source: 'mine', dir: root }]);
const write = (folder, manifest) => {
  fs.mkdirSync(path.join(root, folder), { recursive: true });
  fs.writeFileSync(path.join(root, folder, 'tool.json'), manifest);
};

try {
  {
    const dir = createTool(root, '  Städa "min" databas! ');
    assert.strictEqual(path.basename(dir), 'stada-min-databas');
    const [tool] = list();
    assert.strictEqual(tool.error, null);
    assert.strictEqual(tool.name, 'Städa "min" databas!');
    assert.strictEqual(tool.id, 'mine/stada-min-databas');
    const { exe, args } = toolCommand(tool);
    assert.ok(fs.readFileSync(tool.file, 'utf8').includes('param([switch]$Force'));
    const out = execFileSync(exe, args, { cwd: os.homedir(), encoding: 'utf8', windowsHide: true });
    assert.ok(out.startsWith('Running in '), out);
    assert.throws(() => createTool(root, 'Stada min databas'), /already a tool/);
    assert.throws(() => createTool(root, '..\\'), /letter or digit/);
    console.log('ok   a created tool is listed and runs');
  }
  {
    const options = [
      { name: 'Flag', type: 'checkbox', default: true },
      { name: 'Text', type: 'text' },
      { name: 'Pick', type: 'choice', choices: ['dev', 'qa'] },
    ];
    write('form', JSON.stringify({ run: 'form.ps1', options }));
    fs.writeFileSync(path.join(root, 'form', 'form.ps1'), 'param([switch]$Flag, [string]$Text = "none", [string]$Pick)\n"$Flag|$Text|$Pick"');
    const tool = list().find(t => t.id === 'mine/form');
    assert.strictEqual(tool.error, null);
    const run = values => { const c = toolCommand(tool, values); return execFileSync(c.exe, c.args, { encoding: 'utf8', windowsHide: true }).trim(); };
    assert.strictEqual(run(), 'True|none|dev');
    assert.strictEqual(run({ Flag: false, Text: '-Pick $(1+1) "x"; y', Pick: 'qa' }), 'False|-Pick $(1+1) "x"; y|qa');
    assert.deepStrictEqual(toolCommand(Object.assign({}, tool, { file: 'a.js' }), { Text: 'b c' }).args, ['a.js', '--Flag', '--Text=b c', '--Pick=dev']);
    console.log('ok   options reach the script unchanged');
  }
  {
    write('bad-type', '{ "run": "../form/form.ps1", "options": [{ "name": "A", "type": "date" }] }');
    write('bad-choice', '{ "run": "../form/form.ps1", "options": [{ "name": "A", "type": "choice" }] }');
    write('batch', '{ "run": "a.cmd", "options": [{ "name": "A", "type": "text" }] }');
    fs.writeFileSync(path.join(root, 'batch', 'a.cmd'), '');
    write('bom', '﻿{ "run": "../stada-min-databas/run.ps1" }');
    write('syntax', '{ nope');
    write('no-run', '{ "name": "No run" }');
    write('missing', '{ "run": "gone.ps1" }');
    write('type', '{ "run": "tool.json" }');
    fs.mkdirSync(path.join(root, 'not-a-tool'));
    const byId = Object.fromEntries(list().map(t => [t.id.slice(5), t]));
    assert.strictEqual(byId.bom.error, null);
    assert.strictEqual(byId.bom.name, 'bom');
    assert.match(byId.syntax.error, /^tool\.json: /);
    assert.match(byId['no-run'].error, /"run" must name/);
    assert.match(byId.missing.error, /gone\.ps1 was not found/);
    assert.match(byId.type.error, /must be one of/);
    assert.match(byId['bad-type'].error, /option A: "type"/);
    assert.match(byId['bad-choice'].error, /"choices" must list/);
    assert.match(byId.batch.error, /do not work with \.cmd/);
    assert.ok(!byId['not-a-tool']);
    assert.deepStrictEqual(listTools([{ source: 'mine', dir: path.join(root, 'absent') }]), []);
    console.log('ok   broken tools are listed with their error');
  }
  {
    const shared = listTools([{ source: 'shared', dir: path.join(__dirname, '..', 'tools') }]);
    assert.ok(shared.length);
    for (const t of shared) assert.strictEqual(t.error, null, t.id + ': ' + t.error);
    console.log('ok   every shared tool has a valid tool.json');
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
