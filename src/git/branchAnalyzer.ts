import { GitClient, GitCommandError } from './gitClient';

/** What HEAD currently points to. */
export type HeadState =
  | { readonly kind: 'branch'; readonly branch: string; readonly commit: string }
  /** On a branch that has no commits yet (freshly initialised repository). */
  | { readonly kind: 'unborn'; readonly branch: string }
  | { readonly kind: 'detached'; readonly commit: string };

/** Resolves HEAD to a commit id, or `undefined` if HEAD has no commit yet. */
async function resolveHeadCommit(git: GitClient, cwd: string, signal?: AbortSignal): Promise<string | undefined> {
  const args = ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'];
  const result = await git.run(args, { cwd, signal });
  if (result.exitCode === 0) {
    return result.stdout.trim();
  }
  if (result.exitCode === 1) {
    return undefined;
  }
  throw new GitCommandError(args, result);
}

/** Detects the current branch, detached HEAD or unborn branch. Read-only. */
export async function getHeadState(git: GitClient, repoRoot: string, signal?: AbortSignal): Promise<HeadState> {
  const symbolicArgs = ['symbolic-ref', '--quiet', '--short', 'HEAD'];
  const symbolic = await git.run(symbolicArgs, { cwd: repoRoot, signal });
  const commit = await resolveHeadCommit(git, repoRoot, signal);

  if (symbolic.exitCode === 0) {
    const branch = symbolic.stdout.trim();
    return commit === undefined ? { kind: 'unborn', branch } : { kind: 'branch', branch, commit };
  }
  // Exit 1 with --quiet means HEAD is not a symbolic ref, i.e. detached.
  if (symbolic.exitCode === 1 && commit !== undefined) {
    return { kind: 'detached', commit };
  }
  throw new GitCommandError(symbolicArgs, symbolic);
}

export interface UpstreamBranch {
  /** Short display name, e.g. `origin/Staging`. */
  readonly name: string;
  /** Full ref, e.g. `refs/remotes/origin/Staging` (or `refs/heads/x` for a local upstream). */
  readonly ref: string;
  /** Remote name, or `undefined` when the upstream is a local branch. */
  readonly remote: string | undefined;
}

/** Reads the configured upstream of a local branch. Uses local config only (no network). */
export async function getUpstream(
  git: GitClient,
  repoRoot: string,
  branch: string,
  signal?: AbortSignal,
): Promise<UpstreamBranch | undefined> {
  const ref = `refs/heads/${branch}`;
  const stdout = await git.runOrThrow(
    ['for-each-ref', '--format=%(refname)%00%(upstream)%00%(upstream:short)%00%(upstream:remotename)', ref],
    { cwd: repoRoot, signal },
  );
  for (const line of stdout.split('\n')) {
    const [refname, upstreamRef, upstreamShort, remote] = line.split('\0');
    if (refname === ref && upstreamRef) {
      return { name: upstreamShort || upstreamRef, ref: upstreamRef, remote: remote && remote !== '.' ? remote : undefined };
    }
  }
  return undefined;
}

/** Resolves a ref to a commit id, or `undefined` if it does not exist. */
export async function resolveCommit(
  git: GitClient,
  repoRoot: string,
  ref: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const args = ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`];
  const result = await git.run(args, { cwd: repoRoot, signal });
  if (result.exitCode === 0) {
    return result.stdout.trim();
  }
  if (result.exitCode === 1) {
    return undefined;
  }
  throw new GitCommandError(args, result);
}

export interface AheadBehind {
  /** Commits reachable from `local` but not from `other`. */
  readonly ahead: number;
  /** Commits reachable from `other` but not from `local`. */
  readonly behind: number;
}

export async function countAheadBehind(
  git: GitClient,
  repoRoot: string,
  local: string,
  other: string,
  signal?: AbortSignal,
): Promise<AheadBehind> {
  const stdout = await git.runOrThrow(['rev-list', '--left-right', '--count', `${local}...${other}`], {
    cwd: repoRoot,
    signal,
  });
  const [ahead, behind] = stdout.trim().split(/\s+/).map((value) => Number.parseInt(value, 10));
  if (!Number.isFinite(ahead) || !Number.isFinite(behind)) {
    throw new Error(`Unexpected rev-list output: ${JSON.stringify(stdout)}`);
  }
  return { ahead, behind };
}

/** Best common ancestor, or `undefined` when the histories are unrelated. */
export async function findMergeBase(
  git: GitClient,
  repoRoot: string,
  a: string,
  b: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const args = ['merge-base', a, b];
  const result = await git.run(args, { cwd: repoRoot, signal });
  if (result.exitCode === 0) {
    return result.stdout.trim();
  }
  if (result.exitCode === 1) {
    return undefined;
  }
  throw new GitCommandError(args, result);
}

export interface CommitSummary {
  readonly hash: string;
  readonly shortHash: string;
  readonly author: string;
  /** ISO 8601 author date. */
  readonly date: string;
  readonly subject: string;
}

/** Lists up to `limit` commits reachable from `include` but not from `exclude`, newest first. */
export async function listCommits(
  git: GitClient,
  repoRoot: string,
  include: string,
  exclude: string,
  limit: number,
  signal?: AbortSignal,
): Promise<CommitSummary[]> {
  const stdout = await git.runOrThrow(
    [
      'log',
      '--no-show-signature',
      '--no-color',
      `--max-count=${limit}`,
      '--format=%H%x1f%h%x1f%an%x1f%aI%x1f%s%x1e',
      `${exclude}..${include}`,
    ],
    { cwd: repoRoot, signal },
  );
  return stdout
    .split('\x1e')
    .map((record) => record.trim())
    .filter((record) => record.length > 0)
    .map((record) => {
      const [hash, shortHash, author, date, subject] = record.split('\x1f');
      return { hash, shortHash, author, date, subject: subject ?? '' };
    });
}

export function shortCommit(commit: string): string {
  return commit.slice(0, 8);
}

export function describeHead(head: HeadState): string {
  switch (head.kind) {
    case 'branch':
      return `branch "${head.branch}" at ${shortCommit(head.commit)}`;
    case 'unborn':
      return `branch "${head.branch}" (no commits yet)`;
    case 'detached':
      return `detached HEAD at ${shortCommit(head.commit)}`;
  }
}
