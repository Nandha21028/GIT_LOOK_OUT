import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, it } from 'node:test';

const repoRoot = path.join(__dirname, '..', '..');

describe('extension home page media', () => {
  it('uses HTTPS raw GitHub URLs for all README images and keeps matching local media files', () => {
    const readme = fs.readFileSync(path.join(repoRoot, 'README.md'), 'utf8');
    const imgTags = [...readme.matchAll(/<img\b[^>]*\bsrc="([^"]+)"/g)];
    assert.ok(imgTags.length >= 6, 'expected README banner, demo GIF, and documentation images');

    const rawPrefix = 'https://raw.githubusercontent.com/Nandha21028/GIT_LOOK_OUT/main/';
    for (const [, src] of imgTags) {
      assert.ok(src.startsWith(rawPrefix), `README image must use HTTPS raw GitHub URL: ${src}`);
      const localPath = path.join(repoRoot, src.slice(rawPrefix.length));
      assert.ok(fs.existsSync(localPath), `local asset missing for ${src}`);
    }
  });
});
