const test = require('node:test');
const assert = require('node:assert/strict');
const { getLockdown } = require('../src/utils/protectedMemberLockdown');

test('Protected Lockdown defaults to inactive', () => {
  assert.deepEqual(getLockdown({}), {
    active: false,
    phase: 'idle',
    snapshot: null,
    blockedUserIds: []
  });
});

test('Protected Lockdown keeps a persisted active snapshot', () => {
  const state = {
    active: true,
    phase: 'active',
    startedAt: '2026-12-18T20:00:00.000Z',
    snapshot: { filename: 'protected-lockdown.json.gz', storage: 'supabase' },
    blockedUserIds: ['123', '456']
  };
  assert.deepEqual(getLockdown({ protectedMemberLockdown: state }), state);
});

test('Invalid protected Lockdown values fall back to inactive defaults', () => {
  assert.equal(getLockdown({ protectedMemberLockdown: null }).active, false);
  assert.equal(getLockdown({ protectedMemberLockdown: [] }).active, false);
});
