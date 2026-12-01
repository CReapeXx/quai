// Quai — interface graphique locale pour le moteur Docker
const { app, BrowserWindow, ipcMain, shell, safeStorage, session, powerMonitor, dialog } = require('electron');
app.commandLine.appendSwitch('class', 'quai');
// Version installée : refuser les options qui permettent de prendre le contrôle de l'app (débogage à distance)
if (app.isPackaged) {
  const forbidden = ['remote-debugging-port', 'remote-debugging-pipe', 'remote-debugging-address', 'remote-allow-origins', 'inspect', 'inspect-brk', 'js-flags'];
  if (forbidden.some((sw) => app.commandLine.hasSwitch(sw)) || process.argv.some((a) => /^--(remote-debugging|inspect)/.test(a))) {
    process.stderr.write('Quai : option de débogage refusée dans la version installée.\n');
    app.exit(1);
  }
}
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const { fileURLToPath } = require('url');
const { createSecurity, assertId, assertProject, assertImage, safeExternalUrl } = require('./lib/security');
const { createUpdater } = require('./lib/updater');

const SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
// Crochets de test (captures, jeton GitHub de test) : jamais actifs dans la version installée
const TEST_MODE = !app.isPackaged && !!process.env.QUAI_SCREENSHOT;
// Appli OAuth GitHub publique de Quai (un Client ID n'est pas un secret). Remplaçable dans Réglages.
const DEFAULT_GITHUB_CLIENT_ID = 'Ov23liI38IFBzHhneTzB';
const ghClientId = () => loadConfig().githubClientId || DEFAULT_GITHUB_CLIENT_ID;
let win;

// ---------- Config (identifiants OAuth + profil) ----------
const configPath = () => path.join(app.getPath('userData'), 'config.json');
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch { return {}; }
}
function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true, mode: 0o700 });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try { fs.chmodSync(configPath(), 0o600); fs.chmodSync(path.dirname(configPath()), 0o700); } catch { /* ignore */ }
}

// ================= Sécurité des appels IPC =================
// 1) Seule l'interface de Quai (fichiers locaux de renderer/) peut appeler le moteur.
// 2) Quand Quai est verrouillé par code, tout est refusé sauf le déverrouillage.
const security = createSecurity({ loadConfig, saveConfig, onLock: () => sendToUi('locked', true) });
const RENDERER_DIR = path.join(__dirname, 'renderer');
function trustedSender(e) {
  try { return fileURLToPath(e.senderFrame.url).startsWith(RENDERER_DIR + path.sep); } catch { return false; }
}
const rawHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (name, fn) => rawHandle(name, async (e, ...args) => {
  if (!trustedSender(e)) return { ok: false, error: 'Appel refusé' };
  if (security.isLocked() && !security.LOCK_FREE.has(name)) return { ok: false, error: 'Quai est verrouillé', locked: true };
  return fn(e, ...args);
});

// ---------- Client API Docker (socket unix) ----------
function dockerRaw(method, urlPath, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request({
      socketPath: SOCKET, path: urlPath, method,
      headers: { 'Content-Type': 'application/json', ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}), ...headers },
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

async function docker(method, urlPath, body) {
  const r = await dockerRaw(method, urlPath, body);
  const text = r.buf.toString('utf8');
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* texte brut */ }
  if (r.status >= 400) throw new Error((json && json.message) || text || `HTTP ${r.status}`);
  return json ?? text;
}

// Démultiplexe le flux de logs Docker (en-têtes de 8 octets) quand le conteneur n'a pas de TTY
function demuxLogs(buf) {
  if (buf.length < 8 || ![0, 1, 2].includes(buf[0]) || buf[1] !== 0 || buf[2] !== 0 || buf[3] !== 0) {
    return buf.toString('utf8');
  }
  let out = '';
  let i = 0;
  while (i + 8 <= buf.length) {
    const size = buf.readUInt32BE(i + 4);
    out += buf.slice(i + 8, i + 8 + size).toString('utf8');
    i += 8 + size;
  }
  return out;
}

function cpuPercent(s) {
  const cpuDelta = s.cpu_stats.cpu_usage.total_usage - (s.precpu_stats.cpu_usage?.total_usage || 0);
  const sysDelta = (s.cpu_stats.system_cpu_usage || 0) - (s.precpu_stats.system_cpu_usage || 0);
  const cpus = s.cpu_stats.online_cpus || s.cpu_stats.cpu_usage.percpu_usage?.length || 1;
  return sysDelta > 0 && cpuDelta > 0 ? (cpuDelta / sysDelta) * cpus * 100 : 0;
}

const enc = encodeURIComponent;

// ================= Jeton GitHub (chiffré par le trousseau du système) =================
let memToken = null;
const canEncrypt = () => safeStorage.isEncryptionAvailable() && safeStorage.getSelectedStorageBackend?.() !== 'basic_text';
function storeGithubToken(token) {
  memToken = token;
  if (!canEncrypt()) return; // pas de trousseau : le jeton reste en mémoire jusqu'à la fermeture
  const c = loadConfig();
  c.githubToken = safeStorage.encryptString(token).toString('base64');
  saveConfig(c);
}
function githubToken() {
  if (memToken) return memToken;
  if (TEST_MODE && process.env.QUAI_TEST_GH_TOKEN) return process.env.QUAI_TEST_GH_TOKEN; // tests uniquement
  const enc64 = loadConfig().githubToken;
  if (!enc64 || !canEncrypt()) return null;
  try { memToken = safeStorage.decryptString(Buffer.from(enc64, 'base64')); } catch { memToken = null; }
  return memToken;
}

// ================= Infos Git locales =================
const git = (dir, ...args) => new Promise((resolve) => {
  execFile('git', ['-C', dir, ...args], { timeout: 4000 }, (err, out) => resolve(err ? null : out.trim()));
});
async function gitInfo(project) {
  if (accessMap()[`project:${project}`] !== 'allow') throw new Error('Projet verrouillé');
  const p = (loadConfig().projects || {})[project];
  if (!p || !fs.existsSync(p.workingDir)) return null;
  const dir = p.workingDir;
  const top = await git(dir, 'rev-parse', '--show-toplevel');
  if (!top) return null;
  const [branch, last, remote, upstream, counts, dirty] = await Promise.all([
    git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'),
    git(dir, 'log', '-1', '--format=%H%x1f%h%x1f%s%x1f%an%x1f%ct'),
    git(dir, 'remote', 'get-url', 'origin'),
    git(dir, 'rev-parse', '--abbrev-ref', '@{u}'),
    git(dir, 'rev-list', '--left-right', '--count', 'HEAD...@{u}'),
    git(dir, 'status', '--porcelain'),
  ]);
  const [sha, shortSha, subject, author, time] = (last || '').split('\x1f');
  const [ahead, behind] = (counts || '').split(/\s+/).map(Number);
  const gh = (remote || '').match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/);
  return {
    root: top, branch, upstream, ahead: ahead || 0, behind: behind || 0, dirty: dirty ? dirty.split('\n').length : 0,
    commit: sha ? { sha, short: shortSha, subject, author, time: Number(time) } : null,
    remote, github: gh ? { owner: gh[1], repo: gh[2] } : null,
  };
}

