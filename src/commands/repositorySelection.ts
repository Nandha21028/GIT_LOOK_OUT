import * as path from 'node:path';
import * as vscode from 'vscode';
import type { GitClient } from '../git/gitClient';
import { findRepositoryRoot, samePath } from '../git/repositoryDetector';
import { CancelledError } from '../utils/cancellation';
import type { Logger } from '../utils/logger';

export type RepositorySource = 'sourceControl' | 'activeEditor' | 'workspaceFolder' | 'picked';

export interface SelectedRepository {
  readonly rootPath: string;
  readonly rootUri: vscode.Uri;
  readonly name: string;
  readonly source: RepositorySource;
}

export type RepositorySelection =
  | { readonly kind: 'selected'; readonly repository: SelectedRepository }
  | { readonly kind: 'none'; readonly problems: readonly string[] };

/** The Source Control title toolbar passes the clicked SourceControl, which carries `rootUri`. */
function rootUriFromCommandArgument(arg: unknown): vscode.Uri | undefined {
  if (arg && typeof arg === 'object' && 'rootUri' in arg) {
    const rootUri = (arg as { rootUri?: unknown }).rootUri;
    if (rootUri instanceof vscode.Uri && rootUri.scheme === 'file') {
      return rootUri;
    }
  }
  return undefined;
}

function toSelected(rootPath: string, source: RepositorySource): SelectedRepository {
  return { rootPath, rootUri: vscode.Uri.file(rootPath), name: path.basename(rootPath), source };
}

/**
 * Chooses the repository to check, in order of precedence:
 * 1. the repository whose Source Control toolbar was clicked;
 * 2. the repository containing the active editor's file;
 * 3. the repository of a workspace folder (asking the user if there are several).
 */
export async function selectRepository(
  arg: unknown,
  git: GitClient,
  logger: Logger,
  signal: AbortSignal,
): Promise<RepositorySelection> {
  const problems: string[] = [];

  const tryDirectory = async (directory: string, label: string): Promise<string | undefined> => {
    const result = await findRepositoryRoot(git, directory, signal);
    if (result.kind === 'found') {
      return result.rootPath;
    }
    if (result.kind === 'error') {
      problems.push(`${label}: ${result.message}`);
      logger.warn(`Git rejected ${label} (${directory}): ${result.message}`);
    }
    return undefined;
  };

  const scmRoot = rootUriFromCommandArgument(arg);
  if (scmRoot) {
    const root = await tryDirectory(scmRoot.fsPath, 'Source Control repository');
    if (root) {
      return { kind: 'selected', repository: toSelected(root, 'sourceControl') };
    }
  }

  const editorUri = vscode.window.activeTextEditor?.document.uri;
  if (editorUri?.scheme === 'file') {
    const root = await tryDirectory(path.dirname(editorUri.fsPath), 'Active editor');
    if (root) {
      return { kind: 'selected', repository: toSelected(root, 'activeEditor') };
    }
  }

  const roots: string[] = [];
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    if (folder.uri.scheme !== 'file') {
      continue;
    }
    const root = await tryDirectory(folder.uri.fsPath, `Workspace folder "${folder.name}"`);
    if (root && !roots.some((existing) => samePath(existing, root))) {
      roots.push(root);
    }
  }

  if (roots.length === 0) {
    return { kind: 'none', problems };
  }
  if (roots.length === 1) {
    return { kind: 'selected', repository: toSelected(roots[0], 'workspaceFolder') };
  }

  const picked = await vscode.window.showQuickPick(
    roots.map((root) => ({ label: path.basename(root), description: root, root })),
    { title: 'Lookout: Select a Git repository to check', ignoreFocusOut: true },
  );
  if (!picked) {
    throw new CancelledError('No repository was selected.');
  }
  return { kind: 'selected', repository: toSelected(picked.root, 'picked') };
}
