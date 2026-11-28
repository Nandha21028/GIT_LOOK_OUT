import * as fs from 'node:fs';
import * as path from 'node:path';

/** Every simulation directory Lookout creates starts with this prefix. */
export const SIMULATION_DIR_PREFIX = 'lookout-sim-';

export interface CleanupResult {
  readonly removed: boolean;
  readonly error?: string;
}

/**
 * Clears read-only flags below `dir` so it can be deleted. Git writes object files read-only,
 * and on Windows newer Node versions' `fs.rmSync` fails on them with EPERM.
 * Symbolic links are never followed, so nothing outside `dir` is touched.
 */
export function makeTreeWritable(dir: string): void {
  const pending = [dir];
  while (pending.length > 0) {
    const current = pending.pop() as string;
    const stats = fs.lstatSync(current);
    if (stats.isSymbolicLink()) {
      continue;
    }
    if (stats.isDirectory()) {
      fs.chmodSync(current, 0o777);
      for (const name of fs.readdirSync(current)) {
        pending.push(path.join(current, name));
      }
    } else {
      fs.chmodSync(current, 0o666);
    }
  }
}

function removeDirectory(dir: string): void {
  makeTreeWritable(dir);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

function isOwnedChild(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(candidate);
  return path.dirname(resolved) === resolvedRoot && path.basename(resolved).startsWith(SIMULATION_DIR_PREFIX);
}

/**
 * A temporary directory owned by Lookout, created inside a dedicated root (the extension's
 * storage folder). Removal is refused for anything that is not a direct, prefixed child of that root.
 */
export class TempWorkspace {
  private removed = false;

  private constructor(
    readonly root: string,
    readonly directory: string,
  ) {}

  static create(root: string): TempWorkspace {
    fs.mkdirSync(root, { recursive: true });
    const directory = fs.mkdtempSync(path.join(root, SIMULATION_DIR_PREFIX));
    return new TempWorkspace(root, directory);
  }

  path(...segments: string[]): string {
    return path.join(this.directory, ...segments);
  }

  /** Removes the workspace. Never throws; failures are returned for reporting. */
  dispose(): CleanupResult {
    if (this.removed) {
      return { removed: true };
    }
    if (!isOwnedChild(this.root, this.directory)) {
      return { removed: false, error: `Refused to delete ${this.directory}: not a Lookout workspace.` };
    }
    try {
      removeDirectory(this.directory);
      this.removed = true;
      return { removed: true };
    } catch (error) {
      return { removed: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
}

/**
 * Removes leftover simulation directories (e.g. after a crash) older than `maxAgeMs`.
 * The age limit protects simulations running concurrently in other VS Code windows.
 * Only prefixed direct children of `root` are touched.
 */
export function removeStaleWorkspaces(root: string, maxAgeMs: number, now = Date.now()): { removed: string[]; failed: string[] } {
  const removed: string[] = [];
  const failed: string[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return { removed, failed };
  }
  for (const entry of entries) {
    const candidate = path.join(root, entry.name);
    if (!entry.isDirectory() || !isOwnedChild(root, candidate)) {
      continue;
    }
    try {
      if (now - fs.statSync(candidate).mtimeMs < maxAgeMs) {
        continue;
      }
      removeDirectory(candidate);
      removed.push(candidate);
    } catch {
      failed.push(candidate);
    }
  }
  return { removed, failed };
}
