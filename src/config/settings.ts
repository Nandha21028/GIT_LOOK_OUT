import * as vscode from 'vscode';
import { SettingsResult, validateSettings } from './settingsSchema';

/** Reads Lookout settings for the given repository (folder-level settings apply). */
export function readSettings(scope: vscode.Uri): SettingsResult {
  const config = vscode.workspace.getConfiguration('lookout', scope);
  return validateSettings({
    targetBranch: config.get<unknown>('targetBranch'),
    analysisMode: config.get<unknown>('analysisMode'),
    protectionMode: config.get<unknown>('protectionMode'),
    fetchBeforeCheck: config.get<unknown>('fetchBeforeCheck'),
  });
}
