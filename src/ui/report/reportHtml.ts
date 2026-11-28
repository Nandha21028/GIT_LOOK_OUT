import type { RepositoryAnalysis } from '../../analysis/analysisTypes';
import { describeFailureKind } from '../../analysis/repositoryAnalyzer';
import { Classification, conflictGuidance, formatConflictLines, LookoutStatus } from '../../analysis/resultClassifier';
import { changedLines, ConflictDetail } from '../../git/conflictDetails';
import { CommitSummary, shortCommit } from '../../git/branchAnalyzer';
import type { FileChange } from '../../git/changeAnalyzer';
import type { BlockedFile, WorkingTreeCheck } from '../../git/mergeSimulator';

/** Maximum entries rendered per file list; the remainder is summarised. */
const LIST_LIMIT = 200;

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const STATUS_ICON: Readonly<Record<LookoutStatus, string>> = {
  SAFE: '✓',
  WARNING: '!',
  CONFLICT: '✕',
  UNVERIFIED: '?',
};

const CHANGE_LABEL: Readonly<Record<FileChange['kind'], string>> = {
  modified: 'Modified',
  typeChanged: 'Type changed',
  added: 'Added',
  deleted: 'Deleted',
  renamed: 'Renamed',
  copied: 'Copied',
};

function fileLink(path: string): string {
  return `<a href="#" class="file" data-path="${escapeHtml(path)}" title="Open ${escapeHtml(path)}">${escapeHtml(path)}</a>`;
}

function limited<T>(items: readonly T[], render: (item: T) => string): string {
  const shown = items.slice(0, LIST_LIMIT).map(render).join('');
  const more = items.length > LIST_LIMIT ? `<li class="muted">… ${items.length - LIST_LIMIT} more</li>` : '';
  return `${shown}${more}`;
}

function fact(label: string, value: string, detail?: string): string {
  return `<div class="fact"><div class="label">${escapeHtml(label)}</div><div class="value">${value}</div>${
    detail ? `<div class="detail">${detail}</div>` : ''
  }</div>`;
}

function commitList(commits: readonly CommitSummary[], total: number): string {
  if (total === 0) {
    return '<p class="muted">None.</p>';
  }
  const rows = commits
    .map(
      (c) =>
        `<li><code>${escapeHtml(c.shortHash)}</code> ${escapeHtml(c.subject)} <span class="muted">— ${escapeHtml(
          c.author,
        )}, ${escapeHtml(new Date(c.date).toLocaleString())}</span></li>`,
    )
    .join('');
  const more = total > commits.length ? `<li class="muted">… ${total - commits.length} more not listed</li>` : '';
  return `<ul class="list commit-list">${rows}${more}</ul>`;
}

function changeGroup(title: string, note: string, items: string, count: number, open: boolean): string {
  return `<details class="group"${open && count > 0 ? ' open' : ''}><summary><span class="count">${count}</span> ${escapeHtml(
    title,
  )} <span class="muted">${escapeHtml(note)}</span></summary>${
    count > 0 ? `<ul class="list">${items}</ul>` : '<p class="muted">None.</p>'
  }</details>`;
}

