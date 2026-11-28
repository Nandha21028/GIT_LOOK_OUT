<div align="center">

<img src="media/security-banner.jpg" alt="Lookout Security — Read-Only Repository · Isolated Simulation · Zero Shell Injection" width="100%" />

<br/><br/>

# 🛡️ Lookout Security Architecture

### **Read-Only Repository Guarantee • Isolated Simulation • Shell-Free Git Execution**

[![Repo Safety](https://img.shields.io/badge/Repository-100%25%20Read--Only-3fb950?style=for-the-badge&logo=shield&logoColor=white)](#-1-read-only-repository--isolation-guarantees)
[![Simulation](https://img.shields.io/badge/Simulation-Isolated%20Temp%20Object%20Dir-22d3ee?style=for-the-badge&logo=git&logoColor=white)](#-2-data-flow--trust-boundary)
[![Execution](https://img.shields.io/badge/Git%20CLI-No%20Shell%20Injection-6366f1?style=for-the-badge)](#-3-threat-model--defense-matrix)
[![Webview](https://img.shields.io/badge/Webview-Strict%20CSP%20%26%20Escaping-a855f7?style=for-the-badge)](#-3-threat-model--defense-matrix)

<p align="center">
  <b>Designed so developers can safely inspect merge conflicts without risking their working tree, index, branches, or credentials.</b><br/>
  Lookout never commits, merges, rebases, or stages on your behalf — and never runs in untrusted workspaces.
</p>

[Read-Only Guarantees](#-1-read-only-repository--isolation-guarantees) • [Trust Boundary](#-2-data-flow--trust-boundary) • [Threat Matrix](#-3-threat-model--defense-matrix) • [Verification](#-4-verification--auditability) • [Reporting Issues](#-5-reporting-a-security-vulnerability)

</div>

---

## 🔒 1. Read-Only Repository & Isolation Guarantees

<table>
  <tr>
    <td width="50%" valign="top">
      <h3>🚫 Zero Repository Mutation</h3>
      Lookout never checks out branches, creates worktrees, updates refs, writes commits into your repo, modifies your index, or touches working files.
    </td>
    <td width="50%" valign="top">
      <h3>📦 Isolated <code>GIT_OBJECT_DIRECTORY</code></h3>
      Throwaway trees and simulated commits from <code>write-tree</code>, <code>commit-tree</code>, and <code>merge-tree</code> are written strictly inside an extension-owned temp folder and deleted afterward.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <h3>🐚 Shell-Free Git Invocation</h3>
      <code>GitClient</code> executes <code>git</code> directly via Node's <code>execFile</code> with explicit argument arrays — never through a shell, preventing argument or command injection from branch names or paths.
    </td>
    <td width="50%" valign="top">
      <h3>🧹 Prefix-Guarded Cleanup</h3>
      <code>TempWorkspace</code> only deletes directories that are direct children of the extension storage root prefixed with <code>lookout-sim-</code>, and skips symbolic links when clearing read-only attributes.
    </td>
  </tr>
</table>

---

## 🏗️ 2. Data Flow & Trust Boundary

```mermaid
flowchart TB
    subgraph Repo["User Git Repository (Read-Only Boundary)"]
        WT["Working Tree & Index<br/>(Never Modified)"]
        OBJ[".git/objects<br/>(Read via Alternates)"]
    end

    subgraph Sandbox["Isolated Lookout Simulation"]
        TMP["Extension Temp Workspace<br/>lookout-sim-* (GIT_OBJECT_DIRECTORY)"]
        GIT["GitClient (execFile, no shell)<br/>GIT_TERMINAL_PROMPT=0<br/>GIT_OPTIONAL_LOCKS=0"]
    end

    subgraph UI["VS Code Report Webview (Strict CSP)"]
        RED["redactSensitive()<br/>Strips URL user:token@"]
        HTML["escapeHtml() + Nonce CSP<br/>default-src 'none'"]
    end

    WT -->|"Copied index"| TMP
    OBJ -->|"Read-only alternate"| GIT
    GIT -->|"In-memory merge-tree"| TMP
    GIT -->|"Redacted output"| RED --> HTML
```

---

## ⚔️ 3. Threat Model & Defense Matrix

| Threat / Risk | How Lookout Defends Against It | Source |
|---|---|---|
| **Command / shell injection** via malicious branch names, paths, or remotes | Uses `execFile` with an argument array (no shell) and clears redirecting env vars (`GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, `GIT_OBJECT_DIRECTORY`, `GIT_ALTERNATE_OBJECT_DIRECTORIES`, `GIT_COMMON_DIR`) before running Git. | [`src/git/gitClient.ts`](src/git/gitClient.ts) |
| **Untrusted workspace RCE** via repository `.git/config`, hooks, or filters | Declares `"untrustedWorkspaces": { "supported": false }` so VS Code disables Lookout in untrusted workspaces; also skips stash-restore simulation on Git-filtered files (e.g., Git LFS) so filters never write to the repo. | [`package.json`](package.json) |
| **Credential leakage** in logs, errors, or reports | `redactSensitive()` strips embedded `user:token@` credentials from URLs before logging or displaying `GitCommandError` messages; `GIT_TERMINAL_PROMPT=0` prevents hanging credential prompts. | [`src/utils/redact.ts`](src/utils/redact.ts) |
| **XSS / script injection** from commit messages, branch names, or filenames | Every dynamic string in the Lookout Report passes through `escapeHtml()`, and the Webview enforces `default-src 'none'; style-src 'nonce-...'; script-src 'nonce-...'`. | [`src/ui/report/reportHtml.ts`](src/ui/report/reportHtml.ts) |
| **Index lock contention or stale locks** | `GIT_OPTIONAL_LOCKS=0` stops read-only Git commands from taking index locks; cancelling an active fetch lets Git finish in the background instead of killing it mid-write on Windows. | [`src/git/gitClient.ts`](src/git/gitClient.ts) |
| **Unsafe temp directory deletion** | `TempWorkspace.dispose()` and `removeStaleWorkspaces()` refuse to remove any path not directly under the extension storage root with the `lookout-sim-` prefix, and never follow symlinks. | [`src/utils/tempWorkspace.ts`](src/utils/tempWorkspace.ts) |
| **False `SAFE` predictions** | Any unverified fetch, missing/local-only target, invalid setting, in-progress operation, or failed simulation falls back to `UNVERIFIED`. | [`src/analysis/resultClassifier.ts`](src/analysis/resultClassifier.ts) |

---

## 🧪 4. Verification & Auditability

Lookout's security and read-only guarantees are continuously verified by automated tests:

- **Repository immutability tests:** Hash every file under `.git` (contents and timestamps) before and after merge simulations and assert zero diffs in working tree, index, refs, stash, and worktrees.
- **Credential redaction & HTML escaping tests:** Covered in [`test/redact.test.ts`](test/redact.test.ts) and [`test/reportHtml.test.ts`](test/reportHtml.test.ts).
- **Temp workspace boundary tests:** Covered in [`test/tempWorkspace.test.ts`](test/tempWorkspace.test.ts).
- **No external telemetry or servers:** Lookout makes no outbound network requests other than `git fetch` against the user's configured Git remotes.

Run the full verification suite locally:

```bash
npm run compile && npm test
```

---

## 🚨 5. Reporting a Security Vulnerability

If you discover a security issue (for example, a command-argument edge case, Webview escaping bypass, credential redaction gap, or unexpected repository mutation):

1. **Please do not** disclose sensitive exploit details or private repository data publicly until it has been reviewed.
2. Open a private security report via GitHub's **Security → Advisories** tab if enabled, or open a minimal issue in [GIT_LOOK_OUT Issues](https://github.com/Nandha21028/GIT_LOOK_OUT/issues) requesting a private contact channel.
3. Include your OS, VS Code version, `git --version`, and minimal reproduction steps.

We aim to acknowledge reports promptly and verify fixes with regression tests.
