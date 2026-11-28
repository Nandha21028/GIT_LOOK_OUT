import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { GitClient } from '../src/git/gitClient';
import { findRepositoryRoot, samePath } from '../src/git/repositoryDetector';
import { nullLogger } from '../src/utils/logger';
import { initRepo, isolateGitDiscovery, makeTempDir, removeTempDir } from './helpers/tempRepo';

describe('findRepositoryRoot', () => {
  const client = new GitClient(nullLogger);
  const dirs: string[] = [];
  const tempDir = (): string => {
    const dir = makeTempDir();
    dirs.push(dir);
    return dir;
  };

  before(isolateGitDiscovery);
  after(() => dirs.forEach(removeTempDir));

  it('finds the root from the root itself', async () => {
    const dir = tempDir();
    initRepo(dir);
    const result = await findRepositoryRoot(client, dir);
    assert.equal(result.kind, 'found');
    assert.ok(result.kind === 'found' && samePath(result.rootPath, dir));
  });

  it('finds the root from a nested subdirectory', async () => {
    const dir = tempDir();
    initRepo(dir);
    const nested = path.join(dir, 'src', 'deep');
    fs.mkdirSync(nested, { recursive: true });
    const result = await findRepositoryRoot(client, nested);
    assert.ok(result.kind === 'found' && samePath(result.rootPath, dir));
  });

  it('reports a plain directory as not a repository', async () => {
    assert.deepEqual(await findRepositoryRoot(client, tempDir()), { kind: 'notRepository' });
  });

  it('reports a missing directory as not a repository', async () => {
    const missing = path.join(tempDir(), 'does-not-exist');
    assert.deepEqual(await findRepositoryRoot(client, missing), { kind: 'notRepository' });
  });
});
