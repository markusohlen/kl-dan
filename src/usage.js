'use strict';

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

// Claude answers /usage itself, without a model call. Safe mode keeps the user's hooks and plugins out of it.
const USAGE_ARGS = ['-p', '/usage', '--output-format', 'json', '--no-session-persistence', '--safe-mode'];

// "Dec 16, 5pm", "Dec 16 at 5:30pm" or "5pm", in local time. The year is never given.
function parseReset(text, now) {
  const m = /\bresets\s+(?:([a-z]{3})[a-z]*\s+(\d{1,2})(?:,|\s+at)?\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(text);
  if (!m) return null;
  let hour = +m[3];
  if (m[5]) hour = hour % 12 + (m[5].toLowerCase() === 'pm' ? 12 : 0);
  const minute = +(m[4] || 0);
  const today = new Date(now);
  if (!m[1]) {
    const at = new Date(today.getFullYear(), today.getMonth(), today.getDate(), hour, minute);
    if (at <= today) at.setDate(at.getDate() + 1);
    return at.getTime();
  }
  const month = MONTHS.indexOf(m[1].toLowerCase());
  if (month < 0) return null;
  const years = [-1, 0, 1].map(d => new Date(today.getFullYear() + d, month, +m[2], hour, minute).getTime());
  return years.reduce((a, b) => Math.abs(b - now) < Math.abs(a - now) ? b : a);
}

function parseWindow(text) {
  const m = /\bday \d+ of (\d+)\b|\bof (\d+)h\b/.exec(text);
  if (!m) return null;
  return m[1] ? +m[1] * DAY : +m[2] * HOUR;
}

function parseUsage(text, now) {
  const limits = [];
  let recent = null;
  let section = null;
  for (const line of String(text).split(/\r?\n/)) {
    const limit = /^(\S.*?):\s*(\d+(?:\.\d+)?)% used\b(.*)$/.exec(line);
    if (limit) {
      limits.push({ name: limit[1], percent: Math.min(100, +limit[2]), resetsAt: parseReset(limit[3], now), windowMs: parseWindow(limit[3]) });
      continue;
    }
    const heading = /^Last (\S+)(?: · (.*))?$/.exec(line);
    if (heading) {
      section = { title: 'Last ' + heading[1], summary: heading[2] || '', rows: [] };
      if (!recent) recent = section;
      continue;
    }
    const row = section && /^\s+(\d+)%\s+(.+)$/.exec(line);
    if (row) section.rows.push({ percent: +row[1], text: row[2] });
  }
  return { limits, recent };
}

// Returns null when Claude did not answer as the /usage command, which means the text went to a model as a prompt.
function readUsage(stdout, now) {
  const reply = JSON.parse(stdout);
  if (reply.local_command !== 'usage') return null;
  return Object.assign({ at: now }, parseUsage(reply.result, now));
}

module.exports = { USAGE_ARGS, parseUsage, readUsage };
