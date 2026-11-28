import * as fs from 'node:fs';
import * as path from 'node:path';
import type { GitClient } from './gitClient';

export type RepositoryRootResult =
  | { readonly kind: 'found'; readonly rootPath: string }
  | { readonly kind: 'notRepository' }
  /** Git refused the directory for another reason, e.g. "dubious ownership". */
  | { readonly kind: 'error'; readonly message: string };

/** Finds the top-level working tree containing `directory`. Read-only. */
export async function findRepositoryRoot(
  git: GitClient,
  directory: string,
  signal?: AbortSignal,
): Promise<RepositoryRootResult> {
  if (!fs.existsSync(directory) || !fs.statSync(directory).isDirectory()) {
    return { kind: 'notRepository' };
  }
  const result = await git.run(['rev-parse', '--show-toplevel'], { cwd: directory, signal });
  const stdout = result.stdout.trim();
  if (result.exitCode === 0 && stdout.length > 0) {
    // Git prints forward slashes on Windows; normalise to the platform form.
    return { kind: 'found', rootPath: path.resolve(stdout) };
  }
  const stderr = result.stderr.trim();
  if (/not a git repository/i.test(stderr)) {
    return { kind: 'notRepository' };
  }
  return { kind: 'error', message: stderr || `git rev-parse exited with code ${result.exitCode}` };
}

/** Canonical form of an existing path: resolves symlinks and Windows 8.3 short names (e.g. `USER~1`). */
function canonicalPath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

/** Whether two paths refer to the same location. Case-insensitive on Windows. */
export function samePath(a: string, b: string): boolean {
  const left = canonicalPath(a);
  const right = canonicalPath(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}
