import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { getWorkingTreeChanges } from '../src/git/changeAnalyzer';
import { GitClient, isVersionAtLeast, parseGitVersion } from '../src/git/gitClient';
import {
  autoMergedPaths,
  describeConflicts,
  parseMergeTreeOutput,
  SimulationOutcome,
  simulateStagedMerge,
  BlockedFile,
} from '../src/git/mergeSimulator';
import { ConflictRegion, parseConflictRegions } from '../src/git/conflictDetails';
import { CancelledError } from '../src/utils/cancellation';
import { Logger, nullLogger } from '../src/utils/logger';
import {
  commitFile,
  git,
  gitMayFail,
  initRepo,
  isolateGitDiscovery,
  makeTempDir,
  removeTempDir,
  snapshotLocalState,
  writeFile,
} from './helpers/tempRepo';

describe('parseMergeTreeOutput', () => {
  // Bytes captured from git 2.55 `merge-tree --write-tree -z --name-only --messages`.
  const conflictOutput = [
    '90ac06e3885b8566042932 79c7dd6002dd9f93f3'.replace(' ', ''),
    'f.txt',
    'g.txt',
    '',
    '1', 'f.txt', 'Auto-merging', 'Auto-merging f.txt\n',
    '1', 'f.txt', 'CONFLICT (contents)', 'CONFLICT (content): Merge conflict in f.txt\n',
    '1', 'g.txt', 'CONFLICT (modify/delete)', 'CONFLICT (modify/delete): g.txt deleted in ours and modified in theirs.\n',
    '1', 'h.txt', 'Auto-merging', 'Auto-merging h.txt\n',
    '',
  ].join('\0');

  it('parses conflicted paths and messages', () => {
    const parsed = parseMergeTreeOutput(conflictOutput);
    assert.deepEqual(parsed.conflictedPaths, ['f.txt', 'g.txt']);
    assert.equal(parsed.messages.length, 4);
    assert.deepEqual(describeConflicts(parsed), [
      { path: 'f.txt', types: ['content'], messages: ['CONFLICT (content): Merge conflict in f.txt'] },
      {
        path: 'g.txt',
        types: ['modify/delete'],
        messages: ['CONFLICT (modify/delete): g.txt deleted in ours and modified in theirs.'],
      },
    ]);
    assert.deepEqual(autoMergedPaths(parsed), ['h.txt']);
  });

  it('parses a clean result', () => {
    const clean = ['989c2d30796c0b307312e30c2e15747f48d22aed', '', '1', 'h.txt', 'Auto-merging', 'Auto-merging h.txt\n', ''].join('\0');
    const parsed = parseMergeTreeOutput(clean);
    assert.deepEqual(parsed.conflictedPaths, []);
    assert.deepEqual(autoMergedPaths(parsed), ['h.txt']);
  });

  it('rejects output it does not understand', () => {
    assert.throws(() => parseMergeTreeOutput('not a tree id\0'));
    assert.throws(() => parseMergeTreeOutput(['989c2d30796c0b307312e30c2e15747f48d22aed', '', '3', 'a'].join('\0')));
  });
});

describe('git version checks', () => {
  it('parses Windows and plain version strings', () => {
    assert.deepEqual(parseGitVersion('git version 2.55.0.windows.3'), [2, 55, 0]);
    assert.deepEqual(parseGitVersion('git version 2.38'), [2, 38, 0]);
    assert.equal(parseGitVersion('nonsense'), undefined);
  });
  it('compares versions', () => {
    assert.equal(isVersionAtLeast([2, 38, 0], [2, 38, 0]), true);
    assert.equal(isVersionAtLeast([2, 37, 9], [2, 38, 0]), false);
    assert.equal(isVersionAtLeast([3, 0, 0], [2, 38, 0]), true);
  });
});

function sha256(file: string): string {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function listFilesRecursive(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, withFileTypes: false })
    .map(String)
    .sort();
}

/**
 * Everything the simulation must leave untouched: every file under `.git` (path + content hash,
 * taken first, before any helper command runs) plus the working-state snapshot.
 */
