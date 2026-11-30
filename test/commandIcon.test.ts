import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

const repoRoot = path.join(__dirname, '..', '..');
const manifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));

describe('command icons', () => {
  it('declares light and dark 16x16 SVG icons for lookout.checkMergeSafety that exist on disk', () => {
    const command = manifest.contributes.commands.find(
      (entry: { command: string }) => entry.command === 'lookout.checkMergeSafety',
    );
    assert.ok(command, 'lookout.checkMergeSafety command exists');
    assert.equal(typeof command.icon, 'object');
    assert.ok(command.icon.light && command.icon.dark);

    for (const variant of [command.icon.light, command.icon.dark] as string[]) {
      const fullPath = path.join(repoRoot, variant);
      assert.ok(fs.existsSync(fullPath), `${variant} exists`);
      const svg = fs.readFileSync(fullPath, 'utf8');
      assert.match(svg, /<svg\b[^>]*width="16"[^>]*height="16"[^>]*viewBox="0 0 16 16"/);
    }
  });
});
