import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DEFAULT_EMOJI, pickEmoji } from './emoji.ts';

test('a new emoji replaces the current emoji on either side', () => {
  assert.equal(pickEmoji('🧹🐈', DEFAULT_EMOJI), '🐈');
  assert.equal(pickEmoji('🐈🧹', DEFAULT_EMOJI), '🐈');
  assert.equal(pickEmoji('🐈🧺🧹', DEFAULT_EMOJI), '🧺');
});

test('emoji sequences stay whole', () => {
  for (const emoji of ['👨‍👩‍👧', '🇫🇷', '🍽️', '👍🏽', '1️⃣']) {
    assert.equal(pickEmoji(emoji, DEFAULT_EMOJI), emoji);
  }
});

test('plain text, deletion, and retyping the same emoji preserve the current emoji', () => {
  for (const text of ['hello world', '', '🧹', '🧹🧹']) {
    assert.equal(pickEmoji(text, DEFAULT_EMOJI), DEFAULT_EMOJI);
  }
});
