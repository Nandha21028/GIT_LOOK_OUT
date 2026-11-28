import type { GitClient, GitRunOptions } from './gitClient';

export interface LineCounts {
  readonly added: number;
  readonly deleted: number;
}

/** A conflict region as Git writes it into the file: from the `<<<<<<<` line to the `>>>>>>>` line (1-based). */
export interface ConflictRegion {
  readonly start: number;
  readonly end: number;
}

/** How a conflicting file conflicts: how much each side changed, and where Git puts conflict markers. */
export interface ConflictDetail {
  /** Your side's changes to this file, relative to the common base. Undefined for binary files. */
  readonly yours?: LineCounts;
  /** The target's changes to this file, relative to the common base. Undefined for binary files. */
  readonly theirs?: LineCounts;
  /** Conflict regions in the merged file, as you would see them after the merge. */
  readonly regions: readonly ConflictRegion[];
  readonly binary: boolean;
}

/** Finds `<<<<<<<` … `>>>>>>>` regions (1-based line numbers) in file content with conflict markers. */
export function parseConflictRegions(content: string): ConflictRegion[] {
  const regions: ConflictRegion[] = [];
  let start: number | undefined;
  content.split('\n').forEach((line, index) => {
    if (/^<{7}(?: |\r?$)/.test(line) && start === undefined) {
      start = index + 1;
    } else if (/^>{7}(?: |\r?$)/.test(line) && start !== undefined) {
      regions.push({ start, end: index + 1 });
      start = undefined;
    }
  });
  return regions;
}

/** Parses `git diff-tree -r --numstat -z` output: `added\tdeleted\tpath\0`; binary files show `-\t-`. */
export function parseNumstat(stdout: string): Map<string, LineCounts | 'binary'> {
  const result = new Map<string, LineCounts | 'binary'>();
  for (const record of stdout.split('\0')) {
    const match = /^(-|\d+)\t(-|\d+)\t(.+)$/s.exec(record);
    if (!match) {
      continue;
    }
    result.set(
      match[3],
      match[1] === '-' ? 'binary' : { added: Number(match[1]), deleted: Number(match[2]) },
    );
  }
  return result;
}

/** "changed N lines": the larger of lines added and removed. */
export function changedLines(counts: LineCounts): number {
  return Math.max(counts.added, counts.deleted);
}

const MAX_DETAILED_FILES = 50;

export interface ConflictDetailRequest {
  readonly git: GitClient;
  readonly options: GitRunOptions;
  /** Common base commit of the three-way merge. */
  readonly base: string;
  /** Your side (commit). */
  readonly yours: string;
  /** The target side (commit). */
  readonly theirs: string;
  /** Result tree of the merge, containing the conflict-marked files. */
  readonly mergedTree: string;
  readonly paths: readonly string[];
}

/** Computes line counts and conflict regions for conflicting files. Read-only (objects only). */
export async function describeConflictDetails(request: ConflictDetailRequest): Promise<Map<string, ConflictDetail>> {
  const { git, options } = request;
  const paths = request.paths.slice(0, MAX_DETAILED_FILES);
  const details = new Map<string, ConflictDetail>();
  if (paths.length === 0) {
    return details;
  }
  const numstat = (from: string, to: string): Promise<Map<string, LineCounts | 'binary'>> =>
    git
      .runOrThrow(['diff-tree', '-r', '--numstat', '-z', '--no-renames', from, to, '--', ...paths], options)
      .then(parseNumstat);
  const yours = await numstat(request.base, request.yours);
  const theirs = await numstat(request.base, request.theirs);

  for (const p of paths) {
    const mine = yours.get(p);
    const target = theirs.get(p);
    const binary = mine === 'binary' || target === 'binary';
    let regions: ConflictRegion[] = [];
    if (!binary) {
      const blob = await git.run(['cat-file', 'blob', `${request.mergedTree}:${p}`], options);
      if (blob.exitCode === 0) {
        regions = parseConflictRegions(blob.stdout);
      }
    }
    details.set(p, {
      yours: mine && mine !== 'binary' ? mine : undefined,
      theirs: target && target !== 'binary' ? target : undefined,
      regions,
      binary,
    });
  }
  return details;
}
