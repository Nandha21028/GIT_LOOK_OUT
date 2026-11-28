import * as vscode from 'vscode';
import type { LookoutStatus } from '../analysis/resultClassifier';

const ICONS: Readonly<Record<LookoutStatus, string>> = {
  SAFE: '$(pass)',
  WARNING: '$(warning)',
  CONFLICT: '$(error)',
  UNVERIFIED: '$(question)',
};

/** Shows the latest Lookout status; clicking it opens the report. Hidden until the first check. */
export class StatusBarIndicator implements vscode.Disposable {
  private readonly item = vscode.window.createStatusBarItem('lookout.status', vscode.StatusBarAlignment.Left, 0);

  constructor(showReportCommand: string) {
    this.item.name = 'Lookout';
    this.item.command = showReportCommand;
  }

  showRunning(repositoryName: string): void {
    this.item.text = '$(sync~spin) Lookout';
    this.item.tooltip = `Lookout is checking ${repositoryName}…`;
    this.item.backgroundColor = undefined;
    this.item.show();
  }

  showResult(status: LookoutStatus, repositoryName: string, targetName: string | undefined, checkedAt: Date): void {
    this.item.text = `${ICONS[status]} Lookout: ${status}`;
    this.item.tooltip = new vscode.MarkdownString(
      `**Lookout: ${status}**\n\n${repositoryName} → ${targetName ?? 'no target'}\n\nChecked ${checkedAt.toLocaleString()}. Click to open the report.`,
    );
    this.item.backgroundColor =
      status === 'CONFLICT'
        ? new vscode.ThemeColor('statusBarItem.errorBackground')
        : status === 'WARNING' || status === 'UNVERIFIED'
          ? new vscode.ThemeColor('statusBarItem.warningBackground')
          : undefined;
    this.item.show();
  }

  showFailure(message: string): void {
    this.item.text = `${ICONS.UNVERIFIED} Lookout: UNVERIFIED`;
    this.item.tooltip = `Lookout could not complete the check: ${message}`;
    this.item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    this.item.show();
  }

  hide(): void {
    this.item.hide();
  }

  dispose(): void {
    this.item.dispose();
  }
}
