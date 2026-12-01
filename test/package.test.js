// Cohérence du projet : version, changelog, fichiers embarqués dans le paquet
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const pkg = require('../package.json');

test('la version du package a une entrée dans le CHANGELOG', () => {
  const log = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8');
  const escaped = pkg.version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(log, new RegExp(`^## ${escaped}$`, 'm'));
});

test('build-deb.sh embarque tout ce que main.js charge', () => {
  const build = fs.readFileSync(path.join(root, 'build-deb.sh'), 'utf8');
  for (const f of ['main.js', 'preload.js', 'lib', 'renderer', 'CHANGELOG.md']) assert.ok(build.includes(f), `${f} absent du paquet`);
});

test('aucune donnée locale ou jeton dans le code', () => {
  const files = ['main.js', 'preload.js', 'lib/security.js', 'lib/updater.js', 'renderer/app.js', 'renderer/index.html', 'install.sh', 'build-deb.sh'];
  for (const f of files) {
    const t = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(t, /\/home\/[a-z]|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_/, f);
  }
});
