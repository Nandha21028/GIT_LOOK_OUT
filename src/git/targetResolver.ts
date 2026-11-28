import { getUpstream, resolveCommit, UpstreamBranch } from './branchAnalyzer';
import type { GitClient } from './gitClient';
import { readRecordedDefaultBranch } from './remoteAnalyzer';

export type TargetSource =
  /** `lookout.targetBranch`, used as named. */
  | 'configured'
  /** `lookout.targetBranch` names a local branch; its remote upstream is used instead. */
  | 'configuredUpstream'
  /** Remote default branch as recorded locally in `refs/remotes/<remote>/HEAD`. */
  | 'remoteDefault'
  /** Remote default branch, obtained by asking the remote. */
  | 'remoteDefaultQueried';

export interface TargetCandidate {
  /** Full ref, e.g. `refs/remotes/origin/develop`. */
  readonly ref: string;
  /** Display name, e.g. `origin/develop`. */
  readonly displayName: string;
  /** Remote that must be fetched for this target to be current; undefined for local-only targets. */
  readonly remote: string | undefined;
  readonly source: TargetSource;
  readonly note?: string;
}

export interface ResolvedTarget extends TargetCandidate {
  readonly commit: string;
}

/** Outcome of planning, before any fetch. */
export type TargetPlan =
  | { readonly kind: 'candidate'; readonly candidate: TargetCandidate }
  /** The default branch is not recorded locally; the remote must be asked. */
  | { readonly kind: 'queryDefault'; readonly remote: string }
  | { readonly kind: 'unresolved'; readonly reason: string };

export type TargetResolution =
  | { readonly kind: 'resolved'; readonly target: ResolvedTarget }
  | { readonly kind: 'unresolved'; readonly reason: string };

export function remoteOfPlan(plan: TargetPlan): string | undefined {
  return plan.kind === 'candidate' ? plan.candidate.remote : plan.kind === 'queryDefault' ? plan.remote : undefined;
}

async function planConfiguredTarget(
  git: GitClient,
  repoRoot: string,
  name: string,
  remotes: readonly string[],
  signal?: AbortSignal,
): Promise<TargetPlan> {
  // Same precedence as Git: a local branch wins over a remote-tracking branch of the same name.
  if (await resolveCommit(git, repoRoot, `refs/heads/${name}`, signal)) {
    const upstream = await getUpstream(git, repoRoot, name, signal);
    if (upstream?.remote) {
      return {
        kind: 'candidate',
        candidate: {
          ref: upstream.ref,
          displayName: upstream.name,
          remote: upstream.remote,
          source: 'configuredUpstream',
          note: `Local branch "${name}" tracks "${upstream.name}"; Lookout compares against the remote branch, which is what other developers push to.`,
        },
      };
    }
    return {
      kind: 'candidate',
      candidate: { ref: `refs/heads/${name}`, displayName: name, remote: undefined, source: 'configured' },
    };
  }

  // "<remote>/<branch>" — prefer the longest matching remote name.
  const prefixed = remotes
    .filter((remote) => name.startsWith(`${remote}/`) && name.length > remote.length + 1)
    .sort((a, b) => b.length - a.length)[0];
  if (prefixed) {
    return {
      kind: 'candidate',
      candidate: { ref: `refs/remotes/${name}`, displayName: name, remote: prefixed, source: 'configured' },
    };
  }

  // A bare branch name that exists only as a remote-tracking branch.
  const owners: string[] = [];
  for (const remote of remotes) {
    if (await resolveCommit(git, repoRoot, `refs/remotes/${remote}/${name}`, signal)) {
      owners.push(remote);
    }
  }
  if (owners.length > 1) {
    return {
      kind: 'unresolved',
      reason: `Target branch "${name}" exists on several remotes (${owners.join(', ')}). Set lookout.targetBranch to one of: ${owners.map((r) => `"${r}/${name}"`).join(', ')}.`,
    };
  }
  const owner = owners[0] ?? (remotes.length === 1 ? remotes[0] : undefined);
  if (owner) {
    return {
      kind: 'candidate',
      candidate: {
        ref: `refs/remotes/${owner}/${name}`,
        displayName: `${owner}/${name}`,
        remote: owner,
        source: 'configured',
        note: `Target "${name}" was interpreted as remote branch "${owner}/${name}".`,
      },
    };
  }
  return {
    kind: 'unresolved',
    reason: `Target branch "${name}" was not found as a local branch or on any remote. Check lookout.targetBranch.`,
  };
}

async function planAutomaticTarget(
  git: GitClient,
  repoRoot: string,
  remotes: readonly string[],
  upstream: UpstreamBranch | undefined,
  signal?: AbortSignal,
): Promise<TargetPlan> {
  const remote = upstream?.remote ?? (remotes.length === 1 ? remotes[0] : undefined);
  if (!remote) {
    return {
      kind: 'unresolved',
      reason:
        remotes.length === 0
          ? 'The repository has no remotes, so no default branch can be detected. Set lookout.targetBranch to the branch you intend to merge with.'
          : `The repository has several remotes (${remotes.join(', ')}) and the current branch has no upstream, so the default branch cannot be chosen reliably. Set lookout.targetBranch, for example "${remotes[0]}/<branch>".`,
    };
  }
  const branch = await readRecordedDefaultBranch(git, repoRoot, remote, signal);
  if (branch) {
    return {
      kind: 'candidate',
      candidate: { ref: `refs/remotes/${remote}/${branch}`, displayName: `${remote}/${branch}`, remote, source: 'remoteDefault' },
    };
  }
  return { kind: 'queryDefault', remote };
}

/** Decides which branch to compare against, using local information only (no network). */
export function planTarget(
  git: GitClient,
  repoRoot: string,
  configured: string | undefined,
  remotes: readonly string[],
  upstream: UpstreamBranch | undefined,
  signal?: AbortSignal,
): Promise<TargetPlan> {
  return configured
    ? planConfiguredTarget(git, repoRoot, configured, remotes, signal)
    : planAutomaticTarget(git, repoRoot, remotes, upstream, signal);
}

/** Confirms the planned target exists (after any fetch) and pins it to a commit. */
export async function finalizeTarget(
  git: GitClient,
  repoRoot: string,
  candidate: TargetCandidate,
  fetched: boolean,
  signal?: AbortSignal,
): Promise<TargetResolution> {
  const commit = await resolveCommit(git, repoRoot, candidate.ref, signal);
  if (commit) {
    return { kind: 'resolved', target: { ...candidate, commit } };
  }
  const when = fetched ? 'after fetching' : 'in the locally cached refs';
  return {
    kind: 'unresolved',
    reason: `Target branch "${candidate.displayName}" does not exist ${when}. Check lookout.targetBranch or the remote.`,
  };
}
