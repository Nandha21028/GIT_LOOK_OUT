# Lookout

![version 0.1.0](https://img.shields.io/badge/version-0.1.0-6366f1)
![VS Code ^1.85](https://img.shields.io/badge/VS%20Code-%5E1.85-0078d4)
![Git 2.38+](https://img.shields.io/badge/Git-2.38%2B-f05032?logo=git&logoColor=white)
![tests: 165 unit + 12 integration](https://img.shields.io/badge/tests-165%20unit%20%2B%2012%20integration-3fb950)
![your repo: read-only](https://img.shields.io/badge/your%20repo-read--only-22d3ee)
![works with: any Git repo](https://img.shields.io/badge/works%20with-any%20Git%20repo-a855f7)

**See conflicts before they happen.**

Lookout is a VS Code extension that predicts whether your local work is likely to conflict when you integrate a target branch. It is designed to fetch the latest remote state, simulate the merge in an isolated Git workspace, and report the result, without touching your working files, index, branch or HEAD.

> A normal `git commit` never creates a merge conflict. Conflicts appear when divergent histories are integrated (merge or rebase). Lookout predicts that future integration. The result is a point-in-time prediction, not a guarantee: remote branches can change after a check.

Lookout works with any Git repository, whatever the language or framework.

## Why Lookout

- **Catch conflicts while they're cheap to fix.** See which files will clash with `origin/develop` (or your own target) before you commit, push or open a pull request, not halfway through a merge.
- **Real Git, not a guess.** The prediction runs `git merge-tree` with the same `ort` strategy as `git merge`, so conflicts, renames and merge bases match a real merge.
- **Hands off your repository.** No checkout, stash, branch, index or working-file change. The simulation runs in a throwaway workspace that is deleted afterwards.
- **Knows when a pull will be refused.** Uncommitted files that would stop Git from merging are flagged, with a prediction of whether `git stash pop` brings them back cleanly.
- **Never a false all-clear.** If the fetch, the target or the simulation can't be verified, the result is UNVERIFIED, never SAFE.
- **Nothing to sign up for.** No account, server or telemetry: the only network access is `git fetch` from your own remotes.

## Quick start

1. **Install** the extension: *Extensions: Install from VSIX…* and pick `lookout-0.1.0.vsix`, or run `code --install-extension lookout-0.1.0.vsix`.
2. **Open a Git repository** and stage the changes you're about to commit.
3. **Click the shield** in the Source Control title bar, or run **Lookout: Check Merge Safety** from the Command Palette. The report opens with SAFE, WARNING, CONFLICT or UNVERIFIED, and the status bar keeps the latest result.

Lookout compares against the remote's default branch automatically. To check against another branch, set `lookout.targetBranch` (for example `develop`). Requires Git 2.38 or later.

## Results

| Result | Meaning |
|---|---|
| **SAFE** | The fetch succeeded, the target branch was identified, and the simulated merge completed with no conflicts. Your branch already contains every target commit, and nothing else blocked verification. This is a prediction for the moment of the check, not a guarantee. |
| **WARNING** | Everything was verified and the simulation is clean, but the target has commits you haven't integrated, or uncommitted files would stop Git from merging it (see [Uncommitted work that blocks the merge](#uncommitted-work-that-blocks-the-merge)). A clean simulation doesn't mean you're up to date: merge or rebase the target, then run Lookout again. |
| **CONFLICT** | The simulated merge found real Git conflicts. The report lists each file with its conflict type and how to resolve it. If other checks were also incomplete, it says there may be more. |
| **UNVERIFIED** | Something could not be verified: a failed or disabled fetch, no target, a local-only target (no remote fetched), invalid settings, an operation in progress, unrelated histories, or a simulation that didn't run or failed. Don't treat it as safe. |

SAFE requires every condition to hold; anything else falls back to UNVERIFIED. A file changed on both branches that Git merges automatically is listed separately and is **not** counted as a conflict.

### The report

- **Summary:** result, current branch, target branch (and how it was chosen), upstream ahead/behind, fetch result, simulation result, and check time.
- **Recommendations:** what to do next. Git commands are shown for you to run yourself; Lookout never runs them.
- **Conflict analysis:** the conflict count, each file with its type, guidance and Git's output, and the files merged automatically.
- **Branch comparison:** incoming and outgoing commits and the merge base.
- **Uncommitted work vs. incoming changes:** files that would stop Git from merging, and what happens to each after stash → merge → stash pop.
- **Change summary:** staged changes (in your next commit and simulated) and unstaged and untracked changes (not in your next commit; checked only for whether they block the merge). Blocking files are tagged.
- **Run check again** and **Show log** buttons. File names open the file in the editor.

The report follows the active VS Code theme. All repository text is HTML-escaped, and the page uses a strict Content Security Policy.

### What the analysis covers

<details>
<summary>Everything a check looks at</summary>

- Current branch, detached HEAD, or a branch with no commits yet, and any merge, rebase, cherry-pick, revert or bisect in progress.
- Staged, unstaged, untracked and unmerged files, listed separately. Renames, copies and deletions are recognised.
- Upstream branch and ahead/behind counts.
- The target branch and how it was chosen (see below).
- Fetch result for each remote involved, with failures classified as authentication, network, remote configuration or timeout.
- Incoming and outgoing commit counts against the target, the merge base, and up to 50 commits in each direction.
- **Merge simulation:** the result of merging the target into your staged snapshot. It lists conflicting files with their conflict type (`content`, `add/add`, `modify/delete`, …) and Git's message for each, and separately lists files changed on both sides that Git merged automatically.
- **Uncommitted work that blocks the merge:** unstaged or untracked files that would make Git refuse the merge, with a stash-and-restore prediction for each.
- **Verification issues:** anything that rules out a verified result (failed or disabled fetch, no target, unrelated histories, operation in progress, simulation not run or failed, …).

</details>

### How the merge simulation works

Lookout predicts the merge of the target branch into **the staged snapshot**: HEAD plus your staged changes, exactly what your next commit would contain. Unstaged and untracked changes are not merged in this prediction. Lookout checks them separately for whether they would block the merge (see [below](#uncommitted-work-that-blocks-the-merge)).

1. Your index file is copied into a temporary workspace. `git write-tree` reads the copy to turn the staged content into a tree, and `git commit-tree` wraps that tree in a throwaway commit whose parent is HEAD.
2. `git merge-tree --write-tree` merges that commit with the target commit in memory. It uses the same `ort` strategy as `git merge`, so merge-base selection, rename detection and conflict detection match a real merge.
3. All objects these commands create go to a temporary object directory (`GIT_OBJECT_DIRECTORY`). Your repository's objects are only read, as an alternate.

No file in your repository is created, deleted or changed in content: no checkout, worktree, branch, ref, index, commit or working-file change. Before and after every simulation, the tests hash every file under `.git` (content and timestamp) and compare the working tree, index, refs, stash and worktrees.

<details>
<summary>Timestamps Git refreshes, how results are verified, and cleanup</summary>

Git itself refreshes two kinds of timestamps, without changing content:
- **Object freshening:** when the merge produces an object that already exists in your repository, Git refreshes the timestamp of the existing loose object or pack file instead of duplicating it. A real `git merge` does the same. The only effect is that `git gc` keeps those objects a little longer.
- **Split index:** if your repository uses `core.splitIndex`, any Git command that reads the index refreshes the timestamp of `.git/sharedindex.*`. This includes `git status`, which VS Code's built-in Git extension runs continuously. The simulation's copy of the index is always written as a plain, self-contained file, so no shared-index file is ever created or removed.

The simulation's conflict results are checked against a real `git merge` (performed in a throwaway clone), including criss-cross histories with several merge bases. The tests also cover linked worktrees, split indexes, repositories that require signed commits, and paths with spaces and non-ASCII characters.

The temporary workspace lives in the extension's own storage folder. It is removed after success, failure or cancellation; leftovers older than an hour (for example after a crash) are removed when the extension starts. Lookout never deletes anything outside that folder.

</details>

The simulation requires **Git 2.38 or later**. With an older Git, the simulation is reported as failed, never as clean.

**Limitations:**
- `rerere` (reuse of recorded resolutions) is not applied.
- The stash-and-restore prediction is not made for files that use a Git filter (for example Git LFS), because running the filter could write to your repository. Those files are still reported as blocking.

### Uncommitted work that blocks the merge

A merge can be conflict-free and still be refused. Git will not merge (or pull) when it would have to overwrite uncommitted work:

- **Uncommitted changes, staged or unstaged, in a file the pull updates.** Git reports "Your local changes to the following files would be overwritten by merge".
- **Anything staged, when the merge is not a fast-forward** (your branch has its own commits). Git requires the index to match HEAD before a real merge.
- **An untracked file where the target adds a file** (or a file/folder clash at that path). Git reports "untracked working tree files would be overwritten by merge".

Lookout compares your snapshot with the simulated merge result to find the paths the merge would write, and applies these rules. The result stays **WARNING**, but the headline says the merge is blocked and the recommendations start with how to get past it.

<details>
<summary>Stash-and-restore prediction, deleted files, and how this is tested</summary>

For each blocked file, Lookout also predicts what happens if you set your changes aside, merge, and restore them (`git stash`, `git merge <target>`, `git stash pop`). Each file is reported as **Restores cleanly** or **Will conflict**. The prediction runs the same merge `git stash pop` would run, in the temporary workspace. Line endings are normalised the way Git does (for example with `core.autocrlf`), so `CRLF` files don't produce false conflicts.

A file you **deleted** but haven't committed does not block the merge: Git silently brings it back with the target's content. Lookout reports this separately, so you can commit the deletion first if the file should stay deleted.

This check answers "what happens if I pull right now, with my uncommitted work in place?". The separate merge simulation answers what happens after you commit your staged changes. The tests compare the blocked files with the errors a real `git merge` prints, and the restore predictions with a real stash → merge → stash pop, in throwaway copies of the repository. They cover fast-forward pulls, true merges, untracked files in the way, partially staged files, deletions, `CRLF` files and filtered files.

</details>

### How the target branch is chosen

<details>
<summary>Selection rules</summary>

1. **`lookout.targetBranch` set:**
   - A local branch that tracks a remote branch is replaced by that remote branch. For example, `develop` becomes `origin/develop`, because that is what other developers push to.
   - A local branch without an upstream is used as is.
   - `<remote>/<branch>` is used as given.
   - A bare name that exists only on a remote is resolved to that remote's branch. If it exists on more than one remote, the target is reported as ambiguous.
2. **Empty:**
   - Lookout uses the default branch of the upstream's remote. If there is no upstream, it uses the only remote; with several remotes the target is unresolved.
   - The default branch comes from `refs/remotes/<remote>/HEAD`. If that isn't recorded, Lookout asks the remote with `git ls-remote --symref`.
3. **Otherwise:** the target is reported as unresolved, with the reason. Lookout never assumes `main` or `master` exists.

</details>

### What fetching does

Lookout fetches only the upstream's remote and the target's remote, using `git fetch --no-tags --recurse-submodules=no <remote>`. This updates remote-tracking refs only. It never touches the working tree, index, HEAD or local branches.

<details>
<summary>Cancellation and credentials</summary>

If you cancel during a fetch, Lookout stops waiting but lets Git finish in the background. Killing `git fetch`, especially on Windows, can leave stale `.lock` files in the repository.

Terminal credential prompts are disabled, so HTTPS fetches that need credentials use your credential manager or fail with an authentication error. SSH fetches that need an interactive passphrase or host-key confirmation time out after 3 minutes.

</details>

## Usage

- **Source Control view:** click the shield icon in the Source Control title bar (shown for Git repositories).
- **Command Palette:** `Lookout: Check Merge Safety`.
- **Report:** `Lookout: Show Last Report`, or click the Lookout item in the status bar.
- **Log:** `Lookout: Show Log` opens the *Lookout* output channel.

Which repository is checked:
1. The repository whose Source Control toolbar you clicked.
2. Otherwise, the repository that contains the active editor's file.
3. Otherwise, the workspace folder's repository. If there are several, Lookout asks you to pick one.

VS Code's public API does not allow placing a button directly beside the built-in Commit button, so Lookout uses the supported Source Control title toolbar.

## Settings

| Setting | Default | Description |
|---|---|---|
| `lookout.targetBranch` | `""` (automatic) | Branch to simulate merging into the current branch, e.g. `develop` or `origin/develop`. When empty, Lookout detects the repository's default branch. It never assumes `main` or `master` exists. |
| `lookout.analysisMode` | `staged` | `staged` analyzes exactly what your next commit contains. `workspace` (staged + unstaged + untracked) is *pending* and will report UNVERIFIED. |
| `lookout.protectionMode` | `advisory` | `advisory` reports only. `protected` and `strict` are *pending* and currently behave as advisory. |
| `lookout.fetchBeforeCheck` | `true` | Fetch before checking. When disabled, the remote state is unverified and the result will never be SAFE. |

All settings can be set per workspace folder. Invalid values fall back to their defaults, and the check reports a warning.

## Safety principles

1. Never modify your working files, index, branch or HEAD.
2. Never merge, rebase, stage or commit on your behalf.
3. Never show SAFE when fetching or simulation failed.
4. Keep staged, unstaged and untracked changes separate.
5. Make limitations visible and treat results as predictions.

Git runs without a shell, so arguments cannot be injected. Credentials embedded in URLs are redacted from all logs. Terminal credential prompts and optional index locks are disabled. Lookout does not run in untrusted workspaces, because Git can execute programs that a repository configures.

## Development

Requirements: Node.js 20+, npm, Git, VS Code 1.85+.

```sh
npm install        # install dev dependencies (TypeScript, type definitions)
npm run compile    # build to out/
npm test           # compile, then run unit tests against temporary Git repositories
npm run watch      # rebuild on change
npm run test:integration   # run the integration tests inside a real VS Code window (see below)
npm run package    # build lookout-<version>.vsix
```

**Integration tests** (`test/integration/`) run inside a real VS Code extension host, using the VS Code you already have installed. No download is needed; set `LOOKOUT_VSCODE_PATH` if VS Code is installed somewhere non-standard. The test instance gets a temporary profile and extensions folder, so your own settings and extensions are neither used nor changed. A VS Code window opens briefly while the tests run.

The tests check:
- The Source Control button and commands.
- The setting defaults.
- All four results, end to end.
- Configured and invalid target branches.
- Reopening the report.
- For every check, that the repository is unchanged and the simulation folder is cleaned up.

**Install the packaged extension:** `code --install-extension lookout-0.1.0.vsix`, or use *Extensions: Install from VSIX…* in VS Code.

To run the same tests on the Node runtime bundled with VS Code, which can behave differently from your local Node (PowerShell):

```powershell
npm run compile
$env:ELECTRON_RUN_AS_NODE = 1; & "$env:LOCALAPPDATA\Programs\Microsoft VS Code\Code.exe" scripts/run-tests.js; Remove-Item Env:ELECTRON_RUN_AS_NODE
```

To run the extension, open this folder in VS Code and press **F5** (*Run Lookout Extension*). In the Extension Development Host window, open any Git repository and click the shield icon in the Source Control view.

### Project status

| Phase | Scope | Status |
|---|---|---|
| 1. Foundation | Commands, Source Control toolbar button, repository and current-branch detection, settings | **Done** |
| 2. Git analysis | Upstream/target detection, staged/unstaged/untracked changes, fetch, ahead/behind | **Done** |
| 3. Merge simulation | Isolated simulation of the staged snapshot, conflict capture, cleanup | **Done** |
| 4. Report UI | SAFE / WARNING / CONFLICT / UNVERIFIED report with recommendations | **Done** |
| 5. Testing | Full scenario suite, real-VS Code integration tests, packaging | **Done** (165 unit + 12 integration tests) |

**Current behaviour:** *Lookout: Check Merge Safety* analyzes the repository, simulates the merge, and opens the **Lookout Report** with one of four results. The status bar shows the latest result; click it to reopen the report. The *Lookout* output channel keeps a full text log.

### Layout

<details>
<summary>Source tree</summary>

```text
src/
├── extension.ts                 activation, command registration
├── commands/
│   ├── checkMergeSafety.ts      command workflow, progress, cancellation, messages
│   └── repositorySelection.ts   chooses the repository (SCM click / editor / workspace)
├── config/
│   ├── settings.ts              reads VS Code configuration
│   └── settingsSchema.ts        setting types, defaults, validation (pure)
├── analysis/                    orchestration and typed results, no VS Code dependency
│   ├── analysisTypes.ts         RepositoryAnalysis, FetchReport, TargetComparison
│   ├── resultClassifier.ts      SAFE / WARNING / CONFLICT / UNVERIFIED and recommendations
│   └── repositoryAnalyzer.ts    runs analysis and simulation steps in order
├── git/                         Git CLI access, no VS Code dependency
│   ├── gitClient.ts             safe execFile wrapper, typed errors, cancellation, timeouts
│   ├── repositoryDetector.ts    repository root discovery
│   ├── branchAnalyzer.ts        HEAD state, upstream, ahead/behind, merge base, commit lists
│   ├── changeAnalyzer.ts        staged/unstaged/untracked/unmerged, in-progress operations
│   ├── remoteAnalyzer.ts        remotes, fetch, default-branch detection, failure classification
│   ├── mergeSimulator.ts        isolated staged-snapshot merge simulation (merge-tree)
│   ├── mergeTreeOutput.ts       parsing of merge-tree output (conflicts, auto-merged files)
│   ├── workingTreeCheck.ts      uncommitted files that block the merge; stash-pop prediction
│   └── targetResolver.ts        target-branch planning and resolution
├── providers/                   VS Code UI
│   ├── reportPanel.ts           Lookout Report webview panel
│   └── statusBar.ts             latest-result status bar item
├── ui/
│   ├── analysisSummary.ts       plain-text log report
│   └── report/reportHtml.ts     webview report HTML (escaped, CSP)
└── utils/
    ├── cancellation.ts          CancelledError, token → AbortSignal
    ├── logger.ts                output-channel logger with redaction
    ├── redact.ts                credential redaction
    └── tempWorkspace.ts         extension-owned temporary workspaces and safe cleanup
test/                            node:test suites using real temporary repositories
└── integration/                 tests that run inside a real VS Code extension host
scripts/                         test runners (unit, and integration via your installed VS Code)
```

</details>

The `analysis/`, `git/`, `ui/`, `config/settingsSchema.ts` and `utils/` modules do not import `vscode` at runtime. This keeps Git execution separate from the UI and lets them be tested directly with Node's built-in test runner.