function repositoryFingerprint(dir: string): string {
  const gitDir = path.join(dir, '.git');
  const gitFiles = listFilesRecursive(gitDir)
    .map((relative) => path.join(gitDir, relative))
    .filter((file) => fs.statSync(file).isFile())
    .map((file) => {
      const name = path.relative(gitDir, file);
      // Two Git behaviours touch timestamps without changing content, and are exempt from the
      // mtime check (content and the set of files are still compared):
      // - reading a split index refreshes `sharedindex.*` (any status does this, including VS Code's);
      // - "object freshening": writing an object that already exists refreshes the existing
      //   loose object / pack file instead of duplicating it.
      const mtimeExempt = path.basename(file).startsWith('sharedindex.') || name.startsWith(`objects${path.sep}`);
      const mtime = mtimeExempt ? 'mtime-exempt' : fs.statSync(file).mtimeMs;
      return `${name} ${sha256(file)} ${mtime}`;
    });
  return [gitFiles.join('\n'), snapshotLocalState(dir)].join('\n====\n');
}

describe('simulateStagedMerge', () => {
  const dirs: string[] = [];
  let workspaceRoot: string;

  before(() => {
    isolateGitDiscovery();
    workspaceRoot = makeTempDir();
  });
  after(() => {
    dirs.forEach(removeTempDir);
    removeTempDir(workspaceRoot);
  });

  /** Repo with `base` on trunk, `incoming` branch for the target, and `feature` checked out. */
  function scenario(setup: { base?: Record<string, string>; incoming?: (dir: string) => void; feature?: (dir: string) => void }): {
    dir: string;
    head: string;
    target: string;
  } {
    const dir = makeTempDir();
    dirs.push(dir);
    initRepo(dir);
    for (const [file, content] of Object.entries(setup.base ?? { 'base.txt': 'base\n' })) {
      writeFile(dir, file, content);
    }
    git(dir, 'add', '-A');
    git(dir, 'commit', '--quiet', '-m', 'base');
    git(dir, 'switch', '--quiet', '-c', 'incoming');
    setup.incoming?.(dir);
    git(dir, 'switch', '--quiet', 'trunk');
    git(dir, 'switch', '--quiet', '-c', 'feature');
    setup.feature?.(dir);
    return { dir, head: git(dir, 'rev-parse', 'HEAD').trim(), target: git(dir, 'rev-parse', 'incoming').trim() };
  }

  /**
   * Runs the simulation and proves the repository is byte-for-byte unchanged.
   * `repoRoot` may differ from `dir` (a linked worktree); `dir` is always the main repository.
   */
  async function simulate(
    s: { dir: string; head: string; target: string; repoRoot?: string },
    logger: Logger = nullLogger,
    signal?: AbortSignal,
  ): Promise<SimulationOutcome> {
    const repoRoot = s.repoRoot ?? s.dir;
    // Same inputs the analyzer passes: the repository's real unstaged and untracked paths.
    const changes = await getWorkingTreeChanges(new GitClient(nullLogger), repoRoot);
    const before = repositoryFingerprint(s.dir);
    const report = await simulateStagedMerge(new GitClient(logger), logger, {
      repoRoot,
      headCommit: s.head,
      targetCommit: s.target,
      targetName: 'incoming',
      workspaceRoot,
      localChanges: {
        staged: changes.staged.flatMap((c) => (c.originalPath ? [c.path, c.originalPath] : [c.path])),
        unstaged: changes.unstaged.map((c) => c.path),
        deleted: changes.unstaged.filter((c) => c.kind === 'deleted').map((c) => c.path),
        untracked: changes.untracked,
      },
      signal,
    });
    assert.equal(repositoryFingerprint(s.dir), before, 'simulation must not modify the repository in any way');
    assert.equal(report.cleanup.removed, true);
    assert.deepEqual(fs.readdirSync(workspaceRoot), [], 'temporary workspace must be removed');
    return report.outcome;
  }

  const completed = (outcome: SimulationOutcome) => {
    assert.equal(outcome.kind, 'completed', outcome.kind === 'failed' ? outcome.reason : undefined);
    return outcome as Extract<SimulationOutcome, { kind: 'completed' }>;
  };

  const lines = 'one\ntwo\nthree\nfour\nfive\nsix\nseven\n';

  it('clean merge: different files changed', async () => {
    const s = scenario({
      incoming: (d) => commitFile(d, 'theirs.txt', 't\n', 'theirs'),
      feature: (d) => commitFile(d, 'mine.txt', 'm\n', 'mine'),
    });
    const outcome = completed(await simulate(s));
    assert.deepEqual(outcome.conflicts, []);
    assert.deepEqual(outcome.autoMerged, []);
  });

  it('genuine content conflict in committed work', async () => {
    const s = scenario({
      base: { 'f.txt': lines },
      incoming: (d) => commitFile(d, 'f.txt', lines.replace('one', 'ONE (theirs)'), 'theirs'),
      feature: (d) => commitFile(d, 'f.txt', lines.replace('one', 'ONE (mine)'), 'mine'),
    });
    const outcome = completed(await simulate(s));
    assert.deepEqual(outcome.conflicts.map((c) => [c.path, c.types]), [['f.txt', ['content']]]);
  });

  it('same file changed on both branches but mergeable is not a conflict', async () => {
    const s = scenario({
      base: { 'f.txt': lines },
      incoming: (d) => commitFile(d, 'f.txt', lines.replace('seven', 'SEVEN'), 'theirs'),
      feature: (d) => commitFile(d, 'f.txt', lines.replace('one', 'ONE'), 'mine'),
    });
    const outcome = completed(await simulate(s));
    assert.deepEqual(outcome.conflicts, []);
    assert.deepEqual(outcome.autoMerged, ['f.txt']);
  });

  it('simulates the staged snapshot: a staged-only change can conflict', async () => {
    const s = scenario({
      base: { 'f.txt': lines },
      incoming: (d) => commitFile(d, 'f.txt', lines.replace('one', 'ONE (theirs)'), 'theirs'),
      feature: (d) => {
        writeFile(d, 'f.txt', lines.replace('one', 'ONE (staged)'));
        git(d, 'add', 'f.txt');
      },
    });
    const outcome = completed(await simulate(s));
    assert.equal(outcome.stagedMatchesHead, false);
    assert.deepEqual(outcome.conflicts.map((c) => c.path), ['f.txt']);
  });

  it('does not merge unstaged and untracked changes, but reports them as blocking the merge', async () => {
    const s = scenario({
      base: { 'f.txt': lines },
      incoming: (d) => {
        commitFile(d, 'f.txt', lines.replace('one', 'ONE (theirs)'), 'theirs');
        commitFile(d, 'new.txt', 'theirs\n', 'add new');
      },
      feature: (d) => {
        writeFile(d, 'f.txt', lines.replace('one', 'ONE (unstaged)'));
        writeFile(d, 'new.txt', 'untracked mine\n');
      },
    });
    const outcome = completed(await simulate(s));
    assert.equal(outcome.stagedMatchesHead, true);
    assert.deepEqual(outcome.conflicts, [], 'the commit itself does not conflict');
    assert.deepEqual(outcome.workingTree, {
      blockedTracked: [
        {
          path: 'f.txt',
          reason: 'changedByTarget',
          restore: 'conflict',
          // Both sides rewrote line 1: one line each, one conflict region (markers on lines 1–5).
          detail: { yours: { added: 1, deleted: 1 }, theirs: { added: 1, deleted: 1 }, regions: [{ start: 1, end: 5 }], binary: false },
        },
      ],
      blockedUntracked: ['new.txt'],
      revertedDeletions: [],
      fastForward: true,
    });
  });

  describe('uncommitted work that blocks the merge (checked against real git)', () => {
    const z = { ...process.env, LC_ALL: 'C' };

    /** Copies the repository (with its working tree) so real Git commands can run without touching the fixture. */
    function copyRepo(dir: string): string {
      const holder = makeTempDir();
      dirs.push(holder);
      const copy = path.join(holder, 'copy');
      fs.cpSync(dir, copy, { recursive: true });
      return copy;
    }

    /** Runs a real `git merge` right now (uncommitted work in place) and returns what Git says blocks it. */
    function realMergeBlockers(dir: string, target: string): { tracked: string[]; untracked: string[] } {
      const copy = copyRepo(dir);
      let stderr = '';
      try {
        execFileSync('git', ['merge', '--no-edit', target], { cwd: copy, env: z, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (error) {
        stderr = String((error as { stderr?: Buffer }).stderr ?? '');
      }
      // Git may print several blocks with the same header (e.g. staged files and unstaged files separately).
      const section = (header: RegExp): string[] => {
        const lines = stderr.split(/\r?\n/);
        const files = new Set<string>();
        lines.forEach((line, start) => {
          if (!header.test(line)) {
            return;
          }
          for (const entry of lines.slice(start + 1)) {
            if (!/^\s/.test(entry)) {
              break;
            }
            // ort lists staged files on one line ("  a b"); unpack-trees lists one per line.
            entry.trim().split(/\s+/).forEach((file) => files.add(file));
          }
        });
        return [...files].sort();
      };
      return {
        tracked: section(/Your local changes to the following files would be overwritten by merge/),
        untracked: section(/untracked working tree files would be (overwritten|removed) by merge/),
      };
    }

    /** Runs a real stash → merge → stash pop and returns the files that conflict on restore. */
    /** Real stash → merge → stash pop: the conflicting files and the conflict regions Git wrote into each. */
    function realRestoreConflicts(dir: string, target: string): Map<string, ConflictRegion[]> {
      const copy = copyRepo(dir);
      git(copy, 'stash', 'push', '--quiet');
      git(copy, 'merge', '--quiet', '--no-edit', target);
      gitMayFail(copy, 'stash', 'pop', '--quiet');
      const conflicted = git(copy, 'diff', '--name-only', '--diff-filter=U', '-z')
        .split('\0')
        .filter((p) => p.length > 0)
        .sort();
      return new Map(
        conflicted.map((p) => [p, parseConflictRegions(fs.readFileSync(path.join(copy, p), 'utf8').replace(/\r\n/g, '\n'))]),
      );
    }

    async function verifyAgainstGit(s: { dir: string; head: string; target: string }) {
      const outcome = completed(await simulate(s));
      const real = realMergeBlockers(s.dir, s.target);
      assert.deepEqual(outcome.workingTree.blockedTracked.map((f) => f.path), real.tracked, 'blocked tracked files match git merge');
      assert.deepEqual([...outcome.workingTree.blockedUntracked], real.untracked, 'blocked untracked files match git merge');
      if (real.untracked.length === 0 && real.tracked.length > 0) {
        const predicted = outcome.workingTree.blockedTracked.filter((f) => f.restore === 'conflict');
        const restored = realRestoreConflicts(s.dir, s.target);
        assert.deepEqual(predicted.map((f) => f.path), [...restored.keys()], 'restore prediction matches git stash pop');
        for (const file of predicted) {
          assert.deepEqual(file.detail?.regions, restored.get(file.path), `conflict lines in ${file.path} match the real file`);
        }
      }
      return outcome;
    }

    /** Path, reason and restore only (details are verified against real Git in verifyAgainstGit). */
    const summary = (files: readonly BlockedFile[]) => files.map(({ path: p, reason, restore }) => ({ path: p, reason, restore }));

    it('fast-forward pull blocked by unstaged edits (the reported case): one restores cleanly, one conflicts', async () => {
      const s = scenario({
        base: { 'f.txt': lines, 'g.txt': lines, 'h.txt': lines },
        incoming: (d) => {
          commitFile(d, 'f.txt', lines.replace('seven', 'SEVEN (theirs)'), 't1');
          commitFile(d, 'g.txt', lines.replace('one', 'ONE (theirs)'), 't2');
        },
        feature: (d) => {
          writeFile(d, 'f.txt', lines.replace('one', 'ONE (mine, unstaged)'));
          writeFile(d, 'g.txt', lines.replace('one', 'ONE (mine, unstaged)'));
          writeFile(d, 'h.txt', lines.replace('two', 'TWO (unrelated)'));
        },
      });
      const outcome = await verifyAgainstGit(s);
      assert.deepEqual(summary(outcome.workingTree.blockedTracked), [
        { path: 'f.txt', reason: 'changedByTarget', restore: 'clean' },
        { path: 'g.txt', reason: 'changedByTarget', restore: 'conflict' },
      ]);
    });

    it('true merge (local commits too) with an untracked file in the way', async () => {
      const s = scenario({
        base: { 'f.txt': lines },
        incoming: (d) => {
          commitFile(d, 'f.txt', lines.replace('seven', 'SEVEN'), 't1');
          commitFile(d, 'added/by-target.txt', 'theirs\n', 't2');
        },
        feature: (d) => {
          commitFile(d, 'mine.txt', 'm\n', 'local commit');
          writeFile(d, 'f.txt', lines.replace('one', 'ONE (unstaged)'));
          writeFile(d, 'added/by-target.txt', 'my untracked copy\n');
          writeFile(d, 'notes.txt', 'unrelated untracked\n');
        },
      });
      const outcome = await verifyAgainstGit(s);
      assert.deepEqual(outcome.workingTree.blockedUntracked, ['added/by-target.txt']);
    });

    it('partially staged file: the staged part is committed, the unstaged part still blocks', async () => {
      const s = scenario({
        base: { 'f.txt': lines },
        incoming: (d) => commitFile(d, 'f.txt', lines.replace('seven', 'SEVEN'), 't1'),
        feature: (d) => {
          writeFile(d, 'f.txt', lines.replace('one', 'ONE (staged)'));
          git(d, 'add', 'f.txt');
          writeFile(d, 'f.txt', lines.replace('one', 'ONE (staged)').replace('three', 'THREE (unstaged)'));
        },
      });
      const outcome = await verifyAgainstGit(s);
      assert.deepEqual(outcome.workingTree.blockedTracked, [{ path: 'f.txt', reason: 'changedByTarget', restore: 'clean' }]);
    });

    it('the reported repository shape: staged and unstaged files the pull changes all block it (fast-forward)', async () => {
      const files = { 'database.ts': lines, '.env': lines, 'server.ts': lines, 'logger-database.ts': lines, 'users.ts': lines };
      const s = scenario({
        base: files,
        incoming: (d) => {
          commitFile(d, 'database.ts', lines.replace('seven', 'SEVEN (theirs)'), 't1');
          commitFile(d, '.env', lines.replace('seven', 'SEVEN (theirs)'), 't2');
          commitFile(d, 'server.ts', lines.replace('one', 'ONE (theirs)'), 't3');
          commitFile(d, 'logger-database.ts', lines.replace('one', 'ONE (theirs)'), 't4');
        },
        feature: (d) => {
          writeFile(d, 'database.ts', lines.replace('one', 'ONE (staged)'));
          git(d, 'add', 'database.ts');
          writeFile(d, '.env', lines.replace('one', 'ONE (unstaged)'));
          writeFile(d, 'server.ts', lines.replace('one', 'ONE (unstaged)'));
          writeFile(d, 'logger-database.ts', lines.replace('one', 'ONE (unstaged)'));
          writeFile(d, 'users.ts', lines.replace('two', 'TWO (unstaged, untouched by target)'));
          writeFile(d, 'assets/banner.png', 'untracked\n');
        },
      });
      const outcome = await verifyAgainstGit(s);
      assert.deepEqual(summary(outcome.workingTree.blockedTracked), [
        { path: '.env', reason: 'changedByTarget', restore: 'clean' },
        { path: 'database.ts', reason: 'changedByTarget', restore: 'clean' },
        { path: 'logger-database.ts', reason: 'changedByTarget', restore: 'conflict' },
        { path: 'server.ts', reason: 'changedByTarget', restore: 'conflict' },
      ]);
      assert.deepEqual(outcome.workingTree.blockedUntracked, []);
    });

    it('true merge: anything staged blocks it, even files the target does not touch', async () => {
      const s = scenario({
        base: { 'f.txt': lines, 'g.txt': lines },
        incoming: (d) => commitFile(d, 'f.txt', lines.replace('seven', 'SEVEN'), 't1'),
        feature: (d) => {
          commitFile(d, 'mine.txt', 'm\n', 'local commit');
          writeFile(d, 'g.txt', lines.replace('one', 'ONE (staged)'));
          git(d, 'add', 'g.txt');
        },
      });
      const outcome = await verifyAgainstGit(s);
      assert.deepEqual(outcome.workingTree.blockedTracked, [{ path: 'g.txt', reason: 'stagedBeforeMerge', restore: 'clean' }]);
    });

    it('unstaged deletion of a file the target modifies does not block; the merge brings the file back', async () => {
      const s = scenario({
        base: { 'f.txt': lines },
        incoming: (d) => commitFile(d, 'f.txt', lines.replace('seven', 'SEVEN'), 't1'),
        feature: (d) => fs.rmSync(path.join(d, 'f.txt')),
      });
      const outcome = await verifyAgainstGit(s);
      assert.deepEqual(outcome.workingTree.blockedTracked, []);
      assert.deepEqual(outcome.workingTree.revertedDeletions, ['f.txt']);
      // Confirm the reported effect with a real merge: the deleted file reappears.
      const copy = copyRepo(s.dir);
      git(copy, 'merge', '--quiet', '--no-edit', s.target);
      assert.equal(fs.existsSync(path.join(copy, 'f.txt')), true);
    });

    it('CRLF working-tree files (core.autocrlf) do not produce false restore conflicts', async () => {
      const s = scenario({
        base: { 'f.txt': lines },
        incoming: (d) => commitFile(d, 'f.txt', lines.replace('seven', 'SEVEN'), 't1'),
        feature: (d) => {
          git(d, 'config', 'core.autocrlf', 'true');
          writeFile(d, 'f.txt', lines.replace('one', 'ONE (unstaged)').replace(/\n/g, '\r\n'));
        },
      });
      const outcome = await verifyAgainstGit(s);
      assert.deepEqual(outcome.workingTree.blockedTracked, [{ path: 'f.txt', reason: 'changedByTarget', restore: 'clean' }]);
    });

    it('files that use a Git filter are reported as blocking, without running the filter', async () => {
      const s = scenario({
        base: { '.gitattributes': '*.dat filter=lookout-test-filter\n', 'x.dat': lines },
        incoming: (d) => commitFile(d, 'x.dat', lines.replace('seven', 'SEVEN'), 't1'),
        feature: (d) => writeFile(d, 'x.dat', lines.replace('one', 'ONE')),
      });
      const outcome = completed(await simulate(s));
      assert.equal(outcome.workingTree.blockedTracked.length, 1);
      assert.equal(outcome.workingTree.blockedTracked[0].restore, 'notPredicted');
      assert.match(outcome.workingTree.blockedTracked[0].note ?? '', /Git filter/);
    });

    it('nothing blocks when uncommitted files are not touched by the target', async () => {
      const s = scenario({
        base: { 'f.txt': lines, 'g.txt': lines },
        incoming: (d) => commitFile(d, 'f.txt', lines.replace('seven', 'SEVEN'), 't1'),
        feature: (d) => {
          writeFile(d, 'g.txt', lines.replace('one', 'ONE'));
          writeFile(d, 'scratch.txt', 's\n');
        },
      });
      const outcome = await verifyAgainstGit(s);
      assert.deepEqual(outcome.workingTree, { blockedTracked: [], blockedUntracked: [], revertedDeletions: [], fastForward: true });
    });
  });

  it('modify/delete conflict', async () => {
    const s = scenario({
      base: { 'f.txt': lines },
      incoming: (d) => {
        git(d, 'rm', '--quiet', 'f.txt');
        git(d, 'commit', '--quiet', '-m', 'delete');
      },
      feature: (d) => commitFile(d, 'f.txt', lines.replace('two', 'TWO'), 'modify'),
    });
    const outcome = completed(await simulate(s));
    assert.deepEqual(outcome.conflicts.map((c) => [c.path, c.types]), [['f.txt', ['modify/delete']]]);
  });

  it('rename on the target plus an edit on our side merges cleanly', async () => {
    const s = scenario({
      base: { 'old-name.txt': lines },
      incoming: (d) => {
        git(d, 'mv', 'old-name.txt', 'new-name.txt');
        git(d, 'commit', '--quiet', '-m', 'rename');
      },
      feature: (d) => commitFile(d, 'old-name.txt', lines.replace('four', 'FOUR'), 'edit'),
    });
    const outcome = completed(await simulate(s));
    assert.deepEqual(outcome.conflicts, []);
  });

  it('add/add conflict when both sides add the same path differently', async () => {
    const s = scenario({
      incoming: (d) => commitFile(d, 'added.txt', 'theirs\n', 'add theirs'),
      feature: (d) => {
        writeFile(d, 'added.txt', 'mine\n');
        git(d, 'add', 'added.txt');
      },
    });
    const outcome = completed(await simulate(s));
    assert.deepEqual(outcome.conflicts.map((c) => [c.path, c.types]), [['added.txt', ['add/add']]]);
  });

  it('binary files changed on both sides conflict', async () => {
    const bin = (byte: number): string => String.fromCharCode(0, byte, 0, 255, 0, byte);
    const s = scenario({
      base: { 'img.bin': bin(1) },
      incoming: (d) => commitFile(d, 'img.bin', bin(2), 'theirs'),
      feature: (d) => commitFile(d, 'img.bin', bin(3), 'mine'),
    });
    const outcome = completed(await simulate(s));
    assert.deepEqual(outcome.conflicts.map((c) => c.path), ['img.bin']);
  });

  it('staged rename against an incoming edit merges cleanly', async () => {
    const s = scenario({
      base: { 'f.txt': lines },
      incoming: (d) => commitFile(d, 'f.txt', lines.replace('two', 'TWO'), 'edit'),
      feature: (d) => git(d, 'mv', 'f.txt', 'renamed.txt'),
    });
    const outcome = completed(await simulate(s));
    assert.deepEqual(outcome.conflicts, []);
  });

  it('staged deletion against an incoming edit is a modify/delete conflict', async () => {
    const s = scenario({
      base: { 'f.txt': lines },
      incoming: (d) => commitFile(d, 'f.txt', lines.replace('two', 'TWO'), 'edit'),
      feature: (d) => git(d, 'rm', '--quiet', 'f.txt'),
    });
    const outcome = completed(await simulate(s));
    assert.deepEqual(outcome.conflicts.map((c) => [c.path, c.types]), [['f.txt', ['modify/delete']]]);
  });

  it('reports conflicting paths with spaces and non-ASCII characters exactly', async () => {
    const file = 'docs/my notes/überblick ü.md';
    const s = scenario({
      base: { [file]: lines },
      incoming: (d) => commitFile(d, file, lines.replace('one', 'theirs'), 'theirs'),
      feature: (d) => commitFile(d, file, lines.replace('one', 'mine'), 'mine'),
    });
    const outcome = completed(await simulate(s));
    assert.deepEqual(outcome.conflicts.map((c) => c.path), [file]);
  });

  it('works from a linked worktree and leaves the main repository untouched', async () => {
    const s = scenario({
      base: { 'f.txt': lines },
      incoming: (d) => commitFile(d, 'f.txt', lines.replace('one', 'theirs'), 'theirs'),
    });
    const holder = makeTempDir();
    dirs.push(holder);
    const worktree = path.join(holder, 'wt');
    git(s.dir, 'worktree', 'add', '--quiet', '-b', 'wt-branch', worktree, 'feature');
    writeFile(worktree, 'f.txt', lines.replace('one', 'mine (staged in worktree)'));
    git(worktree, 'add', 'f.txt');
    const outcome = completed(await simulate({ ...s, repoRoot: worktree, head: git(worktree, 'rev-parse', 'HEAD').trim() }));
    assert.deepEqual(outcome.conflicts.map((c) => c.path), ['f.txt']);
    git(s.dir, 'worktree', 'remove', '--force', worktree);
  });

  it('never writes to .git when the repository uses a split index', async () => {
    const s = scenario({
      base: { 'f.txt': lines, 'g.txt': 'g\n' },
      incoming: (d) => commitFile(d, 'f.txt', lines.replace('one', 'theirs'), 'theirs'),
      feature: (d) => {
        git(d, 'config', 'core.splitIndex', 'true');
        // Worst case: Git writes a new shared index (into .git) whenever it writes the index.
        git(d, 'config', 'splitIndex.maxPercentChange', '0');
        git(d, 'update-index', '--split-index');
        writeFile(d, 'f.txt', lines.replace('one', 'mine'));
        writeFile(d, 'h.txt', 'new\n');
        git(d, 'add', 'f.txt', 'h.txt');
      },
    });
    assert.ok(fs.readdirSync(path.join(s.dir, '.git')).some((f) => f.startsWith('sharedindex.')), 'fixture uses a split index');
    const outcome = completed(await simulate(s)); // simulate() asserts every .git file is unchanged
    assert.deepEqual(outcome.conflicts.map((c) => c.path), ['f.txt']);
  });

  it('works when the repository requires signed commits (the snapshot commit is never signed)', async () => {
    const s = scenario({
      incoming: (d) => commitFile(d, 'theirs.txt', 't\n', 'theirs'),
      feature: (d) => {
        git(d, 'config', 'commit.gpgsign', 'true');
        git(d, 'config', 'gpg.program', 'lookout-no-such-gpg-program');
        writeFile(d, 'mine.txt', 'm\n');
        git(d, 'add', 'mine.txt');
      },
    });
    assert.deepEqual(completed(await simulate(s)).conflicts, []);
  });

  describe('agrees with a real git merge', () => {
    /** Performs the real merge in a throwaway clone and returns the conflicted paths. */
    function realMergeConflicts(s: { dir: string; head: string; target: string }): string[] {
      const holder = makeTempDir();
      dirs.push(holder);
      const clone = path.join(holder, 'clone');
      git(holder, 'clone', '--quiet', '--no-checkout', s.dir, clone);
      git(clone, 'config', 'commit.gpgsign', 'false');
      git(clone, 'checkout', '--quiet', '--detach', s.head);
      gitMayFail(clone, 'merge', '--quiet', '--no-edit', '--no-ff', s.target);
      const conflicted = git(clone, 'diff', '--name-only', '--diff-filter=U', '-z')
        .split('\0')
        .filter((p) => p.length > 0)
        .sort();
      realRegions = new Map(
        conflicted
          .filter((p) => fs.existsSync(path.join(clone, p)))
          .map((p) => [p, parseConflictRegions(fs.readFileSync(path.join(clone, p), 'utf8').replace(/\r\n/g, '\n'))]),
      );
      return conflicted;
    }
    /** Conflict regions in the files of the last real merge (set by realMergeConflicts). */
    let realRegions = new Map<string, ConflictRegion[]>();

    const committedScenarios: Array<[string, Parameters<typeof scenario>[0]]> = [
      ['content conflict', {
        base: { 'f.txt': lines },
        incoming: (d) => commitFile(d, 'f.txt', lines.replace('one', 'x'), 't'),
        feature: (d) => commitFile(d, 'f.txt', lines.replace('one', 'y'), 'm'),
      }],
      ['mergeable shared file', {
        base: { 'f.txt': lines },
        incoming: (d) => commitFile(d, 'f.txt', lines.replace('seven', 'x'), 't'),
        feature: (d) => commitFile(d, 'f.txt', lines.replace('one', 'y'), 'm'),
      }],
      ['several files, mixed outcomes', {
        base: { 'a.txt': lines, 'b.txt': lines, 'c.txt': lines },
        incoming: (d) => {
          commitFile(d, 'a.txt', lines.replace('one', 'x'), 't1');
          commitFile(d, 'b.txt', lines.replace('seven', 'x'), 't2');
          git(d, 'rm', '--quiet', 'c.txt');
          git(d, 'commit', '--quiet', '-m', 't3');
        },
        feature: (d) => {
          commitFile(d, 'a.txt', lines.replace('one', 'y'), 'm1');
          commitFile(d, 'b.txt', lines.replace('one', 'y'), 'm2');
          commitFile(d, 'c.txt', lines.replace('two', 'y'), 'm3');
        },
      }],
      ['criss-cross history with two merge bases', {
        base: { 'f.txt': lines },
        incoming: (d) => {
          git(d, 'switch', '--quiet', '-c', 'side', 'trunk');
          commitFile(d, 'f.txt', lines.replace('one', 'A'), 'side change');
          git(d, 'switch', '--quiet', 'incoming');
          commitFile(d, 'f.txt', lines.replace('seven', 'C'), 'incoming change');
          git(d, 'merge', '--quiet', '--no-edit', 'side');
          git(d, 'switch', '--quiet', 'side');
          git(d, 'merge', '--quiet', '--no-edit', 'incoming~1');
          git(d, 'switch', '--quiet', 'incoming');
          commitFile(d, 'f.txt', git(d, 'show', 'HEAD:f.txt').replace('four', 'incoming four'), 'more');
        },
        feature: (d) => {
          git(d, 'reset', '--quiet', '--hard', 'side');
          commitFile(d, 'f.txt', git(d, 'show', 'HEAD:f.txt').replace('four', 'feature four'), 'feature');
        },
      }],
    ];

    for (const [name, setup] of committedScenarios) {
      it(name, async () => {
        const s = scenario(setup);
        const conflicts = completed(await simulate(s)).conflicts;
        assert.deepEqual(conflicts.map((c) => c.path).sort(), realMergeConflicts(s));
        for (const conflict of conflicts) {
          if (realRegions.has(conflict.path)) {
            assert.deepEqual(conflict.detail?.regions, realRegions.get(conflict.path), `conflict lines in ${conflict.path} match the real merge`);
          }
        }
      });
    }

    it('criss-cross fixture really has two merge bases', () => {
      const s = scenario(committedScenarios[3][1]);
      const bases = git(s.dir, 'merge-base', '--all', s.head, s.target).trim().split('\n');
      assert.equal(bases.length, 2);
    });
  });

  it('reports a failure (never success) when Git cannot merge, and still cleans up', async () => {
    const s = scenario({});
    const outcome = await simulate({ ...s, target: 'f'.repeat(40) });
    assert.equal(outcome.kind, 'failed');
  });

  it('cleans up when cancelled mid-simulation', async () => {
    const s = scenario({});
    const controller = new AbortController();
    const abortOnStart: Logger = {
      ...nullLogger,
      info: (message) => {
        if (message.startsWith('Simulation started')) {
          controller.abort();
        }
      },
    };
    const before = repositoryFingerprint(s.dir);
    await assert.rejects(
      simulateStagedMerge(new GitClient(abortOnStart), abortOnStart, {
        repoRoot: s.dir,
        headCommit: s.head,
        targetCommit: s.target,
        targetName: 'incoming',
        workspaceRoot,
        signal: controller.signal,
      }),
      CancelledError,
    );
    assert.equal(repositoryFingerprint(s.dir), before);
    assert.deepEqual(fs.readdirSync(workspaceRoot), []);
  });
});
