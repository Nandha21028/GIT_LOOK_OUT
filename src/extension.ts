import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  CHECK_MERGE_SAFETY_COMMAND,
  CheckMergeSafetyCommand,
  SHOW_LOG_COMMAND,
  SHOW_REPORT_COMMAND,
} from './commands/checkMergeSafety';
import { GitClient } from './git/gitClient';
import { ReportPanel } from './providers/reportPanel';
import { StatusBarIndicator } from './providers/statusBar';
import { createChannelLogger } from './utils/logger';
import { removeStaleWorkspaces } from './utils/tempWorkspace';

/** Leftover simulation folders older than this are removed at activation. */
const STALE_WORKSPACE_AGE_MS = 60 * 60 * 1000;

export function activate(context: vscode.ExtensionContext): void {
  const channel = vscode.window.createOutputChannel('Lookout', { log: true });
  const logger = createChannelLogger(channel);
  const git = new GitClient(logger);

  // Extension-owned folder for temporary simulation workspaces; nothing outside it is ever deleted.
  const simulationRoot = path.join(context.globalStorageUri.fsPath, 'simulations');
  const stale = removeStaleWorkspaces(simulationRoot, STALE_WORKSPACE_AGE_MS);
  if (stale.removed.length > 0) {
    logger.info(`Removed ${stale.removed.length} leftover simulation workspace(s).`);
  }
  for (const failed of stale.failed) {
    logger.warn(`Could not remove leftover simulation workspace: ${failed}`);
  }

  const report = new ReportPanel(
    logger,
    (repositoryRoot) =>
      void vscode.commands.executeCommand(CHECK_MERGE_SAFETY_COMMAND, { rootUri: vscode.Uri.file(repositoryRoot) }),
    () => channel.show(true),
  );
  const statusBar = new StatusBarIndicator(SHOW_REPORT_COMMAND);
  const checkMergeSafety = new CheckMergeSafetyCommand(git, logger, simulationRoot, report, statusBar);

  context.subscriptions.push(
    channel,
    report,
    statusBar,
    vscode.commands.registerCommand(CHECK_MERGE_SAFETY_COMMAND, (arg?: unknown) => checkMergeSafety.execute(arg)),
    vscode.commands.registerCommand(SHOW_LOG_COMMAND, () => channel.show(true)),
    vscode.commands.registerCommand(SHOW_REPORT_COMMAND, () => report.reveal()),
  );

  logger.info(`Lookout ${String(context.extension.packageJSON.version)} activated.`);
}

export function deactivate(): void {
  // All resources are registered in context.subscriptions and disposed by VS Code.
}
