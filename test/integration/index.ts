/**
 * Integration tests that run inside a real VS Code extension host
 * (launched by scripts/run-integration-tests.js with an isolated, temporary profile).
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { Classification } from '../../src/analysis/resultClassifier';
import {
  commitFile,
  createRemoteFixture,
  git,
  isolateGitDiscovery,
  makeTempDir,
  pushFromOther,
  removeTempDir,
  snapshotLocalState,
  writeFile,
} from '../helpers/tempRepo';

const EXTENSION_ID = 'lookout.lookout';
const tests: Array<{ name: string; fn: () => Promise<void> | void }> = [];
const cleanup: string[] = [];

function test(name: string, fn: () => Promise<void> | void): void {
  tests.push({ name, fn });
}

function fixture(): ReturnType<typeof createRemoteFixture> {
  const fx = createRemoteFixture('develop');
  cleanup.push(fx.root);
  git(fx.work, 'switch', '--quiet', '-c', 'feature');
  return fx;
}

function check(dir: string): Thenable<Classification | undefined> {
  // Same argument shape the Source Control toolbar passes (a SourceControl with rootUri).
  return vscode.commands.executeCommand<Classification | undefined>('lookout.checkMergeSafety', {
    rootUri: vscode.Uri.file(dir),
  });
}

function reportTabs(): vscode.Tab[] {
  return vscode.window.tabGroups.all
    .flatMap((group) => group.tabs)
    .filter((tab) => tab.input instanceof vscode.TabInputWebview && tab.input.viewType.includes('lookout.report'));
}

async function waitFor(condition: () => boolean, what: string, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** The extension's simulation folder inside the isolated test profile. */
function simulationWorkspaces(): string[] {
  const userData = process.env.LOOKOUT_IT_USER_DATA;
  assert.ok(userData, 'LOOKOUT_IT_USER_DATA must be set by the launcher');
  const dir = path.join(userData, 'User', 'globalStorage', EXTENSION_ID, 'simulations');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

async function expectStatus(dir: string, status: Classification['status']): Promise<Classification> {
  const before = snapshotLocalState(dir);
  const result = await check(dir);
  assert.equal(result?.status, status, `expected ${status}, got ${result?.status}: ${result?.reasons.join(' | ')}`);
  assert.equal(snapshotLocalState(dir), before, 'the check must not modify the repository');
  assert.deepEqual(simulationWorkspaces(), [], 'simulation workspaces must be cleaned up');
  await waitFor(() => reportTabs().some((tab) => tab.label === `Lookout: ${status}`), `report tab "Lookout: ${status}"`);
  return result as Classification;
}

test('the extension contributes the Source Control button and commands', () => {
  const extension = vscode.extensions.getExtension(EXTENSION_ID);
  assert.ok(extension, 'extension is installed');
  const contributes = extension.packageJSON.contributes;
  assert.deepEqual(contributes.menus['scm/title'], [
    { command: 'lookout.checkMergeSafety', when: 'scmProvider == git', group: 'navigation' },
  ]);
  const check = contributes.commands.find((c: { command: string }) => c.command === 'lookout.checkMergeSafety');
  assert.equal(check.title, 'Lookout: Check Merge Safety');
  assert.deepEqual(check.icon, {
    light: 'media/check-merge-safety-light.svg',
    dark: 'media/check-merge-safety-dark.svg',
  });
  assert.ok(fs.existsSync(path.join(extension.extensionPath, check.icon.light)), 'light icon exists');
  assert.ok(fs.existsSync(path.join(extension.extensionPath, check.icon.dark)), 'dark icon exists');
});

test('commands are registered once the extension activates', async () => {
  await vscode.extensions.getExtension(EXTENSION_ID)?.activate();
  const commands = await vscode.commands.getCommands(true);
  for (const id of ['lookout.checkMergeSafety', 'lookout.showReport', 'lookout.showLog']) {
    assert.ok(commands.includes(id), `${id} is registered`);
  }
});

test('settings expose the documented defaults', () => {
  const config = vscode.workspace.getConfiguration('lookout');
  assert.equal(config.get('targetBranch'), '');
  assert.equal(config.get('analysisMode'), 'staged');
  assert.equal(config.get('protectionMode'), 'advisory');
  assert.equal(config.get('fetchBeforeCheck'), true);
});

test('SAFE: up to date with the target and staged work does not conflict', async () => {
  const fx = fixture();
  writeFile(fx.work, 'mine.txt', 'mine\n');
  git(fx.work, 'add', 'mine.txt');
  await expectStatus(fx.work, 'SAFE');
});

test('WARNING: incoming commits that merge cleanly', async () => {
  const fx = fixture();
  pushFromOther(fx, 'theirs.txt', 'theirs\n', 'theirs');
  commitFile(fx.work, 'mine.txt', 'mine\n', 'mine');
  await expectStatus(fx.work, 'WARNING');
});

test('CONFLICT: a staged change conflicts with an incoming commit', async () => {
  const fx = fixture();
  pushFromOther(fx, 'shared.txt', 'line 1 theirs\nline 2\nline 3\n', 'theirs');
  writeFile(fx.work, 'shared.txt', 'line 1 mine\nline 2\nline 3\n');
  git(fx.work, 'add', 'shared.txt');
  writeFile(fx.work, 'scratch.txt', 'untracked, must survive\n');
  const result = await expectStatus(fx.work, 'CONFLICT');
  assert.ok(result.recommendations.some((r) => r.text.includes('shared.txt')));
  assert.equal(fs.readFileSync(path.join(fx.work, 'shared.txt'), 'utf8'), 'line 1 mine\nline 2\nline 3\n');
  assert.equal(fs.readFileSync(path.join(fx.work, 'scratch.txt'), 'utf8'), 'untracked, must survive\n');
});

test('WARNING: uncommitted edits to files the target changes block the merge (git pull would be refused)', async () => {
  const fx = fixture();
  pushFromOther(fx, 'shared.txt', 'line 1\nline 2\nline 3 theirs\n', 'theirs');
  writeFile(fx.work, 'shared.txt', 'line 1 mine\nline 2\nline 3\n'); // unstaged, different line
  const result = await expectStatus(fx.work, 'WARNING');
  assert.match(result.headline, /blocked by 1 uncommitted file/);
  assert.match(result.recommendations[0].command ?? '', /^git stash\n/);
  assert.match(result.recommendations[0].text, /restores without conflicts/);
});

test('UNVERIFIED: the remote cannot be fetched', async () => {
  const fx = fixture();
  git(fx.work, 'remote', 'set-url', 'origin', `${fx.root}/missing.git`);
  await expectStatus(fx.work, 'UNVERIFIED');
});

test('UNVERIFIED: an invalid target branch setting is not silently replaced', async () => {
  const fx = fixture();
  const config = vscode.workspace.getConfiguration('lookout');
  await config.update('targetBranch', 'bad..name', vscode.ConfigurationTarget.Global);
  try {
    const result = await expectStatus(fx.work, 'UNVERIFIED');
    assert.ok(result.reasons.some((r) => r.includes('Invalid setting')));
  } finally {
    await config.update('targetBranch', undefined, vscode.ConfigurationTarget.Global);
  }
});

test('the configured target branch is used', async () => {
  const fx = fixture();
  git(fx.other, 'switch', '--quiet', '-c', 'release');
  commitFile(fx.other, 'release.txt', 'r\n', 'release');
  git(fx.other, 'push', '--quiet', 'origin', 'release');
  const config = vscode.workspace.getConfiguration('lookout');
  await config.update('targetBranch', 'origin/release', vscode.ConfigurationTarget.Global);
  try {
    const result = await expectStatus(fx.work, 'WARNING');
    assert.match(result.headline, /origin\/release/);
  } finally {
    await config.update('targetBranch', undefined, vscode.ConfigurationTarget.Global);
  }
});

test('a folder that is not a repository produces no result', async () => {
  const dir = makeTempDir();
  cleanup.push(dir);
  assert.equal(await check(dir), undefined);
});

test('"Lookout: Show Last Report" reopens the report after it is closed', async () => {
  await vscode.commands.executeCommand('workbench.action.closeAllEditors');
  await waitFor(() => reportTabs().length === 0, 'report to close');
  await vscode.commands.executeCommand('lookout.showReport');
  await waitFor(() => reportTabs().length === 1, 'report to reopen');
});

/** Entry point called by VS Code (`--extensionTestsPath`). Rejecting makes VS Code exit with code 1. */
export async function run(): Promise<void> {
  isolateGitDiscovery();
  const lines: string[] = [];
  let failures = 0;
  for (const { name, fn } of tests) {
    const started = Date.now();
    try {
      await fn();
      lines.push(`✔ ${name} (${Date.now() - started} ms)`);
    } catch (error) {
      failures++;
      lines.push(`✖ ${name}\n    ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
    }
  }
  for (const dir of cleanup) {
    try {
      removeTempDir(dir);
    } catch (error) {
      lines.push(`! cleanup failed for ${dir}: ${String(error)}`);
    }
  }
  lines.push(`\n${tests.length - failures} passed, ${failures} failed (VS Code ${vscode.version}, Node ${process.version})`);
  const report = lines.join('\n');
  console.log(report);
  if (process.env.LOOKOUT_IT_RESULTS) {
    fs.writeFileSync(process.env.LOOKOUT_IT_RESULTS, report, 'utf8');
  }
  if (failures > 0) {
    throw new Error(`${failures} integration test(s) failed`);
  }
}
