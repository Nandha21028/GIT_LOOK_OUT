import * as fs from 'node:fs';
import * as path from 'node:path';
import { CancelledError } from '../utils/cancellation';
import type { Logger } from '../utils/logger';
import { redactSensitive } from '../utils/redact';
import { CleanupResult, TempWorkspace } from '../utils/tempWorkspace';
import { describeConflictDetails } from './conflictDetails';
import { GitClient, GitRunOptions, isVersionAtLeast, parseGitVersion } from './gitClient';
import {
  autoMergedPaths,
  ConflictFile,
  describeConflicts,
  MergeMessage,
  parseMergeTreeOutput,
} from './mergeTreeOutput';
import { checkWorkingTree, WorkingTreeCheck } from './workingTreeCheck';

export {
  autoMergedPaths,
  ConflictFile,
  describeConflicts,
  MergeMessage,
  MergeTreeOutput,
  parseMergeTreeOutput,
} from './mergeTreeOutput';
export type { BlockedFile, RestorePrediction, WorkingTreeCheck } from './workingTreeCheck';
export type { ConflictDetail, ConflictRegion, LineCounts } from './conflictDetails';

/** `git merge-tree --write-tree` (the in-memory merge used here) was added in Git 2.38. */
export const MIN_GIT_VERSION_FOR_SIMULATION: readonly [number, number, number] = [2, 38, 0];


export interface SimulationRequest {
  readonly repoRoot: string;
  /** Commit of the current HEAD; the staged snapshot is built on top of it. */
  readonly headCommit: string;
  readonly targetCommit: string;
  readonly targetName: string;
  /** Root folder for extension-owned temporary workspaces. */
  readonly workspaceRoot: string;
  /**
   * Paths with uncommitted work that is not part of the commit. They are not merged, only checked
   * for whether they would block the merge.
   */
  readonly localChanges?: {
    /** Staged paths (including the source path of staged renames). */
    readonly staged?: readonly string[];
    readonly unstaged: readonly string[];
    /** Subset of `unstaged` deleted in the working tree. */
    readonly deleted?: readonly string[];
    readonly untracked: readonly string[];
  };
  readonly signal?: AbortSignal;
}

export type SimulationOutcome =
  | {
      readonly kind: 'completed';
      /** What was merged on our side. Only the staged snapshot is supported. */
      readonly snapshot: 'staged';
      /** True when the staged snapshot equals HEAD (nothing staged). */
      readonly stagedMatchesHead: boolean;
      readonly targetCommit: string;
      readonly conflicts: readonly ConflictFile[];
      readonly autoMerged: readonly string[];
      readonly messages: readonly MergeMessage[];
      /** Uncommitted work that would stop Git from merging, and how it would restore afterwards. */
      readonly workingTree: WorkingTreeCheck;
      readonly durationMs: number;
    }
  /** Simulation could not be performed; never interpret as success. */
  | { readonly kind: 'failed'; readonly reason: string };

export interface SimulationReport {
  readonly outcome: SimulationOutcome;
  readonly cleanup: CleanupResult;
}

const SIMULATION_IDENTITY: Readonly<Record<string, string>> = {
  GIT_AUTHOR_NAME: 'Lookout',
  GIT_AUTHOR_EMAIL: 'lookout@localhost.invalid',
  GIT_COMMITTER_NAME: 'Lookout',
  GIT_COMMITTER_EMAIL: 'lookout@localhost.invalid',
};

async function gitPath(git: GitClient, repoRoot: string, name: string, signal?: AbortSignal): Promise<string> {
  const stdout = await git.runOrThrow(['rev-parse', '--git-path', name], { cwd: repoRoot, signal });
  return path.resolve(repoRoot, stdout.trim());
}

/**
 * Simulates merging `targetCommit` into the staged snapshot (HEAD + index), entirely in isolation:
 *
 * - The index is copied into a temporary workspace; Git reads the copy (`GIT_INDEX_FILE`).
 * - Every object Git writes goes to a temporary object directory (`GIT_OBJECT_DIRECTORY`);
 *   the repository's own objects are only read, as an alternate.
 * - No checkout, worktree, ref, index or working-file change happens in the repository.
 *
 * The temporary workspace is removed afterwards in every case (success, failure, cancellation).
 */
