const assert = require('assert');
const { githubRepoFromRemote, latestReleaseTag } = require('../src/releases');

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const answer = (status, body) => async () => ({ status, ok: status >= 200 && status < 300, json: async () => body });

test('GitHub remotes are recognised in every form git uses', () => {
  const expected = { owner: 'markusohlen', repo: 'kl-dan' };
  assert.deepStrictEqual(githubRepoFromRemote('https://github.com/markusohlen/kl-dan.git'), expected);
  assert.deepStrictEqual(githubRepoFromRemote('https://github.com/markusohlen/kl-dan'), expected);
  assert.deepStrictEqual(githubRepoFromRemote('https://github.com/markusohlen/kl-dan/\n'), expected);
  assert.deepStrictEqual(githubRepoFromRemote('git@github.com:markusohlen/kl-dan.git'), expected);
  assert.strictEqual(githubRepoFromRemote('https://dev.azure.com/org/project/_git/repo'), null);
  assert.strictEqual(githubRepoFromRemote(''), null);
});

test('the latest release tag is read from GitHub\'s answer', async () => {
  let asked;
  const fetchImpl = async (url, options) => { asked = { url, options }; return answer(200, { tag_name: 'v1.2.3' })(); };
  assert.strictEqual(await latestReleaseTag('https://github.com/markusohlen/kl-dan.git', fetchImpl), 'v1.2.3');
  assert.strictEqual(asked.url, 'https://api.github.com/repos/markusohlen/kl-dan/releases/latest');
  assert.ok(asked.options.headers['User-Agent'], 'GitHub refuses requests without a User-Agent');
});

test('no release, a failed request or a missing tag is an error, never a guess', async () => {
  const remote = 'https://github.com/markusohlen/kl-dan.git';
  await assert.rejects(latestReleaseTag(remote, answer(404, {})), /no published release/);
  await assert.rejects(latestReleaseTag(remote, answer(403, {})), /403/);
  await assert.rejects(latestReleaseTag(remote, answer(200, {})), /names no tag/);
  await assert.rejects(latestReleaseTag('C:\\repos\\kladan', answer(200, { tag_name: 'v1.0.0' })), /not a GitHub repository/);
});

(async () => {
  for (const t of tests) {
    await t.fn();
    console.log('ok   ' + t.name);
  }
})().catch(e => { console.error(e); process.exit(1); });
