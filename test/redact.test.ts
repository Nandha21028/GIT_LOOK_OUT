import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatArgs, redactSensitive } from '../src/utils/redact';

describe('redactSensitive', () => {
  it('removes user and token from URLs', () => {
    assert.equal(
      redactSensitive('fatal: https://alice:ghp_abc123@github.com/o/r.git not found'),
      'fatal: https://***@github.com/o/r.git not found',
    );
  });

  it('removes a bare token user', () => {
    assert.equal(redactSensitive('http://TOKEN@host/x'), 'http://***@host/x');
  });

  it('leaves URLs without credentials and scp-style remotes untouched', () => {
    assert.equal(redactSensitive('https://github.com/o/r.git'), 'https://github.com/o/r.git');
    assert.equal(redactSensitive('git@github.com:o/r.git'), 'git@github.com:o/r.git');
  });
});

describe('formatArgs', () => {
  it('quotes arguments containing spaces and redacts', () => {
    assert.equal(formatArgs(['fetch', 'https://u:p@h/r', 'a b', '']), 'fetch https://***@h/r "a b" ""');
  });
});
