# Contributing to Lookout

Thank you for your interest in contributing to **Lookout**! We are building a fast, read-only VS Code extension that helps developers catch and resolve Git merge conflicts **before** they happen.

## Getting Started

1. **Fork the repository** on GitHub.
2. **Clone your fork**:
   ```bash
   git clone https://github.com/<your-username>/GIT_LOOK_OUT.git
   cd GIT_LOOK_OUT
   ```
3. **Install dependencies** *(requires Node.js 20+, Git 2.38+, and VS Code 1.85+)*:
   ```bash
   npm install
   ```
4. **Compile and run the unit test suite**:
   ```bash
   npm run compile
   npm test
   ```
5. **Run the extension locally**:
   - Open the folder in VS Code and press **F5** (*Run Lookout Extension*) to launch an Extension Development Host window.
   - Open any Git repository, stage changes, and click the **Lookout binoculars icon** in the Source Control title bar (or run **Lookout: Check Merge Safety**).

## Testing

| Command | Description |
|---|---|
| `npm run compile` | Compile TypeScript sources to `out/` |
| `npm test` | Compile and run all unit tests against isolated temporary Git repositories |
| `npm run watch` | Watch TypeScript files and recompile on change |
| `npm run test:integration` | Run end-to-end integration tests inside a real VS Code window |
| `npm run package` | Package the extension as a `.vsix` archive |

## Development Guidelines

- **Read-Only Repository Invariant**: Lookout must **never** modify the user's working tree, index, branches, refs, stash, or `HEAD`. All merge simulations must stay isolated inside `TempWorkspace` using `GIT_OBJECT_DIRECTORY`.
- **Shell-Free Git Execution**: Run Git commands exclusively through `GitClient` (`execFile` with explicit argument arrays — never shell string interpolation). Redact any URL credentials via `redactSensitive()` before logging or rendering.
- **Keep Core Modules Pure**: `src/analysis/`, `src/git/`, `src/ui/`, `src/config/settingsSchema.ts`, and `src/utils/` must not import `vscode` at runtime so they stay testable with Node's built-in test runner (`node --test`).
- **Strict Webview Security**: All dynamic repository text rendered in `src/ui/report/reportHtml.ts` must pass through `escapeHtml()` and obey the nonce-based Content Security Policy.
- **No False All-Clears**: Never classify a result as `SAFE` when fetching, target resolution, or merge simulation could not be verified — fall back to `UNVERIFIED`.

## Pull Request Process

1. Create a feature branch from `main`:
   ```bash
   git checkout -b feat/your-feature-name
   ```
2. Make your changes and add/update unit tests in `test/`.
3. Verify compilation and tests pass:
   ```bash
   npm run compile
   npm test
   ```
4. Commit your changes with clear, descriptive commit messages:
   ```bash
   git commit -m "feat(report): highlight line ranges for pre-conflict guidance"
   ```
5. Push your branch to your fork and open a **Pull Request** against `main` with a summary of the change and test results.

---

Thank you for helping developers ship safer merges!