function renderSummary(analysis: RepositoryAnalysis): string {
  const { head, target, upstream, fetch } = analysis;
  const current =
    head.kind === 'detached'
      ? `Detached HEAD <code>${shortCommit(head.commit)}</code>`
      : `<code>${escapeHtml(head.branch)}</code>${head.kind === 'unborn' ? ' <span class="muted">(no commits)</span>' : ''}`;
  const targetValue =
    target.kind === 'resolved'
      ? `<code>${escapeHtml(target.target.displayName)}</code>`
      : '<span class="bad">Not determined</span>';
  const targetDetail =
    target.kind === 'resolved'
      ? `at <code>${shortCommit(target.target.commit)}</code> · ${escapeHtml(
          {
            configured: 'configured',
            configuredUpstream: 'upstream of the configured branch',
            remoteDefault: 'remote default branch',
            remoteDefaultQueried: 'remote default branch (queried)',
          }[target.target.source],
        )}`
      : escapeHtml(target.reason);
  const upstreamValue = upstream
    ? `<code>${escapeHtml(upstream.branch.name)}</code>`
    : '<span class="muted">None</span>';
  const upstreamDetail = upstream?.comparison
    ? `${upstream.comparison.ahead} ahead · ${upstream.comparison.behind} behind`
    : upstream && !upstream.exists
      ? 'No longer exists on the remote'
      : undefined;
  const fetchValue = {
    succeeded: '<span class="good">Succeeded</span>',
    failed: '<span class="bad">Failed</span>',
    disabled: '<span class="bad">Disabled</span>',
    notApplicable: '<span class="muted">Not applicable</span>',
  }[fetch.status];
  const fetchDetail = fetch.attempts
    .map((a) =>
      a.succeeded
        ? `${escapeHtml(a.remote)}: ok (${(a.durationMs / 1000).toFixed(1)} s)`
        : `${escapeHtml(a.remote)}: ${escapeHtml(describeFailureKind(a.failureKind))}`,
    )
    .join('<br>');
  const sim = analysis.simulation;
  const simValue = !sim.ran
    ? '<span class="bad">Not run</span>'
    : sim.outcome.kind === 'failed'
      ? '<span class="bad">Failed</span>'
      : sim.outcome.conflicts.length > 0
        ? `<span class="bad">${sim.outcome.conflicts.length} conflict(s)</span>`
        : '<span class="good">No conflicts</span>';
  const simDetail = !sim.ran
    ? escapeHtml(sim.reason)
    : sim.outcome.kind === 'failed'
      ? escapeHtml(sim.outcome.reason)
      : `Staged snapshot${sim.outcome.stagedMatchesHead ? ' (same as HEAD)' : ''} · ${sim.outcome.durationMs} ms`;

  return `<section class="facts">
    ${fact('Current branch', current)}
    ${fact('Target branch', targetValue, targetDetail)}
    ${fact('Upstream', upstreamValue, upstreamDetail)}
    ${fact('Fetch', fetchValue, fetchDetail || undefined)}
    ${fact('Merge simulation', simValue, simDetail)}
    ${fact('Checked', escapeHtml(analysis.checkedAt.toLocaleString()), 'Point-in-time prediction')}
  </section>`;
}

function renderConflicts(analysis: RepositoryAnalysis): string {
  const sim = analysis.simulation;
  if (!sim.ran || sim.outcome.kind !== 'completed') {
    return `<section class="card"><h2>Conflict analysis</h2><p class="muted">No conflict analysis is available because the merge simulation ${
      sim.ran ? 'failed' : 'did not run'
    }.</p></section>`;
  }
  const { conflicts, autoMerged } = sim.outcome;
  const conflictRows = conflicts
    .map(
      (c) => `<tr><td>${fileLink(c.path)}</td><td>${c.types.map((t) => `<span class="tag">${escapeHtml(t)}</span>`).join(' ') || '—'}</td>
      <td>${conflictDetailHtml(c.detail, targetName(analysis))}${escapeHtml(conflictGuidance(c))}${
        c.messages.length > 0
          ? `<details><summary class="muted">Git output</summary><pre>${escapeHtml(c.messages.join('\n'))}</pre></details>`
          : ''
      }</td></tr>`,
    )
    .join('');
  const conflictTable =
    conflicts.length > 0
      ? `<table><thead><tr><th>File</th><th>Conflict type</th><th>What to do</th></tr></thead><tbody>${conflictRows}</tbody></table>`
      : '<p class="good">Git reported no conflicts.</p>';
  const autoMergedList = changeGroup(
    'Changed on both sides, merged automatically',
    '— not conflicts',
    limited(autoMerged, (p) => `<li>${fileLink(p)}</li>`),
    autoMerged.length,
    false,
  );
  return `<section class="card"><h2>Conflict analysis <span class="count">${conflicts.length}</span></h2>${conflictTable}${autoMergedList}</section>`;
}

function targetName(analysis: RepositoryAnalysis): string {
  return analysis.target.kind === 'resolved' ? analysis.target.target.displayName : 'target';
}

