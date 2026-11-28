import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { RepositoryAnalysis, SimulationStatus } from '../src/analysis/analysisTypes';
import { analyzeRepository } from '../src/analysis/repositoryAnalyzer';
import { classifyAnalysis, conflictGuidance } from '../src/analysis/resultClassifier';
import type { WorkingTreeCheck } from '../src/git/mergeSimulator';
import { DEFAULT_SETTINGS } from '../src/config/settingsSchema';
import { GitClient } from '../src/git/gitClient';
import { nullLogger } from '../src/utils/logger';
import {
  commitFile,
  createRemoteFixture,
  git,
  isolateGitDiscovery,
  makeTempDir,
  pushFromOther,
  removeTempDir,
  writeFile,
} from './helpers/tempRepo';

const COMMIT = 'a'.repeat(40);

function completedSimulation(conflicts: string[] = [], workingTree: Partial<WorkingTreeCheck> = {}): SimulationStatus {
  return {
    ran: true,
    outcome: {
      kind: 'completed',
      snapshot: 'staged',
      stagedMatchesHead: false,
      targetCommit: COMMIT,
      conflicts: conflicts.map((path) => ({ path, types: ['content'], messages: [] })),
      autoMerged: [],
      messages: [],
      workingTree: { blockedTracked: [], blockedUntracked: [], revertedDeletions: [], fastForward: true, ...workingTree },
      durationMs: 5,
    },
    cleanup: { removed: true },
  };
}

/** A fully verified, up-to-date, conflict-free analysis: the only shape that may be SAFE. */
function safeAnalysis(overrides: Partial<RepositoryAnalysis> = {}): RepositoryAnalysis {
  return {
    checkedAt: new Date('2026-01-01T10:00:00Z'),
    repositoryRoot: '/repo',
    settings: DEFAULT_SETTINGS,
    head: { kind: 'branch', branch: 'feature', commit: COMMIT },
    operation: undefined,
    changes: { staged: [{ path: 'a.txt', kind: 'modified' }], unstaged: [], untracked: [], unmerged: [] },
    remotes: ['origin'],
    upstream: undefined,
    fetch: { status: 'succeeded', attempts: [{ remote: 'origin', succeeded: true, durationMs: 10 }] },
    target: {
      kind: 'resolved',
      target: { ref: 'refs/remotes/origin/develop', displayName: 'origin/develop', remote: 'origin', source: 'remoteDefault', commit: COMMIT },
    },
    targetComparison: { mergeBase: COMMIT, incomingCount: 0, outgoingCount: 1, incoming: [], outgoing: [] },
    simulation: completedSimulation(),
    verificationIssues: [],
    notes: [],
    ...overrides,
  };
}

