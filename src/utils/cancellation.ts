import type * as vscode from 'vscode';

/** Thrown when the user cancels a check. Never treated as a successful result. */
export class CancelledError extends Error {
  constructor(message = 'The Lookout check was cancelled.') {
    super(message);
    this.name = 'CancelledError';
  }
}

export function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new CancelledError();
  }
}

/** Bridges a VS Code cancellation token to an AbortSignal for child processes. */
export function toAbortSignal(token: vscode.CancellationToken): { signal: AbortSignal; dispose(): void } {
  const controller = new AbortController();
  if (token.isCancellationRequested) {
    controller.abort();
  }
  const subscription = token.onCancellationRequested(() => controller.abort());
  return { signal: controller.signal, dispose: () => subscription.dispose() };
}
