import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { makeTreeWritable } from '../../src/utils/tempWorkspace';

const PREFIX = 'lookout-test-';

/** Creates an empty temporary directory owned by the test. */
export function makeTempDir(): string {
  // Canonical path: Git reports symlink-resolved (macOS /tmp) and long-name (Windows 8.3) paths.
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), PREFIX)));
}

/** Removes a directory created by makeTempDir, refusing anything else. */
export function removeTempDir(dir: string): void {
  const resolved = path.resolve(dir);
  const tmpRoot = fs.realpathSync.native(os.tmpdir());
  if (path.dirname(resolved) !== tmpRoot || !path.basename(resolved).startsWith(PREFIX)) {
    throw new Error(`Refusing to delete non-test directory: ${resolved}`);
  }
  // Git writes object files read-only; newer Node versions cannot delete those on Windows otherwise.
  makeTreeWritable(resolved);
  fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

let emptyGlobalConfig: string | undefined;

/**
 * An empty file used as the global Git config. (os.devNull is not usable:
 * Git for Windows cannot open `\\.\nul` as a config file.)
 */
function isolatedGlobalConfig(): string {
  if (!emptyGlobalConfig) {
    const dir = makeTempDir();
    emptyGlobalConfig = path.join(dir, 'gitconfig');
    fs.writeFileSync(emptyGlobalConfig, '');
    process.once('exit', () => removeTempDir(dir));
  }
  return emptyGlobalConfig;
}

/** Runs git in `cwd`, isolated from the user's global and system configuration. */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: isolatedGlobalConfig(),
      GIT_CONFIG_NOSYSTEM: '1',
      // Keep the helper's own read-only commands (status, diff) from refreshing the index.
      GIT_OPTIONAL_LOCKS: '0',
      GIT_AUTHOR_NAME: 'Lookout Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Lookout Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  });
}

/** Initialises a repository on a branch deliberately not named main/master. */
export function initRepo(dir: string, branch = 'trunk'): void {
  git(dir, 'init', '--quiet', `--initial-branch=${branch}`);
  git(dir, 'config', 'commit.gpgsign', 'false');
}

export function commitFile(dir: string, file: string, content: string, message: string): string {
  const full = path.join(dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  git(dir, 'add', '--', file);
  git(dir, 'commit', '--quiet', '-m', message);
  return git(dir, 'rev-parse', 'HEAD').trim();
}

export function writeFile(dir: string, file: string, content: string): void {
  const full = path.join(dir, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

/** Runs git where failure is expected (e.g. a conflicting merge); returns whether it succeeded. */
export function gitMayFail(cwd: string, ...args: string[]): boolean {
  try {
    git(cwd, ...args);
    return true;
  } catch {
    return false;
  }
}

export interface RemoteFixture {
  /** Temp directory containing everything below; remove with removeTempDir. */
  readonly root: string;
  /** Bare repository acting as the shared remote. */
  readonly remote: string;
  /** The developer's clone that Lookout analyzes. */
  readonly work: string;
  /** Another developer's clone, used to push incoming commits. */
  readonly other: string;
  readonly branch: string;
}

/**
 * Bare remote whose default branch is `branch` (deliberately not main/master),
 * seeded with one commit, plus two clones.
 */
export function createRemoteFixture(branch = 'develop'): RemoteFixture {
  const root = makeTempDir();
  const remote = path.join(root, 'remote.git');
  git(root, 'init', '--quiet', '--bare', `--initial-branch=${branch}`, remote);

  const other = path.join(root, 'other');
  git(root, 'clone', '--quiet', remote, other);
  git(other, 'symbolic-ref', 'HEAD', `refs/heads/${branch}`);
  git(other, 'config', 'commit.gpgsign', 'false');
  commitFile(other, 'shared.txt', 'line 1\nline 2\nline 3\n', 'initial');
  git(other, 'push', '--quiet', 'origin', branch);

  const work = path.join(root, 'work');
  git(root, 'clone', '--quiet', remote, work);
  git(work, 'config', 'commit.gpgsign', 'false');
  return { root, remote, work, other, branch };
}

/** Pushes a new commit to the remote from the "other" clone. */
export function pushFromOther(fixture: RemoteFixture, file: string, content: string, message: string): void {
  commitFile(fixture.other, file, content, message);
  git(fixture.other, 'push', '--quiet', 'origin', `HEAD:${fixture.branch}`);
}

/** Captures HEAD, branch, local branches, index, working tree and untracked files, to prove nothing changed. */
export function snapshotLocalState(dir: string): string {
  return [
    git(dir, 'rev-parse', 'HEAD'),
    gitMayFail(dir, 'symbolic-ref', '-q', 'HEAD') ? git(dir, 'symbolic-ref', '-q', 'HEAD') : '(detached)',
    git(dir, 'for-each-ref', 'refs/heads'),
    git(dir, 'ls-files', '--stage', '-z'),
    git(dir, 'status', '--porcelain=v2', '-z', '--untracked-files=all'),
    git(dir, 'diff'),
    git(dir, 'diff', '--cached'),
  ].join('\n----\n');
}

/** Stops Git from discovering a repository above the temp directory (e.g. a dotfiles repo in $HOME). */
export function isolateGitDiscovery(): void {
  process.env.GIT_CEILING_DIRECTORIES = fs.realpathSync.native(os.tmpdir());
}
