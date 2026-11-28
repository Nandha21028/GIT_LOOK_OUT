import { changedLines, ConflictDetail, ConflictRegion } from '../git/conflictDetails';
import type { ConflictFile, WorkingTreeCheck } from '../git/mergeSimulator';
import type { RepositoryAnalysis } from './analysisTypes';

export type LookoutStatus = 'SAFE' | 'WARNING' | 'CONFLICT' | 'UNVERIFIED';

export interface Recommendation {
  readonly text: string;
  /** A Git command the developer may run themselves. Lookout never runs it. */
  readonly command?: string;
}

export interface Classification {
  readonly status: LookoutStatus;
  readonly headline: string;
  /** Why this status was chosen. */
  readonly reasons: readonly string[];
  readonly recommendations: readonly Recommendation[];
}

const RERUN: Recommendation = { text: 'Run Lookout again after making changes, and shortly before you merge or push.' };

/** Plain-language guidance for each conflict kind Git reports. */
export function conflictGuidance(conflict: ConflictFile): string {
  const kinds = conflict.types.join(' ');
  if (/binary/.test(kinds)) {
    return 'Binary file changed on both sides: Git cannot combine them. Choose one version (or recreate the file) when merging.';
  }
  if (/modify\/delete|delete\/modify/.test(kinds)) {
    return 'One side modified the file while the other deleted it: decide whether the file should exist, then keep or remove it.';
  }
  if (/rename/.test(kinds)) {
    return 'The file was renamed on one or both sides in an incompatible way: decide on the final path and combine the content there.';
  }
  if (/add\/add/.test(kinds)) {
    return 'Both sides added a file at this path with different content: combine the two versions into one.';
  }
  if (/file location|directory/.test(kinds)) {
    return 'A file and a directory (or a moved directory) collide at this path: decide on the final layout.';
  }
  if (/submodule/.test(kinds)) {
    return 'The submodule points to different commits on each side: choose the commit the submodule should use.';
  }
  return 'Both sides changed the same lines: edit the file to combine both changes and remove the conflict markers.';
}

function describeTarget(analysis: RepositoryAnalysis): string {
  return analysis.target.kind === 'resolved' ? analysis.target.target.displayName : 'the target branch';
}

function excludedChangesRecommendation(analysis: RepositoryAnalysis): Recommendation | undefined {
  const { unstaged, untracked } = analysis.changes;
  if (unstaged.length + untracked.length === 0) {
    return undefined;
  }
  return {
    text: `${unstaged.length} unstaged and ${untracked.length} untracked file(s) are not part of your next commit, so they were not included in the merge prediction (Lookout only checked whether they block the merge). If they belong in the commit, stage them and run Lookout again.`,
  };
}

function upstreamRecommendation(analysis: RepositoryAnalysis): Recommendation | undefined {
  const behind = analysis.upstream?.comparison?.behind ?? 0;
  if (behind === 0 || !analysis.upstream) {
    return undefined;
  }
  return {
    text: `Your branch is ${behind} commit(s) behind its upstream "${analysis.upstream.branch.name}". Pull before pushing.`,
    command: 'git pull',
  };
}

function compact(items: ReadonlyArray<Recommendation | undefined>): Recommendation[] {
  return items.filter((item): item is Recommendation => item !== undefined);
}

const EMPTY_CHECK: WorkingTreeCheck = { blockedTracked: [], blockedUntracked: [], revertedDeletions: [], fastForward: true };

function workingTreeOf(analysis: RepositoryAnalysis): WorkingTreeCheck {
  const simulation = analysis.simulation;
  return simulation.ran && simulation.outcome.kind === 'completed' ? simulation.outcome.workingTree : EMPTY_CHECK;
}

function blockerCount(check: WorkingTreeCheck): number {
  return check.blockedTracked.length + check.blockedUntracked.length;
}

