// Runs the compiled unit tests with Node's built-in test runner.
// Test files are listed explicitly because Node 20 needs paths while Node 22+ expects globs,
// and Node 22+ would otherwise also pick up the TypeScript sources.
'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const testDir = path.join(__dirname, '..', 'out', 'test');
const files = fs
  .readdirSync(testDir)
  .filter((name) => name.endsWith('.test.js'))
  .sort()
  .map((name) => path.join(testDir, name));

if (files.length === 0) {
  console.error(`No compiled tests found in ${testDir}. Run "npm run compile" first.`);
  process.exit(1);
}

const result = spawnSync(process.execPath, ['--test', ...process.argv.slice(2), ...files], { stdio: 'inherit' });
process.exit(result.status ?? 1);
