import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, describe, it } from 'node:test';
import { makeTempDir, removeTempDir } from './helpers/tempRepo';
import { GitClient, GitCommandError, GitNotFoundError } from '../src/git/gitClient';
import { CancelledError } from '../src/utils/cancellation';
import { Logger, nullLogger } from '../src/utils/logger';

describe('GitClient', () => {
  const client = new GitClient(nullLogger);
  const cwd = os.tmpdir();

  it('reports the Git version', async () => {
    assert.match(await client.getVersion(), /^git version \d+\.\d+/);
  });

  it('returns non-zero exit codes instead of throwing', async () => {
    const result = await client.run(['rev-parse', '--verify', '--quiet', 'no-such-ref-lookout'], { cwd });
    assert.notEqual(result.exitCode, 0);
  });

  it('runOrThrow raises GitCommandError on failure', async () => {
    await assert.rejects(client.runOrThrow(['no-such-subcommand-lookout'], { cwd }), GitCommandError);
  });

  it('rejects with CancelledError when already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(client.run(['--version'], { cwd, signal: controller.signal }), CancelledError);
  });

  it('rejects with GitNotFoundError when the executable is missing', async () => {
    const missing = new GitClient(nullLogger, 'lookout-no-such-git-executable');
    await assert.rejects(missing.getVersion(), GitNotFoundError);
  });

  it('passes arguments without a shell (no injection)', async () => {
    const result = await client.run(['rev-parse', '--verify', '--quiet', 'x; echo injected && echo $HOME'], { cwd });
    assert.notEqual(result.exitCode, 0);
    assert.doesNotMatch(result.stdout, /injected/);
  });

  describe('cancellation of a running process', () => {
    // Node stands in for a slow Git process that writes a marker file when it finishes.
    const slowArgs = (marker: string): string[] => [
      '-e',
      `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(marker)}, 'done'), 700)`,
    ];
    const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
    const slow = new GitClient(nullLogger, process.execPath);
    const dir = makeTempDir();
    after(() => removeTempDir(dir));

    it('kills the process by default', async () => {
      const marker = path.join(dir, 'killed.txt');
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 100);
      await assert.rejects(slow.run(slowArgs(marker), { cwd: dir, signal: controller.signal }), CancelledError);
      await wait(1200);
      assert.equal(fs.existsSync(marker), false);
    });

    it('with killOnCancel false, stops waiting immediately but lets the process finish', async () => {
      const marker = path.join(dir, 'finished.txt');
      const controller = new AbortController();
      setTimeout(() => controller.abort(), 100);
      const started = Date.now();
      await assert.rejects(
        slow.run(slowArgs(marker), { cwd: dir, signal: controller.signal, killOnCancel: false }),
        CancelledError,
      );
      assert.ok(Date.now() - started < 600, 'should not wait for the process');
      await wait(1200);
      assert.equal(fs.existsSync(marker), true);
    });
  });

  it('redacts credentials in logged commands', async () => {
    const lines: string[] = [];
    const capture: Logger = { ...nullLogger, info: (m) => lines.push(m) };
    await new GitClient(capture).run(['ls-remote', '--get-url', 'https://user:s3cret@example.invalid/r.git'], { cwd });
    assert.ok(lines.length > 0);
    assert.ok(lines.every((line) => !line.includes('s3cret')));
  });
});