// ================= Infos GitHub (si le compte est lié) =================
const ghCache = new Map();
async function ghApi(pathname) {
  const token = githubToken();
  if (!token) throw new Error('GitHub non connecté');
  const r = await fetch(`https://api.github.com${pathname}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Quai', 'X-GitHub-Api-Version': '2022-11-28' } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub ${r.status}`);
  return r.json();
}
async function githubInfo(project) {
  const g = await gitInfo(project);
  if (!g?.github) return { available: false, reason: 'no-remote' };
  if (!githubToken()) return { available: false, reason: 'not-connected', repo: g.github };
  const key = `${g.github.owner}/${g.github.repo}@${g.branch}`;
  const hit = ghCache.get(key);
  if (hit && Date.now() - hit.at < 60000) return hit.data;
  const { owner, repo } = g.github;
  const base = `/repos/${enc(owner)}/${enc(repo)}`;
  const info = await ghApi(base).catch(() => null);
  if (!info) return { available: false, reason: 'no-access', repo: g.github };
  // Si la branche locale n'existe pas encore sur GitHub, on montre la branche par défaut
  let pushBranch = g.branch;
  let branch = await ghApi(`${base}/branches/${enc(g.branch)}`).catch(() => null);
  if (!branch) { pushBranch = info.default_branch; branch = await ghApi(`${base}/branches/${enc(pushBranch)}`).catch(() => null); }
  const [runs, pulls] = await Promise.all([
    ghApi(`${base}/actions/runs?branch=${enc(pushBranch)}&per_page=1`).catch(() => null),
    ghApi(`${base}/pulls?state=open&per_page=100`).catch(() => null),
  ]);
  const run = runs?.workflow_runs?.[0];
  const data = {
    available: true,
    repo: { owner, repo, url: info.html_url, private: info.private, defaultBranch: info.default_branch, pushedAt: info.pushed_at, stars: info.stargazers_count },
    localBranchPushed: pushBranch === g.branch,
    lastPush: branch ? { branch: pushBranch, sha: branch.commit.sha, short: branch.commit.sha.slice(0, 7), message: branch.commit.commit.message.split('\n')[0], author: branch.commit.commit.author.name, date: branch.commit.commit.committer.date, url: `${info.html_url}/commit/${branch.commit.sha}` } : null,
    ci: run ? { name: run.name, status: run.status, conclusion: run.conclusion, url: run.html_url, date: run.updated_at } : null,
    pulls: pulls ? { count: pulls.length, mine: pulls.filter((x) => x.user?.login === loadConfig().profile?.login).length, url: `${info.html_url}/pulls` } : null,
  };
  ghCache.set(key, { at: Date.now(), data });
  return data;
}

// ================= Historique des statistiques =================
// Toutes les 10 s : CPU et mémoire de chaque conteneur partagé en cours d'exécution.
// Gardé 24 h, sur cette machine uniquement (fichier privé dans le dossier de config).
const STATS_EVERY = 10000, STATS_KEEP = 24 * 3600 * 1000;
const statsFile = () => path.join(app.getPath('userData'), 'stats-history.json');
let statsHist = {}; // nom du conteneur -> { project, service, pts: [[t, cpu, mem]] }
let statsDirty = false;
function loadStatsHist() {
  try { statsHist = JSON.parse(fs.readFileSync(statsFile(), 'utf8')); } catch { statsHist = {}; }
}
function saveStatsHist() {
  if (!statsDirty) return;
  statsDirty = false;
  try { fs.writeFileSync(statsFile(), JSON.stringify(statsHist), { mode: 0o600 }); } catch { /* disque plein ? on réessaiera */ }
}
async function sampleStats() {
  let list;
  try { list = (await handlers.containers()).filter((c) => c.State === 'running'); } catch { return; }
  const now = Date.now();
  await Promise.all(list.map(async (c) => {
    try {
      const s = await docker('GET', `/containers/${c.Id}/stats?stream=false`);
      const mem = s.memory_stats || {};
      const cache = mem.stats?.inactive_file || mem.stats?.cache || 0;
      const name = nameOf(c);
      const h = statsHist[name] ||= { project: c.Labels?.['com.docker.compose.project'] || null, service: c.Labels?.['com.docker.compose.service'] || null, pts: [] };
      h.pts.push([now, Math.round(cpuPercent(s) * 100) / 100, Math.max(0, (mem.usage || 0) - cache)]);
    } catch { /* conteneur arrêté entre-temps */ }
  }));
  for (const [k, h] of Object.entries(statsHist)) {
    h.pts = h.pts.filter((p) => now - p[0] <= STATS_KEEP);
    if (!h.pts.length) delete statsHist[k];
  }
  statsDirty = true;
}
// Renvoie l'historique sur une période, réduit à ~maxPts points par série (moyenne par tranche)
function statsHistory(rangeMs = 3600000, maxPts = 180) {
  const map = accessMap();
  const now = Date.now(), from = now - Math.min(rangeMs, STATS_KEEP);
  const bucket = Math.max(STATS_EVERY, Math.ceil((now - from) / maxPts));
  const series = [];
  for (const [name, h] of Object.entries(statsHist)) {
    const key = h.project ? `project:${h.project}` : `container:${name}`;
    if (map[key] !== 'allow') continue;
    const pts = h.pts.filter((p) => p[0] >= from);
    if (!pts.length) continue;
    const out = []; let b = null;
    for (const [t, cpu, mem] of pts) {
      const k = Math.floor(t / bucket);
      if (!b || b.k !== k) { if (b) out.push([b.t / b.n, b.cpu / b.n, b.mem / b.n]); b = { k, t: 0, cpu: 0, mem: 0, n: 0 }; }
      b.t += t; b.cpu += cpu; b.mem += mem; b.n++;
    }
    if (b) out.push([b.t / b.n, b.cpu / b.n, b.mem / b.n]);
    const cpus = pts.map((p) => p[1]), mems = pts.map((p) => p[2]);
    series.push({
      name, project: h.project, service: h.service, pts: out,
      cpu: { now: cpus.at(-1), avg: cpus.reduce((a, x) => a + x, 0) / cpus.length, max: Math.max(...cpus) },
      mem: { now: mems.at(-1), avg: mems.reduce((a, x) => a + x, 0) / mems.length, max: Math.max(...mems) },
      last: pts.at(-1)[0],
    });
  }
  return { from, to: now, every: STATS_EVERY, bucket, series };
}