/** "You: 22 lines changed · origin/main: 2 lines changed · conflict at lines 25–33". */
function conflictDetailHtml(detail: ConflictDetail | undefined, target: string): string {
  if (!detail) {
    return '';
  }
  if (detail.binary) {
    return '<div class="detail-line">Binary file changed on both sides: Git cannot combine them.</div>';
  }
  const parts: string[] = [];
  if (detail.yours && detail.theirs) {
    parts.push(`You: <strong>${changedLines(detail.yours)}</strong> line(s) changed`);
    parts.push(`${escapeHtml(target)}: <strong>${changedLines(detail.theirs)}</strong> line(s) changed`);
  }
  if (detail.regions.length > 0) {
    parts.push(
      `<span class="bad">${detail.regions.length} conflict region${detail.regions.length === 1 ? '' : 's'} at ${escapeHtml(
        formatConflictLines(detail.regions),
      )}</span>`,
    );
  }
  return parts.length > 0 ? `<div class="detail-line">${parts.join(' · ')}</div>` : '';
}

function workingTreeCheck(analysis: RepositoryAnalysis): WorkingTreeCheck | undefined {
  const sim = analysis.simulation;
  return sim.ran && sim.outcome.kind === 'completed' ? sim.outcome.workingTree : undefined;
}

const RESTORE_LABEL: Readonly<Record<BlockedFile['restore'], string>> = {
  clean: '<span class="good">Restores cleanly</span>',
  conflict: '<span class="bad">Will conflict</span>',
  notPredicted: '<span class="muted">Not predicted</span>',
};

function renderWorkingTree(analysis: RepositoryAnalysis): string {
  const { unstaged, untracked } = analysis.changes;
  const check = workingTreeCheck(analysis);
  if (!check || unstaged.length + untracked.length === 0) {
    return '';
  }
  const target = analysis.target.kind === 'resolved' ? escapeHtml(analysis.target.target.displayName) : 'the target';
  const blocked = check.blockedTracked.length + check.blockedUntracked.length;
  const reverted = check.revertedDeletions.length;
  if (blocked + reverted === 0) {
    return `<section class="card"><h2>Uncommitted work vs. incoming changes</h2><p class="good">None of your ${
      unstaged.length + untracked.length
    } uncommitted file(s) would block merging ${target}.</p></section>`;
  }
  const trackedRows = check.blockedTracked
    .map(
      (f) => `<tr><td>${fileLink(f.path)}</td><td>${
        f.reason === 'stagedBeforeMerge'
          ? 'Staged; a real (non-fast-forward) merge needs every staged change committed first'
          : `${analysis.changes.staged.some((c) => c.path === f.path) ? 'Staged' : 'Unstaged'} changes; the pull changes this file too`
      }</td>
      <td>${RESTORE_LABEL[f.restore]}${f.restore === 'conflict' ? conflictDetailHtml(f.detail, targetName(analysis)) : ''}${f.note ? `<div class="muted">${escapeHtml(f.note)}</div>` : ''}</td></tr>`,
    )
    .join('');
  const untrackedRows = check.blockedUntracked
    .map(
      (p) => `<tr><td>${fileLink(p)}</td><td>Untracked; ${target} adds a file at this path</td>
      <td class="muted">Move or rename it before merging</td></tr>`,
    )
    .join('');
  const revertedRows = check.revertedDeletions
    .map(
      (p) => `<tr><td>${escapeHtml(p)}</td><td>Deleted locally (not committed); ${target} changes this file</td>
      <td class="muted">Does not block: the merge brings the file back. Commit the deletion first to keep it deleted.</td></tr>`,
    )
    .join('');
  const intro =
    blocked > 0
      ? `<p>Git will refuse to merge (or pull) ${target} while the ${blocked} blocking file(s) below are in the way.</p>`
      : '<p>Nothing blocks the merge, but note the effect below.</p>';
  return `<section class="card"><h2>Uncommitted work vs. incoming changes <span class="count">${blocked}</span></h2>
    ${intro}
    <table><thead><tr><th>File</th><th>Situation</th><th>After stash → merge → stash pop</th></tr></thead>
    <tbody>${trackedRows}${untrackedRows}${revertedRows}</tbody></table></section>`;
}

