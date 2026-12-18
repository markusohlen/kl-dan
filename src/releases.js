// Finds the release that installed copies follow: the one GitHub marks as Latest (never a draft or pre-release).
// launcher/Launcher.cs does the same lookup in C#; keep the two in step.

const GITHUB_REMOTE = /github\.com[/:]([^/]+)\/([^/]+?)(?:\.git)?\/?$/i;
const REQUEST_TIMEOUT_MS = 30000;

function githubRepoFromRemote(remoteUrl) {
  const match = GITHUB_REMOTE.exec(String(remoteUrl || '').trim());
  return match ? { owner: match[1], repo: match[2] } : null;
}

function latestReleaseUrl(remoteUrl) {
  const repo = githubRepoFromRemote(remoteUrl);
  if (!repo) throw new Error(remoteUrl + ' is not a GitHub repository, so it has no releases.');
  return 'https://api.github.com/repos/' + repo.owner + '/' + repo.repo + '/releases/latest';
}

async function latestReleaseTag(remoteUrl, fetchImpl = fetch) {
  const response = await fetchImpl(latestReleaseUrl(remoteUrl), {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Kladan' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (response.status === 404) throw new Error('The repository has no published release yet.');
  if (!response.ok) throw new Error('GitHub answered ' + response.status + ' when asked for the latest release.');
  const release = await response.json();
  if (!release || typeof release.tag_name !== 'string' || !release.tag_name) throw new Error('GitHub\'s latest release names no tag.');
  return release.tag_name;
}

module.exports = { githubRepoFromRemote, latestReleaseTag };