// ================= Bilan de sécurité =================
async function securityReport() {
  const st = security.status();
  let rootless = false, groups = '';
  try { rootless = ((await docker('GET', '/info')).SecurityOptions || []).some((o) => /rootless/.test(o)); } catch { /* moteur arrêté */ }
  groups = await new Promise((r) => execFile('id', ['-nG'], (e, out) => r(e ? '' : out)));
  let perms = null;
  try { perms = (fs.statSync(configPath()).mode & 0o777).toString(8); } catch { /* pas de config */ }
  const signedUpdates = fs.existsSync(path.join(__dirname, 'build', 'release-signing.pub'));
  return [
    { id: 'lock', ok: st.enabled, label: 'Verrou par code', detail: st.enabled ? `Activé, verrouillage auto ${st.idleMinutes ? `après ${st.idleMinutes} min` : 'désactivé'}` : 'Pas de code : quelqu\'un sur ta session peut utiliser Quai.' },
    { id: 'idle', ok: !st.enabled || st.idleMinutes > 0, label: 'Verrouillage automatique', detail: st.enabled && !st.idleMinutes ? 'Désactivé : Quai reste ouvert tant que tu ne le verrouilles pas.' : 'À la veille, au verrouillage de l\'écran et après inactivité.' },
    { id: 'updates', ok: signedUpdates, label: 'Mises à jour signées', detail: signedUpdates ? 'Chaque mise à jour doit être signée par la clé des releases (Ed25519) et correspondre à sa somme SHA-256.' : 'Seule la somme SHA-256 est vérifiée (pas de clé de signature dans cette version).' },
    { id: 'token', ok: canEncrypt() || !loadConfig().profile, label: 'Jeton GitHub chiffré', detail: canEncrypt() ? 'Chiffré par le trousseau du système.' : 'Pas de trousseau disponible : le jeton reste en mémoire seulement.' },
    { id: 'config', ok: !perms || perms === '600', label: 'Config privée', detail: perms ? `Fichier en ${perms}` : 'Pas encore de config' },
    { id: 'packaged', ok: app.isPackaged, label: 'Binaire verrouillé', detail: app.isPackaged ? 'Code en archive, mode Node, NODE_OPTIONS, --inspect et débogage à distance bloqués.' : 'Lancé depuis les sources (mode développeur).' },
    { id: 'docker', ok: rootless, warn: !rootless, label: rootless ? 'Docker sans root (rootless)' : 'Groupe « docker » = accès root', detail: rootless ? 'Le moteur tourne sans droits root : un conteneur ne peut pas prendre la main sur la machine.' : (/\bdocker\b/.test(groups) ? 'Ton utilisateur est dans le groupe docker : tout programme lancé par ta session peut piloter Docker et donc devenir root. Le verrou de Quai ne protège pas contre ça. Solution : Docker rootless.' : 'Accès à Docker via un autre mécanisme.') },
  ];
}

