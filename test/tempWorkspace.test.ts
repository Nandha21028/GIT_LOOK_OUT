import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { after, describe, it } from 'node:test';
import { makeTreeWritable, removeStaleWorkspaces, SIMULATION_DIR_PREFIX, TempWorkspace } from '../src/utils/tempWorkspace';
import { makeTempDir, removeTempDir } from './helpers/tempRepo';

describe('TempWorkspace', () => {
  const root = makeTempDir();
  after(() => removeTempDir(root));

  it('creates a prefixed directory inside the root and removes it', () => {
    const ws = TempWorkspace.create(root);
    assert.equal(path.dirname(ws.directory), root);
    assert.ok(path.basename(ws.directory).startsWith(SIMULATION_DIR_PREFIX));
    fs.writeFileSync(ws.path('file.txt'), 'x');
    assert.deepEqual(ws.dispose(), { removed: true });
    assert.equal(fs.existsSync(ws.directory), false);
    assert.deepEqual(ws.dispose(), { removed: true }, 'dispose is idempotent');
  });

  it('removes read-only files, as Git writes its object files read-only', () => {
    const ws = TempWorkspace.create(root);
    fs.mkdirSync(ws.path('objects', 'e1'), { recursive: true });
    const objectFile = ws.path('objects', 'e1', 'b5a0de');
    fs.writeFileSync(objectFile, 'x');
    fs.chmodSync(objectFile, 0o444);
    makeTreeWritable(ws.directory);
    assert.doesNotThrow(() => fs.accessSync(objectFile, fs.constants.W_OK), 'read-only flag must be cleared');
    assert.deepEqual(ws.dispose(), { removed: true });
    assert.equal(fs.existsSync(ws.directory), false);
  });
});

describe('removeStaleWorkspaces', () => {
  const root = makeTempDir();
  after(() => removeTempDir(root));

  it('removes only old, prefixed directories directly inside the root', () => {
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const make = (name: string, isOld: boolean): string => {
      const dir = path.join(root, name);
      fs.mkdirSync(dir);
      if (isOld) {
        fs.utimesSync(dir, old, old);
      }
      return dir;
    };
    const stale = make(`${SIMULATION_DIR_PREFIX}old`, true);
    const recent = make(`${SIMULATION_DIR_PREFIX}recent`, false);
    const foreign = make('someone-elses-dir', true);
    const file = path.join(root, `${SIMULATION_DIR_PREFIX}file`);
    fs.writeFileSync(file, 'x');
    fs.utimesSync(file, old, old);

    const result = removeStaleWorkspaces(root, 60 * 60 * 1000);
    assert.deepEqual(result, { removed: [stale], failed: [] });
    assert.equal(fs.existsSync(recent), true, 'may belong to a simulation running in another window');
    assert.equal(fs.existsSync(foreign), true);
    assert.equal(fs.existsSync(file), true);
  });

  it('tolerates a missing root', () => {
    assert.deepEqual(removeStaleWorkspaces(path.join(root, 'missing'), 0), { removed: [], failed: [] });
  });
});