describe('classifyAnalysis', () => {
  it('SAFE only when everything is verified, conflict-free and up to date', () => {
    const result = classifyAnalysis(safeAnalysis());
    assert.equal(result.status, 'SAFE');
    assert.ok(result.reasons.some((r) => r.includes('prediction')), 'SAFE must say it is a point-in-time prediction');
  });

  it('WARNING when the target has incoming commits even though the simulation is clean', () => {
    const analysis = safeAnalysis({
      targetComparison: { mergeBase: COMMIT, incomingCount: 3, outgoingCount: 1, incoming: [], outgoing: [] },
    });
    const result = classifyAnalysis(analysis);
    assert.equal(result.status, 'WARNING');
    assert.ok(result.recommendations.some((r) => r.command === 'git merge origin/develop'));
  });

  it('CONFLICT lists the files and gives resolution steps', () => {
    const result = classifyAnalysis(safeAnalysis({ simulation: completedSimulation(['x.ts', 'y.ts']) }));
    assert.equal(result.status, 'CONFLICT');
    assert.match(result.headline, /2 file\(s\)/);
    assert.ok(result.recommendations.some((r) => r.text.includes('x.ts, y.ts')));
  });

  it('CONFLICT is still reported when other checks failed, with the caveat', () => {
    const result = classifyAnalysis(
      safeAnalysis({
        simulation: completedSimulation(['x.ts']),
        fetch: { status: 'failed', attempts: [] },
        verificationIssues: ['Fetching "origin" failed (network error): offline'],
      }),
    );
    assert.equal(result.status, 'CONFLICT');
    assert.ok(result.reasons.some((r) => r.includes('may be more')));
  });

  // Each of these breaks exactly one SAFE condition; none may be SAFE.
  const breakers: Array<[string, Partial<RepositoryAnalysis>]> = [
    ['fetch failed', { fetch: { status: 'failed', attempts: [] }, verificationIssues: ['Fetching "origin" failed'] }],
    ['fetch failed, even with no issue recorded', { fetch: { status: 'failed', attempts: [] } }],
    ['fetch disabled', { fetch: { status: 'disabled', attempts: [] } }],
    ['no remote fetched (local target)', { fetch: { status: 'notApplicable', attempts: [] } }],
    ['target unresolved', { target: { kind: 'unresolved', reason: 'none' }, targetComparison: undefined }],
    ['simulation not run', { simulation: { ran: false, reason: 'x' } }],
    ['simulation failed', { simulation: { ran: true, outcome: { kind: 'failed', reason: 'boom' }, cleanup: { removed: true } } }],
    ['comparison missing', { targetComparison: undefined }],
    ['any verification issue', { verificationIssues: ['Invalid setting: lookout.targetBranch "a b"'] }],
  ];
  for (const [name, overrides] of breakers) {
    it(`UNVERIFIED, never SAFE, when ${name}`, () => {
      assert.equal(classifyAnalysis(safeAnalysis(overrides)).status, 'UNVERIFIED');
    });
  }

  it('recommends staging when unstaged/untracked files were excluded', () => {
    const result = classifyAnalysis(
      safeAnalysis({ changes: { staged: [], unstaged: [{ path: 'u', kind: 'modified' }], untracked: ['n'], unmerged: [] } }),
    );
    assert.ok(result.recommendations.some((r) => r.text.includes('1 unstaged and 1 untracked')));
  });

  it('WARNING leads with uncommitted files that block the merge (git pull would be refused)', () => {
    const result = classifyAnalysis(
      safeAnalysis({
        targetComparison: { mergeBase: COMMIT, incomingCount: 13, outgoingCount: 0, incoming: [], outgoing: [] },
        simulation: completedSimulation([], {
          blockedTracked: [
            { path: '.env', reason: 'changedByTarget', restore: 'clean' },
            { path: 'server.ts', reason: 'changedByTarget', restore: 'conflict' },
          ],
        }),
      }),
    );
    assert.equal(result.status, 'WARNING');
    assert.match(result.headline, /blocked by 2 uncommitted file\(s\)/);
    assert.match(result.reasons[0], /\.env, server\.ts.*Git refuses to merge/);
    assert.match(result.recommendations[0].command ?? '', /git stash\ngit merge origin\/develop\ngit stash pop/);
    assert.match(result.recommendations[0].text, /will conflict in server\.ts/);
    assert.ok(!result.recommendations.some((r) => r.command === 'git merge origin/develop'), 'no plain merge advice that would fail');
  });

  it('predicts a clean restore when every blocked file restores cleanly', () => {
    const result = classifyAnalysis(
      safeAnalysis({
        targetComparison: { mergeBase: COMMIT, incomingCount: 1, outgoingCount: 0, incoming: [], outgoing: [] },
        simulation: completedSimulation([], { blockedTracked: [{ path: 'a.ts', reason: 'changedByTarget', restore: 'clean' }] }),
      }),
    );
    assert.match(result.recommendations[0].text, /restores without conflicts/);
  });

  it('never SAFE while something blocks the merge, even with nothing incoming', () => {
    const result = classifyAnalysis(safeAnalysis({ simulation: completedSimulation([], { blockedUntracked: ['new.txt'] }) }));
    assert.equal(result.status, 'WARNING');
    assert.ok(result.recommendations.some((r) => r.text.includes('Move, rename or delete the untracked file(s) new.txt')));
  });

  it('warns that the merge brings back files deleted but not committed', () => {
    const result = classifyAnalysis(
      safeAnalysis({
        targetComparison: { mergeBase: COMMIT, incomingCount: 1, outgoingCount: 0, incoming: [], outgoing: [] },
        simulation: completedSimulation([], { revertedDeletions: ['old.ts'] }),
      }),
    );
    assert.equal(result.status, 'WARNING');
    assert.ok(result.recommendations.some((r) => r.text.includes('bring back 1 file(s) you deleted') && r.text.includes('old.ts')));
  });

  it('explains each predicted conflict in lines (the requested warning)', () => {
    const detail = { yours: { added: 22, deleted: 22 }, theirs: { added: 2, deleted: 2 }, regions: [{ start: 25, end: 33 }], binary: false };
    const result = classifyAnalysis(
      safeAnalysis({
        targetComparison: { mergeBase: COMMIT, incomingCount: 13, outgoingCount: 0, incoming: [], outgoing: [] },
        simulation: completedSimulation([], {
          blockedTracked: [{ path: 'logger-database.ts', reason: 'changedByTarget', restore: 'conflict', detail }],
        }),
      }),
    );
    assert.ok(
      result.reasons.includes(
        'logger-database.ts will conflict when you pull (whether you commit it first or stash it): you changed 22 lines and origin/develop changed 2 in the same place. Git marks 1 conflict region (lines 25–33) that you\'ll fix by hand.',
      ),
      result.reasons.join('\n'),
    );
  });

  it('explains staged-snapshot conflicts in lines too', () => {
    const simulation = completedSimulation(['src/app.ts']);
    if (simulation.ran && simulation.outcome.kind === 'completed') {
      (simulation.outcome.conflicts[0] as { detail?: unknown }).detail = {
        yours: { added: 5, deleted: 3 },
        theirs: { added: 1, deleted: 1 },
        regions: [{ start: 10, end: 20 }, { start: 40, end: 44 }],
        binary: false,
      };
    }
    const result = classifyAnalysis(safeAnalysis({ simulation }));
    assert.equal(result.status, 'CONFLICT');
    assert.ok(
      result.reasons.includes(
        'src/app.ts will conflict: you changed 5 lines and origin/develop changed 1 in the same place. Git marks 2 conflict regions (lines 10–20, 40–44) that you\'ll fix by hand.',
      ),
      result.reasons.join('\n'),
    );
  });

  it('gives specific guidance per conflict type', () => {
    const guide = (types: string[]): string => conflictGuidance({ path: 'p', types, messages: [] });
    assert.match(guide(['modify/delete']), /deleted/);
    assert.match(guide(['add/add']), /Both sides added/);
    assert.match(guide(['binary']), /Binary/);
    assert.match(guide(['content']), /conflict markers/);
  });
});