function listPaths(paths: readonly string[]): string {
  return paths.length <= 8 ? paths.join(', ') : `${paths.slice(0, 8).join(', ')} and ${paths.length - 8} more`;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** "lines 25–33" / "lines 25–33, 60–71 and 2 more". */
export function formatConflictLines(regions: readonly ConflictRegion[]): string {
  const shown = regions.slice(0, 4).map((r) => `${r.start}–${r.end}`);
  const more = regions.length > 4 ? ` and ${regions.length - 4} more` : '';
  return `lines ${shown.join(', ')}${more}`;
}

/**
 * One sentence explaining a conflict, e.g. "logger-database.ts will conflict: you changed 22 lines and
 * origin/main changed 2 in the same place. Git marks 1 conflict region (lines 25–33) that you'll fix by hand."
 */
export function describeConflictDetail(file: string, detail: ConflictDetail | undefined, target: string): string {
  if (!detail) {
    return `${file} will conflict.`;
  }
  if (detail.binary) {
    return `${file} will conflict: it is a binary file changed on both sides, so Git cannot combine them; you will have to keep one version.`;
  }
  let sentence = `${file} will conflict`;
  if (detail.yours && detail.theirs) {
    sentence += `: you changed ${plural(changedLines(detail.yours), 'line')} and ${target} changed ${changedLines(
      detail.theirs,
    )} in the same place`;
  }
  if (detail.regions.length > 0) {
    sentence += `. Git marks ${plural(detail.regions.length, 'conflict region')} (${formatConflictLines(
      detail.regions,
    )}) that you'll fix by hand.`;
  } else {
    sentence += '.';
  }
  return sentence;
}

const MAX_DETAIL_SENTENCES = 10;

/** Why the merge is blocked by uncommitted work (Git's "would be overwritten by merge" checks). */
function blockerReasons(check: WorkingTreeCheck, target: string): string[] {
  const reasons: string[] = [];
  const changed = check.blockedTracked.filter((f) => f.reason === 'changedByTarget').map((f) => f.path);
  const stagedOnly = check.blockedTracked.filter((f) => f.reason === 'stagedBeforeMerge').map((f) => f.path);
  if (changed.length > 0) {
    reasons.push(
      `If you pull now, ${target} changes ${changed.length} file(s) that have uncommitted (staged or unstaged) changes: ${listPaths(
        changed,
      )}. Git refuses to merge (or pull) until those changes are committed or stashed.`,
    );
  }
  if (stagedOnly.length > 0) {
    reasons.push(
      `Your branch also has its own commits, so this is a real merge, and Git refuses a real merge while anything is staged: ${listPaths(
        stagedOnly,
      )}.`,
    );
  }
  const either = check.fastForward ? ' (whether you commit it first or stash it)' : '';
  for (const file of check.blockedTracked.filter((f) => f.restore === 'conflict').slice(0, MAX_DETAIL_SENTENCES)) {
    reasons.push(describeConflictDetail(file.path, file.detail, target).replace(' will conflict', ` will conflict when you pull${either}`));
  }
  if (check.blockedUntracked.length > 0) {
    reasons.push(
      `${check.blockedUntracked.length} untracked file(s) are in the way of files that ${target} adds: ${listPaths(
        check.blockedUntracked,
      )}. Git refuses to overwrite them.`,
    );
  }
  return reasons;
}

/** Git does not block on locally deleted files: it silently recreates them. Make that visible. */
function revertedDeletionRecommendation(check: WorkingTreeCheck, target: string): Recommendation | undefined {
  if (check.revertedDeletions.length === 0) {
    return undefined;
  }
  return {
    text: `Merging ${target} will bring back ${check.revertedDeletions.length} file(s) you deleted but have not committed: ${listPaths(
      check.revertedDeletions,
    )}. If they should stay deleted, commit the deletion before merging.`,
  };
}

function blockerRecommendations(analysis: RepositoryAnalysis, check: WorkingTreeCheck, target: string): Recommendation[] {
  const recommendations: Recommendation[] = [];
  if (check.blockedUntracked.length > 0) {
    recommendations.push({
      text: `Move, rename or delete the untracked file(s) ${listPaths(check.blockedUntracked)} before merging; ${target} adds files at the same paths.`,
    });
  }
  if (check.blockedTracked.length > 0) {
    const conflicting = check.blockedTracked.filter((f) => f.restore === 'conflict').map((f) => f.path);
    const unknown = check.blockedTracked.filter((f) => f.restore === 'notPredicted').map((f) => f.path);
    const steps = `git stash\ngit merge ${target}\ngit stash pop`;
    const restaged =
      analysis.changes.staged.length > 0 ? ' "git stash pop" brings staged changes back as unstaged; stage them again before committing.' : '';
    if (conflicting.length === 0 && unknown.length === 0) {
      recommendations.push({
        text: `Set your uncommitted changes aside, pull, then restore them. Lookout predicts every file restores without conflicts.${restaged}`,
        command: steps,
      });
    } else {
      const parts: string[] = [];
      if (conflicting.length > 0) {
        parts.push(`restoring will conflict in ${listPaths(conflicting)}`);
      }
      if (unknown.length > 0) {
        parts.push(`the restore of ${listPaths(unknown)} could not be predicted`);
      }
      recommendations.push({
        text: `Set your uncommitted changes aside, pull, then restore them; ${parts.join(', and ')}. After "git stash pop", resolve those files (the stash is kept until the restore succeeds). Alternatively, commit your changes first and resolve the conflicts during the merge.${restaged}`,
        command: steps,
      });
    }
  }
  return recommendations;
}

/**
 * Turns an analysis into SAFE / WARNING / CONFLICT / UNVERIFIED.
 *
 * - CONFLICT: the simulation found real Git conflicts (reported even if other checks were incomplete,
 *   because those conflicts exist regardless; the caveats are listed).
 * - UNVERIFIED: anything could not be verified. This is the default whenever SAFE's conditions are not all met.
 * - WARNING: verified and conflict-free, but the target has commits not yet integrated, or
 *   uncommitted work would stop Git from merging it.
 * - SAFE: fetch succeeded, target resolved, simulation completed without conflicts, nothing incoming,
 *   nothing blocking the merge, no issues.
 */
export function classifyAnalysis(analysis: RepositoryAnalysis): Classification {
  const target = describeTarget(analysis);
  const simulation = analysis.simulation;
  const outcome = simulation.ran ? simulation.outcome : undefined;
  const issues = analysis.verificationIssues;
  const workingTree = workingTreeOf(analysis);
  const blocked = blockerCount(workingTree);

  if (outcome?.kind === 'completed' && outcome.conflicts.length > 0) {
    const count = outcome.conflicts.length;
    const reasons = [`Merging ${target} into your staged snapshot produced ${count} conflicting file(s).`];
    for (const conflict of outcome.conflicts.slice(0, MAX_DETAIL_SENTENCES)) {
      reasons.push(describeConflictDetail(conflict.path, conflict.detail, target));
    }
    reasons.push(...blockerReasons(workingTree, target));
    if (issues.length > 0) {
      reasons.push(`Some checks were also incomplete, so there may be more: ${issues.join(' ')}`);
    }
    return {
      status: 'CONFLICT',
      headline: `${count} file(s) will conflict when ${target} is merged`,
      reasons,
      recommendations: compact([
        { text: 'Commit or stash your current work so the merge starts from a clean working tree.' },
        workingTree.blockedUntracked.length > 0
          ? {
              text: `Move, rename or delete the untracked file(s) ${listPaths(workingTree.blockedUntracked)}; ${target} adds files at the same paths.`,
            }
          : undefined,
        { text: `Merge ${target} into your branch (or rebase onto it).`, command: `git merge ${target}` },
        {
          text: `Resolve the conflicts in: ${outcome.conflicts.map((c) => c.path).join(', ')}. See the guidance next to each file below.`,
        },
        { text: 'Run your tests, commit the merge, then run Lookout again to confirm.' },
        revertedDeletionRecommendation(workingTree, target),
        excludedChangesRecommendation(analysis),
      ]),
    };
  }

  const unverifiedReasons: string[] = [...issues];
  if (analysis.fetch.status === 'notApplicable') {
    unverifiedReasons.push('No remote was fetched (the target is a local branch), so the shared remote state was not verified.');
  }
  if (analysis.fetch.status !== 'succeeded' && analysis.fetch.status !== 'notApplicable' && issues.length === 0) {
    unverifiedReasons.push('The remote state was not verified by a successful fetch.');
  }
  if (outcome?.kind !== 'completed' && issues.length === 0) {
    unverifiedReasons.push('The merge simulation did not complete.');
  }
  if (!analysis.targetComparison && issues.length === 0) {
    unverifiedReasons.push('The branch comparison with the target is missing.');
  }

  if (unverifiedReasons.length > 0) {
    return {
      status: 'UNVERIFIED',
      headline: 'Lookout could not verify this check, so do not treat it as safe',
      reasons: [...unverifiedReasons, ...blockerReasons(workingTree, target)],
      recommendations: compact([
        { text: 'Resolve the problems listed under "Why", then run Lookout again.' },
        analysis.target.kind === 'unresolved'
          ? { text: 'Set "lookout.targetBranch" to the branch you intend to merge with (for example "origin/develop").' }
          : undefined,
        analysis.fetch.status === 'failed'
          ? { text: 'Check your network connection and credentials for the remote (try fetching manually).', command: 'git fetch' }
          : undefined,
        analysis.fetch.status === 'disabled'
          ? { text: 'Enable "lookout.fetchBeforeCheck" so the check uses the latest remote state.' }
          : undefined,
        analysis.operation
          ? { text: `Finish (or deliberately abort) the ${analysis.operation} in progress; "git status" shows how.`, command: 'git status' }
          : undefined,
        ...blockerRecommendations(analysis, workingTree, target),
        revertedDeletionRecommendation(workingTree, target),
        excludedChangesRecommendation(analysis),
      ]),
    };
  }

  // Every verification condition holds from here on.
  const comparison = analysis.targetComparison;
  if (comparison && (comparison.incomingCount > 0 || blocked > 0)) {
    const cleanReason = `The simulated merge of ${target} into your staged snapshot completed without conflicts.`;
    const incomingReason = `${target} has ${comparison.incomingCount} commit(s) that are not in your branch yet. A clean simulation does not mean your branch is up to date.`;
    if (blocked > 0) {
      return {
        status: 'WARNING',
        headline: `Merging ${target} is blocked by ${blocked} uncommitted file(s)`,
        reasons: [...blockerReasons(workingTree, target), cleanReason, incomingReason],
        recommendations: compact([
          ...blockerRecommendations(analysis, workingTree, target),
          RERUN,
          upstreamRecommendation(analysis),
          revertedDeletionRecommendation(workingTree, target),
          excludedChangesRecommendation(analysis),
        ]),
      };
    }
    return {
      status: 'WARNING',
      headline: `No conflicts predicted, but ${target} has ${comparison.incomingCount} commit(s) you have not integrated`,
      reasons: [cleanReason, incomingReason],
      recommendations: compact([
        { text: `Merge or rebase ${target} into your branch to pick up the incoming commits.`, command: `git merge ${target}` },
        RERUN,
        upstreamRecommendation(analysis),
        revertedDeletionRecommendation(workingTree, target),
        excludedChangesRecommendation(analysis),
      ]),
    };
  }

  if (outcome?.kind === 'completed' && comparison && analysis.fetch.status === 'succeeded' && blocked === 0) {
    return {
      status: 'SAFE',
      headline: `No conflicts predicted with ${target}`,
      reasons: [
        'The remote was fetched successfully.',
        `The simulated merge of ${target} into your staged snapshot completed without conflicts.`,
        `Your branch already contains every commit on ${target}.`,
        `This is a prediction as of ${analysis.checkedAt.toLocaleString()}. ${target} can change after this check.`,
      ],
      recommendations: compact([
        { text: 'You can commit when ready.' },
        RERUN,
        upstreamRecommendation(analysis),
        revertedDeletionRecommendation(workingTree, target),
        excludedChangesRecommendation(analysis),
      ]),
    };
  }

  // Defensive default: never fall through to SAFE.
  return {
    status: 'UNVERIFIED',
    headline: 'Lookout could not verify this check, so do not treat it as safe',
    reasons: ['The analysis was incomplete.'],
    recommendations: [RERUN],
  };
}