// ================= Journal des actions =================
// Quai note ce qu'il fait lui-même. Les arrêts / suppressions vus dans les événements Docker
// sans action Quai correspondante sont notés « hors de Quai » (terminal, IDE, autre outil).
const recentQuai = new Map(); // cible -> horodatage de la dernière action Quai
function logAction(entry) {
  const c = loadConfig();
  c.journal = [{ t: Date.now(), ...entry }, ...(c.journal || [])].slice(0, 300);
  saveConfig(c);
  sendToUi('journal', true);
}
function quaiDid(targets, action, extra = {}) {
  const now = Date.now();
  for (const t of [].concat(targets)) if (t) recentQuai.set(t, now);
  logAction({ source: 'quai', action, ...extra });
}
const wasQuai = (...targets) => targets.some((t) => t && Date.now() - (recentQuai.get(t) || 0) < 90000);
async function containerMeta(id) {
  try { const c = await docker('GET', `/containers/${enc(id)}/json`); return { name: c.Name.replace(/^\//, ''), project: c.Config.Labels?.['com.docker.compose.project'] || null }; } catch { return { name: id.slice(0, 12), project: null }; }
}
function wrapContainerAction(action, fn) {
  return async (id) => {
    await assertAllowed(id);
    const m = await containerMeta(id);
    quaiDid([m.name, m.project], action, { target: m.name, project: m.project });
    return fn(id);
  };
}

// ================= Mises à jour et nouveautés =================
const updater = createUpdater({ currentVersion: app.getVersion(), isPackaged: app.isPackaged, onProgress: (p) => sendToUi('update-progress', p) });
function changelogSection(version) {
  try {
    const txt = fs.readFileSync(path.join(__dirname, 'CHANGELOG.md'), 'utf8');
    const out = []; let on = false;
    for (const l of txt.split('\n')) {
      if (/^## /.test(l)) { if (on) break; on = l.slice(3).trim() === version; continue; }
      if (on) out.push(l);
    }
    return out.join('\n').trim();
  } catch { return ''; }
}
function whatsNew() {
  const c = loadConfig();
  const v = app.getVersion();
  return { version: v, previous: c.lastSeenVersion || null, isNew: !!c.lastSeenVersion && c.lastSeenVersion !== v, firstRun: !c.lastSeenVersion, notes: changelogSection(v) };
}

// ================= Ajouter un projet Compose depuis un dossier =================
const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];
async function addProject() {
  const r = await dialog.showOpenDialog(win, { title: 'Choisis le dossier d\'un projet Docker Compose', properties: ['openDirectory'] });
  if (r.canceled || !r.filePaths[0]) return null;
  const dir = r.filePaths[0];
  const file = COMPOSE_FILES.map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  if (!file) throw new Error('Aucun fichier compose.yaml / docker-compose.yml dans ce dossier.');
  const json = await new Promise((resolve, reject) => execFile('docker', ['compose', '-f', file, 'config', '--format', 'json'], { cwd: dir, timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, (err, out, errOut) => (err ? reject(new Error((errOut || err.message).trim().split('\n').pop())) : resolve(out))));
  const name = JSON.parse(json).name;
  assertProject(name);
  const c = loadConfig();
  c.projects = { ...(c.projects || {}), [name]: { workingDir: dir, configFiles: [file] } };
  c.access = { ...(c.access || {}), [`project:${name}`]: 'allow' };
  saveConfig(c);
  logAction({ source: 'quai', action: 'project-add', target: name, project: name });
  return { name, dir };
}

// ================= Contrôle d'accès =================
// Chaque projet Compose (ou conteneur isolé) a une décision : 'allow' ou 'lock'.
// Les éléments verrouillés sont filtrés ici, avant d'arriver dans l'interface : Quai fait comme s'ils n'existaient pas.
const nameOf = (c) => (c.Names?.[0] || c.Name || '').replace(/^\//, '');
function accessKey(c) {
  const L = c.Labels || c.Config?.Labels || {};
  const p = L['com.docker.compose.project'];
  return p ? `project:${p}` : `container:${nameOf(c)}`;
}
const accessMap = () => loadConfig().access || {};
const isAllowed = (c, map = accessMap()) => map[accessKey(c)] === 'allow';
const isLockedLabels = (labels, map = accessMap()) => {
  const p = labels?.['com.docker.compose.project'];
  return p ? map[`project:${p}`] !== 'allow' : false;
};
async function assertAllowed(id) {
  assertId(id, 'Conteneur');
  const c = await docker('GET', `/containers/${enc(id)}/json`);
  if (!isAllowed(c)) throw new Error('Ce conteneur est verrouillé : Quai n\'y a pas accès.');
  return c;
}
// Liste tout ce qui existe sur la machine, regroupé, avec la décision actuelle (pour l'écran d'accès)
async function accessItems() {
  const list = await docker('GET', '/containers/json?all=1');
  const map = accessMap();
  const items = {};
  for (const c of list) {
    const key = accessKey(c);
    const L = c.Labels || {};
    const it = items[key] ||= { key, kind: key.startsWith('project:') ? 'project' : 'container', name: key.split(':').slice(1).join(':'), containers: [], decision: map[key] || null, workingDir: L['com.docker.compose.project.working_dir'] || null };
    it.containers.push({ name: nameOf(c), service: L['com.docker.compose.service'] || null, state: c.State, image: c.Image });
  }
  for (const [key, decision] of Object.entries(map)) {
    if (!items[key]) items[key] = { key, kind: key.startsWith('project:') ? 'project' : 'container', name: key.split(':').slice(1).join(':'), containers: [], decision, gone: true };
  }
  return Object.values(items).sort((a, b) => a.name.localeCompare(b.name));
}

// Mémorise les projets Compose vus, pour pouvoir les relancer après un « down »
function rememberProjects(list) {
  const seen = {};
  for (const c of list) {
    const L = c.Labels || {};
    const name = L['com.docker.compose.project'];
    if (!name || seen[name] || !L['com.docker.compose.project.working_dir']) continue;
    seen[name] = {
      workingDir: L['com.docker.compose.project.working_dir'],
      configFiles: (L['com.docker.compose.project.config_files'] || '').split(',').filter(Boolean),
    };
  }
  const cfg = loadConfig();
  cfg.projects = cfg.projects || {};
  let changed = false;
  for (const [k, v] of Object.entries(seen)) {
    if (JSON.stringify(cfg.projects[k]) !== JSON.stringify(v)) { cfg.projects[k] = v; changed = true; }
  }
  if (changed) saveConfig(cfg);
}

// Lance une commande docker compose sur un projet connu et diffuse la sortie
const COMPOSE_ACTIONS = {
  up: ['up', '-d'], build: ['up', '-d', '--build'], stop: ['stop'], down: ['down'], restart: ['restart'], pull: ['pull'],
};
function runCompose(project, action) {
  return new Promise((resolve) => {
    try { assertProject(project); } catch (e) { return resolve({ ok: false, error: e.message }); }
    if (security.isLocked()) return resolve({ ok: false, error: 'Quai est verrouillé' });
    const p = (loadConfig().projects || {})[project];
    if (accessMap()[`project:${project}`] !== 'allow') return resolve({ ok: false, error: 'Projet verrouillé' });
    if (!p || !COMPOSE_ACTIONS[action]) return resolve({ ok: false, error: 'Projet ou action inconnu' });
    if (!fs.existsSync(p.workingDir)) return resolve({ ok: false, error: `Dossier introuvable : ${p.workingDir}` });
    const args = ['compose', '-p', project];
    for (const f of p.configFiles) args.push('-f', f);
    args.push(...COMPOSE_ACTIONS[action]);
    const send = (line) => sendToUi('compose-output', { project, line });
    quaiDid([project], `compose-${action}`, { project, target: project });
    send(`$ docker ${args.join(' ')}`);
    const ch = spawn('docker', args, { cwd: p.workingDir, env: { ...process.env, COMPOSE_ANSI: 'never', COMPOSE_PROGRESS: 'plain' } });
    let buf = '';
    const onData = (d) => { buf += d.toString(); const ls = buf.split(/\r?\n/); buf = ls.pop(); ls.forEach((l) => l.trim() && send(l)); };
    ch.stdout.on('data', onData);
    ch.stderr.on('data', onData);
    ch.on('error', (e) => resolve({ ok: false, error: e.message }));
    ch.on('close', (code) => { if (buf.trim()) send(buf); resolve({ ok: code === 0, code }); });
  });
}
ipcMain.handle('compose', (_e, project, action) => runCompose(project, action));
ipcMain.handle('openFolder', (_e, dir) => {
  // Uniquement le dossier d'un projet partagé
  const allowed = Object.entries(loadConfig().projects || {}).some(([k, p]) => p.workingDir === dir && accessMap()[`project:${k}`] === 'allow');
  if (allowed && fs.existsSync(dir)) shell.openPath(dir);
});
const handlers = {
  // ---------- Verrou ----------
  lockStatus: () => security.status(),
  unlock: (code) => { try { return security.unlock(code); } catch (e) { logAction({ source: 'quai', action: 'unlock-failed' }); throw e; } },
  lockNow: () => { const r = security.lockNow(); if (r) logAction({ source: 'quai', action: 'app-lock' }); return r; },
  lockSet: ({ current, next, idleMinutes }) => security.setCode(current, next, idleMinutes),
  lockRemove: (current) => security.removeCode(current),
  lockIdle: (minutes) => security.setIdle(minutes),
  // ---------- Version et mises à jour ----------
  securityReport: () => securityReport(),
  statsHistory: (rangeMs) => statsHistory(Number(rangeMs) || 3600000),
  appVersion: () => ({ version: app.getVersion(), packaged: app.isPackaged, electron: process.versions.electron }),
  whatsNew: () => whatsNew(),
  markSeen: () => { const c = loadConfig(); c.lastSeenVersion = app.getVersion(); saveConfig(c); return true; },
  checkUpdate: () => updater.check(),
  installUpdate: async () => { const r = await updater.install(); setTimeout(() => { app.isQuitting = true; app.relaunch(); app.exit(0); }, 1200); return r; },
  skipVersion: (v) => { const c = loadConfig(); c.skippedVersion = v; saveConfig(c); return true; },
  updatePrefs: () => ({ skippedVersion: loadConfig().skippedVersion || null }),
  ping: async () => (await dockerRaw('GET', '/_ping')).buf.toString() === 'OK',
  info: () => docker('GET', '/info'),
  version: () => docker('GET', '/version'),
  df: async () => {
    const map = accessMap();
    const d = await docker('GET', '/system/df');
    return { ...d, Containers: (d.Containers || []).filter((c) => isAllowed(c, map)), Volumes: (d.Volumes || []).filter((v) => !isLockedLabels(v.Labels, map)) };
  },

  containers: async () => {
    const map = accessMap();
    const list = (await docker('GET', '/containers/json?all=1')).filter((c) => isAllowed(c, map));
    rememberProjects(list);
    return list;
  },
  projects: () => {
    const map = accessMap();
    return Object.fromEntries(Object.entries(loadConfig().projects || {}).filter(([k]) => map[`project:${k}`] === 'allow'));
  },
  accessItems,
  pendingAccess: async () => (await accessItems()).filter((i) => !i.decision && !i.gone),
  setAccess: (decisions) => {
    for (const [k, v] of Object.entries(decisions)) logAction({ source: 'quai', action: v === 'lock' ? 'access-lock' : 'access-allow', target: k.split(':').slice(1).join(':') });
    const c = loadConfig();
    c.access = { ...(c.access || {}) };
    for (const [k, v] of Object.entries(decisions)) {
      if (v === 'allow' || v === 'lock') c.access[k] = v; else delete c.access[k];
    }
    c.onboarded = true;
    saveConfig(c);
    scheduleTrayUpdate();
    return c.access;
  },
  onboarded: () => !!loadConfig().onboarded,
  forgetProject: (name) => { const c = loadConfig(); delete (c.projects || {})[name]; saveConfig(c); return true; },
  projectLogs: async (project, tail = 300) => {
    if (accessMap()[`project:${project}`] !== 'allow') throw new Error('Projet verrouillé');
    const f = enc(JSON.stringify({ label: [`com.docker.compose.project=${project}`] }));
    const list = await docker('GET', `/containers/json?all=1&filters=${f}`);
    const lines = [];
    await Promise.all(list.map(async (c) => {
      const svc = c.Labels['com.docker.compose.service'] || c.Names[0].replace(/^\//, '');
      const r = await dockerRaw('GET', `/containers/${c.Id}/logs?stdout=1&stderr=1&timestamps=1&tail=${Number(tail)}`);
      for (const l of demuxLogs(r.buf).split('\n')) if (l.trim()) lines.push({ svc, t: l.slice(0, 30), line: l });
    }));
    lines.sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
    return lines.slice(-tail * 2);
  },
  statsAll: async (ids) => {
    const out = {};
    const allowed = new Set((await handlers.containers()).map((c) => c.Id));
    await Promise.all(ids.filter((id) => allowed.has(id)).map(async (id) => {
      try { out[id] = await handlers.stats(id); } catch { /* conteneur arrêté entre-temps */ }
    }));
    return out;
  },
  imageInspect: (id) => assertId(id, 'Image') && docker('GET', `/images/${enc(id)}/json`),
  inspect: (id) => assertAllowed(id),
  start: wrapContainerAction('start', (id) => docker('POST', `/containers/${enc(id)}/start`)),
  stop: wrapContainerAction('stop', (id) => docker('POST', `/containers/${enc(id)}/stop`)),
  restart: wrapContainerAction('restart', (id) => docker('POST', `/containers/${enc(id)}/restart`)),
  pause: wrapContainerAction('pause', (id) => docker('POST', `/containers/${enc(id)}/pause`)),
  unpause: wrapContainerAction('unpause', (id) => docker('POST', `/containers/${enc(id)}/unpause`)),
  remove: wrapContainerAction('remove', (id) => docker('DELETE', `/containers/${enc(id)}?force=1&v=0`)),
  journal: () => {
    const map = accessMap();
    return (loadConfig().journal || []).filter((e) => !e.project || map[`project:${e.project}`] === 'allow').slice(0, 100);
  },
  clearJournal: () => { const c = loadConfig(); c.journal = []; saveConfig(c); return true; },
  addProject: () => addProject(),
  logs: async (id, tail = 500) => {
    await assertAllowed(id);
    const r = await dockerRaw('GET', `/containers/${enc(id)}/logs?stdout=1&stderr=1&timestamps=1&tail=${Number(tail)}`);
    if (r.status >= 400) throw new Error(r.buf.toString());
    return demuxLogs(r.buf);
  },
  stats: async (id) => {
    await assertAllowed(id);
    const s = await docker('GET', `/containers/${enc(id)}/stats?stream=false`);
    const mem = s.memory_stats || {};
    const cache = mem.stats?.inactive_file || mem.stats?.cache || 0;
    let rx = 0, tx = 0;
    for (const n of Object.values(s.networks || {})) { rx += n.rx_bytes; tx += n.tx_bytes; }
    return { cpu: cpuPercent(s), mem: (mem.usage || 0) - cache, memLimit: mem.limit || 0, rx, tx, pids: s.pids_stats?.current || 0 };
  },

  images: () => docker('GET', '/images/json'),
  removeImage: (id) => assertId(id, 'Image') && docker('DELETE', `/images/${enc(id)}?force=1`),
  runImage: async ({ image, name, ports, env }) => {
    assertImage(image);
    if (name) assertId(name, 'Nom');
    for (const p of ports || []) if (!/^\d{1,5}$/.test(String(p.host)) || !/^\d{1,5}$/.test(String(p.container))) throw new Error('Port invalide');
    const ExposedPorts = {}, PortBindings = {};
    for (const p of ports || []) {
      const key = `${p.container}/tcp`;
      ExposedPorts[key] = {};
      PortBindings[key] = [{ HostPort: String(p.host) }];
    }
    const q = name ? `?name=${enc(name)}` : '';
    const c = await docker('POST', `/containers/create${q}`, {
      Image: image, Env: env || [], ExposedPorts, HostConfig: { PortBindings },
    });
    await docker('POST', `/containers/${c.Id}/start`);
    return c.Id;
  },

  volumes: async () => {
    const map = accessMap();
    const v = await docker('GET', '/volumes');
    return { ...v, Volumes: (v.Volumes || []).filter((x) => !isLockedLabels(x.Labels, map)) };
  },
  removeVolume: async (name) => {
    assertId(name, 'Volume');
    const v = await docker('GET', `/volumes/${enc(name)}`);
    if (isLockedLabels(v.Labels)) throw new Error('Volume d\'un projet verrouillé');
    return docker('DELETE', `/volumes/${enc(name)}`);
  },
  networks: async () => { const map = accessMap(); return (await docker('GET', '/networks')).filter((n) => !isLockedLabels(n.Labels, map)); },
  removeNetwork: async (id) => {
    assertId(id, 'Réseau');
    const n = await docker('GET', `/networks/${enc(id)}`);
    if (isLockedLabels(n.Labels)) throw new Error('Réseau d\'un projet verrouillé');
    return docker('DELETE', `/networks/${enc(id)}`);
  },

  prune: async (what) => {
    quaiDid([], `prune-${what}`, { target: what });
    // Conteneurs, volumes et réseaux : on supprime un par un, uniquement ce qui est autorisé
    if (what === 'containers') {
      let freed = 0;
      for (const c of await handlers.containers()) {
        if (c.State === 'running' || c.State === 'paused' || c.State === 'restarting') continue;
        await docker('DELETE', `/containers/${c.Id}`); freed += c.SizeRw || 0;
      }
      return { SpaceReclaimed: freed };
    }
    if (what === 'volumes') {
      const map = accessMap();
      const v = await docker('GET', '/volumes?filters=' + enc('{"dangling":["true"]}'));
      let freed = 0;
      for (const x of v.Volumes || []) {
        if (isLockedLabels(x.Labels, map) || x.Labels?.['com.docker.compose.project']) continue; // seulement les anonymes
        try { await docker('DELETE', `/volumes/${enc(x.Name)}`); } catch { /* en cours d'utilisation */ }
      }
      return { SpaceReclaimed: freed };
    }
    if (what === 'networks') {
      const map = accessMap();
      for (const n of await docker('GET', '/networks')) {
        if (['bridge', 'host', 'none'].includes(n.Name) || isLockedLabels(n.Labels, map)) continue;
        if (Object.keys(n.Containers || {}).length) continue;
        try { await docker('DELETE', `/networks/${n.Id}`); } catch { /* utilisé */ }
      }
      return { SpaceReclaimed: 0 };
    }
    const map = { containers: '/containers/prune', images: '/images/prune?filters=' + enc('{"dangling":["false"]}'), volumes: '/volumes/prune', networks: '/networks/prune', builder: '/build/prune' };
    return docker('POST', map[what]);
  },

  openExternal: (url) => { if (safeExternalUrl(url)) shell.openExternal(url); },
  openTerminal: async (id) => {
    await assertAllowed(id);
    // Ouvre le terminal du système avec un shell dans le conteneur
    const cmd = `docker exec -it ${id.replace(/[^a-zA-Z0-9_.-]/g, '')} sh -c 'command -v bash >/dev/null && exec bash || exec sh'`;
    const terms = [
      ['cosmic-term', ['-e', 'bash', '-c', cmd]],
      ['gnome-terminal', ['--', 'bash', '-c', cmd]],
      ['x-terminal-emulator', ['-e', 'bash', '-c', cmd]],
    ];
    for (const [bin, args] of terms) {
      const found = process.env.PATH.split(':').some((d) => fs.existsSync(path.join(d, bin)));
      if (found) { spawn(bin, args, { detached: true, stdio: 'ignore' }).unref(); return true; }
    }
    throw new Error('Aucun terminal trouvé');
  },

  // ---------- Comptes ----------
  getAccount: () => {
    const c = loadConfig();
    return {
      profile: c.profile || null,
      skipped: !!c.skipped,
      configured: { github: true, google: !!(c.googleClientId && c.googleClientSecret) },
      githubClientId: c.githubClientId || '', googleClientId: c.googleClientId || '',
      hasGoogleSecret: !!c.googleClientSecret,
    };
  },
  saveOAuthConfig: (v) => {
    const c = loadConfig();
    if (v.githubClientId !== undefined) c.githubClientId = v.githubClientId.trim();
    if (v.googleClientId !== undefined) c.googleClientId = v.googleClientId.trim();
    if (v.googleClientSecret) c.googleClientSecret = v.googleClientSecret.trim();
    saveConfig(c);
    return true;
  },
  skipLogin: () => { const c = loadConfig(); c.skipped = true; saveConfig(c); return true; },
  logout: () => { const c = loadConfig(); delete c.profile; delete c.githubToken; c.skipped = false; saveConfig(c); memToken = null; ghCache.clear(); return true; },
  githubStatus: () => ({ connected: !!githubToken(), secure: canEncrypt() }),
  gitInfo: (project) => gitInfo(project),
  githubInfo: (project) => githubInfo(project),

  // Docker Hub : vérifie les identifiants via le moteur (POST /auth). Le mot de passe n'est jamais stocké.
  loginDockerHub: async ({ username, password }) => {
    const r = await docker('POST', '/auth', { username, password, serveraddress: 'https://index.docker.io/v1/' });
    const c = loadConfig();
    c.profile = { provider: 'dockerhub', name: username, login: username, avatar: null };
    c.skipped = false;
    saveConfig(c);
    return { ok: true, status: r && r.Status };
  },

  // GitHub : « device flow » OAuth (il suffit d'un Client ID, pas de secret)
  githubStart: async () => {
    const r = await fetch('https://github.com/login/device/code', {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: ghClientId(), scope: 'read:user repo' }),
    });
    const j = await r.json();
    if (j.error) throw new Error(j.error_description || j.error);
    shell.openExternal(j.verification_uri);
    return j; // { device_code, user_code, verification_uri, interval, expires_in }
  },
  githubPoll: async ({ device_code }) => {
    const c = loadConfig();
    const r = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: ghClientId(), device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
    });
    const j = await r.json();
    if (j.error === 'authorization_pending' || j.error === 'slow_down') return { pending: true, slowDown: j.error === 'slow_down' };
    if (j.error) throw new Error(j.error_description || j.error);
    const u = await (await fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${j.access_token}`, 'User-Agent': 'Quai' } })).json();
    c.profile = { provider: 'github', name: u.name || u.login, login: u.login, avatar: u.avatar_url };
    c.skipped = false;
    saveConfig(c);
    storeGithubToken(j.access_token);
    return { pending: false, profile: c.profile };
  },

  // Google : OAuth « application de bureau » avec redirection loopback + PKCE
  googleLogin: () => new Promise((resolve, reject) => {
    const c = loadConfig();
    if (!c.googleClientId || !c.googleClientSecret) return reject(new Error('Identifiants Google manquants (Réglages → Comptes)'));
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state = crypto.randomBytes(16).toString('hex');
    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/callback') { res.writeHead(404); return res.end(); }
      const done = (msg) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(`<html><body style="font-family:sans-serif;text-align:center;padding:60px">${msg}<br><br>Tu peux fermer cet onglet et revenir dans Quai.</body></html>`); server.close(); clearTimeout(timer); };
      try {
        if (u.searchParams.get('state') !== state) throw new Error('state invalide');
        if (u.searchParams.get('error')) throw new Error(u.searchParams.get('error'));
        const tok = await (await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: c.googleClientId, client_secret: c.googleClientSecret, code: u.searchParams.get('code'), code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirect }),
        })).json();
        if (tok.error) throw new Error(tok.error_description || tok.error);
        const p = await (await fetch('https://openidconnect.googleapis.com/v1/userinfo', { headers: { Authorization: `Bearer ${tok.access_token}` } })).json();
        const cfg = loadConfig();
        cfg.profile = { provider: 'google', name: p.name || p.email, login: p.email, avatar: p.picture };
        cfg.skipped = false;
        saveConfig(cfg);
        done('Connexion réussie ✅');
        if (win) win.focus();
        resolve(cfg.profile);
      } catch (e) { done('Échec de la connexion : ' + String(e.message).replace(/[<>&]/g, '')); reject(e); }
    });
    let redirect;
    const timer = setTimeout(() => { server.close(); reject(new Error('Délai de connexion dépassé')); }, 5 * 60 * 1000);
    server.listen(0, '127.0.0.1', () => {
      redirect = `http://127.0.0.1:${server.address().port}/callback`;
      const url = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
        client_id: c.googleClientId, redirect_uri: redirect, response_type: 'code', scope: 'openid email profile',
        code_challenge: challenge, code_challenge_method: 'S256', state, prompt: 'select_account',
      });
      shell.openExternal(url);
    });
  }),
};

