import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RepositoryAnalysis } from '../src/analysis/analysisTypes';
import { classifyAnalysis } from '../src/analysis/resultClassifier';
import { DEFAULT_SETTINGS } from '../src/config/settingsSchema';
import { escapeHtml, renderReportHtml } from '../src/ui/report/reportHtml';

const COMMIT = 'b'.repeat(40);
const EVIL = '<img src=x onerror=alert(1)><script>alert(2)</script>';

function analysisWithConflict(): RepositoryAnalysis {
  return {
    checkedAt: new Date('2026-01-01T10:00:00Z'),
    repositoryRoot: '/repo',
    settings: DEFAULT_SETTINGS,
    head: { kind: 'branch', branch: `feature/${EVIL}`, commit: COMMIT },
    operation: undefined,
    changes: { staged: [{ path: `src/${EVIL}.ts`, kind: 'modified' }], unstaged: [], untracked: ['notes.txt'], unmerged: [] },
    remotes: ['origin'],
    upstream: undefined,
    fetch: { status: 'succeeded', attempts: [{ remote: 'origin', succeeded: true, durationMs: 1200 }] },
    target: {
      kind: 'resolved',
      target: { ref: 'refs/remotes/origin/main', displayName: 'origin/main', remote: 'origin', source: 'remoteDefault', commit: COMMIT },
    },
    targetComparison: {
      mergeBase: COMMIT,
      incomingCount: 1,
      outgoingCount: 0,
      incoming: [{ hash: COMMIT, shortHash: 'bbbbbbb', author: EVIL, date: '2026-01-01T09:00:00Z', subject: EVIL }],
      outgoing: [],
    },
    simulation: {
      ran: true,
      outcome: {
        kind: 'completed',
        snapshot: 'staged',
        stagedMatchesHead: false,
        targetCommit: COMMIT,
        conflicts: [{ path: 'src/app.ts', types: ['content'], messages: ['CONFLICT (content): Merge conflict in src/app.ts'] }],
        autoMerged: ['README.md'],
        messages: [],
        workingTree: { blockedTracked: [], blockedUntracked: [], revertedDeletions: [], fastForward: true },
        durationMs: 300,
      },
      cleanup: { removed: true },
    },
    verificationIssues: [],
    notes: ['1 unstaged and 1 untracked file(s) are not part of the proposed commit and were not simulated.'],
  };
}

describe('renderReportHtml', () => {
  const analysis = analysisWithConflict();
  const html = renderReportHtml(analysis, classifyAnalysis(analysis), { cspSource: 'vscode-resource:', nonce: 'abc123' });

  it('escapes every value that comes from Git', () => {
    assert.ok(!html.includes('<img src=x'), 'raw HTML from commit data must not appear');
    assert.ok(!html.includes('<script>alert'), 'raw script from commit data must not appear');
    assert.ok(html.includes(escapeHtml(EVIL)));
  });

  it('uses a strict content security policy with a nonce for its only script', () => {
    assert.match(html, /default-src 'none'; style-src 'nonce-abc123'; script-src 'nonce-abc123'/);
    const scripts = html.match(/<script\b[^>]*>/g) ?? [];
    assert.deepEqual(scripts, ['<script nonce="abc123">']);
  });

  it('shows the status, target, check time, conflicts and auto-merged files', () => {
    assert.match(html, /class="hero CONFLICT"/);
    assert.ok(html.includes('origin/main'));
    assert.ok(html.includes('Point-in-time prediction'));
    assert.ok(html.includes('data-path="src/app.ts"'));
    assert.ok(html.includes('Changed on both sides, merged automatically'));
    assert.ok(html.includes('README.md'));
    assert.ok(html.includes('data-action="rerun"'));
  });

  it('labels unstaged and untracked files as not part of the commit', () => {
    assert.ok(html.includes('not in your next commit; checked only for blocking the merge'));
  });
});

describe('renderReportHtml: merge blocked by uncommitted work', () => {
  const base = analysisWithConflict();
  const analysis: RepositoryAnalysis = {
    ...base,
    changes: { staged: [], unstaged: [{ path: 'server.ts', kind: 'modified' }, { path: `${EVIL}.ts`, kind: 'modified' }], untracked: ['new.txt'], unmerged: [] },
    simulation: {
      ran: true,
      outcome: {
        kind: 'completed',
        snapshot: 'staged',
        stagedMatchesHead: true,
        targetCommit: COMMIT,
        conflicts: [],
        autoMerged: [],
        messages: [],
        workingTree: {
          blockedTracked: [
            { path: 'server.ts', reason: 'changedByTarget', restore: 'conflict' },
            { path: `${EVIL}.ts`, reason: 'changedByTarget', restore: 'clean' },
          ],
          blockedUntracked: ['new.txt'],
          revertedDeletions: [], fastForward: true,
        },
        durationMs: 10,
      },
      cleanup: { removed: true },
    },
  };
  const classification = classifyAnalysis(analysis);
  const html = renderReportHtml(analysis, classification, { cspSource: 'vscode-resource:', nonce: 'n1' });

  it('is a WARNING that leads with the blocked merge', () => {
    assert.equal(classification.status, 'WARNING');
    assert.match(html, /class="hero WARNING"/);
    assert.ok(html.includes('Uncommitted work vs. incoming changes'));
    assert.ok(html.includes('Will conflict'));
    assert.ok(html.includes('Restores cleanly'));
    assert.ok(html.includes('blocks merge'));
  });

  it('renders multi-line commands and still escapes file names', () => {
    assert.ok(html.includes('git stash\ngit merge origin/main\ngit stash pop'));
    assert.ok(!html.includes('<img src=x'));
  });
});
