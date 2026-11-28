/** Parsing of `git merge-tree --write-tree -z --name-only --messages` output. */

import type { ConflictDetail } from './conflictDetails';

export interface MergeMessage {
  readonly paths: readonly string[];
  /** Stable Git label, e.g. `Auto-merging`, `CONFLICT (contents)`, `CONFLICT (modify/delete)`. */
  readonly type: string;
  readonly text: string;
}

export interface ConflictFile {
  readonly path: string;
  /** Conflict kinds reported by Git for this path, e.g. `contents`, `modify/delete`, `binary`. */
  readonly types: readonly string[];
  readonly messages: readonly string[];
  /** Line counts and conflict regions, when they could be computed. */
  readonly detail?: ConflictDetail;
}

export interface MergeTreeOutput {
  readonly tree: string;
  readonly conflictedPaths: readonly string[];
  readonly messages: readonly MergeMessage[];
}

/**
 * Parses `git merge-tree --write-tree -z --name-only --messages` output:
 * `<tree>\0` `<conflicted path>\0`… `\0` then messages as `<n>\0<path>\0…<type>\0<text>\0`.
 */
export function parseMergeTreeOutput(stdout: string): MergeTreeOutput {
  const fields = stdout.split('\0');
  const tree = fields[0]?.trim() ?? '';
  if (!/^[0-9a-f]{40,64}$/.test(tree)) {
    throw new Error(`Unexpected merge-tree output: ${JSON.stringify(stdout.slice(0, 80))}`);
  }
  let i = 1;
  const conflictedPaths: string[] = [];
  while (i < fields.length && fields[i] !== '') {
    conflictedPaths.push(fields[i]);
    i++;
  }
  i++; // section separator

  const messages: MergeMessage[] = [];
  while (i < fields.length && fields[i] !== '') {
    const count = Number.parseInt(fields[i], 10);
    if (!Number.isInteger(count) || count < 0 || i + count + 2 >= fields.length) {
      throw new Error(`Malformed merge-tree message section near ${JSON.stringify(fields[i])}`);
    }
    const paths = fields.slice(i + 1, i + 1 + count);
    const type = fields[i + 1 + count];
    const text = fields[i + 2 + count].trim();
    messages.push({ paths, type, text });
    i += count + 3;
  }
  return { tree, conflictedPaths, messages };
}

/**
 * Conflict kind for a message. The human-facing label in the text (e.g. `CONFLICT (add/add): …`)
 * is more specific than the stable type field (`CONFLICT (contents)`), so it is preferred.
 */
function conflictKind(message: MergeMessage): string {
  return (
    /^CONFLICT \(([^)]+)\):/.exec(message.text)?.[1] ?? /^CONFLICT \((.+)\)$/.exec(message.type)?.[1] ?? message.type
  );
}

/** Groups conflict messages by conflicted path. */
export function describeConflicts(output: MergeTreeOutput): ConflictFile[] {
  return output.conflictedPaths.map((conflictPath) => {
    const related = output.messages.filter((m) => m.type.startsWith('CONFLICT') && m.paths.includes(conflictPath));
    const types = [...new Set(related.map(conflictKind))];
    return { path: conflictPath, types, messages: related.map((m) => m.text) };
  });
}

/** Files Git had to merge because both sides changed them, and merged without conflict. */
export function autoMergedPaths(output: MergeTreeOutput): string[] {
  const conflicted = new Set(output.conflictedPaths);
  const merged = output.messages.filter((m) => m.type === 'Auto-merging').flatMap((m) => m.paths);
  return [...new Set(merged)].filter((p) => !conflicted.has(p));
}