for (const [name, fn] of Object.entries(handlers)) {
  ipcMain.handle(name, async (_e, ...args) => {
    try { return { ok: true, data: await fn(...args) }; }
    catch (e) { return { ok: false, error: e.message || String(e) }; }
  });
}

// Téléchargement d'image avec progression envoyée au rendu
ipcMain.handle('pull', (_e, ref) => new Promise((resolve) => {
  try { assertImage(ref); } catch (e) { return resolve({ ok: false, error: e.message }); }
  let [image, tag] = ref.split(/:(?=[^/]+$)/);
  tag = tag || 'latest';
  const req = http.request({ socketPath: SOCKET, method: 'POST', path: `/images/create?fromImage=${enc(image)}&tag=${enc(tag)}` }, (res) => {
    let buf = '', lastError = null;
    res.on('data', (c) => {
      buf += c.toString();
      const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) {
        try { const j = JSON.parse(l); if (j.error) lastError = j.error; win?.webContents.send('pull-progress', { ref, ...j }); } catch { /* ignore */ }
      }
    });
    res.on('end', () => resolve(res.statusCode < 400 && !lastError ? { ok: true } : { ok: false, error: lastError || `HTTP ${res.statusCode}` }));
  });
  req.on('error', (e) => resolve({ ok: false, error: e.message }));
  req.end();
}));

