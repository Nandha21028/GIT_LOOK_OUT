import * as vscode from 'vscode';
import { analyzeRepository } from '../analysis/repositoryAnalyzer';
import { Classification, classifyAnalysis } from '../analysis/resultClassifier';
import { readSettings } from '../config/settings';
import { PENDING_PROTECTION_MODES } from '../config/settingsSchema';
import { GitClient, GitNotFoundError } from '../git/gitClient';
import type { ReportPanel } from '../providers/reportPanel';
import type { StatusBarIndicator } from '../providers/statusBar';
import { formatAnalysisLog } from '../ui/analysisSummary';
import { CancelledError, toAbortSignal } from '../utils/cancellation';
import type { Logger } from '../utils/logger';
import { selectRepository } from './repositorySelection';

export const CHECK_MERGE_SAFETY_COMMAND = 'lookout.checkMergeSafety';
export const SHOW_LOG_COMMAND = 'lookout.showLog';
export const SHOW_REPORT_COMMAND = 'lookout.showReport';

const SHOW_LOG_ACTION = 'Show Log';

/**
 * Lookout: Check Merge Safety.
 * Locates the repository, analyzes changes and branches, fetches, simulates the merge in
 * isolation, classifies the result and shows the report. Never modifies the repository's
 * working tree, index, HEAD or branches.
 */
export class CheckMergeSafetyCommand {
  private running = false;

  constructor(
    private readonly git: GitClient,
    private readonly logger: Logger,
    private readonly simulationWorkspaceRoot: string,
    private readonly report: ReportPanel,
    private readonly statusBar: StatusBarIndicator,
  ) {}

  /**
   * Runs a check. Resolves with the classification when a report was produced, or `undefined`
   * when no result exists (no repository, already running, cancelled or failed).
   */
  async execute(arg?: unknown): Promise<Classification | undefined> {
    if (this.running) {
      void vscode.window.showInformationMessage('Lookout: a check is already running.');
      return undefined;
    }
    this.running = true;
    try {
      return await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: 'Lookout', cancellable: true },
        async (progress, token) => {
          const cancellation = toAbortSignal(token);
          try {
            return await this.check(arg, progress, cancellation.signal);
          } finally {
            cancellation.dispose();
          }
        },
      );
    } catch (error) {
      this.reportFailure(error);
      return undefined;
    } finally {
      this.running = false;
    }
  }

  private async check(
    arg: unknown,
    progress: vscode.Progress<{ message?: string }>,
    signal: AbortSignal,
  ): Promise<Classification | undefined> {
    this.logger.info(`Check started at ${new Date().toISOString()}`);

    progress.report({ message: 'Checking Git installation…' });
    const version = await this.git.getVersion(signal);
    this.logger.info(`Using ${version}`);

    progress.report({ message: 'Locating Git repository…' });
    const selection = await selectRepository(arg, this.git, this.logger, signal);
    if (selection.kind === 'none') {
      this.logger.warn('No Git repository found.');
      const detail = selection.problems.length > 0 ? ` ${selection.problems.join(' ')}` : '';
      void this.showWithLog(
        'warning',
        `Lookout: no Git repository found. Open a folder that is a Git repository, or run the check from the Source Control view.${detail}`,
      );
      return undefined;
    }
    const repo = selection.repository;
    this.logger.info(`Repository: ${repo.rootPath} (selected via ${repo.source})`);
    this.statusBar.showRunning(repo.name);

    const { settings, issues } = readSettings(repo.rootUri);
    for (const issue of issues) {
      this.logger.warn(`Settings: ${issue}`);
    }
    this.logger.info(
      `Settings: targetBranch=${settings.targetBranch ?? '(automatic)'}, analysisMode=${settings.analysisMode}, ` +
        `protectionMode=${settings.protectionMode}, fetchBeforeCheck=${settings.fetchBeforeCheck}`,
    );
    if (PENDING_PROTECTION_MODES.includes(settings.protectionMode)) {
      this.logger.warn(`Protection mode "${settings.protectionMode}" is not implemented yet; behaving as advisory.`);
    }

    const analysis = await analyzeRepository(this.git, this.logger, repo.rootPath, settings, {
      signal,
      simulationWorkspaceRoot: this.simulationWorkspaceRoot,
      settingsIssues: issues,
      onProgress: (message) => progress.report({ message }),
    });
    const classification = classifyAnalysis(analysis);

    for (const line of formatAnalysisLog(analysis)) {
      this.logger.info(line);
    }
    this.logger.info(`Result: ${classification.status} — ${classification.headline}`);
    for (const reason of classification.reasons) {
      this.logger.info(`  because: ${reason}`);
    }

    const targetName = analysis.target.kind === 'resolved' ? analysis.target.target.displayName : undefined;
    this.statusBar.showResult(classification.status, repo.name, targetName, analysis.checkedAt);
    this.report.show(analysis, classification);
    return classification;
  }

  private reportFailure(error: unknown): void {
    if (error instanceof CancelledError) {
      this.logger.info(`Check cancelled: ${error.message}`);
      this.statusBar.showFailure('the check was cancelled.');
      void vscode.window.showInformationMessage(`Lookout: check cancelled. ${error.message}`);
      return;
    }
    const message = error instanceof Error ? error.message : String(error);
    this.statusBar.showFailure(message);
    if (error instanceof GitNotFoundError) {
      this.logger.error('Git is not available', error);
      void this.showWithLog('error', `Lookout: ${error.message}`);
      return;
    }
    this.logger.error('Check failed', error);
    void this.showWithLog('error', `Lookout UNVERIFIED: the check could not complete. ${message}`);
  }

  private async showWithLog(severity: 'info' | 'warning' | 'error', message: string): Promise<void> {
    const show =
      severity === 'error'
        ? vscode.window.showErrorMessage
        : severity === 'warning'
          ? vscode.window.showWarningMessage
          : vscode.window.showInformationMessage;
    const choice = await show(message, SHOW_LOG_ACTION);
    if (choice === SHOW_LOG_ACTION) {
      await vscode.commands.executeCommand(SHOW_LOG_COMMAND);
    }
  }
}
