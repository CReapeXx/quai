const test = require('node:test');
const assert = require('node:assert/strict');
const { cmp } = require('../lib/updater');

test('comparaison des versions', () => {
  assert.equal(cmp('1.4.1', '1.4.0'), 1);
  assert.equal(cmp('v1.10.0', '1.9.9'), 1);
  assert.equal(cmp('1.4.0', '1.4.0'), 0);
  assert.equal(cmp('1.3.9', '1.4.0'), -1);
  assert.equal(cmp('2.0', '1.99.99'), 1);
});

test('signature des releases : une liste signée passe, une liste modifiée ou une autre clé échoue', () => {
  const crypto = require('crypto');
  const { verifySums } = require('../lib/updater');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const other = crypto.generateKeyPairSync('ed25519');
  const sums = Buffer.from('abc123  quai_1.5.0_amd64.deb\n');
  const sig = crypto.sign(null, sums, privateKey);
  assert.equal(verifySums(sums, sig, publicKey), true);
  assert.equal(verifySums(Buffer.from('evil  quai_1.5.0_amd64.deb\n'), sig, publicKey), false);
  assert.equal(verifySums(sums, sig, other.publicKey), false);
  assert.equal(verifySums(sums, Buffer.from('nope'), publicKey), false);
});
