import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { BRANCH_NAME_PATTERN, DEFAULT_SETTINGS, isValidBranchName, validateSettings } from '../src/config/settingsSchema';

const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));
const properties = manifest.contributes.configuration.properties;

describe('settings manifest', () => {
  it('uses the same branch-name pattern as the runtime validator', () => {
    assert.equal(properties['lookout.targetBranch'].pattern, BRANCH_NAME_PATTERN);
  });

  it('declares defaults that match DEFAULT_SETTINGS', () => {
    assert.equal(properties['lookout.targetBranch'].default, '');
    assert.equal(properties['lookout.analysisMode'].default, DEFAULT_SETTINGS.analysisMode);
    assert.equal(properties['lookout.protectionMode'].default, DEFAULT_SETTINGS.protectionMode);
    assert.equal(properties['lookout.fetchBeforeCheck'].default, DEFAULT_SETTINGS.fetchBeforeCheck);
  });

  it('pattern compiles in unicode mode as VS Code uses it', () => {
    assert.doesNotThrow(() => new RegExp(properties['lookout.targetBranch'].pattern, 'u'));
  });
});

describe('isValidBranchName', () => {
  for (const name of ['develop', 'origin/develop', 'feature/login-form', 'release/v1.2', 'user@team', 'a.b']) {
    it(`accepts ${JSON.stringify(name)}`, () => assert.equal(isValidBranchName(name), true));
  }
  for (const name of [
    '', '-x', '/x', '.x', 'x/', 'x.', '@', 'a..b', 'a b', 'a~1', 'a^', 'a:b', 'a?', 'a*', 'a[b', 'a\\b',
    'a@{1}', 'a//b', 'a/.b', 'x.lock', 'x.lock/y', 'a\tb', 'a\u0001b',
  ]) {
    it(`rejects ${JSON.stringify(name)}`, () => assert.equal(isValidBranchName(name), false));
  }
});

describe('validateSettings', () => {
  it('returns defaults for empty input', () => {
    assert.deepEqual(validateSettings({}), { settings: DEFAULT_SETTINGS, issues: [] });
  });

  it('treats blank target as automatic detection', () => {
    assert.equal(validateSettings({ targetBranch: '   ' }).settings.targetBranch, undefined);
  });

  it('trims a valid target branch', () => {
    assert.equal(validateSettings({ targetBranch: ' origin/develop ' }).settings.targetBranch, 'origin/develop');
  });

  it('rejects invalid values with issues and falls back to defaults', () => {
    const result = validateSettings({
      targetBranch: 'bad..name',
      analysisMode: 'everything',
      protectionMode: 42,
      fetchBeforeCheck: 'yes',
    });
    assert.deepEqual(result.settings, DEFAULT_SETTINGS);
    assert.equal(result.issues.length, 4);
  });

  it('accepts all declared modes', () => {
    const result = validateSettings({ analysisMode: 'workspace', protectionMode: 'strict', fetchBeforeCheck: false });
    assert.deepEqual(result.issues, []);
    assert.equal(result.settings.analysisMode, 'workspace');
    assert.equal(result.settings.protectionMode, 'strict');
    assert.equal(result.settings.fetchBeforeCheck, false);
  });
});
