import type { FetchStatus, RepositoryAnalysis } from '../analysis/analysisTypes';
import { describeFailureKind } from '../analysis/repositoryAnalyzer';
import { describeConflictDetail } from '../analysis/resultClassifier';
import { CommitSummary, describeHead, shortCommit } from '../git/branchAnalyzer';
import type { FileChange } from '../git/changeAnalyzer';
import type { TargetSource } from '../git/targetResolver';

/** Maximum file entries per category written to the log. */
const LOG_FILE_LIMIT = 200;

const CHANGE_CODES: Readonly<Record<FileChange['kind'], string>> = {
  modified: 'M',
  typeChanged: 'T',
  added: 'A',
  deleted: 'D',
  renamed: 'R',
  copied: 'C',
};

const SOURCE_LABELS: Readonly<Record<TargetSource, string>> = {
  configured: 'configured in lookout.targetBranch',
  configuredUpstream: 'upstream of the configured local branch',
  remoteDefault: 'default branch of the remote',
  remoteDefaultQueried: 'default branch, queried from the remote',
};

const FETCH_LABELS: Readonly<Record<FetchStatus, string>> = {
  succeeded: 'succeeded',
  failed: 'FAILED',
  disabled: 'disabled by setting',
  notApplicable: 'not applicable (no remote involved)',
};

function formatChange(change: FileChange): string {
  const target = change.originalPath ? `${change.originalPath} → ${change.path}` : change.path;
  return `${CHANGE_CODES[change.kind]}  ${target}`;
}

function listSection<T>(title: string, items: readonly T[], format: (item: T) => string): string[] {
  const lines = [`  ${title} (${items.length})`];
  for (const item of items.slice(0, LOG_FILE_LIMIT)) {
    lines.push(`      ${format(item)}`);
  }
  if (items.length > LOG_FILE_LIMIT) {
    lines.push(`      … ${items.length - LOG_FILE_LIMIT} more`);
  }
  return lines;
}

function formatCommit(commit: CommitSummary): string {
  return `${commit.shortHash}  ${commit.subject}  — ${commit.author}, ${commit.date}`;
}

function commitSection(title: string, total: number, commits: readonly CommitSummary[]): string[] {
  const lines = [`  ${title} (${total})`, ...commits.map((commit) => `      ${formatCommit(commit)}`)];
  if (total > commits.length) {
    lines.push(`      … ${total - commits.length} more not listed`);
  }
  return lines;
}

