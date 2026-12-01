// Mises à jour de Quai depuis les releases GitHub.
// Le paquet est vérifié (SHA-256 publié par la CI) avant d'être installé via pkexec (fenêtre de mot de passe du système).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const REPO = 'CReapeXx/quai';
const API = `https://api.github.com/repos/${REPO}/releases/latest`;

function cmp(a, b) {
  const pa = String(a).replace(/^v/, '').split('.').map(Number);
  const pb = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? 1 : -1;
  return 0;
}

function createUpdater({ currentVersion, isPackaged, onProgress }) {
  let latest = null;

  async function check() {
    const r = await fetch(API, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Quai-updater' } });
    if (!r.ok) throw new Error(`GitHub ${r.status}`);
    const rel = await r.json();
    const version = rel.tag_name.replace(/^v/, '');
    const deb = rel.assets.find((a) => a.name === `quai_${version}_amd64.deb`) || rel.assets.find((a) => a.name === 'quai_amd64.deb');
    const sums = rel.assets.find((a) => a.name === 'SHA256SUMS');
    latest = {
      version, current: currentVersion, available: cmp(version, currentVersion) > 0,
      notes: rel.body || '', url: rel.html_url, date: rel.published_at,
      canInstall: isPackaged && !!deb && !!sums && process.arch === 'x64',
      deb: deb && { name: deb.name, url: deb.browser_download_url, size: deb.size, digest: deb.digest || null },
      sumsUrl: sums?.browser_download_url || null,
    };
    return latest;
  }

  async function download(url, dest, size) {
    const r = await fetch(url, { headers: { 'User-Agent': 'Quai-updater' }, redirect: 'follow' });
    if (!r.ok || !r.body) throw new Error(`Téléchargement impossible (${r.status})`);
    const out = fs.createWriteStream(dest, { mode: 0o644 });
    const hash = crypto.createHash('sha256');
    let got = 0;
    for await (const chunk of r.body) {
      hash.update(chunk); out.write(chunk); got += chunk.length;
      onProgress?.({ phase: 'download', got, size });
    }
    await new Promise((res, rej) => { out.end(); out.on('finish', res); out.on('error', rej); });
    return hash.digest('hex');
  }

  async function install() {
    if (!latest) await check();
    if (!latest.available) throw new Error('Quai est déjà à jour.');
    if (!latest.canInstall) throw new Error('Mise à jour automatique indisponible ici. Utilise le script install.sh.');

    // 1) Somme de contrôle attendue, publiée par la CI
    const sumsTxt = await (await fetch(latest.sumsUrl, { headers: { 'User-Agent': 'Quai-updater' } })).text();
    const line = sumsTxt.split('\n').find((l) => l.trim().endsWith(latest.deb.name));
    const expected = line?.split(/\s+/)[0];
    if (!/^[a-f0-9]{64}$/.test(expected || '')) throw new Error('Somme de contrôle introuvable : mise à jour annulée.');

    // 2) Téléchargement dans un dossier privé, lisible par apt
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'quai-update-'));
    fs.chmodSync(dir, 0o755);
    const file = path.join(dir, latest.deb.name);
    const actual = await download(latest.deb.url, file, latest.deb.size);
    if (actual !== expected) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error('Le fichier téléchargé ne correspond pas à la somme de contrôle : mise à jour annulée.'); }

    // 3) Installation avec la fenêtre d'authentification du système
    onProgress?.({ phase: 'install' });
    const code = await new Promise((resolve) => {
      const p = spawn('pkexec', ['/usr/bin/apt-get', 'install', '-y', file], { stdio: ['ignore', 'pipe', 'pipe'] });
      p.stdout.on('data', (d) => onProgress?.({ phase: 'install', line: d.toString() }));
      p.stderr.on('data', (d) => onProgress?.({ phase: 'install', line: d.toString() }));
      p.on('error', () => resolve(-1));
      p.on('close', resolve);
    });
    fs.rmSync(dir, { recursive: true, force: true });
    if (code === 126 || code === 127) throw new Error('Authentification annulée.');
    if (code !== 0) throw new Error(`L'installation a échoué (code ${code}).`);
    return { version: latest.version };
  }

  return { check, install, cmp };
}

module.exports = { createUpdater, cmp };
