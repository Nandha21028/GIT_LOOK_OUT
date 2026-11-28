import { LookoutSettings, PENDING_ANALYSIS_MODES } from '../config/settingsSchema';
import {
  countAheadBehind,
  findMergeBase,
  getHeadState,
  getUpstream,
  listCommits,
  resolveCommit,
} from '../git/branchAnalyzer';
import { detectInProgressOperation, getWorkingTreeChanges } from '../git/changeAnalyzer';
import type { GitClient } from '../git/gitClient';
import { simulateStagedMerge } from '../git/mergeSimulator';
import {
  FetchAttempt,
  fetchRemote,
  listRemotes,
  queryRemoteDefaultBranch,
  RemoteFailureKind,
} from '../git/remoteAnalyzer';
import { finalizeTarget, planTarget, remoteOfPlan, TargetPlan, TargetResolution } from '../git/targetResolver';
import { throwIfCancelled } from '../utils/cancellation';
import type { Logger } from '../utils/logger';
import {
  COMMIT_LIST_LIMIT,
  FetchReport,
  FetchStatus,
  RepositoryAnalysis,
  SimulationStatus,
  TargetComparison,
  UpstreamReport,
} from './analysisTypes';

export interface AnalyzeOptions {
  readonly signal: AbortSignal;
  /** Extension-owned folder in which temporary simulation workspaces are created. */
  readonly simulationWorkspaceRoot: string;
  /**
   * Problems found while validating settings. They count as verification issues: an invalid
   * setting falls back to a default, so the check would not be the one the user configured.
   */
  readonly settingsIssues?: readonly string[];
  /** Receives a short description of each real step as it starts. */
  readonly onProgress?: (message: string) => void;
}

const FAILURE_LABELS: Readonly<Record<RemoteFailureKind, string>> = {
  authentication: 'authentication failed',
  network: 'network error',
  remoteConfiguration: 'remote configuration problem',
  timeout: 'timed out',
  unknown: 'error',
};

export function describeFailureKind(kind: RemoteFailureKind | undefined): string {
  return FAILURE_LABELS[kind ?? 'unknown'];
}

function fetchStatusOf(enabled: boolean, attempts: readonly FetchAttempt[]): FetchStatus {
  if (!enabled) {
    return 'disabled';
  }
  if (attempts.length === 0) {
    return 'notApplicable';
  }
  return attempts.every((attempt) => attempt.succeeded) ? 'succeeded' : 'failed';
}

/**
 * Gathers branch, change, remote and history information for a repository.
 * Read-only except for `git fetch`, which updates remote-tracking refs when enabled.
 * Never modifies the working tree, index, HEAD or local branches.
 */
