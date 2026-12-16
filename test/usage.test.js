const assert = require('assert');
const { parseUsage, readUsage } = require('../src/usage');

const now = new Date(2026, 11, 16, 14, 30).getTime();
const time = (...a) => new Date(...a).getTime();
const HOUR = 3600 * 1000;

const SAMPLE = `You are currently using your subscription to power your Claude Code usage

Current session: 22% used · 2h 30m of 5h · resets Dec 16, 5pm (Europe/Stockholm)
Current week (all models): 20% used · day 2 of 7 · resets Dec 21, 7pm (Europe/Stockholm)

What's contributing to your usage?
Approximate · sessions on this machine only · shares overlap

Last 24h · 391 requests · 17 sessions
  62%  Start fresh when you switch tasks · run /clear
  21%  Review the "tenstar" plugin
  Top skills: /tenstar:work-on 12%, /tenstar:ask-devroot 3%

Last 7d · 1159 requests · 42 sessions
  57%  Start fresh when you switch tasks · run /clear
`;

{
  const { limits, recent } = parseUsage(SAMPLE, now);
  assert.deepStrictEqual(limits, [
    { name: 'Current session', percent: 22, resetsAt: time(2026, 11, 16, 17), windowMs: 5 * HOUR },
    { name: 'Current week (all models)', percent: 20, resetsAt: time(2026, 11, 21, 19), windowMs: 7 * 24 * HOUR },
  ]);
  assert.strictEqual(recent.title, 'Last 24h');
  assert.strictEqual(recent.summary, '391 requests · 17 sessions');
  assert.deepStrictEqual(recent.rows.map(r => r.percent), [62, 21]);
  console.log('ok   limits and the last 24 hours are read');
}
{
  const reset = (text, at) => parseUsage('Current session: 5% used · resets ' + text, at || now).limits[0].resetsAt;
  assert.strictEqual(reset('Dec 16, 5:30pm (Europe/Stockholm)'), time(2026, 11, 16, 17, 30));
  assert.strictEqual(reset('Dec 17 at 12am'), time(2026, 11, 17, 0));
  assert.strictEqual(reset('Dec 17, 12pm'), time(2026, 11, 17, 12));
  assert.strictEqual(reset('5pm'), time(2026, 11, 16, 17));
  assert.strictEqual(reset('2am'), time(2026, 11, 17, 2));
  assert.strictEqual(reset('Jan 2, 7pm', time(2026, 11, 30)), time(2027, 0, 2, 19));
  assert.strictEqual(reset('soon'), null);
  assert.strictEqual(parseUsage('Current session: 0% used', now).limits[0].resetsAt, null);
  console.log('ok   reset times, also across midnight and New Year');
}
{
  assert.deepStrictEqual(parseUsage('Estimated cost:        $0.0000\nUsage:                 0 input, 0 output', now), { limits: [], recent: null });
  assert.strictEqual(readUsage(JSON.stringify({ local_command: 'usage', result: SAMPLE }), now).limits.length, 2);
  assert.strictEqual(readUsage(JSON.stringify({ result: 'Current session: 22% used', num_turns: 1 }), now), null);
  console.log('ok   no limits without a subscription, and a model answer is not usage');
}
