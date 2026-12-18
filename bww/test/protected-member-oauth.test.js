const test = require('node:test');
const assert = require('node:assert/strict');

process.env.BWW_PROTECTED_OAUTH_ENCRYPTION_KEY = 'test-only-encryption-secret-that-is-long-enough-123456';
const { encrypt, decrypt } = require('../src/utils/protectedMemberOAuth');

test('protected member OAuth tokens round-trip through authenticated encryption', () => {
  const token = 'discord-refresh-token-example';
  const encrypted = encrypt(token);
  assert.notEqual(encrypted.data, Buffer.from(token).toString('base64'));
  assert.equal(decrypt(encrypted), token);
});

test('protected member OAuth ciphertext rejects tampering', () => {
  const encrypted = encrypt('sensitive-token');
  encrypted.data = Buffer.from('tampered').toString('base64');
  assert.throws(() => decrypt(encrypted));
});

test('protected member OAuth encryption requires a configured secret', () => {
  const previous = process.env.BWW_PROTECTED_OAUTH_ENCRYPTION_KEY;
  delete process.env.BWW_PROTECTED_OAUTH_ENCRYPTION_KEY;
  assert.throws(() => encrypt('token'), /BWW_PROTECTED_OAUTH_ENCRYPTION_KEY/);
  process.env.BWW_PROTECTED_OAUTH_ENCRYPTION_KEY = previous;
});