function renderComparison(analysis: RepositoryAnalysis): string {
  const comparison = analysis.targetComparison;
  if (!comparison) {
    return '<section class="card"><h2>Branch comparison</h2><p class="muted">No comparison with a target branch is available.</p></section>';
  }
  const base = comparison.mergeBase ? `<code>${shortCommit(comparison.mergeBase)}</code>` : '<span class="bad">none</span>';
  return `<section class="card"><h2>Branch comparison</h2>
    <div class="stats">
      <div class="stat"><div class="big">${comparison.incomingCount}</div><div class="muted">incoming from target</div></div>
      <div class="stat"><div class="big">${comparison.outgoingCount}</div><div class="muted">outgoing to target</div></div>
      <div class="stat"><div class="big small">${base}</div><div class="muted">merge base</div></div>
    </div>
    <details class="group"${comparison.incomingCount > 0 ? ' open' : ''}><summary>Incoming commits</summary>${commitList(comparison.incoming, comparison.incomingCount)}</details>
    <details class="group"><summary>Outgoing commits</summary>${commitList(comparison.outgoing, comparison.outgoingCount)}</details>
  </section>`;
}

function renderChanges(analysis: RepositoryAnalysis): string {
  const { staged, unstaged, untracked, unmerged } = analysis.changes;
  const check = workingTreeCheck(analysis);
  const blockedPaths = new Set([...(check?.blockedTracked.map((f) => f.path) ?? []), ...(check?.blockedUntracked ?? [])]);
  const blocks = (p: string): string => (blockedPaths.has(p) ? ' <span class="tag bad">blocks merge</span>' : '');
  const change = (c: FileChange): string =>
    `<li><span class="tag">${CHANGE_LABEL[c.kind]}</span> ${
      c.originalPath ? `${escapeHtml(c.originalPath)} → ` : ''
    }${fileLink(c.path)}${blocks(c.path)}</li>`;
  return `<section class="card"><h2>Change summary</h2>
    ${changeGroup('Staged', '— in your next commit; simulated', limited(staged, change), staged.length, staged.length > 0 && staged.length <= 8)}
    ${changeGroup('Unstaged', '— not in your next commit; checked only for blocking the merge', limited(unstaged, change), unstaged.length, blockedPaths.size > 0)}
    ${changeGroup('Untracked', '— not in your next commit; checked only for blocking the merge', limited(untracked, (p) => `<li>${fileLink(p)}${blocks(p)}</li>`), untracked.length, false)}
    ${
      unmerged.length > 0
        ? changeGroup('Unmerged', '— unresolved conflicts in your working tree', limited(unmerged, (u) => `<li><span class="tag">${escapeHtml(u.code)}</span> ${fileLink(u.path)}</li>`), unmerged.length, true)
        : ''
    }
  </section>`;
}

export interface ReportHtmlOptions {
  /** Webview `cspSource`. */
  readonly cspSource: string;
  /** Random nonce for the inline style and script. */
  readonly nonce: string;
}