export async function simulateStagedMerge(
  git: GitClient,
  logger: Logger,
  request: SimulationRequest,
): Promise<SimulationReport> {
  const { repoRoot, signal } = request;
  const started = Date.now();

  const versionText = await git.getVersion(signal);
  const version = parseGitVersion(versionText);
  if (!version || !isVersionAtLeast(version, MIN_GIT_VERSION_FOR_SIMULATION)) {
    return {
      outcome: {
        kind: 'failed',
        reason: `Merge simulation requires Git ${MIN_GIT_VERSION_FOR_SIMULATION.join('.')} or later (found "${versionText}").`,
      },
      cleanup: { removed: true },
    };
  }

  const indexPath = await gitPath(git, repoRoot, 'index', signal);
  const objectsPath = await gitPath(git, repoRoot, 'objects', signal);

  const workspace = TempWorkspace.create(request.workspaceRoot);
  logger.info(`Simulation started in ${workspace.directory} (target ${request.targetName}).`);
  let outcome: SimulationOutcome;
  try {
    const tempIndex = workspace.path('index');
    const tempObjects = workspace.path('objects');
    fs.mkdirSync(tempObjects);
    fs.copyFileSync(indexPath, tempIndex);

    const env = {
      ...SIMULATION_IDENTITY,
      GIT_INDEX_FILE: tempIndex,
      GIT_OBJECT_DIRECTORY: tempObjects,
      GIT_ALTERNATE_OBJECT_DIRECTORIES: objectsPath,
    };
    const options = { cwd: repoRoot, signal, env };

    // write-tree rewrites the index it reads (here: the temporary copy). These overrides make that
    // copy a plain, self-contained index, so Git never creates or cleans up split-index
    // (`sharedindex.*`), fsmonitor or untracked-cache state in the repository's .git directory.
    const stagedTree = (
      await git.runOrThrow(
        ['-c', 'core.splitIndex=false', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', 'write-tree'],
        options,
      )
    ).trim();
    const headTree = (await git.runOrThrow(['rev-parse', `${request.headCommit}^{tree}`], options)).trim();
    const snapshotCommit = (
      await git.runOrThrow(
        ['commit-tree', '--no-gpg-sign', '-p', request.headCommit, '-m', 'Lookout staged snapshot (simulation only)', stagedTree],
        options,
      )
    ).trim();

    const mergeArgs = ['merge-tree', '--write-tree', '-z', '--name-only', '--messages', snapshotCommit, request.targetCommit];
    const result = await git.run(mergeArgs, { ...options, timeoutMs: 300_000 });
    if (result.exitCode !== 0 && result.exitCode !== 1) {
      outcome = {
        kind: 'failed',
        reason: `git merge-tree failed (exit ${result.exitCode}): ${redactSensitive(result.stderr.trim() || 'no details')}`,
      };
    } else {
      const parsed = parseMergeTreeOutput(result.stdout);
      const conflicts = await withConflictDetails(git, options, describeConflicts(parsed), snapshotCommit, request.targetCommit, parsed.tree);
      if ((result.exitCode === 1) !== conflicts.length > 0) {
        outcome = {
          kind: 'failed',
          reason: `git merge-tree exit code ${result.exitCode} disagrees with its reported conflicts (${conflicts.length}).`,
        };
      } else {
        const ancestor = await git.run(['merge-base', '--is-ancestor', request.headCommit, request.targetCommit], options);
        if (ancestor.exitCode !== 0 && ancestor.exitCode !== 1) {
          throw new Error(`git merge-base --is-ancestor failed: ${ancestor.stderr.trim()}`);
        }
        const workingTree = await checkWorkingTree({
          git,
          options,
          localIndexPath: workspace.path('index-local'),
          headCommit: request.headCommit,
          headTree,
          targetCommit: request.targetCommit,
          fastForward: ancestor.exitCode === 0,
          staged: request.localChanges?.staged ?? [],
          unstaged: request.localChanges?.unstaged ?? [],
          deleted: request.localChanges?.deleted ?? [],
          untracked: request.localChanges?.untracked ?? [],
        });
        outcome = {
          kind: 'completed',
          snapshot: 'staged',
          stagedMatchesHead: stagedTree === headTree,
          targetCommit: request.targetCommit,
          conflicts,
          autoMerged: autoMergedPaths(parsed),
          messages: parsed.messages,
          workingTree,
          durationMs: Date.now() - started,
        };
      }
    }
  } catch (error) {
    // Cancellation propagates after cleanup; anything else becomes a failed simulation.
    const cleanup = workspace.dispose();
    logCleanup(logger, workspace, cleanup);
    if (error instanceof CancelledError) {
      throw error;
    }
    const reason = error instanceof Error ? error.message : String(error);
    logger.error('Simulation failed', error);
    return { outcome: { kind: 'failed', reason: redactSensitive(reason) }, cleanup };
  }

  const cleanup = workspace.dispose();
  logCleanup(logger, workspace, cleanup);
  if (outcome.kind === 'completed') {
    logger.info(
      `Simulation finished in ${outcome.durationMs} ms: ${outcome.conflicts.length} conflict(s)` +
        (outcome.conflicts.length > 0 ? ` — ${outcome.conflicts.map((c) => c.path).join(', ')}` : '') +
        `; ${outcome.autoMerged.length} file(s) auto-merged` +
        `; ${outcome.workingTree.blockedTracked.length + outcome.workingTree.blockedUntracked.length} local file(s) would block the merge.`,
    );
  } else {
    logger.warn(`Simulation failed: ${outcome.reason}`);
  }
  return { outcome, cleanup };
}

/** Adds line counts and conflict regions to each conflict. Best effort: failures leave the details out. */
async function withConflictDetails(
  git: GitClient,
  options: GitRunOptions,
  conflicts: ConflictFile[],
  yours: string,
  theirs: string,
  mergedTree: string,
): Promise<ConflictFile[]> {
  if (conflicts.length === 0) {
    return conflicts;
  }
  try {
    const base = (await git.runOrThrow(['merge-base', yours, theirs], options)).trim().split(/\r?\n/)[0];
    const details = await describeConflictDetails({
      git,
      options,
      base,
      yours,
      theirs,
      mergedTree,
      paths: conflicts.map((c) => c.path),
    });
    return conflicts.map((c) => ({ ...c, detail: details.get(c.path) }));
  } catch (error) {
    if (error instanceof CancelledError) {
      throw error;
    }
    return conflicts;
  }
}

function logCleanup(logger: Logger, workspace: TempWorkspace, cleanup: CleanupResult): void {
  if (cleanup.removed) {
    logger.info(`Simulation workspace removed: ${workspace.directory}`);
  } else {
    logger.warn(`Could not remove simulation workspace ${workspace.directory}: ${cleanup.error}`);
  }
}
