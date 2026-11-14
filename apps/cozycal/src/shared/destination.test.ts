import assert from 'node:assert/strict';
import { test } from 'node:test';

import { destinationName } from './destination.ts';

test('destination names describe where access goes', () => {
  assert.equal(destinationName({ kind: 'device', app: null }), 'une app sur ton ordinateur');
  assert.equal(
    destinationName({ kind: 'device', app: 'Claude Code (claude.ai)' }),
    'Claude Code (claude.ai)',
  );
  assert.equal(destinationName({ kind: 'site', host: 'cursor.com' }), 'cursor.com');
  assert.equal(destinationName({ kind: 'assistant', name: 'Claude', host: 'claude.ai' }), 'Claude');
});
