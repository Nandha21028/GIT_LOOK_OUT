/** Matches the userinfo part of a URL, e.g. `https://user:token@host`. */
const URL_USERINFO = /([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi;

/** Removes credentials embedded in URLs so they never reach logs or reports. */
export function redactSensitive(text: string): string {
  return text.replace(URL_USERINFO, '$1***@');
}

/** Formats command arguments for display: quotes arguments that need it, then redacts. */
export function formatArgs(args: readonly string[]): string {
  return redactSensitive(args.map((arg) => (arg === '' || /[\s"']/.test(arg) ? JSON.stringify(arg) : arg)).join(' '));
}
