# Lookout
## VS Code Git Conflict Prediction & Pre-Commit Safety Extension

**Tagline:** See conflicts before they happen.

## 1. Project Overview

Lookout is a Visual Studio Code extension that helps developers understand whether their local Git changes can be safely integrated with a target branch before they commit.

It provides a one-click safety check in the VS Code Source Control interface. The extension analyzes local changes, checks the latest available remote branch state, simulates a merge in an isolated environment, and presents an actionable report.

**Primary objective:** Help developers identify integration risks early and commit with confidence.

## 2. Problem Statement

Developers can make local changes while other contributors continue updating a shared branch. When the developer later merges or rebases those changes, Git may report conflicts.

Lookout aims to surface those risks before the developer commits, rather than waiting until a later integration step.

A key distinction: a normal Git commit does not itself merge two branches. Merge conflicts arise when Git integrates divergent histories. Lookout therefore predicts the result of a future merge or rebase; it does not claim that the commit operation itself creates merge conflicts.

## 3. Proposed User Experience

1. A developer edits files in any Git-based project.
2. The developer opens VS Code Source Control.
3. The developer clicks the Lookout check command in the Source Control title toolbar.
4. Lookout identifies the current branch, its upstream and the configured target branch.
5. Lookout checks staged, unstaged and untracked changes as separate categories.
6. Lookout fetches the latest remote state, subject to network access and repository configuration.
7. Lookout simulates integrating the target branch into the developer's branch in an isolated Git workspace.
8. Lookout displays the result, affected files and recommended next steps.
9. The developer merges or rebases, resolves conflicts if necessary, and runs the check again.
10. The developer decides when to commit.

## 4. Main Results

### SAFE — No conflicts predicted

The remote state was successfully checked and the simulated merge completed without conflicts.

**Recommendation:** The developer may proceed, understanding that this is a prediction based on the checked repository state and can become stale as remote branches change.

### WARNING — Update recommended

The target branch contains incoming commits that have not been integrated into the current branch, even if the simulation currently succeeds.

**Recommendation:** Review and merge or rebase the target branch, then run Lookout again.

### CONFLICT — Conflicts detected

The simulated integration failed with Git merge conflicts.

**Recommendation:** Review the affected files, perform the merge or rebase, resolve conflicts and rerun the check.

### UNVERIFIED — Cannot confirm

Lookout could not reliably check the latest remote state or complete the simulation. Examples include fetch failures, missing target-branch configuration or unsupported repository state.

**Recommendation:** Do not treat this result as SAFE. Resolve the verification issue and retry.

## 5. Functional Requirements

### 5.1 Source Control Integration

- Provide a one-click Lookout command in the VS Code Source Control title toolbar.
- Show the latest analysis status.
- Open a detailed analysis report.
- Provide commands to rerun the check.

**VS Code UI limitation:** The public VS Code extension API supports Source Control title toolbar actions, but does not provide a supported API to insert an extension icon at an arbitrary position directly beside the built-in Commit button.

### 5.2 Branch Analysis

- Detect the current local branch.
- Detect its upstream branch, if configured.
- Allow the developer to configure a target branch.
- Compare local and remote branch positions.
- Identify incoming commits and whether the local branch is behind its target.
- Handle missing upstream or target-branch configuration explicitly.

### 5.3 Change Analysis

Lookout should report these categories separately:

- **Staged changes:** Changes currently in the Git index and intended for the next commit.
- **Unstaged changes:** Tracked-file modifications not currently staged.
- **Untracked files:** New files not yet tracked by Git.

The default commit-safety analysis should use the staged snapshot, because that is what Git commits. Unstaged and untracked changes should be visible in the report but must not silently be treated as part of the proposed commit. An optional full-workspace analysis can provide broader visibility.

### 5.4 Remote Analysis

- Fetch remote updates before making claims about the latest remote state.
- Identify incoming commits relative to the target branch.
- Report fetch failures and authentication/network problems as UNVERIFIED.
- Never claim the remote state is current if fetching did not succeed.

### 5.5 Merge Simulation

- Simulate integrating the target branch into the current branch.
- Use an isolated temporary Git workspace or another carefully validated isolation strategy.
- Preserve the original working directory, index, branch and user changes.
- Detect actual Git merge conflicts.
- Capture the conflicting file paths and available conflict details.
- Clean up temporary resources reliably, including after failures or cancellation.

The implementation must be tested against staged changes, unstaged changes, untracked files, renames, deletions, binary files, merge commits, and repositories with unusual Git configurations.

### 5.6 Conflict Visualization

The report should include:

- Current branch and target branch.
- Fetch/verification status.
- Incoming and outgoing commit counts where available.
- Counts of staged, unstaged and untracked files.
- Merge simulation result.
- A file-by-file result list.
- Conflict details when available.
- Clear recommendations and a rerun action.

Lookout should distinguish an actual Git merge conflict from a file-level overlap. Two branches can modify the same file and still merge automatically.

### 5.7 Guided Workflow

When the target branch has incoming commits, Lookout should explain why integration is recommended and guide the developer through:

1. Review incoming commits.
2. Merge or rebase the target branch into the current branch.
3. Resolve any conflicts.
4. Run Lookout again.
5. Review the new result.

Lookout must not silently merge, rebase, stage, resolve or commit files.

### 5.8 Commit Protection

Provide configurable modes:

- **Advisory:** Report findings but do not block commits.
- **Protected:** Require a successful, sufficiently recent check through a supported commit workflow.
- **Strict:** Block commits when conflicts are detected or verification cannot complete.

An optional Git pre-commit hook may provide enforcement for terminal commits and other Git clients. Hook installation must be explicit, documented and reversible. A hook must not be represented as an absolute security boundary because users or tools can bypass hooks.

## 6. Safety and Reliability Principles

1. Never modify the developer's real working files during simulation.
2. Never automatically merge or rebase without explicit developer approval.
3. Never automatically stage or commit files.
4. Never display SAFE when remote verification or simulation fails.
5. Clearly distinguish conflict detection from simple file overlap.
6. Analyze the exact staged snapshot for commit-safety mode.
7. Keep unstaged and untracked changes visible and separate.
8. Make the checked branch state and timestamp clear.
9. Handle cancellation, temporary-workspace cleanup and errors safely.
10. Explain that a successful check is a prediction, not a guarantee against future remote changes.

## 7. Technology Stack

| Technology | Responsibility |
|---|---|
| TypeScript | Extension implementation |
| VS Code Extension API | Commands, Source Control integration, settings and views |
| Git CLI | Branch inspection, diffs, fetch and merge operations |
| Temporary Git worktree or isolated repository | Merge simulation |
| VS Code TreeView / Webview | Conflict report and visualization |
| VS Code Configuration API | Target branch and behavior settings |

Lookout should be independent of the project's application framework and work with Git-based projects such as React, React Native, Flutter, Node.js, Python, Java and .NET.

## 8. Proposed Architecture

```text
VS Code Source Control
        |
        v
Lookout Extension Controller
        |
        +--> Repository & Branch Analyzer
        |
        +--> Change Analyzer
        |       +--> Staged changes
        |       +--> Unstaged changes
        |       +--> Untracked files
        |
        +--> Remote State Analyzer
        |       +--> Fetch
        |       +--> Target branch comparison
        |       +--> Incoming commits
        |
        +--> Isolated Merge Simulation Engine
        |
        +--> Result & Recommendation Engine
        |
        v
Lookout Analysis Report
        |
        +--> SAFE
        +--> WARNING
        +--> CONFLICT
        +--> UNVERIFIED
```

## 9. Development Roadmap

### Phase 1 — Extension Foundation

- Create the TypeScript VS Code extension project.
- Register Lookout commands.
- Add the Source Control title toolbar action.
- Detect the Git repository and current branch.
- Create initial settings.

### Phase 2 — Git Analysis Engine

- Detect upstream and target branches.
- Read staged, unstaged and untracked changes.
- Fetch remote updates.
- Compare local and target branch histories.
- Report incoming commits and verification errors.

### Phase 3 — Merge Simulation Engine

- Design the isolated simulation strategy.
- Simulate target-branch integration.
- Capture conflict results and affected files.
- Preserve the real working directory and index.
- Test cleanup and error handling.

### Phase 4 — Visualization

- Build the Lookout analysis report.
- Display branch and change summaries.
- Show file-by-file results.
- Display conflict details and recommendations.
- Add a rerun action.

### Phase 5 — Commit Protection

- Add Advisory, Protected and Strict modes.
- Design the supported commit workflow.
- Optionally implement an explicit, reversible Git pre-commit hook.
- Document hook limitations and bypass behavior.

### Phase 6 — Testing and Publishing

- Test with local and remote repositories.
- Test clean merges and genuine conflicts.
- Test staged and unstaged modifications.
- Test renames, deletions and untracked files.
- Test remote fetch failures and missing branches.
- Test cancellation and cleanup.
- Package and publish the VS Code extension.

## 10. MVP Scope

The first working version should focus on:

1. A Lookout command in Source Control.
2. Current branch and target branch detection.
3. Remote fetch and incoming-commit detection.
4. Staged-change analysis.
5. Isolated merge simulation.
6. SAFE, WARNING, CONFLICT and UNVERIFIED results.
7. A simple file-level report.
8. Protection of the original working directory.

Advanced visualizations, strict commit enforcement and additional configuration can follow after the simulation engine is reliable.

## 11. Product Identity

**Name:** Lookout

**Platform:** Visual Studio Code

**Category:** Developer Tools / Git / Source Control

**Tagline:** See conflicts before they happen.

**Product promise:** One click. Complete Git analysis. Clear conflict visualization. Actionable recommendations.

## 12. Definition of Success

The MVP is successful when a developer can open a Git project, make and stage changes, click Lookout, and receive an accurate, understandable merge-simulation result without Lookout modifying their actual project files or Git state.

The extension must never give false confidence when it cannot verify the remote state or complete its simulation.