// ================= Réglages de l'application =================
const appSettings = () => ({ tray: false, autostart: false, ...(loadConfig().appSettings || {}) });
function launchCommand() {
  return app.isPackaged ? `"${process.execPath}"` : `"${process.execPath}" "${app.getAppPath()}"`;
}
function applyAutostart(on) {
  const file = path.join(app.getPath('home'), '.config', 'autostart', 'quai.desktop');
  if (on) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Quai\nExec=${launchCommand()} --hidden\nIcon=quai\nX-GNOME-Autostart-enabled=true\nTerminal=false\n`);
  } else if (fs.existsSync(file)) fs.unlinkSync(file);
}
handlers.getAppSettings = () => appSettings();
handlers.engineLive = () => engineLive;
handlers.setAppSetting = (key, value) => {
  const c = loadConfig();
  c.appSettings = { ...appSettings(), [key]: !!value };
  saveConfig(c);
  if (key === 'autostart') applyAutostart(!!value);
  if (key === 'tray') value ? createTray() : destroyTray();
  return c.appSettings;
};
for (const name of ['getAppSettings', 'setAppSetting', 'engineLive']) {
  ipcMain.handle(name, async (_e, ...args) => {
    try { return { ok: true, data: await handlers[name](...args) }; } catch (e) { return { ok: false, error: e.message }; }
  });
}

// ================= Événements Docker en temps réel =================
let engineLive = false;
function sendToUi(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }
function watchEvents() {
  const f = enc(JSON.stringify({ type: ['container', 'image', 'volume', 'network'] }));
  const retry = () => { if (engineLive) { engineLive = false; sendToUi('engine-live', false); } setTimeout(watchEvents, 3000); };
  const req = http.request({ socketPath: SOCKET, path: `/events?filters=${f}`, method: 'GET' }, (res) => {
    if (res.statusCode >= 400) { res.resume(); return retry(); }
    engineLive = true; sendToUi('engine-live', true);
    let buf = '';
    res.on('data', (d) => {
      buf += d.toString();
      const lines = buf.split('\n'); buf = lines.pop();
      for (const l of lines) {
        let ev; try { ev = JSON.parse(l); } catch { continue; }
        if (/^exec_/.test(ev.Action)) continue; // les healthchecks lancent des exec toutes les secondes
        if (security.isLocked()) continue;
        if (ev.Type === 'container' && !/^(destroy)$/.test(ev.Action)) {
          const key = accessKey({ Labels: ev.Actor?.Attributes, Name: ev.Actor?.Attributes?.name });
          const decision = accessMap()[key];
          if (decision === 'lock') continue; // verrouillé : Quai ne voit rien
          if (!decision) { sendToUi('access-pending', { key }); continue; }
        }
        if (ev.Type === 'container' && ['die', 'destroy', 'create'].includes(ev.Action)) {
          const a = ev.Actor?.Attributes || {};
          const proj = a['com.docker.compose.project'] || null;
          if (!proj || accessMap()[`project:${proj}`] === 'allow') {
            const external = !wasQuai(a.name, proj);
            if (external || ev.Action !== 'create') {
              logAction({ source: external ? 'external' : 'quai-effect', action: `event-${ev.Action}`, target: a.name, project: proj, exitCode: a.exitCode != null ? Number(a.exitCode) : undefined });
            }
          }
        }
        sendToUi('docker-event', { type: ev.Type, action: ev.Action, name: ev.Actor?.Attributes?.name, project: ev.Actor?.Attributes?.['com.docker.compose.project'] });
        scheduleTrayUpdate();
      }
    });
    res.on('end', retry);
    res.on('error', retry);
  });
  req.on('error', retry);
  req.end();
}

// ================= Icône dans la barre système =================
const { Tray, Menu, nativeImage } = require('electron');
let tray = null, trayTimer = null;
function iconPath(size) { return path.join(__dirname, 'build', 'icons', `${size}.png`); }
function createTray() {
  if (tray) return;
  try {
    tray = new Tray(nativeImage.createFromPath(iconPath(32)));
    tray.setToolTip('Quai');
    tray.on('click', showWindow);
    updateTray();
  } catch { tray = null; }
}
function destroyTray() { tray?.destroy(); tray = null; }
function scheduleTrayUpdate() { if (!tray) return; clearTimeout(trayTimer); trayTimer = setTimeout(updateTray, 400); }
async function updateTray() {
  if (!tray) return;
  if (security.isLocked()) {
    tray.setContextMenu(Menu.buildFromTemplate([{ label: '🔒 Quai est verrouillé', enabled: false }, { label: 'Ouvrir Quai', click: showWindow }, { type: 'separator' }, { label: 'Quitter Quai', click: () => { app.isQuitting = true; app.quit(); } }]));
    return;
  }
  let list = [];
  try { list = await handlers.containers(); } catch { /* moteur arrêté */ }
  const running = list.filter((c) => c.State === 'running').length;
  const projects = {};
  for (const c of list) { const p = c.Labels?.['com.docker.compose.project']; if (p) (projects[p] ||= []).push(c); }
  for (const p of Object.keys(handlers.projects())) projects[p] ||= [];
  const items = Object.entries(projects).sort().map(([p, cs]) => {
    const up = cs.filter((c) => c.State === 'running').length;
    return {
      label: `${up === cs.length && up ? '🟢' : up ? '🟠' : '🔴'}  ${p}  (${up}/${cs.length})`,
      submenu: [
        { label: 'Up', click: () => runCompose(p, 'up') },
        { label: 'Stop', enabled: up > 0, click: () => runCompose(p, 'stop') },
        { label: 'Restart', enabled: cs.length > 0, click: () => runCompose(p, 'restart') },
        { type: 'separator' },
        { label: 'Ouvrir dans Quai', click: () => { showWindow(); sendToUi('open-project', p); } },
      ],
    };
  });
  tray.setToolTip(`Quai · ${running} conteneur(s) en cours`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Ouvrir Quai', click: showWindow },
    { type: 'separator' },
    { label: engineLive ? `Moteur actif · ${running}/${list.length} en cours` : 'Moteur Docker arrêté', enabled: false },
    ...(items.length ? [{ type: 'separator' }, ...items] : []),
    { type: 'separator' },
    { label: 'Quitter Quai', click: () => { app.isQuitting = true; app.quit(); } },
  ]));
}

// ================= Fenêtre =================
function showWindow() {
  if (!win || win.isDestroyed()) createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function createWindow(hidden = false) {
  win = new BrowserWindow({
    width: 1320, height: 840, minWidth: 980, minHeight: 620, show: !hidden,
    title: 'Quai', backgroundColor: '#0b1220', autoHideMenuBar: true,
    icon: iconPath(256),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false, devTools: !app.isPackaged, spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Aucune navigation hors de l'interface locale
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('will-redirect', (e) => e.preventDefault());
  // Avec la barre système activée, fermer la fenêtre la cache au lieu de quitter (comme Docker Desktop)
  win.on('close', (e) => {
    if (!app.isQuitting && appSettings().tray && tray) { e.preventDefault(); win.hide(); }
  });
  // Mode test : capture d'écran puis fermeture (QUAI_SCREENSHOT=/chemin.png)
  if (TEST_MODE) {
    win.webContents.once('did-finish-load', () => setTimeout(async () => {
      if (process.env.QUAI_EVAL) await win.webContents.executeJavaScript(process.env.QUAI_EVAL).catch(() => {});
      setTimeout(async () => {
        fs.writeFileSync(process.env.QUAI_SCREENSHOT, (await win.webContents.capturePage()).toPNG());
        app.isQuitting = true;
        app.quit();
      }, 1500);
    }, 2500));
  }
  win.webContents.setWindowOpenHandler(({ url }) => { handlers.openExternal(url); return { action: 'deny' }; });
}

app.setName('Quai');
// Une seule instance : relancer Quai ramène la fenêtre existante
if (!TEST_MODE && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('web-contents-created', (_e, wc) => { wc.on('will-attach-webview', (ev) => ev.preventDefault()); });
  app.whenReady().then(() => {
    // Permissions web : uniquement les notifications et l'écriture dans le presse-papiers
    const allowedPerms = new Set(['notifications', 'clipboard-sanitized-write']);
    session.defaultSession.setPermissionRequestHandler((_wc, perm, cb) => cb(allowedPerms.has(perm)));
    session.defaultSession.setPermissionCheckHandler((_wc, perm) => allowedPerms.has(perm));
    // Verrouillage auto : écran verrouillé, mise en veille, ou inactivité
    powerMonitor.on('lock-screen', () => security.lockNow());
    powerMonitor.on('suspend', () => security.lockNow());
    setInterval(() => {
      const st = security.status();
      if (st.enabled && !st.locked && st.idleMinutes > 0 && powerMonitor.getSystemIdleTime() >= st.idleMinutes * 60) security.lockNow();
    }, 30000);
    loadStatsHist();
    sampleStats();
    setInterval(sampleStats, STATS_EVERY);
    setInterval(saveStatsHist, 120000);
    app.on('before-quit', saveStatsHist);
    const s = appSettings();
    if (s.tray) createTray();
    createWindow(process.argv.includes('--hidden') && !!tray);
    watchEvents();
  });
  app.on('before-quit', () => { app.isQuitting = true; });
  app.on('window-all-closed', () => { if (!tray) app.quit(); });
}
