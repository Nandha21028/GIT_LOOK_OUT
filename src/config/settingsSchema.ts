/**
 * Lookout settings: types, defaults and validation.
 * Pure module (no runtime `vscode` dependency) so it can be unit-tested directly.
 */

export const ANALYSIS_MODES = ['staged', 'workspace'] as const;
export type AnalysisMode = (typeof ANALYSIS_MODES)[number];

export const PROTECTION_MODES = ['advisory', 'protected', 'strict'] as const;
export type ProtectionMode = (typeof PROTECTION_MODES)[number];

/** Modes declared in settings but not yet implemented. Checks must surface this, never hide it. */
export const PENDING_ANALYSIS_MODES: readonly AnalysisMode[] = ['workspace'];
export const PENDING_PROTECTION_MODES: readonly ProtectionMode[] = ['protected', 'strict'];

export interface LookoutSettings {
  /** Trimmed target branch, or `undefined` for automatic detection. */
  readonly targetBranch: string | undefined;
  readonly analysisMode: AnalysisMode;
  readonly protectionMode: ProtectionMode;
  readonly fetchBeforeCheck: boolean;
}

export const DEFAULT_SETTINGS: LookoutSettings = {
  targetBranch: undefined,
  analysisMode: 'staged',
  protectionMode: 'advisory',
  fetchBeforeCheck: true,
};

/**
 * Branch-name rules from `git check-ref-format`, as one regular expression.
 * The identical string is used as the JSON-schema `pattern` in package.json (enforced by a unit test).
 * Empty string is allowed and means "detect automatically".
 */
export const BRANCH_NAME_PATTERN =
  '^$|^(?!-)(?!/)(?!\\.)(?!@$)(?!.*\\.\\.)(?!.*@\\{)(?!.*//)(?!.*/\\.)(?!.*\\.lock(?:/|$))(?!.*[/.]$)[^\\s~^:?*\\[\\\\\\x00-\\x1f\\x7f]+$';

const BRANCH_NAME_REGEX = new RegExp(BRANCH_NAME_PATTERN, 'u');

export function isValidBranchName(name: string): boolean {
  return name.length > 0 && BRANCH_NAME_REGEX.test(name);
}

export interface RawSettings {
  readonly targetBranch?: unknown;
  readonly analysisMode?: unknown;
  readonly protectionMode?: unknown;
  readonly fetchBeforeCheck?: unknown;
}

export interface SettingsResult {
  readonly settings: LookoutSettings;
  /** Human-readable problems found while validating; invalid values fall back to defaults. */
  readonly issues: readonly string[];
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === 'string' && (values as readonly string[]).includes(value);
}

/** Validates raw configuration values. Never throws; invalid values are replaced and reported. */
export function validateSettings(raw: RawSettings): SettingsResult {
  const issues: string[] = [];

  let targetBranch = DEFAULT_SETTINGS.targetBranch;
  if (raw.targetBranch !== undefined && raw.targetBranch !== null) {
    if (typeof raw.targetBranch !== 'string') {
      issues.push('lookout.targetBranch must be a string; using automatic detection.');
    } else {
      const trimmed = raw.targetBranch.trim();
      if (trimmed.length > 0) {
        if (isValidBranchName(trimmed)) {
          targetBranch = trimmed;
        } else {
          issues.push(`lookout.targetBranch "${trimmed}" is not a valid Git branch name; using automatic detection.`);
        }
      }
    }
  }

  let analysisMode = DEFAULT_SETTINGS.analysisMode;
  if (raw.analysisMode !== undefined) {
    if (isOneOf(ANALYSIS_MODES, raw.analysisMode)) {
      analysisMode = raw.analysisMode;
    } else {
      issues.push(`lookout.analysisMode "${String(raw.analysisMode)}" is not recognised; using "${analysisMode}".`);
    }
  }

  let protectionMode = DEFAULT_SETTINGS.protectionMode;
  if (raw.protectionMode !== undefined) {
    if (isOneOf(PROTECTION_MODES, raw.protectionMode)) {
      protectionMode = raw.protectionMode;
    } else {
      issues.push(`lookout.protectionMode "${String(raw.protectionMode)}" is not recognised; using "${protectionMode}".`);
    }
  }

  let fetchBeforeCheck = DEFAULT_SETTINGS.fetchBeforeCheck;
  if (raw.fetchBeforeCheck !== undefined) {
    if (typeof raw.fetchBeforeCheck === 'boolean') {
      fetchBeforeCheck = raw.fetchBeforeCheck;
    } else {
      issues.push(`lookout.fetchBeforeCheck must be true or false; using ${fetchBeforeCheck}.`);
    }
  }

  return { settings: { targetBranch, analysisMode, protectionMode, fetchBeforeCheck }, issues };
}
