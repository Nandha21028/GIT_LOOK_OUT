import * as fs from 'node:fs';
import * as path from 'node:path';
import type { GitClient } from './gitClient';

export type ChangeKind = 'modified' | 'typeChanged' | 'added' | 'deleted' | 'renamed' | 'copied';

export interface FileChange {
  readonly path: string;
  /** Source path for renames and copies. */
  readonly originalPath?: string;
  readonly kind: ChangeKind;
}

export interface UnmergedFile {
  readonly path: string;
  /** Two-letter Git status code, e.g. `UU` (both modified) or `DU` (deleted by us). */
  readonly code: string;
}

/**
 * Local changes, strictly separated. Only `staged` is part of the proposed next commit.
 * A file can appear in both `staged` and `unstaged` (partially staged).
 */
export interface WorkingTreeChanges {
  readonly staged: readonly FileChange[];
  readonly unstaged: readonly FileChange[];
  readonly untracked: readonly string[];
  /** Files with unresolved conflicts from an in-progress merge, rebase, cherry-pick, etc. */
  readonly unmerged: readonly UnmergedFile[];
}

export type InProgressOperation = 'merge' | 'rebase' | 'am' | 'cherry-pick' | 'revert' | 'bisect';

const KIND_BY_CODE: Readonly<Record<string, ChangeKind>> = {
  M: 'modified',
  T: 'typeChanged',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
};

/** Splits off `count` space-separated fields; the remainder (a path, which may contain spaces) is returned last. */
function splitFields(entry: string, count: number): { fields: string[]; rest: string } | undefined {
  const fields: string[] = [];
  let index = 0;
  for (let i = 0; i < count; i++) {
    const next = entry.indexOf(' ', index);
    if (next < 0) {
      return undefined;
    }
    fields.push(entry.slice(index, next));
    index = next + 1;
  }
  return { fields, rest: entry.slice(index) };
}

function changeFor(code: string, filePath: string, originalPath?: string): FileChange | undefined {
  const kind = KIND_BY_CODE[code];
  if (!kind) {
    return undefined;
  }
  return kind === 'renamed' || kind === 'copied' ? { path: filePath, originalPath, kind } : { path: filePath, kind };
}

/** Parses `git status --porcelain=v2 -z` output. Exported for unit testing. */
export function parsePorcelainV2(output: string): WorkingTreeChanges {
  const staged: FileChange[] = [];
  const unstaged: FileChange[] = [];
  const untracked: string[] = [];
  const unmerged: UnmergedFile[] = [];

  const entries = output.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (entry.length === 0 || entry.startsWith('#') || entry.startsWith('! ')) {
      continue;
    }
    if (entry.startsWith('? ')) {
      untracked.push(entry.slice(2));
      continue;
    }

    const type = entry[0];
    // Field counts per git-status(1) "Porcelain Format Version 2", excluding the trailing path.
    const fieldCount = type === '1' ? 8 : type === '2' ? 9 : type === 'u' ? 10 : -1;
    const parsed = fieldCount > 0 ? splitFields(entry, fieldCount) : undefined;
    if (!parsed) {
      throw new Error(`Unrecognised git status entry: ${JSON.stringify(entry.slice(0, 80))}`);
    }
    const xy = parsed.fields[1];
    const filePath = parsed.rest;

    if (type === 'u') {
      unmerged.push({ path: filePath, code: xy });
      continue;
    }

    // Renamed/copied entries carry the original path as the next NUL-separated item.
    const originalPath = type === '2' ? entries[++i] : undefined;
    const stagedChange = changeFor(xy[0], filePath, originalPath);
    const unstagedChange = changeFor(xy[1], filePath, originalPath);
    if (stagedChange) {
      staged.push(stagedChange);
    }
    if (unstagedChange) {
      unstaged.push(unstagedChange);
    }
  }

  return { staged, unstaged, untracked, unmerged };
}

/** Reads staged, unstaged, untracked and unmerged changes. Read-only (optional locks are disabled). */
export async function getWorkingTreeChanges(
  git: GitClient,
  repoRoot: string,
  signal?: AbortSignal,
): Promise<WorkingTreeChanges> {
  const stdout = await git.runOrThrow(['status', '--porcelain=v2', '-z', '--untracked-files=all'], {
    cwd: repoRoot,
    signal,
    timeoutMs: 120_000,
  });
  return parsePorcelainV2(stdout);
}

const OPERATION_MARKERS: ReadonlyArray<readonly [string, InProgressOperation]> = [
  ['MERGE_HEAD', 'merge'],
  ['rebase-merge', 'rebase'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
  ['BISECT_LOG', 'bisect'],
];

/** Detects a merge, rebase, am, cherry-pick, revert or bisect in progress in this worktree. */
export async function detectInProgressOperation(
  git: GitClient,
  repoRoot: string,
  signal?: AbortSignal,
): Promise<InProgressOperation | undefined> {
  const gitDir = path.resolve((await git.runOrThrow(['rev-parse', '--absolute-git-dir'], { cwd: repoRoot, signal })).trim());
  const rebaseApply = path.join(gitDir, 'rebase-apply');
  if (fs.existsSync(rebaseApply)) {
    return fs.existsSync(path.join(rebaseApply, 'applying')) ? 'am' : 'rebase';
  }
  for (const [marker, operation] of OPERATION_MARKERS) {
    if (fs.existsSync(path.join(gitDir, marker))) {
      return operation;
    }
  }
  return undefined;
}
