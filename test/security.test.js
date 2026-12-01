// Tests du verrou par code et de la validation des entrées (node --test, sans dépendance)
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSecurity, assertId, assertProject, assertImage, safeExternalUrl } = require('../lib/security');

function memSecurity() {
  let cfg = {};
  let locks = 0;
  const sec = createSecurity({ loadConfig: () => structuredClone(cfg), saveConfig: (c) => { cfg = structuredClone(c); }, onLock: () => { locks++; } });
  return { sec, cfg: () => cfg, locks: () => locks };
}

test('sans code, Quai n\'est jamais verrouillé', () => {
  const { sec } = memSecurity();
  assert.equal(sec.isLocked(), false);
  assert.equal(sec.lockNow(), false);
});

test('le code est stocké dérivé (jamais en clair) et verrouille / déverrouille', () => {
  const { sec, cfg, locks } = memSecurity();
  sec.setCode('', '4821', 15);
  assert.ok(cfg().lock.hash && cfg().lock.salt);
  assert.ok(!JSON.stringify(cfg()).includes('4821'));
  assert.equal(sec.lockNow(), true);
  assert.equal(locks(), 1);
  assert.equal(sec.isLocked(), true);
  assert.throws(() => sec.unlock('0000'), /incorrect/);
  assert.equal(sec.isLocked(), true);
  assert.equal(sec.unlock('4821'), true);
  assert.equal(sec.isLocked(), false);
});

test('après 5 mauvais codes, les essais sont bloqués un moment', () => {
  const { sec } = memSecurity();
  sec.setCode('', 'abcd');
  sec.lockNow();
  for (let i = 0; i < 5; i++) assert.throws(() => sec.unlock('nope'), /incorrect/);
  assert.throws(() => sec.unlock('abcd'), /Trop d'essais/);
  assert.ok(sec.status().blockedFor > 0);
});

test('changer ou retirer le code exige le code actuel', () => {
  const { sec } = memSecurity();
  sec.setCode('', 'abcd');
  assert.throws(() => sec.setCode('faux', 'efgh'), /incorrect/);
  assert.throws(() => sec.removeCode('faux'), /incorrect/);
  sec.setCode('abcd', 'efgh');
  sec.removeCode('efgh');
  assert.equal(sec.status().enabled, false);
});

test('un code trop court est refusé', () => {
  const { sec } = memSecurity();
  assert.throws(() => sec.setCode('', '12'), /au moins 4/);
});

test('validation des identifiants, projets et images', () => {
  assert.equal(assertId('my-e-todo-db-1'), 'my-e-todo-db-1');
  assert.equal(assertId('sha256:' + 'a'.repeat(64)), 'sha256:' + 'a'.repeat(64));
  for (const bad of ['../etc', 'a b', 'x;rm -rf', '', '-flag']) assert.throws(() => assertId(bad));
  assert.equal(assertProject('my-e-todo'), 'my-e-todo');
  for (const bad of ['My-Project', '../x', 'a b', '-p']) assert.throws(() => assertProject(bad));
  assert.equal(assertImage('ghcr.io/org/app:1.2'), 'ghcr.io/org/app:1.2');
  assert.throws(() => assertImage('nginx; rm -rf /'));
});

test('seuls les liens https et localhost peuvent être ouverts', () => {
  assert.ok(safeExternalUrl('https://github.com/CReapeXx/quai'));
  assert.ok(safeExternalUrl('http://localhost:5173'));
  assert.ok(safeExternalUrl('http://127.0.0.1:3000/x'));
  for (const bad of ['http://evil.com', 'file:///etc/passwd', 'javascript:alert(1)', 'smb://x', 'pas une url']) assert.equal(safeExternalUrl(bad), false);
});
