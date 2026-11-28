import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { GitClient } from '../src/git/gitClient';
import {
  classifyRemoteFailure,
  fetchRemote,
  listRemotes,
  queryRemoteDefaultBranch,
  readRecordedDefaultBranch,
  summariseGitError,
} from '../src/git/remoteAnalyzer';
import { nullLogger } from '../src/utils/logger';
import { createRemoteFixture, git, isolateGitDiscovery, removeTempDir } from './helpers/tempRepo';

describe('classifyRemoteFailure', () => {
  const cases: Array<[string, string]> = [
    ["fatal: Authentication failed for 'https://example.invalid/r.git/'", 'authentication'],
    ['fatal: could not read Username for \'https://example.invalid\': terminal prompts disabled', 'authentication'],
    ['git@example.invalid: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'authentication'],
    ["fatal: unable to access 'https://example.invalid/': Could not resolve host: example.invalid", 'network'],
    ['ssh: connect to host example.invalid port 22: Connection timed out', 'network'],
    ["fatal: 'nope' does not appear to be a git repository", 'remoteConfiguration'],
    ['remote: Repository not found.', 'remoteConfiguration'],
    ['something unexpected happened', 'unknown'],
  ];
  for (const [stderr, expected] of cases) {
    it(`classifies ${JSON.stringify(stderr.slice(0, 50))} as ${expected}`, () => {
      assert.equal(classifyRemoteFailure(stderr), expected);
    });
  }
});

describe('summariseGitError', () => {
  it('keeps fatal/error lines and redacts credentials', () => {
    const text = summariseGitError("hint: try again\nfatal: unable to access 'https://bob:tok3n@host/r.git/': 403\n");
    assert.equal(text, "fatal: unable to access 'https://***@host/r.git/': 403");
  });
});

describe('remote operations against a local bare remote', () => {
  const client = new GitClient(nullLogger);
  const roots: string[] = [];
  before(isolateGitDiscovery);
  after(() => roots.forEach(removeTempDir));

  it('lists remotes, reads the recorded default branch and fetches', async () => {
    const fx = createRemoteFixture('develop');
    roots.push(fx.root);
    assert.deepEqual(await listRemotes(client, fx.work), ['origin']);
    assert.equal(await readRecordedDefaultBranch(client, fx.work, 'origin'), 'develop');
    const attempt = await fetchRemote(client, fx.work, 'origin');
    assert.equal(attempt.succeeded, true);
  });

  it('queries the default branch from the remote when it is not recorded locally', async () => {
    const fx = createRemoteFixture('release-line');
    roots.push(fx.root);
    git(fx.work, 'remote', 'set-head', 'origin', '--delete');
    assert.equal(await readRecordedDefaultBranch(client, fx.work, 'origin'), undefined);
    assert.deepEqual(await queryRemoteDefaultBranch(client, fx.work, 'origin'), { ok: true, branch: 'release-line' });
  });

  it('reports a fetch from a missing remote as a remote configuration failure', async () => {
    const fx = createRemoteFixture();
    roots.push(fx.root);
    git(fx.work, 'remote', 'set-url', 'origin', `${fx.root}/missing.git`);
    const attempt = await fetchRemote(client, fx.work, 'origin');
    assert.equal(attempt.succeeded, false);
    assert.equal(attempt.failureKind, 'remoteConfiguration');
    assert.ok(attempt.detail && attempt.detail.length > 0);
  });
});
