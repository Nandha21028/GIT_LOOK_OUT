import { randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { RepositoryAnalysis } from '../analysis/analysisTypes';
import type { Classification } from '../analysis/resultClassifier';
import { renderReportHtml } from '../ui/report/reportHtml';
import type { Logger } from '../utils/logger';

interface ReportState {
  readonly analysis: RepositoryAnalysis;
  readonly classification: Classification;
}

/** Single webview panel that shows the most recent Lookout report. */
export class ReportPanel implements vscode.Disposable {
  private panel: vscode.WebviewPanel | undefined;
  private state: ReportState | undefined;

  constructor(
    private readonly logger: Logger,
    private readonly rerun: (repositoryRoot: string) => void,
    private readonly showLog: () => void,
  ) {}

  get hasReport(): boolean {
    return this.state !== undefined;
  }

  show(analysis: RepositoryAnalysis, classification: Classification): void {
    this.state = { analysis, classification };
    this.reveal();
  }

  /** Shows the last report again (re-rendered, since webview content is not retained when closed). */
  reveal(): void {
    if (!this.state) {
      void vscode.window.showInformationMessage('Lookout: no report yet. Run "Lookout: Check Merge Safety" first.');
      return;
    }
    if (!this.panel) {
      this.panel = vscode.window.createWebviewPanel(
        'lookout.report',
        'Lookout Report',
        { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
        { enableScripts: true, localResourceRoots: [], retainContextWhenHidden: false },
      );
      this.panel.onDidDispose(() => {
        this.panel = undefined;
      });
      this.panel.webview.onDidReceiveMessage((message: unknown) => this.handleMessage(message));
    } else {
      this.panel.reveal(undefined, false);
    }
    const { analysis, classification } = this.state;
    this.panel.title = `Lookout: ${classification.status}`;
    this.panel.webview.html = renderReportHtml(analysis, classification, {
      cspSource: this.panel.webview.cspSource,
      nonce: randomBytes(16).toString('hex'),
    });
  }

  private handleMessage(message: unknown): void {
    if (!this.state || typeof message !== 'object' || message === null) {
      return;
    }
    const { type, path: requested } = message as { type?: unknown; path?: unknown };
    const repositoryRoot = this.state.analysis.repositoryRoot;
    if (type === 'rerun') {
      this.rerun(repositoryRoot);
    } else if (type === 'showLog') {
      this.showLog();
    } else if (type === 'openFile' && typeof requested === 'string') {
      void this.openFile(repositoryRoot, requested);
    }
  }

  /** Opens a repository file; refuses anything that resolves outside the repository. */
  private async openFile(repositoryRoot: string, relativePath: string): Promise<void> {
    const absolute = path.resolve(repositoryRoot, relativePath);
    const relative = path.relative(repositoryRoot, absolute);
    if (relative === '' || relative.startsWith('..') || path.isAbsolute(relative)) {
      this.logger.warn(`Refused to open a path outside the repository: ${relativePath}`);
      return;
    }
    if (!fs.existsSync(absolute)) {
      void vscode.window.showInformationMessage(`Lookout: "${relativePath}" does not exist in your working tree.`);
      return;
    }
    await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(absolute));
  }

  dispose(): void {
    this.panel?.dispose();
  }
}
