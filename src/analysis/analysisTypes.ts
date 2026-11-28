import type { LookoutSettings } from '../config/settingsSchema';
import type { AheadBehind, CommitSummary, HeadState, UpstreamBranch } from '../git/branchAnalyzer';
import type { InProgressOperation, WorkingTreeChanges } from '../git/changeAnalyzer';
import type { SimulationReport } from '../git/mergeSimulator';
import type { FetchAttempt } from '../git/remoteAnalyzer';
import type { TargetResolution } from '../git/targetResolver';

/** Maximum commits listed per direction; counts are always exact. */
export const COMMIT_LIST_LIMIT = 50;

export type FetchStatus =
  /** Every required remote was fetched. */
  | 'succeeded'
  /** At least one required remote could not be fetched. */
  | 'failed'
  /** `lookout.fetchBeforeCheck` is off; remote-tracking refs may be stale. */
  | 'disabled'
  /** No remote is involved (local-only target and no remote upstream). */
  | 'notApplicable';

export interface FetchReport {
  readonly status: FetchStatus;
  readonly attempts: readonly FetchAttempt[];
}

export interface UpstreamReport {
  readonly branch: UpstreamBranch;
  /** False when the upstream is configured but its ref no longer exists. */
  readonly exists: boolean;
  readonly comparison?: AheadBehind;
}

export interface TargetComparison {
  /** Undefined when the histories are unrelated. */
  readonly mergeBase: string | undefined;
  /** Target commits not yet in the current branch. */
  readonly incomingCount: number;
  /** Current-branch commits not yet in the target. */
  readonly outgoingCount: number;
  readonly incoming: readonly CommitSummary[];
  readonly outgoing: readonly CommitSummary[];
}

/** Whether the isolated merge simulation ran, and its report if so. */
export type SimulationStatus =
  | { readonly ran: false; readonly reason: string }
  | ({ readonly ran: true } & SimulationReport);

/** Everything Lookout learned about the repository, including the merge simulation. */
export interface RepositoryAnalysis {
  readonly checkedAt: Date;
  readonly repositoryRoot: string;
  readonly settings: LookoutSettings;
  readonly head: HeadState;
  readonly operation: InProgressOperation | undefined;
  readonly changes: WorkingTreeChanges;
  readonly remotes: readonly string[];
  readonly upstream: UpstreamReport | undefined;
  readonly fetch: FetchReport;
  readonly target: TargetResolution;
  readonly targetComparison: TargetComparison | undefined;
  readonly simulation: SimulationStatus;
  /** Problems that prevent a verified result. Any entry here rules out SAFE. */
  readonly verificationIssues: readonly string[];
  /** Informational context that does not by itself prevent verification. */
  readonly notes: readonly string[];
}
