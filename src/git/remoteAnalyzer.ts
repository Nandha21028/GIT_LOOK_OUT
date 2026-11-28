import { redactSensitive } from '../utils/redact';
import { GitClient, GitExecutionError } from './gitClient';

export type RemoteFailureKind = 'authentication' | 'network' | 'remoteConfiguration' | 'timeout' | 'unknown';

export interface FetchAttempt {
  readonly remote: string;
  readonly succeeded: boolean;
  readonly failureKind?: RemoteFailureKind;
  /** Redacted, user-presentable Git error text. */
  readonly detail?: string;
  readonly durationMs: number;
}

const FETCH_TIMEOUT_MS = 180_000;
const QUERY_TIMEOUT_MS = 60_000;

/** Ordered: authentication patterns are checked first because SSH auth errors also mention reading from the remote. */
const FAILURE_PATTERNS: ReadonlyArray<readonly [RemoteFailureKind, RegExp]> = [
  [
    'authentication',
    /authentication failed|could not read (username|password)|terminal prompts disabled|permission denied \(publickey|access denied|invalid credentials|\b40[13]\b|host key verification failed/i,
  ],
  [
    'remoteConfiguration',
    /does not appear to be a git repository|repository .*not found|not found|no such remote|couldn't find remote ref|no such file or directory|is not a valid|invalid refspec/i,
  ],
  [
    'network',
    /could not resolve (host|proxy)|unable to access|failed to connect|connection (timed out|refused|reset)|network is unreachable|could not read from remote repository|early eof|operation timed out|ssl|tls|proxy/i,
  ],
];

export function classifyRemoteFailure(stderr: string): RemoteFailureKind {
  for (const [kind, pattern] of FAILURE_PATTERNS) {
    if (pattern.test(stderr)) {
      return kind;
    }
  }
  return 'unknown';
}

/** Keeps the meaningful error lines (fatal/error) and redacts credentials. */
export function summariseGitError(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const important = lines.filter((line) => /^(fatal|error):/i.test(line));
  const chosen = important.length > 0 ? important : lines.slice(-3);
  return redactSensitive(chosen.join(' ')) || 'Git reported no error details.';
}

export async function listRemotes(git: GitClient, repoRoot: string, signal?: AbortSignal): Promise<string[]> {
  const stdout = await git.runOrThrow(['remote'], { cwd: repoRoot, signal });
  return stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/**
 * Fetches one remote's configured refspecs (updates remote-tracking refs only; never touches
 * the working tree, index or local branches). Tags and submodules are skipped.
 * Cancellation stops waiting without killing Git, to avoid leaving stale lock files.
 */
export async function fetchRemote(
  git: GitClient,
  repoRoot: string,
  remote: string,
  signal?: AbortSignal,
): Promise<FetchAttempt> {
  const started = Date.now();
  try {
    const result = await git.run(['fetch', '--no-tags', '--recurse-submodules=no', '--', remote], {
      cwd: repoRoot,
      signal,
      timeoutMs: FETCH_TIMEOUT_MS,
      killOnCancel: false,
    });
    const durationMs = Date.now() - started;
    if (result.exitCode === 0) {
      return { remote, succeeded: true, durationMs };
    }
    return {
      remote,
      succeeded: false,
      failureKind: classifyRemoteFailure(result.stderr),
      detail: summariseGitError(result.stderr),
      durationMs,
    };
  } catch (error) {
    if (error instanceof GitExecutionError && error.code === 'TIMEOUT') {
      return {
        remote,
        succeeded: false,
        failureKind: 'timeout',
        detail: `Fetching "${remote}" did not finish within ${FETCH_TIMEOUT_MS / 1000} seconds.`,
        durationMs: Date.now() - started,
      };
    }
    throw error;
  }
}

/** The default branch recorded locally for a remote (`refs/remotes/<remote>/HEAD`), if any. No network. */
export async function readRecordedDefaultBranch(
  git: GitClient,
  repoRoot: string,
  remote: string,
  signal?: AbortSignal,
): Promise<string | undefined> {
  const prefix = `refs/remotes/${remote}/`;
  const result = await git.run(['symbolic-ref', '--quiet', `${prefix}HEAD`], { cwd: repoRoot, signal });
  const target = result.stdout.trim();
  if (result.exitCode === 0 && target.startsWith(prefix)) {
    return target.slice(prefix.length);
  }
  return undefined;
}

export type DefaultBranchQuery =
  | { readonly ok: true; readonly branch: string }
  | { readonly ok: false; readonly failureKind: RemoteFailureKind; readonly detail: string };

/** Asks the remote which branch its HEAD points to (`git ls-remote --symref`). Network; read-only locally. */
export async function queryRemoteDefaultBranch(
  git: GitClient,
  repoRoot: string,
  remote: string,
  signal?: AbortSignal,
): Promise<DefaultBranchQuery> {
  try {
    const result = await git.run(['ls-remote', '--symref', '--', remote, 'HEAD'], {
      cwd: repoRoot,
      signal,
      timeoutMs: QUERY_TIMEOUT_MS,
    });
    if (result.exitCode !== 0) {
      return { ok: false, failureKind: classifyRemoteFailure(result.stderr), detail: summariseGitError(result.stderr) };
    }
    const match = /^ref: refs\/heads\/(.+)\tHEAD$/m.exec(result.stdout);
    if (!match) {
      return {
        ok: false,
        failureKind: 'remoteConfiguration',
        detail: `Remote "${remote}" does not advertise a default branch.`,
      };
    }
    return { ok: true, branch: match[1] };
  } catch (error) {
    if (error instanceof GitExecutionError && error.code === 'TIMEOUT') {
      return { ok: false, failureKind: 'timeout', detail: `Remote "${remote}" did not respond in time.` };
    }
    throw error;
  }
}