export async function analyzeRepository(
  git: GitClient,
  logger: Logger,
  repoRoot: string,
  settings: LookoutSettings,
  options: AnalyzeOptions,
): Promise<RepositoryAnalysis> {
  const { signal } = options;
  const progress = (message: string): void => {
    throwIfCancelled(signal);
    options.onProgress?.(message);
  };
  const checkedAt = new Date();
  const issues: string[] = (options.settingsIssues ?? []).map((issue) => `Invalid setting: ${issue}`);
  const notes: string[] = [];

  if (PENDING_ANALYSIS_MODES.includes(settings.analysisMode)) {
    issues.push(`Analysis mode "${settings.analysisMode}" is not implemented yet; only "staged" is supported.`);
  }

  progress('Reading current branch…');
  const head = await getHeadState(git, repoRoot, signal);
  const operation = await detectInProgressOperation(git, repoRoot, signal);
  if (operation) {
    issues.push(`A ${operation} is in progress in this repository. Finish or abort it, then run Lookout again.`);
  }
  if (head.kind === 'unborn') {
    issues.push(`Branch "${head.branch}" has no commits yet, so there is nothing to compare with a target branch.`);
  }

  progress('Reading staged, unstaged and untracked changes…');
  const changes = await getWorkingTreeChanges(git, repoRoot, signal);
  if (changes.unmerged.length > 0) {
    issues.push(`${changes.unmerged.length} file(s) have unresolved conflicts in the working tree.`);
  }

  const remotes = await listRemotes(git, repoRoot, signal);
  const upstreamBranch = head.kind === 'detached' ? undefined : await getUpstream(git, repoRoot, head.branch, signal);
  let plan: TargetPlan = await planTarget(git, repoRoot, settings.targetBranch, remotes, upstreamBranch, signal);

  // Fetch only the remotes that matter: the upstream's and the target's.
  const remotesToFetch = [...new Set([upstreamBranch?.remote, remoteOfPlan(plan)])].filter(
    (remote): remote is string => remote !== undefined,
  );
  const attempts: FetchAttempt[] = [];
  if (settings.fetchBeforeCheck) {
    for (const remote of remotesToFetch) {
      progress(`Fetching "${remote}"…`);
      const attempt = await fetchRemote(git, repoRoot, remote, signal);
      attempts.push(attempt);
      if (attempt.succeeded) {
        logger.info(`Fetch "${remote}" succeeded in ${attempt.durationMs} ms.`);
      } else {
        logger.warn(`Fetch "${remote}" failed (${attempt.failureKind}): ${attempt.detail}`);
        issues.push(`Fetching "${remote}" failed (${describeFailureKind(attempt.failureKind)}): ${attempt.detail}`);
      }
    }
    if (plan.kind === 'queryDefault') {
      const remote = plan.remote;
      progress(`Asking "${remote}" for its default branch…`);
      const query = await queryRemoteDefaultBranch(git, repoRoot, remote, signal);
      plan = query.ok
        ? {
            kind: 'candidate',
            candidate: {
              ref: `refs/remotes/${remote}/${query.branch}`,
              displayName: `${remote}/${query.branch}`,
              remote,
              source: 'remoteDefaultQueried',
            },
          }
        : {
            kind: 'unresolved',
            reason: `Could not determine the default branch of "${remote}" (${describeFailureKind(query.failureKind)}): ${query.detail} Set lookout.targetBranch to choose the target explicitly.`,
          };
    }
  } else {
    issues.push(
      'Fetching is disabled (lookout.fetchBeforeCheck), so remote branches may be out of date and the latest remote state was not verified.',
    );
    if (plan.kind === 'queryDefault') {
      plan = {
        kind: 'unresolved',
        reason: `The default branch of "${plan.remote}" is not recorded locally and fetching is disabled. Enable lookout.fetchBeforeCheck or set lookout.targetBranch.`,
      };
    }
  }
  const fetch: FetchReport = { status: fetchStatusOf(settings.fetchBeforeCheck, attempts), attempts };

  progress('Resolving target branch…');
  const target: TargetResolution =
    plan.kind === 'candidate'
      ? await finalizeTarget(git, repoRoot, plan.candidate, attempts.length > 0, signal)
      : plan.kind === 'unresolved'
        ? { kind: 'unresolved', reason: plan.reason }
        : { kind: 'unresolved', reason: 'The default branch could not be determined.' };
  if (target.kind === 'unresolved') {
    issues.push(target.reason);
  } else if (target.target.note) {
    notes.push(target.target.note);
  }

  let upstream: UpstreamReport | undefined;
  if (upstreamBranch) {
    const exists = (await resolveCommit(git, repoRoot, upstreamBranch.ref, signal)) !== undefined;
    const comparison =
      exists && head.kind === 'branch'
        ? await countAheadBehind(git, repoRoot, 'HEAD', upstreamBranch.ref, signal)
        : undefined;
    if (!exists) {
      notes.push(`Upstream "${upstreamBranch.name}" no longer exists; it may have been deleted on the remote.`);
    }
    upstream = { branch: upstreamBranch, exists, comparison };
  } else if (head.kind === 'branch') {
    notes.push(`Branch "${head.branch}" has no upstream; it has not been pushed, or does not track a remote branch.`);
  } else if (head.kind === 'detached') {
    notes.push('HEAD is detached, so there is no current branch or upstream.');
  }

  let targetComparison: TargetComparison | undefined;
  let targetIsCurrentBranch = false;
  if (target.kind === 'resolved' && head.kind !== 'unborn') {
    const ref = target.target.ref;
    targetIsCurrentBranch = head.kind === 'branch' && ref === `refs/heads/${head.branch}`;
    if (targetIsCurrentBranch) {
      issues.push(`The target branch "${target.target.displayName}" is the current branch; choose a different lookout.targetBranch.`);
    } else {
      progress(`Comparing with "${target.target.displayName}"…`);
      const mergeBase = await findMergeBase(git, repoRoot, 'HEAD', ref, signal);
      if (!mergeBase) {
        issues.push(`The current branch and "${target.target.displayName}" share no common history.`);
      }
      const counts = await countAheadBehind(git, repoRoot, 'HEAD', ref, signal);
      const incoming = await listCommits(git, repoRoot, ref, 'HEAD', COMMIT_LIST_LIMIT, signal);
      const outgoing = await listCommits(git, repoRoot, 'HEAD', ref, COMMIT_LIST_LIMIT, signal);
      targetComparison = {
        mergeBase,
        incomingCount: counts.behind,
        outgoingCount: counts.ahead,
        incoming,
        outgoing,
      };
    }
  }

  // Merge simulation: only when its inputs are well defined; otherwise record why not.
  let skipReason: string | undefined;
  if (settings.analysisMode !== 'staged') {
    skipReason = `analysis mode "${settings.analysisMode}" is not implemented yet.`;
  } else if (head.kind === 'unborn') {
    skipReason = 'the current branch has no commits.';
  } else if (operation) {
    skipReason = `a ${operation} is in progress.`;
  } else if (changes.unmerged.length > 0) {
    skipReason = 'the index contains unresolved conflicts.';
  } else if (target.kind !== 'resolved') {
    skipReason = 'no target branch was resolved.';
  } else if (targetIsCurrentBranch) {
    skipReason = 'the target branch is the current branch.';
  } else if (!targetComparison?.mergeBase) {
    skipReason = 'the current branch and the target share no common history.';
  }

  let simulation: SimulationStatus;
  if (skipReason !== undefined || head.kind === 'unborn' || target.kind !== 'resolved') {
    const reason = skipReason ?? 'its inputs are incomplete.';
    simulation = { ran: false, reason };
    issues.push(`The merge simulation did not run: ${reason}`);
  } else {
    progress(`Simulating merge of "${target.target.displayName}" into the staged snapshot…`);
    const report = await simulateStagedMerge(git, logger, {
      repoRoot,
      headCommit: head.commit,
      targetCommit: target.target.commit,
      targetName: target.target.displayName,
      workspaceRoot: options.simulationWorkspaceRoot,
      localChanges: {
        staged: changes.staged.flatMap((change) => (change.originalPath ? [change.path, change.originalPath] : [change.path])),
        unstaged: changes.unstaged.map((change) => change.path),
        deleted: changes.unstaged.filter((change) => change.kind === 'deleted').map((change) => change.path),
        untracked: changes.untracked,
      },
      signal,
    });
    simulation = { ran: true, ...report };
    if (report.outcome.kind === 'failed') {
      issues.push(`The merge simulation failed: ${report.outcome.reason}`);
    } else {
      if (report.outcome.stagedMatchesHead) {
        notes.push('Nothing is staged, so the simulated snapshot is the committed HEAD.');
      }
      const excluded = changes.unstaged.length + changes.untracked.length;
      if (excluded > 0) {
        notes.push(
          `${changes.unstaged.length} unstaged and ${changes.untracked.length} untracked file(s) are not part of the proposed commit. They were not merged in the simulation; they were checked only for whether they would block the merge.`,
        );
      }
    }
    if (!report.cleanup.removed) {
      notes.push(`The temporary simulation workspace could not be removed: ${report.cleanup.error}`);
    }
  }

  return {
    checkedAt,
    repositoryRoot: repoRoot,
    settings,
    head,
    operation,
    changes,
    remotes,
    upstream,
    fetch,
    target,
    targetComparison,
    simulation,
    verificationIssues: issues,
    notes,
  };
}