describe('classifyAnalysis end to end', () => {
  const client = new GitClient(nullLogger);
  const roots: string[] = [];
  let simulationRoot: string;
  before(() => {
    isolateGitDiscovery();
    simulationRoot = makeTempDir();
  });
  after(() => {
    roots.forEach(removeTempDir);
    assert.deepEqual(fs.readdirSync(simulationRoot), []);
    removeTempDir(simulationRoot);
  });

  const run = async (dir: string, settings = DEFAULT_SETTINGS) =>
    classifyAnalysis(
      await analyzeRepository(client, nullLogger, dir, settings, { signal: new AbortController().signal, simulationWorkspaceRoot: simulationRoot }),
    );
  const fixture = () => {
    const fx = createRemoteFixture('develop');
    roots.push(fx.root);
    git(fx.work, 'switch', '--quiet', '-c', 'feature');
    return fx;
  };

  it('SAFE: up to date with the target and staged work does not conflict', async () => {
    const fx = fixture();
    writeFile(fx.work, 'mine.txt', 'm\n');
    git(fx.work, 'add', 'mine.txt');
    assert.equal((await run(fx.work)).status, 'SAFE');
  });

  it('WARNING: incoming commits that merge cleanly', async () => {
    const fx = fixture();
    pushFromOther(fx, 'theirs.txt', 't\n', 'theirs');
    commitFile(fx.work, 'mine.txt', 'm\n', 'mine');
    assert.equal((await run(fx.work)).status, 'WARNING');
  });

  it('CONFLICT: staged change conflicts with an incoming commit', async () => {
    const fx = fixture();
    pushFromOther(fx, 'shared.txt', 'line 1 theirs\nline 2\nline 3\n', 'theirs');
    writeFile(fx.work, 'shared.txt', 'line 1 mine\nline 2\nline 3\n');
    git(fx.work, 'add', 'shared.txt');
    assert.equal((await run(fx.work)).status, 'CONFLICT');
  });

  it('UNVERIFIED: the remote cannot be fetched', async () => {
    const fx = fixture();
    git(fx.work, 'remote', 'set-url', 'origin', `${fx.root}/missing.git`);
    assert.equal((await run(fx.work)).status, 'UNVERIFIED');
  });

  it('UNVERIFIED: fetching disabled, even though everything else is clean', async () => {
    const fx = fixture();
    assert.equal((await run(fx.work, { ...DEFAULT_SETTINGS, fetchBeforeCheck: false })).status, 'UNVERIFIED');
  });
});
