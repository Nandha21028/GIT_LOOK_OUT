<div align="center">

<img src="https://raw.githubusercontent.com/Nandha21028/GIT_LOOK_OUT/main/media/readme-banner.jpg" alt="Lookout — See Merge Conflicts Before They Happen" width="100%" />

<br/><br/>

# Lookout

### **See merge conflicts before they happen — and know how to fix them before they hit your branch.**

[![Build & Test CI](https://github.com/Nandha21028/GIT_LOOK_OUT/actions/workflows/ci.yml/badge.svg)](https://github.com/Nandha21028/GIT_LOOK_OUT/actions/workflows/ci.yml)
[![Version](https://img.shields.io/badge/Version-0.1.0-6366f1?style=for-the-badge)](package.json)
[![VS Code](https://img.shields.io/badge/VS%20Code-%5E1.85-0078d4?style=for-the-badge&logo=visualstudiocode&logoColor=white)](https://code.visualstudio.com/)
[![Git](https://img.shields.io/badge/Git-2.38%2B-f05032?style=for-the-badge&logo=git&logoColor=white)](https://git-scm.com/)
[![Tests](https://img.shields.io/badge/Tests-165%20Unit%20%2B%2012%20Integration-3fb950?style=for-the-badge)](#-development)
[![Repo Safety](https://img.shields.io/badge/Your%20Repo-Read--Only-22d3ee?style=for-the-badge&logo=shield&logoColor=white)](SECURITY.md)
[![PRs Welcome](https://img.shields.io/badge/PRs-Welcome-a855f7?style=for-the-badge)](CONTRIBUTING.md)
[![License: MIT](https://img.shields.io/badge/License-MIT-f59e0b?style=for-the-badge)](LICENSE)

<p align="center">
  <b>One-click pre-commit conflict prediction for any Git repository in VS Code.</b><br/>
  Lookout fetches the latest remote target, simulates merging your staged snapshot in an isolated workspace,<br/>
  and shows actionable pre-conflict resolution options inside the Lookout Report — without touching your files, index, or <code>HEAD</code>.
</p>

[Why Lookout](#-why-lookout) • [How It Works](#-how-it-works) • [Inside the Lookout Report](#-inside-the-lookout-report) • [Quick Start](#-quick-start) • [Results](#-results) • [Settings](#-settings) • [Security](SECURITY.md) • [Contributing](CONTRIBUTING.md)

</div>

---

> A normal `git commit` never creates a merge conflict by itself — conflicts happen when divergent histories are integrated (merge or rebase). Lookout predicts that future integration **before** you commit or push. Results are a point-in-time prediction, not a guarantee: remote branches can change after a check.

Lookout works with **any Git repository**, whatever the language or framework.

---

## ✨ Why Lookout

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>⚡ Catch Conflicts While They're Cheap</h3>
      Check whether your staged commit will clash with <code>origin/develop</code> (or any configured target) <b>before</b> you commit, push, or open a PR — not halfway through a messy merge.
    </td>
    <td width="50%" valign="top">
      <h3>🛠️ Pre-Conflict Resolution Options</h3>
      Inside the Lookout Report, get ordered <b>Recommendations</b> with copyable Git commands, per-file conflict types, conflicting line regions, and plain-language resolution guidance.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🔬 Real Git, Not a Heuristic Guess</h3>
      Runs <code>git merge-tree --write-tree</code> using Git's native <code>ort</code> strategy, so merge bases, rename detection, and conflict markers match a real <code>git merge</code>.
    </td>
    <td width="50%" valign="top">
      <h3>🔒 100% Hands-Off & Read-Only</h3>
      Zero checkout, stash, branch, index, or working-tree mutations. Everything executes inside a throwaway temp object directory that is deleted immediately afterward.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🚧 Detects Merge-Blocking Files</h3>
      Flags unstaged or untracked files that would cause Git to refuse a merge/pull, plus predicts whether <code>git stash → merge → stash pop</code> restores cleanly.
    </td>
    <td width="50%" valign="top">
      <h3>🛡️ Never a False All-Clear</h3>
      If fetching, target resolution, or simulation fails or cannot be verified, Lookout reports <b>UNVERIFIED</b> — never <b>SAFE</b>. No accounts, servers, or telemetry.
    </td>
  </tr>
</table>

---

## 🎬 Quick Demo

<div align="center">
  <img src="https://raw.githubusercontent.com/Nandha21028/GIT_LOOK_OUT/main/media/demo.gif" alt="Lookout Pre-Commit Check Demo" width="90%" />
</div>

---

## 🏗️ How It Works

<div align="center">
  <img src="https://raw.githubusercontent.com/Nandha21028/GIT_LOOK_OUT/main/media/how-it-works.png" alt="Lookout Isolated Merge Simulation Architecture" width="95%" />
</div>

```mermaid
flowchart LR
    A["1. Staged Snapshot<br/>(HEAD + Git Index)"] --> B["2. Temp Object Dir<br/>write-tree + commit-tree"]
    C["Freshly Fetched Target<br/>(e.g. origin/develop)"] --> D["3. In-Memory Merge<br/>git merge-tree --write-tree (ort)"]
    B --> D
    D --> E{"4. Classify & Guide"}
    E -->|Clean & Up-to-Date| F["SAFE"]
    E -->|Clean, Incoming / Blockers| G["WARNING + Stash Plan"]
    E -->|Real Git Conflicts| H["CONFLICT + Resolution Options"]
    E -->|Fetch / Target / Sim Failed| I["UNVERIFIED"]
```

### How the isolated merge simulation runs

Lookout predicts merging the target branch into **your staged snapshot** (`HEAD` plus your staged index — exactly what your next commit will record):

1. Your index file is copied to an extension-owned temporary workspace. `git write-tree` turns that copy into a tree, and `git commit-tree` wraps it in a throwaway commit whose parent is `HEAD`.
2. `git merge-tree --write-tree` merges that throwaway commit with the target commit in memory using Git's `ort` strategy.
3. All temporary Git objects go to `GIT_OBJECT_DIRECTORY`. Your repository's objects are read-only via alternates, and the temporary workspace is cleaned up immediately afterward.

<details>
<summary><b>Technical details: object freshening, split index, cleanup, and limitations</b></summary>

Git itself refreshes two kinds of timestamps without changing content:
- **Object freshening:** When a merge produces an object that already exists in your repository, Git refreshes the timestamp of the existing loose object or pack file instead of duplicating it (same as a real `git merge`).
- **Split index:** If your repository uses `core.splitIndex`, commands reading the index refresh `.git/sharedindex.*` timestamps (just as VS Code's built-in Git extension does). Lookout's temporary index copy is always written as a plain, self-contained file.

- **Verification:** Tests hash every file under `.git` (content and timestamp) before and after every simulation and verify working tree, index, refs, stash, and worktrees remain untouched. They also compare predictions against real `git merge` runs across criss-cross merge bases, linked worktrees, split indexes, signed-commit configs, and non-ASCII/spaced paths.
- **Cleanup:** Temporary directories live under the extension's own storage folder and are deleted after success, failure, or cancellation; stale folders older than 1 hour are cleaned on startup.
- **Requirements & limitations:** Requires **Git 2.38+**. `rerere` is not applied, and stash-and-restore predictions are skipped for files using a Git filter (e.g., Git LFS) so filters never write to your repo.

</details>

---

## 📊 Results

<div align="center">
  <img src="https://raw.githubusercontent.com/Nandha21028/GIT_LOOK_OUT/main/media/results.png" alt="Lookout Result States: SAFE, WARNING, CONFLICT, UNVERIFIED" width="95%" />
</div>

| Result | Meaning |
|---|---|
| **SAFE** | Fetch succeeded, target branch resolved, simulated merge was conflict-free, and your branch already contains every target commit. |
| **WARNING** | Verified and simulation is clean, but the target has incoming commits you haven't integrated, or uncommitted files would block a merge. |
| **CONFLICT** | Simulated merge hit real Git conflicts. The report lists every conflicting file, conflict type, conflicting line ranges, and how to resolve them. |
| **UNVERIFIED** | Verification incomplete (failed/disabled fetch, unresolved or local-only target, invalid settings, operation in progress, unrelated histories, or failed simulation). Never treated as safe. |

> Files changed on both branches that Git merges automatically are listed separately and are **not** counted as conflicts.

---

## 🖥️ Inside the Lookout Report

Lookout opens an interactive **Lookout Report** panel right inside VS Code so you can inspect risks and choose how to resolve them **before** touching your branch:

- **Summary Cards:** Result status, current branch, target branch (and selection reason), upstream ahead/behind, fetch status, simulation timing, and timestamp.
- **Pre-Conflict Resolution Options (`Recommendations`):** Ordered next steps tailored to your repo state — including copyable Git commands (`git merge`, `git pull`, `git stash`) that you stay in full control of running.
- **Conflict Analysis:** Total conflict count, each conflicting file (clickable to open in editor), conflict kind (`content`, `add/add`, `modify/delete`, `rename`, `binary`, etc.), affected line ranges, resolution guidance, expandable Git output, and auto-merged files.
- **Uncommitted Work vs. Incoming Changes:** Highlights unstaged/untracked files that would block a merge and predicts whether `git stash → merge → stash pop` restores cleanly or will conflict.
- **Branch Comparison & Change Summary:** Incoming/outgoing commits, merge base, and staged vs. unstaged vs. untracked changes.

<table>
  <tr>
    <td width="50%" align="center">
      <b>CONFLICT Report — Resolution Options & Guidance</b><br/><br/>
      <img src="https://raw.githubusercontent.com/Nandha21028/GIT_LOOK_OUT/main/media/report-conflict.png" alt="Lookout Conflict Report View" width="100%" />
    </td>
    <td width="50%" align="center">
      <b>SAFE Report — Ready to Commit</b><br/><br/>
      <img src="https://raw.githubusercontent.com/Nandha21028/GIT_LOOK_OUT/main/media/report-safe.png" alt="Lookout Safe Report View" width="100%" />
    </td>
  </tr>
</table>

---

## 🚀 Quick Start

1. **Install the extension**
   - In VS Code: **Extensions: Install from VSIX…** and select `lookout-0.1.0.vsix` *(or run `npm run package` to build it)*, or run:
     ```bash
     code --install-extension lookout-0.1.0.vsix
     ```
2. **Stage your next commit**
   - Open any Git repository (Git **2.38+**) and stage the changes you plan to commit.
3. **Run Lookout**
   - Click the **Lookout binoculars icon** in the Source Control title bar, or open the Command Palette and run **`Lookout: Check Merge Safety`**.
   - Inspect the **Lookout Report** and check the status bar anytime to reopen the latest result.

> By default, Lookout detects your remote's default branch automatically. To target a specific branch, set `lookout.targetBranch` (for example `develop` or `origin/develop`).

---

## 🧭 Usage & Commands

| Entry Point | Action |
|---|---|
| **Source Control Title Bar** | Click the **Lookout** (binoculars) icon on any Git repository |
| **Command Palette** | `Lookout: Check Merge Safety` |
| **Reopen Last Report** | `Lookout: Show Last Report` or click the Lookout status bar item |
| **Inspect Output Logs** | `Lookout: Show Log` (opens the *Lookout* output channel) |

<details>
<summary><b>How Lookout picks the repository, target branch, and fetch behavior</b></summary>

**Repository selection order:**
1. The repository whose Source Control toolbar button you clicked.
2. Otherwise, the repository containing the active editor's file.
3. Otherwise, the workspace folder's repository (prompts you to pick if multiple exist).

**Target branch resolution (`lookout.targetBranch`):**
- **Set:** Local branches with an upstream resolve to their remote-tracking branch (e.g. `develop` → `origin/develop`); `<remote>/<branch>` is used as given; ambiguous bare names across remotes are reported cleanly.
- **Empty:** Uses the default branch of the upstream's remote (or the sole remote) via `refs/remotes/<remote>/HEAD` or `git ls-remote --symref`. Lookout never assumes `main` or `master` exists.

**Fetching:**
- Runs `git fetch --no-tags --recurse-submodules=no <remote>` for the upstream/target remotes only, updating remote-tracking refs without touching working files, index, `HEAD`, or local branches.

</details>

---

## ⚙️ Settings

| Setting | Default | Description |
|---|---|---|
| `lookout.targetBranch` | `""` *(auto)* | Branch to simulate merging into your current branch (e.g. `develop` or `origin/develop`). Auto-detects remote default branch when empty. |
| `lookout.analysisMode` | `staged` | `staged` analyzes your staged snapshot. `workspace` *(pending)* reports `UNVERIFIED`. |
| `lookout.protectionMode` | `advisory` | `advisory` reports findings only. `protected` and `strict` *(pending)* currently behave as `advisory`. |
| `lookout.fetchBeforeCheck` | `true` | Fetch before checking. When `false`, remote state is unverified and the result is never `SAFE`. |

---

## 🛡️ Safety & Security

Lookout is engineered with a strict **read-only, zero-mutation** trust model:

1. Never modifies working files, index, branches, or `HEAD`.
2. Never merges, rebases, stages, or commits on your behalf.
3. Invokes Git via `execFile` argument arrays (no shell injection), redacts URL credentials from logs, disables `GIT_TERMINAL_PROMPT` and `GIT_OPTIONAL_LOCKS`, enforces a strict nonce-based Webview CSP with HTML escaping, and disables itself in untrusted workspaces.

👉 Read the full architecture, threat model, and verification guarantees in **[SECURITY.md](SECURITY.md)**.

---

## 🧪 Development

**Requirements:** Node.js 20+, npm, Git 2.38+, VS Code 1.85+.

```bash
npm install               # install dev dependencies (TypeScript, VS Code types, vsce)
npm run compile           # compile TypeScript to out/
npm test                  # compile & run 165 unit tests against temporary Git repos
npm run watch             # rebuild on file changes
npm run test:integration  # run 12 integration tests inside a real VS Code window
npm run package           # build lookout-<version>.vsix
```

To press **F5** and debug locally, open this folder in VS Code and run **Run Lookout Extension** to launch the Extension Development Host.

<details>
<summary><b>Project Status & Source Tree</b></summary>

| Phase | Scope | Status |
|---|---|---|
| 1. Foundation | Commands, Source Control toolbar button, repo/HEAD detection, settings | **Done** |
| 2. Git analysis | Upstream/target detection, staged/unstaged/untracked changes, fetch, ahead/behind | **Done** |
| 3. Merge simulation | Isolated simulation of staged snapshot, conflict capture, cleanup | **Done** |
| 4. Report UI | `SAFE` / `WARNING` / `CONFLICT` / `UNVERIFIED` report with resolution guidance | **Done** |
| 5. Testing | Full scenario suite, real VS Code integration tests, packaging | **Done** *(165 unit + 12 integration tests)* |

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
scripts/                         test runners (unit, and integration via installed VS Code)
```

Modules under `src/analysis/`, `src/git/`, `src/ui/`, `src/config/settingsSchema.ts`, and `src/utils/` do not import `vscode` at runtime, keeping Git execution decoupled from the UI and fast to test with `node --test`.

</details>

---

## 🤝 Contributing

Contributions, bug reports, and feature ideas are welcome! Please read **[CONTRIBUTING.md](CONTRIBUTING.md)** for setup steps, architectural invariants, and pull request guidelines.

---

## 📄 License

Distributed under the **MIT License**. See [LICENSE](LICENSE) for full details.
