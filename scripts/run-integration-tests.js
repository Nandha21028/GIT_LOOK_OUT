// Runs the integration tests inside a real VS Code instance, using the VS Code you already have
// installed (no download, no extra dependencies). The instance gets a temporary, isolated
// profile (user data + extensions folder), so your own settings and extensions are not used
// or changed. A VS Code window opens briefly while the tests run.
//
// Override the executable with LOOKOUT_VSCODE_PATH if VS Code is installed elsewhere.
'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

function findVsCode() {
  if (process.env.LOOKOUT_VSCODE_PATH) {
    return process.env.LOOKOUT_VSCODE_PATH;
  }
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe'),
          path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Microsoft VS Code', 'Code.exe'),
        ]
      : process.platform === 'darwin'
        ? ['/Applications/Visual Studio Code.app/Contents/MacOS/Electron']
        : ['/usr/share/code/code', '/usr/lib/code/code', '/snap/code/current/usr/share/code/code'];
  return candidates.find((candidate) => fs.existsSync(candidate));
}

const executable = findVsCode();
if (!executable) {
  console.error('VS Code was not found. Set LOOKOUT_VSCODE_PATH to the VS Code executable.');
  process.exit(1);
}
const testsEntry = path.join(root, 'out', 'test', 'integration', 'index.js');
if (!fs.existsSync(testsEntry)) {
  console.error(`${testsEntry} not found. Run "npm run compile" first.`);
  process.exit(1);
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'lookout-it-'));
const userData = path.join(tempRoot, 'user-data');
const results = path.join(tempRoot, 'results.txt');

const env = { ...process.env, LOOKOUT_IT_USER_DATA: userData, LOOKOUT_IT_RESULTS: results };
delete env.ELECTRON_RUN_AS_NODE;
delete env.VSCODE_IPC_HOOK_CLI;

console.log(`Running integration tests in ${executable}`);
const run = spawnSync(
  executable,
  [
    `--extensionDevelopmentPath=${root}`,
    `--extensionTestsPath=${testsEntry}`,
    `--user-data-dir=${userData}`,
    `--extensions-dir=${path.join(tempRoot, 'extensions')}`,
    '--new-window',
    '--skip-welcome',
    '--skip-release-notes',
    '--disable-telemetry',
  ],
  { env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 10 * 60 * 1000 },
);

const report = fs.existsSync(results) ? fs.readFileSync(results, 'utf8') : '';
console.log(report || '(no test report was written)');
if (!report || run.status !== 0) {
  console.log('--- VS Code output ---');
  console.log((run.stdout || '').slice(-4000));
  console.log((run.stderr || '').slice(-4000));
}

// Remove the temporary profile (Git objects are read-only on Windows, so clear the flag first).
try {
  require(path.join(root, 'out', 'src', 'utils', 'tempWorkspace.js')).makeTreeWritable(tempRoot);
  fs.rmSync(tempRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
} catch (error) {
  console.warn(`Could not remove ${tempRoot}: ${error.message}`);
}

process.exit(run.status === 0 && report.includes(' 0 failed') ? 0 : 1);
