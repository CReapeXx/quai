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