/** Multi-line, plain-text report for the Lookout output channel. */
export function formatAnalysisLog(analysis: RepositoryAnalysis): string[] {
  const { head, changes, fetch, target, targetComparison, upstream } = analysis;
  const lines: string[] = [];
  lines.push(`──────── Lookout analysis · checked ${analysis.checkedAt.toISOString()} ────────`);
  lines.push(`Repository:   ${analysis.repositoryRoot}`);
  lines.push(`HEAD:         ${describeHead(head)}`);
  if (analysis.operation) {
    lines.push(`In progress:  ${analysis.operation}`);
  }
  lines.push(`Remotes:      ${analysis.remotes.length > 0 ? analysis.remotes.join(', ') : '(none)'}`);

  if (upstream) {
    const comparison = upstream.comparison
      ? ` — ahead ${upstream.comparison.ahead}, behind ${upstream.comparison.behind}`
      : upstream.exists
        ? ''
        : ' — missing';
    lines.push(`Upstream:     ${upstream.branch.name}${comparison}`);
  } else {
    lines.push('Upstream:     (none)');
  }

  if (target.kind === 'resolved') {
    const t = target.target;
    lines.push(`Target:       ${t.displayName} at ${shortCommit(t.commit)} (${SOURCE_LABELS[t.source]})`);
  } else {
    lines.push(`Target:       UNRESOLVED — ${target.reason}`);
  }

  lines.push(`Fetch:        ${FETCH_LABELS[fetch.status]}`);
  for (const attempt of fetch.attempts) {
    lines.push(
      attempt.succeeded
        ? `      ${attempt.remote}: ok (${attempt.durationMs} ms)`
        : `      ${attempt.remote}: ${describeFailureKind(attempt.failureKind)} — ${attempt.detail}`,
    );
  }

  if (targetComparison) {
    const base = targetComparison.mergeBase ? shortCommit(targetComparison.mergeBase) : 'none (unrelated histories)';
    lines.push(
      `Comparison:   ${targetComparison.incomingCount} incoming, ${targetComparison.outgoingCount} outgoing, merge base ${base}`,
    );
    lines.push(...commitSection('Incoming commits', targetComparison.incomingCount, targetComparison.incoming));
    lines.push(...commitSection('Outgoing commits', targetComparison.outgoingCount, targetComparison.outgoing));
  }

  lines.push(`Changes (analysis mode "${analysis.settings.analysisMode}"; only staged changes form the proposed commit):`);
  lines.push(...listSection('Staged', changes.staged, formatChange));
  lines.push(...listSection('Unstaged', changes.unstaged, formatChange));
  lines.push(...listSection('Untracked', changes.untracked, (file) => file));
  if (changes.unmerged.length > 0) {
    lines.push(...listSection('Unmerged', changes.unmerged, (file) => `${file.code}  ${file.path}`));
  }

  lines.push(...formatSimulation(analysis));

  lines.push(`Verification issues (${analysis.verificationIssues.length}):`);
  for (const issue of analysis.verificationIssues) {
    lines.push(`  - ${issue}`);
  }
  if (analysis.notes.length > 0) {
    lines.push('Notes:');
    for (const note of analysis.notes) {
      lines.push(`  - ${note}`);
    }
  }
  return lines;
}

function formatSimulation(analysis: RepositoryAnalysis): string[] {
  const simulation = analysis.simulation;
  if (!simulation.ran) {
    return [`Simulation:   NOT RUN — ${simulation.reason}`];
  }
  const outcome = simulation.outcome;
  if (outcome.kind === 'failed') {
    return [`Simulation:   FAILED — ${outcome.reason}`];
  }
  const target = analysis.target.kind === 'resolved' ? analysis.target.target.displayName : 'target';
  const lines = [
    `Simulation:   merged "${target}" into the staged snapshot in ${outcome.durationMs} ms — ` +
      (outcome.conflicts.length === 0 ? 'no conflicts' : `${outcome.conflicts.length} conflicting file(s)`),
  ];
  lines.push(
    ...listSection('Conflicts', outcome.conflicts, (c) => `${c.path}${c.types.length > 0 ? `  [${c.types.join(', ')}]` : ''}`),
  );
  for (const conflict of outcome.conflicts) {
    lines.push(`        ${describeConflictDetail(conflict.path, conflict.detail, target)}`);
    for (const message of conflict.messages) {
      lines.push(`        ${message}`);
    }
  }
  lines.push(...listSection('Changed on both sides, merged automatically', outcome.autoMerged, (p) => p));
  const restoreText = { clean: 'restores cleanly after stash/merge/pop', conflict: 'WILL CONFLICT when restored', notPredicted: 'restore not predicted' };
  lines.push(
    ...listSection(
      'Uncommitted files that block the merge',
      outcome.workingTree.blockedTracked,
      (f) =>
        `${f.path}  [${restoreText[f.restore]}]${f.note ? ` — ${f.note}` : ''}` +
        (f.restore === 'conflict' ? `\n          ${describeConflictDetail(f.path, f.detail, target)}` : ''),
    ),
  );
  lines.push(...listSection('Untracked files in the way of incoming files', outcome.workingTree.blockedUntracked, (p) => p));
  if (outcome.workingTree.revertedDeletions.length > 0) {
    lines.push(
      ...listSection('Locally deleted files the merge would bring back (does not block)', outcome.workingTree.revertedDeletions, (p) => p),
    );
  }
  return lines;
}
