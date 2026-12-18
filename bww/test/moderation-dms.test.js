const test = require('node:test');
const assert = require('node:assert/strict');
const { MODERATION_ACTIONS, DEFAULT_TEMPLATES, renderTemplate } = require('../src/utils/moderationDms');

test('Alle Moderationsaktionen besitzen eine Standardvorlage', () => {
  assert.deepEqual(MODERATION_ACTIONS, ['ban', 'kick', 'timeout', 'honeypot']);
  for (const action of MODERATION_ACTIONS) {
    assert.ok(DEFAULT_TEMPLATES[action].title);
    assert.ok(DEFAULT_TEMPLATES[action].message.includes('{reason}'));
  }
});

test('Moderations-DM-Platzhalter werden korrekt ersetzt', () => {
  const rendered = renderTemplate('{server}|{username}|{moderator}|{reason}|{appeal_url}|{date}', {
    server: 'BWW', username: 'TestUser', moderator: 'Admin', reason: 'Spam', appeal_url: 'https://example.com/appeal', date: '18.12.2026'
  });
  assert.equal(rendered, 'BWW|TestUser|Admin|Spam|https://example.com/appeal|18.12.2026');
});

test('Nicht gesetzte Platzhalter werden leer ersetzt', () => {
  assert.equal(renderTemplate('Grund: {reason} / Link: {appeal_url}', { reason: 'Spam' }), 'Grund: Spam / Link:');
});