/** Full webview document for one Lookout report. All dynamic text is escaped. */
export function renderReportHtml(
  analysis: RepositoryAnalysis,
  classification: Classification,
  options: ReportHtmlOptions,
): string {
  const { status } = classification;
  const nonce = escapeHtml(options.nonce);
  const recommendations = classification.recommendations
    .map(
      (r) =>
        `<li><span>${escapeHtml(r.text)}</span>${
          r.command
            ? `<div class="cmd-row"><code class="cmd">${escapeHtml(r.command)}</code><button type="button" class="copy-btn" data-copy="${escapeHtml(r.command)}">Copy</button></div>`
            : ''
        }</li>`,
    )
    .join('');
  const reasons = classification.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join('');
  const notes = analysis.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('');
  const workingTreeHtml = renderWorkingTree(analysis);
  const detailsHtml =
    analysis.verificationIssues.length + analysis.notes.length > 0
      ? `<section class="card"><h2>Details</h2>${
          analysis.verificationIssues.length > 0
            ? `<p class="subhead"><strong>Verification issues</strong></p><ul class="bullet-list">${analysis.verificationIssues
                .map((i) => `<li>${escapeHtml(i)}</li>`)
                .join('')}</ul>`
            : ''
        }${notes ? `<p class="subhead"><strong>Notes</strong></p><ul class="bullet-list">${notes}</ul>` : ''}</section>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; img-src ${escapeHtml(options.cspSource)};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Lookout Report</title>
<style nonce="${nonce}">
  :root {
    --safe: var(--vscode-testing-iconPassed, #3fb950);
    --warning: var(--vscode-editorWarning-foreground, #d29922);
    --conflict: var(--vscode-editorError-foreground, #f85149);
    --unverified: var(--vscode-descriptionForeground, #8b949e);
    --border: var(--vscode-panel-border, rgba(128,128,128,.35));
    --card: var(--vscode-editorWidget-background, transparent);
  }
  * { box-sizing: border-box; }
  body { font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); color: var(--vscode-foreground); background: var(--vscode-editor-background); margin: 0; padding: 14px 20px 18px; line-height: 1.42; }
  .wrap { max-width: 1220px; margin: 0 auto; display: flex; flex-direction: column; gap: 10px; }
  h1 { font-size: 1.22em; margin: 0; font-weight: 600; line-height: 1.3; }
  h2 { font-size: 1em; margin: 0 0 8px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
  code { font-family: var(--vscode-editor-font-family); font-size: .92em; background: var(--vscode-textCodeBlock-background); padding: 1px 5px; border-radius: 3px; }
  pre { font-family: var(--vscode-editor-font-family); white-space: pre-wrap; background: var(--vscode-textCodeBlock-background); padding: 6px 8px; border-radius: 4px; margin: 4px 0 0; }
  p { margin: 0 0 6px; }
  p:last-child { margin-bottom: 0; }
  .muted { color: var(--vscode-descriptionForeground); }
  .good { color: var(--safe); font-weight: 600; }
  .bad { color: var(--conflict); font-weight: 600; }

  /* Hero Banner */
  .hero { display: flex; gap: 12px; align-items: center; padding: 12px 14px; border: 1px solid var(--border); border-left: 4px solid var(--status); border-radius: 6px; background: color-mix(in srgb, var(--status) 7%, var(--card)); }
  .hero.SAFE { --status: var(--safe); } .hero.WARNING { --status: var(--warning); } .hero.CONFLICT { --status: var(--conflict); } .hero.UNVERIFIED { --status: var(--unverified); border-left-style: dashed; }
  .badge { flex: none; width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center; font-size: 17px; font-weight: 700; color: var(--vscode-editor-background); background: var(--status); }
  .hero-main { min-width: 0; flex: 1; }
  .hero .status { font-size: .78em; font-weight: 700; letter-spacing: .08em; color: var(--status); line-height: 1.2; }
  .hero ul { margin: 4px 0 0; padding-left: 16px; font-size: .94em; }
  .hero li { margin: 1px 0; }
  .actions { margin-left: auto; display: flex; gap: 8px; flex: none; align-self: center; }
  button { font-family: inherit; font-size: inherit; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: none; padding: 5px 12px; border-radius: 3px; cursor: pointer; white-space: nowrap; }
  button:hover { background: var(--vscode-button-hoverBackground); }
  button.secondary { color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); }
  button.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
  button:focus-visible, a:focus-visible, summary:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }

  /* Balanced 3x2 Metadata Grid */
  .facts { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .fact { border: 1px solid var(--border); border-radius: 6px; padding: 8px 10px; background: var(--card); min-width: 0; }
  .fact .label { font-size: .75em; text-transform: uppercase; letter-spacing: .06em; color: var(--vscode-descriptionForeground); }
  .fact .value { font-weight: 600; margin-top: 2px; overflow-wrap: anywhere; }
  .fact .detail { font-size: .86em; color: var(--vscode-descriptionForeground); margin-top: 2px; overflow-wrap: anywhere; }

  /* Single-View 2-Column Workspace */
  .workspace { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: 10px; align-items: start; }
  .col { display: flex; flex-direction: column; gap: 10px; min-width: 0; }
  .card { border: 1px solid var(--border); border-radius: 6px; padding: 11px 14px; background: var(--card); min-width: 0; }
  .card ol { margin: 0; padding-left: 18px; }
  .card ol li { margin: 5px 0; }
  .card ol li:first-child { margin-top: 0; }
  .card ol li:last-child { margin-bottom: 0; }
  .cmd-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; margin-top: 3px; }
  .cmd { display: inline-block; white-space: pre; padding: 2px 6px; }
  .copy-btn { padding: 2px 7px; font-size: .82em; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid var(--border); border-radius: 3px; }
  .copy-btn:hover { background: var(--vscode-button-secondaryHoverBackground); }
  .subhead { margin: 6px 0 3px; }
  .subhead:first-of-type { margin-top: 0; }
  .bullet-list { margin: 0; padding-left: 18px; }
  .bullet-list li { margin: 2px 0; }

  .count { display: inline-block; min-width: 1.5em; text-align: center; font-size: .8em; font-weight: 600; padding: 0 6px; border-radius: 10px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  .tag { display: inline-block; font-size: .8em; padding: 0 6px; border-radius: 3px; border: 1px solid var(--border); color: var(--vscode-descriptionForeground); }
  table { width: 100%; border-collapse: collapse; font-size: .94em; } th, td { text-align: left; vertical-align: top; padding: 5px 6px; border-bottom: 1px solid var(--border); }
  th { font-size: .78em; text-transform: uppercase; letter-spacing: .05em; color: var(--vscode-descriptionForeground); font-weight: 600; }
  .stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 6px; }
  .stat { min-width: 0; border: 1px solid var(--border); border-radius: 6px; padding: 6px 10px; }
  .big { font-size: 1.35em; font-weight: 600; line-height: 1.2; } .big.small { font-size: 1em; padding: 3px 0; overflow-wrap: anywhere; }
  .group { margin-top: 6px; } .group summary { cursor: pointer; padding: 2px 0; }
  .list { list-style: none; margin: 4px 0 0; padding-left: 4px; max-height: 145px; overflow-y: auto; } .list li { padding: 2px 0; overflow-wrap: anywhere; }
  a.file { color: var(--vscode-textLink-foreground); text-decoration: none; } a.file:hover { text-decoration: underline; }
  .detail-line { margin: 2px 0 4px; font-size: .92em; }
  footer { font-size: .85em; color: var(--vscode-descriptionForeground); padding-top: 2px; }

  @media (max-width: 820px) {
    .facts { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    .workspace { grid-template-columns: 1fr; }
    .hero { flex-wrap: wrap; }
  }
</style>
</head>
<body>
<div class="wrap">
  <section class="hero ${status}" role="status">
    <div class="badge" aria-hidden="true">${STATUS_ICON[status]}</div>
    <div class="hero-main">
      <div class="status">${status}</div>
      <h1>${escapeHtml(classification.headline)}</h1>
      <ul class="muted">${reasons}</ul>
    </div>
    <div class="actions">
      <button data-action="rerun">Run check again</button>
      <button class="secondary" data-action="showLog">Show log</button>
    </div>
  </section>

  ${renderSummary(analysis)}

  <div class="workspace">
    <div class="col">
      <section class="card"><h2>Recommendations</h2><ol>${recommendations}</ol></section>
      ${renderChanges(analysis)}
      ${detailsHtml}
    </div>
    <div class="col">
      ${renderConflicts(analysis)}
      ${workingTreeHtml}
      ${renderComparison(analysis)}
    </div>
  </div>

  <footer>Lookout simulates the merge in an isolated workspace and never merges, rebases, stages or commits for you. Results are a prediction for the moment of the check, not a guarantee: the target branch can change afterwards.</footer>
</div>
<script nonce="${nonce}">
  const vscode = acquireVsCodeApi();
  document.addEventListener('click', (event) => {
    const copyBtn = event.target.closest('[data-copy]');
    if (copyBtn) {
      const cmd = copyBtn.dataset.copy || '';
      if (navigator.clipboard) {
        navigator.clipboard.writeText(cmd).catch(() => {});
      }
      const prev = copyBtn.textContent;
      copyBtn.textContent = 'Copied';
      setTimeout(() => { copyBtn.textContent = prev; }, 1000);
      return;
    }
    const action = event.target.closest('[data-action]');
    if (action) { vscode.postMessage({ type: action.dataset.action }); return; }
    const file = event.target.closest('a.file');
    if (file) { event.preventDefault(); vscode.postMessage({ type: 'openFile', path: file.dataset.path }); }
  });
</script>
</body>
</html>`;
}
