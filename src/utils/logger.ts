import type * as vscode from 'vscode';
import { redactSensitive } from './redact';

/** Minimal structured logger. Implementations must redact credentials before writing. */
export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warn(message: string): void;
  error(message: string, error?: unknown): void;
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return `${error.name}: ${error.message}`;
  }
  return String(error);
}

/** Logger backed by the Lookout output channel. All text is redacted. */
export function createChannelLogger(channel: vscode.LogOutputChannel): Logger {
  return {
    debug: (message) => channel.debug(redactSensitive(message)),
    info: (message) => channel.info(redactSensitive(message)),
    warn: (message) => channel.warn(redactSensitive(message)),
    error: (message, error) =>
      channel.error(redactSensitive(error === undefined ? message : `${message} — ${describeError(error)}`)),
  };
}

/** Logger that discards everything (used by unit tests). */
export const nullLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};
