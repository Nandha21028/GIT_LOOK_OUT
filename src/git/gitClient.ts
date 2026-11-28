import { execFile } from 'node:child_process';
import * as os from 'node:os';
import { CancelledError } from '../utils/cancellation';
import type { Logger } from '../utils/logger';
import { formatArgs, redactSensitive } from '../utils/redact';

export interface GitResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export interface GitRunOptions {
  /** Directory the command runs in. Always explicit; never inherited. */
  readonly cwd: string;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /**
   * When true (default), cancellation kills the Git process. Set false for commands that write
   * repository state (e.g. fetch): cancellation then stops waiting but lets Git finish, because a
   * killed process — especially on Windows — can leave stale `.lock` files behind.
   */
  readonly killOnCancel?: boolean;
  /** Extra environment variables, applied after the safety defaults (used to isolate simulations). */
  readonly env?: Readonly<Record<string, string>>;
  /** Text written to Git's stdin (e.g. NUL-separated paths for `--stdin -z`), avoiding command-line length limits. */
  readonly input?: string;
}

/** Git executable could not be started at all. */
export class GitNotFoundError extends Error {
  constructor(readonly gitPath: string) {
    super(`Git was not found ("${gitPath}"). Install Git and make sure it is on your PATH.`);
    this.name = 'GitNotFoundError';
  }
}

/** Git could not be run, or was killed (timeout, spawn failure). */
export class GitExecutionError extends Error {
  constructor(
    message: string,
    readonly args: readonly string[],
    readonly code?: string,
  ) {
    super(message);
    this.name = 'GitExecutionError';
  }
}

/** Git ran but exited with an unexpected status. */
export class GitCommandError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly result: GitResult,
  ) {
    const detail = redactSensitive(result.stderr.trim() || result.stdout.trim() || 'no output');
    super(`git ${formatArgs(args)} failed with exit code ${result.exitCode}: ${detail}`);
    this.name = 'GitCommandError';
  }
}

const DEFAULT_TIMEOUT_MS = 60_000;
const MAX_BUFFER_BYTES = 64 * 1024 * 1024;

/** Variables that would make Git operate on a different repository than `cwd`. */
const REDIRECTING_ENV_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_COMMON_DIR',
];

/** Parses "git version 2.55.0.windows.3" into [2, 55, 0]. */
export function parseGitVersion(versionText: string): [number, number, number] | undefined {
  const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(versionText);
  if (!match) {
    return undefined;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
}

export function isVersionAtLeast(version: readonly number[], minimum: readonly number[]): boolean {
  for (let i = 0; i < minimum.length; i++) {
    const actual = version[i] ?? 0;
    if (actual !== minimum[i]) {
      return actual > minimum[i];
    }
  }
  return true;
}

function gitEnvironment(overrides?: Readonly<Record<string, string>>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const name of REDIRECTING_ENV_VARS) {
    delete env[name];
  }
  // Never block on an interactive terminal credential prompt that nobody can answer.
  env.GIT_TERMINAL_PROMPT = '0';
  // Read-only commands such as `git status` must not take index locks or rewrite the index.
  env.GIT_OPTIONAL_LOCKS = '0';
  // Stable, English, parseable output.
  env.LC_ALL = 'C';
  return { ...env, ...overrides };
}

/**
 * Runs the Git CLI with an argument array (no shell, so no command injection).
 * Non-zero exit codes are returned, not thrown, so callers decide what each code means.
 */
export class GitClient {
  constructor(
    private readonly logger: Logger,
    private readonly gitPath = 'git',
  ) {}

  run(args: readonly string[], options: GitRunOptions): Promise<GitResult> {
    if (options.signal?.aborted) {
      return Promise.reject(new CancelledError());
    }
    const display = formatArgs(args);
    const timeout = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const envNote = options.env ? `; env: ${Object.keys(options.env).join(', ')}` : '';
    this.logger.info(`git ${display}  [cwd: ${options.cwd}${envNote}]`);
    const started = Date.now();

    const killOnCancel = options.killOnCancel ?? true;

    return new Promise<GitResult>((resolve, reject) => {
      let settled = false;
      const onAbort = (): void => {
        // Only registered when killOnCancel is false: stop waiting, but let Git finish.
        this.logger.warn(
          `Stopped waiting for git ${display}; it is left to finish in the background so it cannot leave lock files behind.`,
        );
        settle(() => reject(new CancelledError()));
      };
      const settle = (complete: () => void): void => {
        if (!settled) {
          settled = true;
          options.signal?.removeEventListener('abort', onAbort);
          complete();
        }
      };
      if (!killOnCancel) {
        options.signal?.addEventListener('abort', onAbort, { once: true });
      }

      const child = execFile(
        this.gitPath,
        [...args],
        {
          cwd: options.cwd,
          env: gitEnvironment(options.env),
          encoding: 'utf8',
          maxBuffer: MAX_BUFFER_BYTES,
          timeout,
          windowsHide: true,
          shell: false,
          signal: killOnCancel ? options.signal : undefined,
        },
        (error, stdout, stderr) => {
          const elapsed = Date.now() - started;
          if (settled) {
            this.logger.debug(`git ${display} finished in the background (${elapsed} ms)`);
            return;
          }
          if (!error) {
            this.logger.debug(`git ${display} → exit 0 (${elapsed} ms)`);
            settle(() => resolve({ exitCode: 0, stdout, stderr }));
            return;
          }
          if (killOnCancel && (error.name === 'AbortError' || options.signal?.aborted)) {
            this.logger.info(`git ${display} → cancelled (${elapsed} ms)`);
            settle(() => reject(new CancelledError()));
            return;
          }
          const code: unknown = error.code;
          if (typeof code === 'number') {
            this.logger.debug(`git ${display} → exit ${code} (${elapsed} ms)`);
            settle(() => resolve({ exitCode: code, stdout, stderr }));
            return;
          }
          if (error.killed) {
            settle(() =>
              reject(new GitExecutionError(`git ${display} timed out after ${timeout} ms.`, args, 'TIMEOUT')),
            );
            return;
          }
          const codeText = typeof code === 'string' ? code : undefined;
          settle(() => reject(new GitExecutionError(`Failed to run git ${display}: ${error.message}`, args, codeText)));
        },
      );
      // Always close stdin so Git never waits for input; feed it when requested (e.g. --stdin path lists).
      child.stdin?.on('error', () => undefined);
      child.stdin?.end(options.input ?? '');
    });
  }

  /** Runs a command that must succeed; returns stdout or throws GitCommandError. */
  async runOrThrow(args: readonly string[], options: GitRunOptions): Promise<string> {
    const result = await this.run(args, options);
    if (result.exitCode !== 0) {
      throw new GitCommandError(args, result);
    }
    return result.stdout;
  }

  /** Returns the Git version string, or throws GitNotFoundError if Git cannot be started. */
  async getVersion(signal?: AbortSignal): Promise<string> {
    try {
      const stdout = await this.runOrThrow(['--version'], { cwd: os.homedir(), signal, timeoutMs: 15_000 });
      return stdout.trim();
    } catch (error) {
      if (error instanceof GitExecutionError && error.code === 'ENOENT') {
        throw new GitNotFoundError(this.gitPath);
      }
      throw error;
    }
  }
}
