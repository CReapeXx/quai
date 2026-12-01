// Quai — interface graphique locale pour le moteur Docker
const { app, BrowserWindow, ipcMain, shell } = require('electron');
app.commandLine.appendSwitch('class', 'quai');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

const SOCKET = process.env.DOCKER_SOCKET || '/var/run/docker.sock';
let win;

// ---------- Config (identifiants OAuth + profil) ----------
const configPath = () => path.join(app.getPath('userData'), 'config.json');
function loadConfig() {
  try { return JSON.parse(fs.readFileSync(configPath(), 'utf8')); } catch { return {}; }
}
function saveConfig(cfg) {
  fs.mkdirSync(path.dirname(configPath()), { recursive: true });
  fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), { mode: 0o600 });
}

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
    const p = (loadConfig().projects || {})[project];
    if (!p || !COMPOSE_ACTIONS[action]) return resolve({ ok: false, error: 'Projet ou action inconnu' });
    if (!fs.existsSync(p.workingDir)) return resolve({ ok: false, error: `Dossier introuvable : ${p.workingDir}` });
    const args = ['compose', '-p', project];
    for (const f of p.configFiles) args.push('-f', f);
    args.push(...COMPOSE_ACTIONS[action]);
    const send = (line) => sendToUi('compose-output', { project, line });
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
ipcMain.handle('openFolder', (_e, dir) => { if (fs.existsSync(dir)) shell.openPath(dir); });
const handlers = {
  ping: async () => (await dockerRaw('GET', '/_ping')).buf.toString() === 'OK',
  info: () => docker('GET', '/info'),
  version: () => docker('GET', '/version'),
  df: () => docker('GET', '/system/df'),

  containers: async () => {
    const list = await docker('GET', '/containers/json?all=1');
    rememberProjects(list);
    return list;
  },
  projects: () => loadConfig().projects || {},
  forgetProject: (name) => { const c = loadConfig(); delete (c.projects || {})[name]; saveConfig(c); return true; },
  projectLogs: async (project, tail = 300) => {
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
    await Promise.all(ids.map(async (id) => {
      try { out[id] = await handlers.stats(id); } catch { /* conteneur arrêté entre-temps */ }
    }));
    return out;
  },
  imageInspect: (id) => docker('GET', `/images/${enc(id)}/json`),
  inspect: (id) => docker('GET', `/containers/${enc(id)}/json`),
  start: (id) => docker('POST', `/containers/${enc(id)}/start`),
  stop: (id) => docker('POST', `/containers/${enc(id)}/stop`),
  restart: (id) => docker('POST', `/containers/${enc(id)}/restart`),
  pause: (id) => docker('POST', `/containers/${enc(id)}/pause`),
  unpause: (id) => docker('POST', `/containers/${enc(id)}/unpause`),
  remove: (id) => docker('DELETE', `/containers/${enc(id)}?force=1&v=0`),
  logs: async (id, tail = 500) => {
    const r = await dockerRaw('GET', `/containers/${enc(id)}/logs?stdout=1&stderr=1&timestamps=1&tail=${Number(tail)}`);
    if (r.status >= 400) throw new Error(r.buf.toString());
    return demuxLogs(r.buf);
  },
  stats: async (id) => {
    const s = await docker('GET', `/containers/${enc(id)}/stats?stream=false`);
    const mem = s.memory_stats || {};
    const cache = mem.stats?.inactive_file || mem.stats?.cache || 0;
    let rx = 0, tx = 0;
    for (const n of Object.values(s.networks || {})) { rx += n.rx_bytes; tx += n.tx_bytes; }
    return { cpu: cpuPercent(s), mem: (mem.usage || 0) - cache, memLimit: mem.limit || 0, rx, tx, pids: s.pids_stats?.current || 0 };
  },

  images: () => docker('GET', '/images/json'),
  removeImage: (id) => docker('DELETE', `/images/${enc(id)}?force=1`),
  runImage: async ({ image, name, ports, env }) => {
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

  volumes: () => docker('GET', '/volumes'),
  removeVolume: (name) => docker('DELETE', `/volumes/${enc(name)}`),
  networks: () => docker('GET', '/networks'),
  removeNetwork: (id) => docker('DELETE', `/networks/${enc(id)}`),

  prune: async (what) => {
    const map = { containers: '/containers/prune', images: '/images/prune?filters=' + enc('{"dangling":["false"]}'), volumes: '/volumes/prune', networks: '/networks/prune', builder: '/build/prune' };
    return docker('POST', map[what]);
  },

  openExternal: (url) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
  },
  openTerminal: (id) => {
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
      configured: { github: !!c.githubClientId, google: !!(c.googleClientId && c.googleClientSecret) },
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
  logout: () => { const c = loadConfig(); delete c.profile; c.skipped = false; saveConfig(c); return true; },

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
    const c = loadConfig();
    if (!c.githubClientId) throw new Error('Client ID GitHub manquant (Réglages → Comptes)');
    const r = await fetch('https://github.com/login/device/code', {
      method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.githubClientId, scope: 'read:user' }),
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
      body: new URLSearchParams({ client_id: c.githubClientId, device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
    });
    const j = await r.json();
    if (j.error === 'authorization_pending' || j.error === 'slow_down') return { pending: true, slowDown: j.error === 'slow_down' };
    if (j.error) throw new Error(j.error_description || j.error);
    const u = await (await fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${j.access_token}`, 'User-Agent': 'Quai' } })).json();
    c.profile = { provider: 'github', name: u.name || u.login, login: u.login, avatar: u.avatar_url };
    c.skipped = false;
    saveConfig(c);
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
  let list = [];
  try { list = await docker('GET', '/containers/json?all=1'); } catch { /* moteur arrêté */ }
  const running = list.filter((c) => c.State === 'running').length;
  const projects = {};
  for (const c of list) { const p = c.Labels?.['com.docker.compose.project']; if (p) (projects[p] ||= []).push(c); }
  for (const p of Object.keys(loadConfig().projects || {})) projects[p] ||= [];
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
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  // Avec la barre système activée, fermer la fenêtre la cache au lieu de quitter (comme Docker Desktop)
  win.on('close', (e) => {
    if (!app.isQuitting && appSettings().tray && tray) { e.preventDefault(); win.hide(); }
  });
  // Mode test : capture d'écran puis fermeture (QUAI_SCREENSHOT=/chemin.png)
  if (process.env.QUAI_SCREENSHOT) {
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
if (!process.env.QUAI_SCREENSHOT && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.whenReady().then(() => {
    const s = appSettings();
    if (s.tray) createTray();
    createWindow(process.argv.includes('--hidden') && !!tray);
    watchEvents();
  });
  app.on('before-quit', () => { app.isQuitting = true; });
  app.on('window-all-closed', () => { if (!tray) app.quit(); });
}
