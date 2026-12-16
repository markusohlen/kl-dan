'use strict';

const fs = require('fs');
const path = require('path');

const MANIFEST = 'tool.json';

// How each script type is started. Windows PowerShell rather than PowerShell 7, because every PC has it.
const RUNNERS = {
  '.ps1': file => ({ exe: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file] }),
  '.js': file => ({ exe: 'node.exe', args: [file] }),
  '.cmd': file => ({ exe: file, args: [] }),
  '.bat': file => ({ exe: file, args: [] }),
  '.exe': file => ({ exe: file, args: [] }),
};

// How an option is passed to each script type. Batch files get none: cmd.exe would interpret characters in the values.
const OPTION_ARGS = {
  '.ps1': (name, value) => (value === true ? ['-' + name] : ['-' + name + ':' + value]),
  '.js': (name, value) => (value === true ? ['--' + name] : ['--' + name + '=' + value]),
  '.exe': (name, value) => (value === true ? ['--' + name] : ['--' + name + '=' + value]),
};

const OPTION_TYPES = ['checkbox', 'text', 'choice'];

const TEMPLATE = `# This runs in a terminal pane: Write-Host shows output, and a non-zero exit code (or an uncaught error) counts as failed.
# To ask for something, don't use Read-Host. Add it to "options" in tool.json and the app shows a form before it runs:
#   "options": [
#     { "name": "Force", "type": "checkbox", "label": "Overwrite files", "description": "Optional help", "default": false },
#     { "name": "Branch", "type": "text", "label": "Branch", "default": "main" },
#     { "name": "Target", "type": "choice", "label": "Target", "choices": ["dev", "qa"] }
#   ]
# Each one arrives as a parameter: param([switch]\$Force, [string]\$Branch, [string]\$Target)
# If the tool deletes or changes something, describe it in "warning" in tool.json; the form then shows it first.
# It starts in the folder of the pane it was run from. Files next to this script are in $PSScriptRoot.
$ErrorActionPreference = 'Stop'

Write-Host "Running in $(Get-Location)"
`;

function readOptions(manifest, ext) {
  const options = manifest.options === undefined ? [] : manifest.options;
  if (!Array.isArray(options)) throw new Error('"options" must be a list');
  if (options.length && !OPTION_ARGS[ext]) throw new Error('"options" do not work with ' + ext + ' files');
  return options.map(o => {
    if (!o || !/^[a-z]\w*$/i.test(o.name)) throw new Error('every option needs a "name" made of letters and digits');
    if (!OPTION_TYPES.includes(o.type)) throw new Error('option ' + o.name + ': "type" must be one of ' + OPTION_TYPES.join(', '));
    const option = { name: o.name, type: o.type, label: String(o.label || o.name), description: String(o.description || '') };
    if (o.type === 'checkbox') option.default = o.default === true;
    else option.default = o.default === undefined ? '' : String(o.default);
    if (o.type === 'choice') {
      if (!Array.isArray(o.choices) || !o.choices.length) throw new Error('option ' + o.name + ': "choices" must list the values');
      option.choices = o.choices.map(String);
      if (!option.choices.includes(option.default)) option.default = option.choices[0];
    }
    return option;
  });
}

function readTool(dir) {
  const tool = { dir, name: path.basename(dir), description: '', warning: '', options: [], file: null, error: null };
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, MANIFEST), 'utf8').replace(/^﻿/, ''));
    if (manifest.name) tool.name = String(manifest.name);
    if (manifest.description) tool.description = String(manifest.description);
    if (manifest.warning) tool.warning = String(manifest.warning);
    if (typeof manifest.run !== 'string' || !manifest.run) throw new Error('"run" must name the script to start');
    const file = path.resolve(dir, manifest.run);
    const ext = path.extname(file).toLowerCase();
    if (!RUNNERS[ext]) throw new Error('"run" must be one of ' + Object.keys(RUNNERS).join(', '));
    if (!fs.existsSync(file)) throw new Error(manifest.run + ' was not found');
    tool.options = readOptions(manifest, ext);
    tool.file = file;
  } catch (e) {
    tool.error = MANIFEST + ': ' + e.message;
  }
  return tool;
}

// Broken tools are listed with their error, so whoever is writing one can see what is wrong.
function listTools(sources) {
  const out = [];
  for (const { source, dir } of sources) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (!fs.existsSync(path.join(full, MANIFEST))) continue;
      out.push(Object.assign({ id: source + '/' + e.name, source }, readTool(full)));
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

// An unchecked checkbox and an empty text are left out, so the script's own default applies.
function toolCommand(tool, values) {
  const ext = path.extname(tool.file).toLowerCase();
  const { exe, args } = RUNNERS[ext](tool.file);
  for (const o of tool.options) {
    const value = values && values[o.name] !== undefined ? values[o.name] : o.default;
    if (o.type === 'checkbox') { if (value === true) args.push(...OPTION_ARGS[ext](o.name, true)); }
    else if (value !== '') args.push(...OPTION_ARGS[ext](o.name, String(value)));
  }
  return { exe, args };
}

function createTool(root, name) {
  name = String(name).trim();
  const folder = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!folder) throw new Error('The name needs at least one letter or digit.');
  const dir = path.join(root, folder);
  if (fs.existsSync(dir)) throw new Error('There is already a tool in ' + dir + '.');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, MANIFEST), JSON.stringify({ name, description: '', run: 'run.ps1' }, null, 2) + '\n');
  fs.writeFileSync(path.join(dir, 'run.ps1'), TEMPLATE);
  return dir;
}

module.exports = { listTools, toolCommand, createTool };
