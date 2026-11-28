import { CancelledError } from '../utils/cancellation';
import { GitClient, GitRunOptions } from './gitClient';
import { ConflictDetail, describeConflictDetails } from './conflictDetails';
import { parseMergeTreeOutput } from './mergeTreeOutput';

/** What happens to a blocked file's local changes after "stash → pull → stash pop". */
export type RestorePrediction = 'clean' | 'conflict' | 'notPredicted';

/** Why a file blocks the pull. */
export type BlockedReason =
  /** The pull updates this file and you have uncommitted changes in it. */
  | 'changedByTarget'
  /** A non-fast-forward merge needs every staged change committed first (the index must match HEAD). */
  | 'stagedBeforeMerge';

export interface BlockedFile {
  readonly path: string;
  readonly reason: BlockedReason;
  readonly restore: RestorePrediction;
  /** Why the restore could not be predicted, when `restore` is `notPredicted`. */
  readonly note?: string;
  /** For `restore === 'conflict'`: line counts and where Git puts the conflict markers. */
  readonly detail?: ConflictDetail;
}

/**
 * Uncommitted work that would stop Git from merging the target. Git refuses to merge (or pull)
 * when it would have to overwrite local changes or untracked files.
 */
export interface WorkingTreeCheck {
  /** Files with uncommitted changes (staged or unstaged) that stop the pull. */
  readonly blockedTracked: readonly BlockedFile[];
  /** Untracked files in the way of files the merge would create. */
  readonly blockedUntracked: readonly string[];
  /**
   * Files you deleted (unstaged) that the merge updates. Git does not block on these: it brings
   * the file back with the target's content, silently undoing the deletion.
   */
  readonly revertedDeletions: readonly string[];
  /** True when the pull fast-forwards (your branch has no commits of its own). */
  readonly fastForward: boolean;
}

export const EMPTY_WORKING_TREE_CHECK: WorkingTreeCheck = {
  blockedTracked: [],
  blockedUntracked: [],
  revertedDeletions: [],
  fastForward: true,
};

export interface DiffEntry {
  /** Git status letter: A, M, D or T. */
  readonly status: string;
  readonly path: string;
}

/** Parses `git diff-tree -r -z --name-status --no-renames` output (`<status>\0<path>\0`…). */
export function parseNameStatus(stdout: string): DiffEntry[] {
  const fields = stdout.split('\0');
  const entries: DiffEntry[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    if (fields[i] === '') {
      break;
    }
    entries.push({ status: fields[i], path: fields[i + 1] });
  }
  return entries;
}

/**
 * Applies Git's pre-merge rules: the merge stops if it would update a path with local changes,
 * or write a file where an untracked file (or a file/directory clash) is in the way.
 */
export function findBlockers(
  updated: readonly DiffEntry[],
  unstaged: readonly string[],
  untracked: readonly string[],
): { tracked: string[]; untracked: string[] } {
  const updatedPaths = new Set(updated.map((entry) => entry.path));
  const written = updated.filter((entry) => entry.status !== 'D').map((entry) => entry.path);
  const tracked = [...new Set(unstaged)].filter((p) => updatedPaths.has(p)).sort();
  const blockedUntracked = [...new Set(untracked)]
    .filter(
      (u) =>
        written.includes(u) ||
        written.some((p) => p.startsWith(`${u}/`) || u.startsWith(`${p}/`)),
    )
    .sort();
  return { tracked, untracked: blockedUntracked };
}

/** Same isolation flags as the staged-snapshot write-tree: never touch split-index/fsmonitor state in .git. */
const INDEX_ISOLATION = ['-c', 'core.splitIndex=false', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false'];


export interface WorkingTreeCheckRequest {
  readonly git: GitClient;
  /** Options for every Git call: repository cwd, signal, and the isolated index/object environment. */
  readonly options: GitRunOptions & { readonly env: Readonly<Record<string, string>> };
  /** A second temporary index file (inside the simulation workspace) for building the local tree. */
  readonly localIndexPath: string;
  readonly headCommit: string;
  readonly headTree: string;
  readonly targetCommit: string;
  /** True when HEAD is an ancestor of the target, so a pull fast-forwards. */
  readonly fastForward: boolean;
  /** Staged paths (including the source path of staged renames). */
  readonly staged: readonly string[];
  readonly unstaged: readonly string[];
  /** Subset of `unstaged` that is deleted in the working tree. */
  readonly deleted: readonly string[];
  readonly untracked: readonly string[];
}

/**
 * Answers "what happens if I pull (merge the target) right now, with my uncommitted work in place?":
 *
 * - Files with local changes (staged or unstaged) that the pull would update block it, as do
 *   untracked files where the target adds files. For a non-fast-forward merge Git also refuses
 *   while anything at all is staged ("the index must match HEAD").
 * - For each blocked file it predicts the result of "git stash → pull → git stash pop":
 *   base = HEAD, ours = HEAD merged with the target, theirs = HEAD + your local versions.
 *
 * Everything runs in the temporary index/object store. Files with a Git filter (e.g. Git LFS)
 * are not hashed, because running a filter could write to the repository.
 */
export async function checkWorkingTree(request: WorkingTreeCheckRequest): Promise<WorkingTreeCheck> {
  const { git, options } = request;
  if (request.staged.length + request.unstaged.length + request.untracked.length === 0) {
    return { ...EMPTY_WORKING_TREE_CHECK, fastForward: request.fastForward };
  }

  // What the pull would produce from your current HEAD, and which paths it would write.
  const pull = await git.run(
    ['merge-tree', '--write-tree', '-z', '--name-only', '--messages', request.headCommit, request.targetCommit],
    { ...options, timeoutMs: 300_000 },
  );
  if (pull.exitCode !== 0 && pull.exitCode !== 1) {
    throw new Error(`git merge-tree (HEAD with target) failed: ${pull.stderr.trim() || `exit ${pull.exitCode}`}`);
  }
  const pulled = parseMergeTreeOutput(pull.stdout);
  const diff = await git.runOrThrow(
    ['diff-tree', '-r', '-z', '--name-status', '--no-renames', request.headTree, pulled.tree],
    options,
  );
  const updated = parseNameStatus(diff);

  // Like Git: a file missing from the working tree (deleted, not staged) is recreated, not "overwritten".
  const staged = new Set(request.staged);
  const unstagedDeletions = request.deleted.filter((p) => !staged.has(p));
  const local = [...new Set([...request.staged, ...request.unstaged])].filter((p) => !unstagedDeletions.includes(p));
  const touched = findBlockers(updated, local, request.untracked);
  const touchedSet = new Set(touched.tracked);
  const blockedPaths = request.fastForward
    ? touched.tracked
    : [...new Set([...touched.tracked, ...request.staged])].sort();
  const reasonOf = (p: string): BlockedReason => (touchedSet.has(p) ? 'changedByTarget' : 'stagedBeforeMerge');

  const written = new Set(updated.filter((entry) => entry.status !== 'D').map((entry) => entry.path));
  const base = {
    fastForward: request.fastForward,
    blockedUntracked: touched.untracked,
    revertedDeletions: unstagedDeletions.filter((p) => written.has(p)).sort(),
  };
  const notPredicted = (note: string): WorkingTreeCheck => ({
    blockedTracked: blockedPaths.map((p) => ({ path: p, reason: reasonOf(p), restore: 'notPredicted', note })),
    ...base,
  });

  if (blockedPaths.length === 0) {
    return { blockedTracked: [], ...base };
  }
  if (pulled.conflictedPaths.length > 0) {
    return notPredicted('Your committed work already conflicts with the target; resolve that merge first.');
  }
  try {
    const restore = await predictRestore(request, pulled.tree, blockedPaths);
    return {
      blockedTracked: blockedPaths.map((p) => ({
        reason: reasonOf(p),
        ...(restore.get(p) ?? { path: p, restore: 'clean' as const }),
      })),
      ...base,
    };
  } catch (error) {
    if (error instanceof CancelledError) {
      throw error;
    }
    return notPredicted(`The restore could not be predicted: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function filteredPaths(request: WorkingTreeCheckRequest, paths: readonly string[]): Promise<Set<string>> {
  const stdout = await request.git.runOrThrow(['check-attr', '-z', '--stdin', 'filter'], {
    ...request.options,
    input: paths.join('\0') + '\0',
  });
  const fields = stdout.split('\0');
  const filtered = new Set<string>();
  for (let i = 0; i + 2 < fields.length; i += 3) {
    const value = fields[i + 2];
    if (value !== 'unspecified' && value !== 'unset') {
      filtered.add(fields[i]);
    }
  }
  return filtered;
}

type Restore = { path: string; restore: RestorePrediction; note?: string; detail?: ConflictDetail };

/** Simulates `git stash pop` after the pull: base = HEAD, ours = pull result, theirs = HEAD + your local versions. */
async function predictRestore(
  request: WorkingTreeCheckRequest,
  pulledTree: string,
  blocked: readonly string[],
): Promise<Map<string, Restore>> {
  const { git } = request;
  const results = new Map<string, Restore>();
  const filtered = await filteredPaths(request, blocked);
  for (const p of filtered) {
    results.set(p, {
      path: p,
      restore: 'notPredicted',
      note: 'This file uses a Git filter (for example Git LFS), which Lookout does not run.',
    });
  }
  const predictable = blocked.filter((p) => !filtered.has(p));
  if (predictable.length === 0) {
    return results;
  }

  // Temporary index = HEAD + your working-tree versions of the blocked files (line endings normalised by Git).
  const local = { ...request.options, env: { ...request.options.env, GIT_INDEX_FILE: request.localIndexPath } };
  await git.runOrThrow([...INDEX_ISOLATION, 'read-tree', request.headTree], local);
  await git.runOrThrow([...INDEX_ISOLATION, 'update-index', '--add', '--remove', '-z', '--stdin'], {
    ...local,
    input: predictable.join('\0') + '\0',
  });
  const localTree = (await git.runOrThrow([...INDEX_ISOLATION, 'write-tree'], local)).trim();

  const commitTree = async (tree: string, parents: string[], message: string): Promise<string> =>
    (
      await git.runOrThrow(
        ['commit-tree', '--no-gpg-sign', ...parents.flatMap((parent) => ['-p', parent]), '-m', message, tree],
        request.options,
      )
    ).trim();
  const localCommit = await commitTree(localTree, [request.headCommit], 'Lookout: local changes (simulation only)');
  const pullCommit = await commitTree(
    pulledTree,
    [request.headCommit, request.targetCommit],
    'Lookout: simulated pull (simulation only)',
  );

  const result = await git.run(
    ['merge-tree', '--write-tree', '-z', '--name-only', '--messages', pullCommit, localCommit],
    { ...request.options, timeoutMs: 300_000 },
  );
  if (result.exitCode !== 0 && result.exitCode !== 1) {
    throw new Error(result.stderr.trim() || `git merge-tree exited with ${result.exitCode}`);
  }
  const restored = parseMergeTreeOutput(result.stdout);
  const conflicted = new Set(restored.conflictedPaths);
  // Explain each conflict: your changes vs the pull's, relative to HEAD, and where the markers land.
  const details = await describeConflictDetails({
    git,
    options: request.options,
    base: request.headCommit,
    yours: localCommit,
    theirs: pullCommit,
    mergedTree: restored.tree,
    paths: predictable.filter((p) => conflicted.has(p)),
  }).catch(() => new Map<string, ConflictDetail>());
  for (const p of predictable) {
    results.set(
      p,
      conflicted.has(p) ? { path: p, restore: 'conflict', detail: details.get(p) } : { path: p, restore: 'clean' },
    );
  }
  return results;
}
