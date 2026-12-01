/* global quai, icon, BRANDS */
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const api = (name, ...a) => quai.call(name, ...a);
const LOGO_IMG = (cls) => `<img class="${cls}" src="../build/icons/128.png" alt="">`;

const S = {
  view: 'containers', // containers | images | volumes | networks | system | project | container
  search: '', filter: localStorage.getItem('filter') || 'all',
  closedGroups: new Set(JSON.parse(localStorage.getItem('closedGroups') || '[]')),
  containers: [], images: [], volumes: [], networks: [], df: null, info: null, version: null, projects: {},
  stats: {}, detail: null, project: null, projectTab: 'services',
  account: null, pulling: null, loaded: false, prev: new Map(),
  git: {}, gh: {}, gitAt: {}, access: [], pending: [], dismissed: new Set(), github: { connected: false },
};

// ================= Utilitaires =================
function bytes(n) {
  if (n === undefined || n === null || Number.isNaN(n)) return '—';
  const u = ['o', 'Ko', 'Mo', 'Go', 'To']; let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}
function ago(sec) {
  const d = Date.now() / 1000 - sec;
  if (d < 60) return "à l'instant";
  if (d < 3600) return `il y a ${Math.floor(d / 60)} min`;
  if (d < 86400) return `il y a ${Math.floor(d / 3600)} h`;
  if (d < 86400 * 30) return `il y a ${Math.floor(d / 86400)} j`;
  return `il y a ${Math.floor(d / 86400 / 30)} mois`;
}
const cname = (c) => (c.Names?.[0] || c.Id.slice(0, 12)).replace(/^\//, '');
const short = (id) => String(id).replace(/^sha256:/, '').slice(0, 12);
const proj = (c) => c.Labels?.['com.docker.compose.project'];
const svc = (c) => c.Labels?.['com.docker.compose.service'];
const matches = (...f) => !S.search || f.some((x) => String(x || '').toLowerCase().includes(S.search));
const SVC_COLORS = ['#5b9dff', '#4fd1a5', '#f5b14c', '#e879c6', '#a78bfa', '#5ad3e8', '#ff8a65', '#c3e86b'];
const svcColor = (name) => SVC_COLORS[[...String(name)].reduce((a, ch) => a + ch.charCodeAt(0), 0) % SVC_COLORS.length];

// Statut identique à « docker compose ps » : Running / Healthy / Starting / Unhealthy / Created / Exited (code) / Paused / Restarting / Dead
function cstate(c) {
  const s = c.State, st = c.Status || '';
  if (s === 'running') {
    if (/\(unhealthy\)/.test(st)) return { label: 'Unhealthy', cls: 'bad' };
    if (/health: starting/.test(st)) return { label: 'Starting', cls: 'warn' };
    if (/\(healthy\)/.test(st)) return { label: 'Healthy', cls: 'ok live' };
    return { label: 'Running', cls: 'ok live' };
  }
  if (s === 'exited') {
    const code = (st.match(/Exited \((-?\d+)\)/) || [])[1];
    return { label: `Exited (${code ?? '?'})`, cls: 'bad', code: Number(code) };
  }
  return ({
    created: { label: 'Created', cls: 'idle' }, paused: { label: 'Paused', cls: 'warn' }, restarting: { label: 'Restarting', cls: 'warn' },
    dead: { label: 'Dead', cls: 'bad' }, removing: { label: 'Removing', cls: 'warn' },
  })[s] || { label: s, cls: 'idle' };
}
function cstateInspect(c) {
  const st = c.State;
  const h = st.Health?.Status;
  const statusStr = st.Status === 'running' ? `Up ${h ? `(${h === 'starting' ? 'health: starting' : h})` : ''}` : st.Status === 'exited' ? `Exited (${st.ExitCode})` : '';
  return cstate({ State: st.Status, Status: statusStr });
}
// Statut d'un projet, résumé comme « docker compose ls » mais en couleur
function groupState(cs) {
  if (!cs.length) return { label: 'Down', cls: 'bad' };
  const n = cs.length, run = cs.filter((c) => c.State === 'running').length;
  const anyBad = cs.some((c) => cstate(c).cls === 'bad');
  if (cs.every((c) => c.State === 'created')) return { label: `Created (${n})`, cls: 'idle' };
  if (run === n) return { label: `Running (${run}/${n})`, cls: anyBad ? 'bad' : cs.some((c) => cstate(c).cls === 'warn') ? 'warn' : 'ok live' };
  if (run === 0) return { label: `Exited (${n})`, cls: 'bad' };
  return { label: `Running (${run}/${n})`, cls: anyBad ? 'bad' : 'warn' };
}
const pill = (s) => `<span class="pill ${s.cls}">${esc(s.label)}</span>`;

function toast(msg, error = false) {
  const t = document.createElement('div');
  t.className = 'toast' + (error ? ' error' : '');
  t.innerHTML = icon(error ? 'alert' : 'check') + `<span>${esc(msg)}</span>`;
  $('#toasts').appendChild(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 250); }, error ? 6000 : 2800);
}
async function act(fn, okMsg) {
  try { const r = await fn(); if (okMsg) toast(okMsg); await refresh(); return r ?? true; }
  catch (e) { toast(e.message, true); return null; }
}
function modal(html, { wide = false, onClose } = {}) {
  const root = $('#modalRoot');
  if (document.querySelector('.lockscreen')) return { el: document.createElement('div'), close() {} };
  root.innerHTML = `<div class="backdrop"><div class="modal ${wide ? 'wide' : ''}">${html}</div></div>`;
  const close = () => { root.innerHTML = ''; onClose?.(); };
  root.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  $('.backdrop', root).addEventListener('mousedown', (e) => { if (e.target.classList.contains('backdrop')) close(); });
  return { el: $('.modal', root), close };
}
function confirmBox(title, text, danger = 'Supprimer') {
  return new Promise((resolve) => {
    let answered = false;
    const m = modal(`<header>${icon('alert')}<h3>${esc(title)}</h3><button class="icon-btn" data-close>${icon('x')}</button></header>
      <div class="body"><div>${text}</div></div>
      <footer><button class="btn" data-close>Annuler</button><button class="btn danger solid" id="ok">${esc(danger)}</button></footer>`,
    { onClose: () => { if (!answered) resolve(false); } });
    $('#ok', m.el).onclick = () => { answered = true; m.close(); resolve(true); };
    $('#ok', m.el).focus();
  });
}

// ================= Données =================
async function refresh() {
  try {
    const [containers, images, vols, projects] = await Promise.all([api('containers'), api('images'), api('volumes'), api('projects')]);
    S.containers = containers; S.images = images; S.volumes = vols.Volumes || []; S.projects = projects;
    if (S.view === 'networks') S.networks = await api('networks');
    if (S.view === 'system' || S.view === 'volumes') S.df = await api('df');
    if (S.view === 'access') S.access = await api('accessItems');
    if (S.view === 'system' || S.view === 'project') await loadJournal();
    if (S.view === 'system') S.secReport = await api('securityReport').catch(() => null);
    if (S.view === 'stats') { await loadJournal(); await loadStats(); }
    if (S.view === 'containers' || S.view === 'project') loadSparks();
    checkPending();
    loadGitAll();
    setEngine(true);
    notifyChanges();
  } catch (e) {
    setEngine(false, e.message);
  }
  S.loaded = true;
  const run = S.containers.filter((c) => c.State === 'running').length;
  $('#countContainers').textContent = `${run}/${S.containers.length}`;
  $('#countImages').textContent = S.images.length;
  $('#countVolumes').textContent = S.volumes.length;
  api('accessItems').then((a) => { const n = a.filter((i) => i.decision === 'lock').length; $('#countLocked').textContent = n ? `${n}` : ''; if (S.view !== 'access') S.access = a; }).catch(() => {});
  renderProjectNav();
  if (S.view !== 'container' && !(S.view === 'project' && S.projectTab === 'logs')) render();
}
async function refreshStats() {
  if (!['containers', 'project'].includes(S.view) || document.hidden) return;
  const ids = S.containers.filter((c) => c.State === 'running' && (S.view !== 'project' || proj(c) === S.project)).map((c) => c.Id);
  if (!ids.length) return;
  try { S.stats = await api('statsAll', ids); } catch { return; }
  document.querySelectorAll('[data-stat]').forEach((el) => {
    const s = S.stats[el.dataset.id];
    if (s) el.innerHTML = el.dataset.stat === 'cpu' ? meterCpu(s) : meterMem(s);
  });
}
function setEngine(on, err) {
  const el = $('#engine');
  el.className = 'engine ' + (on ? 'on' : 'off');
  $('#engineText').innerHTML = on ? `Moteur actif${S.live ? ' <span class="live-tag">temps réel</span>' : ''}` : /EACCES/.test(err || '') ? 'Accès refusé au socket' : 'Moteur arrêté';
  $('#engineSub').textContent = on && S.info ? `Docker ${S.version?.Version || ''} · ${S.info.NCPU} CPU · ${bytes(S.info.MemTotal)}` : on ? '' : 'sudo systemctl start docker';
}

// Notifications système quand un conteneur plante ou devient « unhealthy »
function notifyChanges() {
  const notifOn = localStorage.getItem('notif') !== 'off';
  for (const c of S.containers) {
    const now = cstate(c), before = S.prev.get(c.Id);
    if (S.loaded && before && before.label !== now.label && notifOn) {
      const crashed = c.State === 'exited' && before.cls.startsWith('ok') && ![0, 130, 137, 143].includes(now.code);
      const unhealthy = now.label === 'Unhealthy';
      if (crashed || unhealthy) {
        new Notification(`Quai · ${cname(c)}`, { body: crashed ? `Le conteneur s'est arrêté : ${now.label}` : 'Le healthcheck échoue (Unhealthy)', icon: '../build/icons/128.png' });
      }
    }
    S.prev.set(c.Id, now);
  }
}

// ================= Navigation =================
function go(view, extra = {}) {
  S.view = view;
  Object.assign(S, extra);
  if (view !== 'container') { S.detail = null; clearInterval(detailTimer); }
  if (view !== 'project') clearInterval(projectLogTimer);
  const main = $('#main');
  main.scrollTop = 0;
  main.classList.add('enter');
  clearTimeout(go.t); go.t = setTimeout(() => main.classList.remove('enter'), 250);
  render();
  refresh();
}
function render() {
  document.querySelectorAll('.sidebar a[data-page]').forEach((a) => a.classList.toggle('active', a.dataset.page === S.view));
  document.querySelectorAll('#projectNav a').forEach((a) => a.classList.toggle('active', S.view === 'project' && a.dataset.project === S.project));
  if (S.view === 'container') return;
  const main = $('#main');
  const scroll = main.scrollTop;
  const pages = { containers: pageContainers, images: pageImages, volumes: pageVolumes, networks: pageNetworks, system: pageSystem, project: pageProject, access: pageAccess, stats: pageStats };
  CHARTS.clear();
  main.innerHTML = (pages[S.view] || pageContainers)();
  main.scrollTop = scroll;
  drawCharts();
  if (S.view === 'images') drawPull();
  if (S.view === 'project' && S.projectTab === 'logs') startProjectLogs();
}
function allProjectNames() {
  const names = new Set(Object.keys(S.projects));
  S.containers.forEach((c) => proj(c) && names.add(proj(c)));
  return [...names].sort();
}
function renderProjectNav() {
  const names = allProjectNames();
  const colors = { ok: 'var(--green)', bad: 'var(--red)', warn: 'var(--amber)', idle: 'var(--dim)' };
  $('#projectNav').innerHTML = names.length ? names.map((p) => {
    const st = groupState(S.containers.filter((c) => proj(c) === p));
    return `<a data-project="${esc(p)}" class="${S.view === 'project' && S.project === p ? 'active' : ''}" title="${esc(p)} · ${esc(st.label)}"><span class="pdot" style="background:${colors[st.cls.split(' ')[0]]}"></span><em>${esc(p)}</em></a>`;
  }).join('') : '<div class="empty-nav">Aucun projet</div>';
}

// ================= Briques d'affichage =================
function head(title, desc, actions = '') {
  return `<div class="page-head"><div><h1>${title}</h1><p>${desc}</p></div><div class="actions">${actions}</div></div>`;
}
function empty(ic, title, text) { return `<div class="empty">${icon(ic)}<h3>${title}</h3><div>${text}</div></div>`; }
function meterCpu(s) { return `<div class="meter"><span>${s.cpu.toFixed(1)} %</span><div class="track"><span style="width:${Math.min(100, s.cpu)}%"></span></div></div>`; }
function meterMem(s) { return `<div class="meter mem"><span>${bytes(s.mem)}</span><div class="track"><span style="width:${s.memLimit ? Math.min(100, (s.mem / s.memLimit) * 100 * 4) : 0}%"></span></div></div>`; }
function statCell(c, kind) {
  if (c.State !== 'running') return '<span class="muted">—</span>';
  const s = S.stats[c.Id];
  const spark = kind === 'cpu' ? `<span class="spark-cell" data-spark="${esc(cname(c))}" title="CPU sur 15 min">${sparkHtml(S.spark[cname(c)], 'var(--accent-hover)')}</span>` : '';
  return `<div class="stat-cell"><span data-stat="${kind}" data-id="${c.Id}">${s ? (kind === 'cpu' ? meterCpu(s) : meterMem(s)) : '<span class="muted">…</span>'}</span>${spark}</div>`;
}
function portsHtml(c) {
  const seen = new Set();
  return (c.Ports || []).filter((p) => p.PublicPort && !seen.has(p.PublicPort) && seen.add(p.PublicPort))
    .map((p) => `<a class="port" data-action="open-port" data-port="${p.PublicPort}" title="Ouvrir http://localhost:${p.PublicPort}">${p.PublicPort}:${p.PrivatePort}${icon('external')}</a>`).join('') || '<span class="muted">—</span>';
}
function containerActions(c) {
  const running = c.State === 'running';
  return `<div class="row-actions">
    ${running
      ? `<button class="icon-btn" data-action="stop" data-id="${c.Id}" title="Arrêter">${icon('stop')}</button>`
      : `<button class="icon-btn go" data-action="start" data-id="${c.Id}" title="Démarrer">${icon('play')}</button>`}
    <button class="icon-btn" data-action="restart" data-id="${c.Id}" title="Redémarrer">${icon('restart')}</button>
    <button class="icon-btn" data-action="detail" data-id="${c.Id}" data-tab="logs" title="Logs">${icon('logs')}</button>
    ${running ? `<button class="icon-btn" data-action="terminal" data-id="${c.Id}" title="Ouvrir un terminal">${icon('terminal')}</button>` : ''}
    <button class="icon-btn del" data-action="remove" data-id="${c.Id}" data-name="${esc(cname(c))}" title="Supprimer">${icon('trash')}</button>
  </div>`;
}
function containerRow(c, child = false) {
  const st = cstate(c);
  const ico = st.cls.startsWith('ok') ? '' : st.cls === 'bad' ? 'bad' : 'off';
  const label = child && svc(c) ? svc(c) : cname(c);
  return `<tr class="${child ? 'child' : ''}">
    <td><div class="name-cell"><div class="ctr-ico ${ico}">${icon('box')}</div><div style="min-width:0">
      <div class="title link" data-action="detail" data-id="${c.Id}" title="${esc(cname(c))}">${esc(label)}</div>
      <div class="sub"><span class="mono">${short(c.Id)}</span> · ${ago(c.Created)}</div></div></div></td>
    <td class="mono">${esc(c.Image.length > 36 ? short(c.Image) : c.Image)}</td>
    <td>${pill(st)}<div class="status-sub">${esc(c.Status)}</div></td>
    <td>${portsHtml(c)}</td>
    <td>${statCell(c, 'cpu')}</td>
    <td>${statCell(c, 'mem')}</td>
    <td>${containerActions(c)}</td>
  </tr>`;
}
function projectActions(p, cs) {
  const running = cs.filter((c) => c.State === 'running').length;
  const known = !!S.projects[p];
  if (!cs.length) {
    return `<div class="row-actions">
      ${known ? `<button class="icon-btn go" data-action="compose" data-project="${esc(p)}" data-op="up" title="docker compose up -d">${icon('play')}</button>` : ''}
      <button class="icon-btn del" data-action="forget" data-project="${esc(p)}" title="Retirer de la liste">${icon('x')}</button></div>`;
  }
  return `<div class="row-actions">
    ${running === cs.length
      ? `<button class="icon-btn" data-action="compose" data-project="${esc(p)}" data-op="stop" title="docker compose stop">${icon('stop')}</button>`
      : `<button class="icon-btn go" data-action="compose" data-project="${esc(p)}" data-op="up" title="docker compose up -d">${icon('play')}</button>`}
    <button class="icon-btn" data-action="compose" data-project="${esc(p)}" data-op="restart" title="docker compose restart">${icon('restart')}</button>
    <button class="icon-btn" data-action="open-project" data-project="${esc(p)}" data-tab="logs" title="Logs du projet">${icon('logs')}</button>
    <button class="icon-btn del" data-action="compose" data-project="${esc(p)}" data-op="down" title="Down : arrête et supprime les conteneurs (docker compose down)">${icon('power')}</button>
  </div>`;
}
const TABLE_HEAD = '<colgroup><col style="width:25%"><col style="width:16%"><col style="width:17%"><col style="width:14%"><col style="width:10%"><col style="width:12%"><col style="width:168px"></colgroup><thead><tr><th>Nom</th><th>Image</th><th>Statut</th><th>Ports</th><th>CPU</th><th>Mémoire</th><th style="text-align:right">Actions</th></tr></thead>';

// ================= Page Conteneurs =================
function pageContainers() {
  let list = S.containers.filter((c) => matches(cname(c), c.Image, c.Id, proj(c), svc(c)));
  if (S.filter === 'running') list = list.filter((c) => c.State === 'running');
  if (S.filter === 'stopped') list = list.filter((c) => c.State !== 'running');
  const running = S.containers.filter((c) => c.State === 'running').length;
  // « En erreur » = vrais plantages (un arrêt normal donne 0, 130, 137 ou 143)
  const failing = S.containers.filter((c) => { const s = cstate(c); return s.cls === 'bad' && ![0, 130, 137, 143].includes(s.code); }).length;
  const projNames = allProjectNames();
  const top = head('Conteneurs', 'Tout ce qui tourne (ou pas) sur ton moteur Docker.', `<button class="btn" data-action="add-project">${icon('plus')}Ajouter un projet</button><button class="btn" data-action="prune" data-what="containers">${icon('broom')}Nettoyer les arrêtés</button>`)
    + `<div class="cards">
      <div class="card accent"><div class="k">${icon('play')}En cours</div><div class="v">${running}<small>/ ${S.containers.length}</small></div></div>
      <div class="card"><div class="k">${icon('alert')}En erreur</div><div class="v" style="color:${failing ? 'var(--red)' : 'inherit'}">${failing}</div></div>
      <div class="card"><div class="k">${icon('stack')}Projets Compose</div><div class="v">${projNames.length}</div></div>
      <div class="card"><div class="k">${icon('layers')}Images</div><div class="v">${S.images.length}</div></div>
    </div>
    <div class="toolbar"><div class="seg">${[['all', 'Tous'], ['running', 'En cours'], ['stopped', 'Arrêtés']].map(([k, l]) => `<button data-action="filter" data-f="${k}" class="${S.filter === k ? 'active' : ''}">${l}</button>`).join('')}</div>
      <div class="grow"></div><span class="muted">${list.length} conteneur(s)</span></div>`;

  // Projets : ceux qui ont des conteneurs + ceux connus mais « down »
  const groups = new Map(); const solo = [];
  for (const c of list) { const p = proj(c); if (p) { if (!groups.has(p)) groups.set(p, []); groups.get(p).push(c); } else solo.push(c); }
  if (S.filter !== 'running') for (const p of Object.keys(S.projects)) if (!groups.has(p) && !S.containers.some((c) => proj(c) === p) && matches(p)) groups.set(p, []);

  if (!groups.size && !solo.length) {
    return top + (S.containers.length ? empty('search', 'Aucun résultat', 'Rien ne correspond au filtre.') : empty('box', 'Aucun conteneur', 'Lance un projet avec <code>docker compose up -d</code> ou une image depuis <a data-goto="images">Images</a>.'));
  }
  let rows = '';
  for (const [p, cs] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    const all = S.containers.filter((c) => proj(c) === p);
    const st = groupState(all);
    const open = cs.length && (!S.closedGroups.has(p) || !!S.search);
    rows += `<tr class="group ${open ? 'open' : ''} ${cs.length ? '' : 'down'}" data-action="toggle-group" data-group="${esc(p)}">
      <td><div class="name-cell"><span class="chev">${cs.length ? icon('chevron') : '<span style="width:16px"></span>'}</span><div class="ctr-ico proj">${icon('stack')}</div><div style="min-width:0">
        <div class="title link" data-action="open-project" data-project="${esc(p)}">${esc(p)}</div>
        <div class="sub">${all.length ? all.map((c) => `<span class="svc-chip" style="--c:${c.State === 'running' ? 'var(--green)' : cstate(c).cls === 'bad' ? 'var(--red)' : 'var(--dim)'}">${esc(svc(c) || cname(c))}</span>`).join('') : 'docker compose down — aucun conteneur'}</div></div></div></td>
      <td>${S.git[p] ? `<span class="git-chip" title="${esc(S.git[p].commit?.subject || '')}">${icon('branch')}${esc(S.git[p].branch)}${S.git[p].commit ? ` · <span class="mono">${esc(S.git[p].commit.short)}</span>` : ''}</span>` : '<span class="muted">Compose</span>'}</td><td>${pill(st)}</td><td></td><td></td><td></td>
      <td>${projectActions(p, all)}</td></tr>`;
    if (open) rows += cs.sort((a, b) => (svc(a) || '').localeCompare(svc(b) || '')).map((c) => containerRow(c, true)).join('');
  }
  rows += solo.map((c) => containerRow(c)).join('');
  return top + `<div class="table-wrap"><table class="table fixed">${TABLE_HEAD}<tbody>${rows}</tbody></table></div>`;
}

// ================= Page Projet Compose =================
function pageProject() {
  const p = S.project;
  const cs = S.containers.filter((c) => proj(c) === p).sort((a, b) => (svc(a) || '').localeCompare(svc(b) || ''));
  const info = S.projects[p];
  const st = groupState(cs);
  const running = cs.filter((c) => c.State === 'running').length;
  const btn = (op, ic, label, cls = '') => `<button class="btn ${cls}" data-action="compose" data-project="${esc(p)}" data-op="${op}" ${info ? '' : 'disabled title="Dossier du projet inconnu"'}>${icon(ic)}${label}</button>`;
  let html = `<a class="back" data-goto="containers">${icon('back')}Conteneurs</a>
    <div class="detail-head"><div class="ctr-ico proj">${icon('stack')}</div><div>
      <h1>${esc(p)}</h1>
      <div class="meta">${pill(st)}${info ? `<a class="path" data-action="open-folder" data-dir="${esc(info.workingDir)}" title="Ouvrir le dossier">${icon('folder')}${esc(info.workingDir)}</a>` : ''}</div></div>
      <div class="actions">
        ${running === cs.length && cs.length ? btn('stop', 'stop', 'Stop') : btn('up', 'play', 'Up', 'green')}
        ${btn('restart', 'restart', 'Restart')}
        ${btn('build', 'hammer', 'Rebuild')}
        ${btn('down', 'power', 'Down', 'danger')}
      </div></div>
    ${gitCard(p)}
    <div class="tabs">${[['services', 'box', `Services (${cs.length})`], ['logs', 'logs', 'Logs']].map(([k, ic, l]) => `<button data-action="project-tab" data-tab="${k}" class="${S.projectTab === k ? 'active' : ''}">${icon(ic)}${l}</button>`).join('')}</div>`;
  if (S.projectTab === 'logs') {
    return html + `<div class="toolbar"><label class="toggle"><input type="checkbox" id="follow" checked><span class="sw"></span>Suivre</label>
      <div class="grow"></div>${cs.map((c) => `<span class="svc-chip" style="--c:${svcColor(svc(c))}">${esc(svc(c))}</span>`).join('')}
      <button class="btn" data-action="copy-logs">${icon('copy')}Copier</button></div><div class="logs" id="logs">Chargement…</div>`;
  }
  const recent = (S.journal || []).filter((e) => e.project === p || e.target === p).slice(0, 6);
  const journal = `<div class="section-title">${icon('history')} Dernières actions sur ce projet</div>${journalHtml(recent, { compact: true })}`;
  if (!cs.length) return html + empty('power', 'Projet arrêté (down)', info ? 'Les conteneurs ont été supprimés. Clique sur <b>Up</b> pour les recréer.' : 'Aucun conteneur.') + journal;
  return html + `<div class="table-wrap"><table class="table fixed">${TABLE_HEAD}<tbody>${cs.map((c) => containerRow(c)).join('')}</tbody></table></div>` + journal;
}
let projectLogTimer = null;
function startProjectLogs() {
  clearInterval(projectLogTimer);
  const load = async (first) => {
    const el = $('#logs'); if (!el || S.view !== 'project' || S.projectTab !== 'logs') return clearInterval(projectLogTimer);
    try {
      const lines = await api('projectLogs', S.project, 300);
      el.innerHTML = lines.length ? lines.map((l) => `<span class="svc" style="color:${svcColor(l.svc)}">${esc(l.svc.padEnd(10))}</span>│ ${colorLine(l.line)}`).join('\n') : '<span class="ts">Aucun log.</span>';
      if (first || $('#follow')?.checked) el.scrollTop = el.scrollHeight;
    } catch (e) { if (first) el.textContent = e.message; }
  };
  load(true);
  projectLogTimer = setInterval(() => load(false), 2500);
}

// Exécute une commande docker compose et affiche la sortie en direct
let composeListener = null;
quai.onComposeOutput((d) => composeListener?.(d));
async function runCompose(p, op) {
  const labels = { up: 'Démarrage', build: 'Reconstruction', stop: 'Arrêt', restart: 'Redémarrage', down: 'Down' };
  if (op === 'down' && !(await confirmBox(`docker compose down — ${p}`, `Les conteneurs et le réseau de <b>${esc(p)}</b> seront supprimés.<br>Les <b>volumes sont conservés</b> (tes données restent). Tu pourras tout relancer avec <b>Up</b>.`, 'Down'))) return;
  let done = false;
  const m = modal(`<header><span id="cIco">${icon('restart', 'spin')}</span><h3>${labels[op]} · ${esc(p)}</h3><button class="icon-btn" data-close>${icon('x')}</button></header>
    <div class="body"><div class="console" id="console"></div></div>
    <footer><div class="left" id="cState">En cours…</div><button class="btn" data-close>Fermer</button></footer>`, { wide: true, onClose: () => { composeListener = null; } });
  const out = $('#console', m.el);
  composeListener = (d) => {
    if (d.project !== p) return;
    const cls = d.line.startsWith('$') ? 'cmd' : /error|failed/i.test(d.line) ? 'bad' : /Started|Healthy|Running|Created|Built|Stopped|Removed/.test(d.line) ? 'ok' : '';
    out.insertAdjacentHTML('beforeend', `<span class="${cls}">${esc(d.line)}</span>\n`);
    out.scrollTop = out.scrollHeight;
  };
  const refreshLoop = setInterval(() => { if (!done) refresh(); }, 1500);
  const r = await quai.compose(p, op);
  done = true; clearInterval(refreshLoop);
  if (!$('#console')) { r.ok ? toast(`${p} : ${labels[op].toLowerCase()} terminé`) : toast(`${p} : échec (${r.error || 'code ' + r.code})`, true); }
  $('#cIco') && ($('#cIco').innerHTML = icon(r.ok ? 'check' : 'alert'));
  if ($('#cState')) $('#cState').innerHTML = r.ok ? `<span style="color:var(--green)">${icon('check')}</span>Terminé` : `<span style="color:var(--red)">${icon('alert')}</span>Échec ${esc(r.error || '(code ' + r.code + ')')}`;
  if (r.ok) { setTimeout(() => { if ($('#console') === out) m.close(); }, 1200); toast(`${p} : ${labels[op].toLowerCase()} terminé`); }
  await refresh();
}

// ================= Page Images =================
function pageImages() {
  const used = new Set(S.containers.map((c) => c.ImageID));
  const list = S.images.filter((i) => matches(...(i.RepoTags || []), i.Id));
  const total = S.images.reduce((a, i) => a + i.Size, 0);
  let html = head('Images', `${S.images.length} image(s) · ${bytes(total)} au total`, `<button class="btn" data-action="prune" data-what="images">${icon('broom')}Nettoyer les inutilisées</button>`)
    + `<div class="pull"><input class="input" id="pullRef" placeholder="Télécharger une image : nginx, postgres:17, mongo:8…"><button class="btn primary" data-action="pull">${icon('download')}Télécharger</button></div><div id="pullBox"></div>`;
  if (!list.length) return html + empty('layers', 'Aucune image', 'Télécharge une image avec le champ ci-dessus.');
  html += `<div class="table-wrap"><table class="table"><thead><tr><th>Nom</th><th>Tag</th><th>ID</th><th>Créée</th><th>Taille</th><th style="text-align:right">Actions</th></tr></thead><tbody>`;
  for (const i of list) {
    const tags = i.RepoTags?.length && i.RepoTags[0] !== '<none>:<none>' ? i.RepoTags : ['<none>:<none>'];
    for (const t of tags) {
      const k = t.lastIndexOf(':'); const repo = t.slice(0, k), tag = t.slice(k + 1);
      const u = used.has(i.Id);
      html += `<tr>
        <td><div class="name-cell"><div class="ctr-ico ${u ? '' : 'off'}">${icon('layers')}</div><div><div class="title">${esc(repo)}</div>${u ? '<span class="badge">En usage</span>' : '<span class="badge grey">Inutilisée</span>'}</div></div></td>
        <td class="mono">${esc(tag)}</td><td class="mono muted">${short(i.Id)}</td><td class="muted">${ago(i.Created)}</td><td>${bytes(i.Size)}</td>
        <td><div class="row-actions">
          ${repo !== '<none>' ? `<button class="icon-btn go" data-action="run-image" data-ref="${esc(t)}" data-img="${i.Id}" title="Lancer un conteneur">${icon('play')}</button>` : ''}
          <button class="icon-btn del" data-action="remove-image" data-id="${i.Id}" data-name="${esc(t)}" title="Supprimer">${icon('trash')}</button>
        </div></td></tr>`;
    }
  }
  return html + '</tbody></table></div>';
}

// ================= Page Volumes =================
function pageVolumes() {
  const sizes = {};
  for (const v of S.df?.Volumes || []) sizes[v.Name] = v.UsageData?.Size;
  const usedBy = {};
  for (const c of S.containers) for (const m of c.Mounts || []) if (m.Type === 'volume') (usedBy[m.Name] ||= []).push(svc(c) || cname(c));
  const list = S.volumes.filter((v) => matches(v.Name, v.Labels?.['com.docker.compose.project']));
  let html = head('Volumes', 'Les données persistantes de tes conteneurs.', `<button class="btn" data-action="prune" data-what="volumes">${icon('broom')}Nettoyer les inutilisés</button>`);
  if (!list.length) return html + empty('disk', 'Aucun volume', 'Les volumes apparaissent quand un conteneur en crée un.');
  html += `<div class="table-wrap"><table class="table"><thead><tr><th>Nom</th><th>Projet</th><th>Utilisé par</th><th>Créé</th><th>Taille</th><th style="text-align:right">Actions</th></tr></thead><tbody>`;
  for (const v of list) {
    const u = usedBy[v.Name], p = v.Labels?.['com.docker.compose.project'];
    html += `<tr><td><div class="name-cell"><div class="ctr-ico ${u ? '' : 'off'}">${icon('disk')}</div><div class="title" title="${esc(v.Name)}">${esc(v.Name.length > 40 ? short(v.Name) : v.Name)}</div></div></td>
      <td>${p ? `<a data-action="open-project" data-project="${esc(p)}">${esc(p)}</a>` : '<span class="muted">—</span>'}</td>
      <td>${u ? u.map((n) => `<span class="badge">${esc(n)}</span>`).join(' ') : '<span class="badge grey">Aucun</span>'}</td>
      <td class="muted">${v.CreatedAt ? ago(Date.parse(v.CreatedAt) / 1000) : '—'}</td>
      <td>${sizes[v.Name] >= 0 ? bytes(sizes[v.Name]) : '<span class="muted">—</span>'}</td>
      <td><div class="row-actions"><button class="icon-btn del" data-action="remove-volume" data-name="${esc(v.Name)}" title="Supprimer">${icon('trash')}</button></div></td></tr>`;
  }
  return html + '</tbody></table></div>';
}

// ================= Page Réseaux =================
function pageNetworks() {
  const builtin = ['bridge', 'host', 'none'];
  const list = S.networks.filter((n) => matches(n.Name, n.Driver));
  let html = head('Réseaux', 'Les réseaux qui relient tes conteneurs.', `<button class="btn" data-action="prune" data-what="networks">${icon('broom')}Nettoyer les inutilisés</button>`);
  html += `<div class="table-wrap"><table class="table"><thead><tr><th>Nom</th><th>Driver</th><th>Sous-réseau</th><th>Portée</th><th>ID</th><th style="text-align:right">Actions</th></tr></thead><tbody>`;
  for (const n of list) {
    const subnet = n.IPAM?.Config?.map((c) => c.Subnet).filter(Boolean).join(', ') || '—';
    html += `<tr><td><div class="name-cell"><div class="ctr-ico">${icon('network')}</div><div class="title">${esc(n.Name)}</div>${builtin.includes(n.Name) ? '<span class="badge grey">système</span>' : ''}</div></td>
      <td class="muted">${esc(n.Driver)}</td><td class="mono">${esc(subnet)}</td><td class="muted">${esc(n.Scope)}</td><td class="mono muted">${short(n.Id)}</td>
      <td><div class="row-actions">${builtin.includes(n.Name) ? '' : `<button class="icon-btn del" data-action="remove-network" data-id="${n.Id}" data-name="${esc(n.Name)}" title="Supprimer">${icon('trash')}</button>`}</div></td></tr>`;
  }
  return html + '</tbody></table></div>';
}

// ================= Statistiques =================
S.statsRange = Number(localStorage.getItem('statsRange')) || 3600000;
S.statsProject = 'all';
S.spark = {};
const fmtPct = (v, axis) => `${axis ? Math.round(v) : v.toFixed(1)} %`;
const fmtMem = (v, axis) => (axis && v === 0 ? '0' : bytes(v));
async function loadStats() { try { S.statsData = await api('statsHistory', S.statsRange); } catch { S.statsData = null; } }
let sparkAt = 0;
async function loadSparks() {
  if (Date.now() - sparkAt < 20000) return;
  sparkAt = Date.now();
  try {
    const d = await api('statsHistory', 15 * 60 * 1000);
    S.spark = Object.fromEntries(d.series.map((x) => [x.name, x.pts.map((p) => [p[0], p[1]])]));
    document.querySelectorAll('[data-spark]').forEach((el) => { el.innerHTML = sparkHtml(S.spark[el.dataset.spark], 'var(--accent-hover)'); });
  } catch { /* ignore */ }
}
// Couleurs : les 7 conteneurs les plus gourmands (mémoire moyenne) gardent chacun une couleur fixe,
// attribuée par ordre alphabétique ; le reste est regroupé en « Autres » (gris neutre).
function statsSeries(series) {
  const sorted = [...series].sort((a, b) => b.mem.avg - a.mem.avg);
  const keep = sorted.length > 8 ? sorted.slice(0, 7) : sorted;
  const rest = sorted.length > 8 ? sorted.slice(7) : [];
  const named = [...keep].sort((a, b) => a.name.localeCompare(b.name)).map((x, i) => ({ ...x, slot: i }));
  return { named, rest };
}
// Nom affiché : le service, précisé par le projet quand deux projets ont un service du même nom
function seriesLabel(x, all) {
  if (!x.service) return x.name;
  return all.filter((y) => y.service === x.service).length > 1 ? `${x.service} · ${x.project}` : x.service;
}
function toChart(list, rest, idx, bucket) {
  const everyone = [...list, ...rest];
  const out = list.map((x) => ({ key: x.name, label: seriesLabel(x, everyone), slot: x.slot, pts: x.pts.map((p) => [p[0], p[idx]]) }));
  if (rest.length) {
    const sum = new Map();
    for (const x of rest) for (const p of x.pts) { const k = Math.round(p[0] / bucket) * bucket; sum.set(k, (sum.get(k) || 0) + p[idx]); }
    out.push({ key: '__other', label: `Autres (${rest.length})`, slot: -1, pts: [...sum].sort((a, b) => a[0] - b[0]) });
  }
  return out;
}
function pageStats() {
  const d = S.statsData;
  const ranges = [[15 * 60e3, '15 min'], [3600e3, '1 h'], [6 * 3600e3, '6 h'], [24 * 3600e3, '24 h']];
  const projects = [...new Set((d?.series || []).map((x) => x.project).filter(Boolean))].sort();
  const filters = `<div class="toolbar stats-filters"><div class="seg">${ranges.map(([v, l]) => `<button data-action="stats-range" data-v="${v}" class="${S.statsRange === v ? 'active' : ''}">${l}</button>`).join('')}</div>
    <select class="input" id="statsProject"><option value="all">Tous les projets</option>${projects.map((p) => `<option value="${esc(p)}" ${S.statsProject === p ? 'selected' : ''}>${esc(p)}</option>`).join('')}<option value="__solo" ${S.statsProject === '__solo' ? 'selected' : ''}>Conteneurs isolés</option></select>
    <div class="grow"></div><span class="muted">Relevé toutes les 10 s · gardé 24 h sur cette machine</span></div>`;
  const top = head('Statistiques', 'Consommation CPU et mémoire de tes conteneurs dans le temps.') + filters;
  if (!d) return top + '<div class="skeleton-cards"><div></div><div></div><div></div><div></div></div><div class="skeleton-chart"></div>';
  let series = d.series.filter((x) => matches(x.name, x.project, x.service));
  if (S.statsProject === '__solo') series = series.filter((x) => !x.project);
  else if (S.statsProject !== 'all') series = series.filter((x) => x.project === S.statsProject);
  if (!series.length) return top + empty('chart', 'Pas encore de mesures', 'Quai relève le CPU et la mémoire des conteneurs <b>en cours</b> toutes les 10 secondes. Démarre un conteneur : les courbes arrivent tout de suite.');

  const live = series.filter((x) => d.to - x.last < 30000);
  const ncpu = S.info?.NCPU || 1, memTotal = S.info?.MemTotal || 0;
  const cpuNow = live.reduce((a, x) => a + x.cpu.now, 0), memNow = live.reduce((a, x) => a + x.mem.now, 0);
  const crashes = (S.journal || []).filter((e) => e.action === 'event-die' && e.exitCode != null && ![0, 130, 137, 143].includes(e.exitCode) && Date.now() - e.t < 24 * 3600e3).length;
  const peak = [...series].sort((a, b) => b.cpu.max - a.cpu.max)[0];
  const tiles = `<div class="cards">
    <div class="card"><div class="k">${icon('cpu')}CPU de la machine</div><div class="v">${live.length ? `${(cpuNow / ncpu).toFixed(1)} %<small>sur ${ncpu} cœurs</small>` : '—<small>aucun conteneur en cours</small>'}</div></div>
    <div class="card"><div class="k">${icon('memory')}Mémoire utilisée</div><div class="v">${live.length ? `${bytes(memNow)}<small>${memTotal ? `${((memNow / memTotal) * 100).toFixed(1)} % de ${bytes(memTotal)}` : ''}</small>` : '—'}</div></div>
    <div class="card"><div class="k">${icon('play')}Conteneurs mesurés</div><div class="v">${live.length}<small>/ ${series.length} sur la période</small></div></div>
    <div class="card"><div class="k">${icon('alert')}Plantages (24 h)</div><div class="v" style="color:${crashes ? 'var(--red)' : 'inherit'}">${crashes}</div></div>
  </div>`;

  const { named, rest } = statsSeries(series);
  const gap = Math.max(d.bucket, d.every) * 3;
  const cpuChart = lineChartHtml('chCpuAll', { series: toChart(named, rest, 1, d.bucket), from: d.from, to: d.to, fmt: fmtPct, gap, minMax: 5, height: 230, aria: 'CPU par conteneur' });
  const memChart = lineChartHtml('chMemAll', { series: toChart(named, rest, 2, d.bucket), from: d.from, to: d.to, fmt: fmtMem, gap, minMax: 1024 * 1024, height: 230, aria: 'Mémoire par conteneur' });
  const slotOf = Object.fromEntries(named.map((x) => [x.name, x.slot]));
  const rows = [...series].sort((a, b) => b.cpu.avg - a.cpu.avg).map((x) => `<tr>
    <td><div class="name-cell"><span class="swatch" style="background:${seriesColor(slotOf[x.name] ?? -1)}"></span><div style="min-width:0"><div class="title">${esc(seriesLabel(x, series))}</div><div class="sub">${x.project ? esc(x.project) : 'conteneur isolé'}${d.to - x.last < 30000 ? '' : ' · arrêté'}</div></div></div></td>
    <td class="num">${fmtPct(x.cpu.now)}</td><td class="num muted">${fmtPct(x.cpu.avg)}</td><td class="num muted">${fmtPct(x.cpu.max)}</td>
    <td class="num">${bytes(x.mem.now)}</td><td class="num muted">${bytes(x.mem.avg)}</td><td class="num muted">${bytes(x.mem.max)}</td></tr>`).join('');
  return top + tiles + `
    <div class="chart-card"><div class="chart-head"><h3>${icon('cpu')}CPU par conteneur</h3><span class="muted">100 % = un cœur entier${peak ? ` · pic : <b>${esc(seriesLabel(peak, series))}</b> ${fmtPct(peak.cpu.max)}` : ''}</span></div>${cpuChart}</div>
    <div class="chart-card"><div class="chart-head"><h3>${icon('memory')}Mémoire par conteneur</h3><span class="muted">Mémoire réellement utilisée (hors cache)</span></div>${memChart}</div>
    <div class="section-title">Détail par conteneur</div>
    <div class="table-wrap"><table class="table stats-table"><thead><tr><th>Conteneur</th><th class="num">CPU maintenant</th><th class="num">CPU moyen</th><th class="num">CPU pic</th><th class="num">Mémoire</th><th class="num">Mém. moyenne</th><th class="num">Mém. pic</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

// ================= Palette de commandes (Ctrl+K) =================
function paletteItems() {
  const items = [];
  const pages = [['containers', 'box', 'Conteneurs'], ['images', 'layers', 'Images'], ['volumes', 'disk', 'Volumes'], ['networks', 'network', 'Réseaux'], ['stats', 'chart', 'Statistiques'], ['system', 'gauge', 'Système'], ['access', 'shield', 'Accès']];
  for (const [v, ic, l] of pages) items.push({ ic, label: l, hint: 'Page', run: () => go(v) });
  for (const p of allProjectNames()) {
    const cs = S.containers.filter((c) => proj(c) === p);
    const up = cs.filter((c) => c.State === 'running').length;
    items.push({ ic: 'stack', label: p, hint: `Projet · ${groupState(cs).label}`, run: () => go('project', { project: p, projectTab: 'services' }) });
    items.push({ ic: 'logs', label: `Logs de ${p}`, hint: 'Projet', run: () => go('project', { project: p, projectTab: 'logs' }) });
    if (S.projects[p]) {
      if (up < cs.length || !cs.length) items.push({ ic: 'play', label: `Up ${p}`, hint: 'docker compose up -d', run: () => runCompose(p, 'up') });
      if (up) items.push({ ic: 'stop', label: `Stop ${p}`, hint: 'docker compose stop', run: () => runCompose(p, 'stop') });
      if (cs.length) items.push({ ic: 'restart', label: `Restart ${p}`, hint: 'docker compose restart', run: () => runCompose(p, 'restart') });
    }
  }
  for (const c of S.containers) {
    items.push({ ic: 'box', label: svc(c) ? `${svc(c)} (${proj(c)})` : cname(c), hint: `Conteneur · ${cstate(c).label}`, run: () => openDetail(c.Id, 'logs') });
  }
  items.push({ ic: 'plus', label: 'Ajouter un projet Compose', hint: 'Action', run: async () => { try { const r = await api('addProject'); if (r) go('project', { project: r.name, projectTab: 'services' }); } catch (e) { toast(e.message, true); } } });
  items.push({ ic: 'lock', label: S.lock?.enabled ? 'Verrouiller Quai' : 'Protéger Quai par un code', hint: 'Ctrl+L', run: () => lockOrSetup() });
  items.push({ ic: document.documentElement.dataset.theme === 'dark' ? 'sun' : 'moon', label: 'Changer de thème', hint: 'Clair / sombre', run: () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark') });
  items.push({ ic: 'download', label: 'Rechercher des mises à jour', hint: `v${S.app?.version || ''}`, run: () => checkForUpdate(true) });
  items.push({ ic: 'settings', label: 'Réglages', hint: 'Action', run: () => openSettings() });
  return items;
}
function fuzzy(q, text) {
  q = q.toLowerCase(); text = text.toLowerCase();
  if (!q) return 1;
  const i = text.indexOf(q);
  if (i >= 0) return 100 - i;
  let j = 0;
  for (const ch of text) if (ch === q[j]) j++;
  return j === q.length ? 10 : 0;
}
function openPalette() {
  if (document.querySelector('.lockscreen') || $('.palette')) return;
  const all = paletteItems();
  const el = document.createElement('div');
  el.className = 'backdrop palette-wrap';
  el.innerHTML = `<div class="palette"><div class="palette-in">${icon('search')}<input id="palQ" placeholder="Aller à une page, un projet, un conteneur ou lancer une action…" autocomplete="off"><kbd>Échap</kbd></div><div class="palette-list" id="palList"></div></div>`;
  document.body.appendChild(el);
  let sel = 0, shown = [];
  const draw = () => {
    const q = $('#palQ', el).value.trim();
    shown = all.map((it) => ({ it, sc: Math.max(fuzzy(q, it.label), fuzzy(q, it.hint) / 2) })).filter((x) => x.sc > 0).sort((a, b) => b.sc - a.sc).slice(0, 12).map((x) => x.it);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    $('#palList', el).innerHTML = shown.length ? shown.map((it, i) => `<div class="pal-item ${i === sel ? 'sel' : ''}" data-i="${i}">${icon(it.ic)}<span>${esc(it.label)}</span><em>${esc(it.hint)}</em></div>`).join('') : '<div class="pal-empty">Rien ne correspond.</div>';
  };
  const close = () => el.remove();
  const runSel = (i) => { const it = shown[i]; close(); if (it) it.run(); };
  $('#palQ', el).addEventListener('input', () => { sel = 0; draw(); });
  $('#palQ', el).addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); draw(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    else if (e.key === 'Enter') { e.preventDefault(); runSel(sel); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
  });
  el.addEventListener('mousedown', (e) => { if (e.target === el) close(); });
  $('#palList', el).addEventListener('click', (e) => { const r = e.target.closest('.pal-item'); if (r) runSel(Number(r.dataset.i)); });
  draw();
  $('#palQ', el).focus();
}

// ================= Historique des actions =================
const JOURNAL_LABELS = {
  start: 'Démarré', stop: 'Arrêté', restart: 'Redémarré', pause: 'Mis en pause', unpause: 'Repris', remove: 'Supprimé',
  'compose-up': 'docker compose up', 'compose-build': 'docker compose up --build', 'compose-stop': 'docker compose stop',
  'compose-restart': 'docker compose restart', 'compose-down': 'docker compose down', 'compose-pull': 'docker compose pull',
  'event-die': 'Conteneur arrêté', 'event-destroy': 'Conteneur supprimé', 'event-create': 'Conteneur créé',
  'access-lock': 'Verrouillé dans Accès', 'access-allow': 'Partagé dans Accès', 'project-add': 'Projet ajouté',
  'app-lock': 'Quai verrouillé', 'unlock-failed': 'Code incorrect saisi',
};
function journalHtml(entries, { compact = false } = {}) {
  if (!entries?.length) return `<div class="empty small">${icon('history')}<div>Aucune action enregistrée pour l'instant.</div></div>`;
  return `<div class="journal ${compact ? 'compact' : ''}">${entries.map((e) => {
    const label = JOURNAL_LABELS[e.action] || (e.action.startsWith('prune-') ? `Nettoyage : ${e.action.slice(6)}` : e.action);
    const src = e.source === 'external' ? '<span class="badge warn-badge">Hors de Quai</span>' : e.source === 'quai-effect' ? '<span class="badge grey">effet de Quai</span>' : '<span class="badge">Quai</span>';
    const bad = /destroy|down|remove|die|lock|failed/.test(e.action);
    return `<div class="j-row"><span class="j-time">${new Date(e.t).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
      <span class="j-dot ${bad ? 'bad' : ''}"></span><span class="j-text"><b>${esc(label)}</b>${e.target ? ` · <span class="mono">${esc(e.target)}</span>` : ''}${e.exitCode != null && e.action === 'event-die' ? ` <span class="muted">(code ${e.exitCode})</span>` : ''}</span>${src}</div>`;
  }).join('')}</div>`;
}
function securityReportHtml() {
  const r = S.secReport;
  if (!r) return '<div class="empty small">Analyse…</div>';
  const score = r.filter((x) => x.ok).length;
  return `<div class="sec-report"><div class="sec-score"><b>${score}/${r.length}</b> points au vert</div>${r.map((x) => `<div class="sec-item ${x.ok ? 'ok' : x.warn ? 'bad' : 'warn'}">
    <span class="sec-ico">${icon(x.ok ? 'check' : 'alert')}</span><div><div class="title">${esc(x.label)}</div><div class="sub">${esc(x.detail)}</div></div>
    ${x.id === 'lock' && !x.ok ? `<button class="btn" data-action="lock-setup">${icon('lock')}Créer un code</button>` : ''}</div>`).join('')}</div>`;
}
async function loadJournal() { try { S.journal = await api('journal'); } catch { S.journal = []; } }
quai.onJournal(() => { if (S.view === 'system' || S.view === 'project') loadJournal().then(() => { if (S.view === 'system' || (S.view === 'project' && S.projectTab !== 'logs')) render(); }); });

// ================= Page Système =================
function pageSystem() {
  const i = S.info || {}, v = S.version || {}, df = S.df || {};
  const imgSize = (df.Images || []).reduce((a, x) => a + x.Size, 0);
  const ctrSize = (df.Containers || []).reduce((a, x) => a + (x.SizeRw || 0), 0);
  const volSize = (df.Volumes || []).reduce((a, x) => a + Math.max(0, x.UsageData?.Size || 0), 0);
  const cache = (df.BuildCache || []).reduce((a, x) => a + x.Size, 0);
  const total = imgSize + ctrSize + volSize + cache || 1;
  const card = (k, ic, n, what) => `<div class="card"><div class="k">${icon(ic)}${k}</div><div class="v">${bytes(n)}</div><div class="bar"><span style="width:${Math.max(2, (n / total) * 100)}%"></span></div>
    <button class="btn" style="margin-top:12px;height:28px" data-action="prune" data-what="${what}">${icon('broom')}Nettoyer</button></div>`;
  return head('Système', 'État du moteur Docker et espace disque utilisé.')
    + `<div class="kv">
      <div class="k">Moteur</div><div class="v">Docker Engine ${esc(v.Version)} · API ${esc(v.ApiVersion)}</div>
      <div class="k">Système</div><div class="v">${esc(i.OperatingSystem)} · noyau ${esc(i.KernelVersion)}</div>
      <div class="k">Ressources</div><div class="v">${esc(i.NCPU)} CPU · ${bytes(i.MemTotal)} de RAM</div>
      <div class="k">Stockage</div><div class="v">${esc(i.Driver)} · <span class="mono">${esc(i.DockerRootDir)}</span></div>
      <div class="k">Conteneurs</div><div class="v">${i.ContainersRunning ?? 0} en cours · ${i.ContainersPaused ?? 0} en pause · ${i.ContainersStopped ?? 0} arrêtés</div>
      <div class="k">Socket</div><div class="v mono">/var/run/docker.sock</div>
    </div>
    <div class="section-title">Espace disque · ${bytes(total)}</div>
    <div class="cards">${card('Images', 'layers', imgSize, 'images')}${card('Conteneurs', 'box', ctrSize, 'containers')}${card('Volumes', 'disk', volSize, 'volumes')}${card('Cache de build', 'hammer', cache, 'builder')}</div>
    <div class="section-title">${icon('shield')} Bilan de sécurité</div>
    ${securityReportHtml()}
    <div class="section-title j-head">${icon('history')} Historique des actions <button class="btn" data-action="clear-journal">Vider</button></div>
    <p class="muted" style="margin:-4px 0 10px">Ce que Quai a fait, et ce qui a été fait <b>hors de Quai</b> (terminal, IDE…) pendant qu'il tournait.</p>
    ${journalHtml(S.journal)}`;
}

// ================= Détail d'un conteneur =================
let detailTimer = null;
const hist = { cpu: [], mem: [] };
async function openDetail(id, tab = 'logs') {
  S.view = 'container'; S.detail = { id, tab };
  hist.cpu = []; hist.mem = [];
  clearInterval(projectLogTimer);
  render();
  await renderDetail();
  clearInterval(detailTimer);
  detailTimer = setInterval(() => updateDetail(false), 2000);
}
async function renderDetail() {
  let c;
  try { c = await api('inspect', S.detail.id); } catch (e) { toast(e.message, true); return go('containers'); }
  const st = cstateInspect(c), on = c.State.Status === 'running';
  const name = c.Name.replace(/^\//, '');
  const p = c.Config.Labels?.['com.docker.compose.project'];
  const tab = S.detail.tab;
  $('#main').innerHTML = `<a class="back" ${p ? `data-action="open-project" data-project="${esc(p)}"` : 'data-goto="containers"'}>${icon('back')}${esc(p || 'Conteneurs')}</a>
    <div class="detail-head"><div class="ctr-ico ${on ? '' : st.cls === 'bad' ? 'bad' : 'off'}">${icon('box')}</div><div>
      <h1>${esc(name)}</h1><div class="meta">${pill(st)}<span class="mono">${esc(c.Config.Image)}</span></div></div>
      <div class="actions">
        ${on ? `<button class="btn" data-action="terminal" data-id="${c.Id}">${icon('terminal')}Terminal</button>
               <button class="btn" data-action="pause" data-id="${c.Id}">${icon('pause')}Pause</button>
               <button class="btn" data-action="stop" data-id="${c.Id}">${icon('stop')}Arrêter</button>`
             : c.State.Status === 'paused' ? `<button class="btn primary" data-action="unpause" data-id="${c.Id}">${icon('play')}Reprendre</button>`
             : `<button class="btn green" data-action="start" data-id="${c.Id}">${icon('play')}Démarrer</button>`}
        <button class="btn" data-action="restart" data-id="${c.Id}">${icon('restart')}Redémarrer</button>
        <button class="btn danger" data-action="remove" data-id="${c.Id}" data-name="${esc(name)}">${icon('trash')}Supprimer</button>
      </div></div>
    <div class="tabs">${[['logs', 'logs', 'Logs'], ['stats', 'gauge', 'Stats'], ['info', 'box', 'Infos'], ['inspect', 'copy', 'Inspect']].map(([k, ic, l]) => `<button data-action="tab" data-tab="${k}" class="${tab === k ? 'active' : ''}">${icon(ic)}${l}</button>`).join('')}</div>
    <div id="tabBody"></div>`;
  const body = $('#tabBody');
  if (tab === 'logs') body.innerHTML = `<div class="toolbar"><label class="toggle"><input type="checkbox" id="follow" checked><span class="sw"></span>Suivre</label><div class="grow"></div><button class="btn" data-action="copy-logs">${icon('copy')}Copier</button></div><div class="logs" id="logs">Chargement…</div>`;
  if (tab === 'stats') body.innerHTML = on ? `<div class="grid2"><div class="chart" id="chCpu"></div><div class="chart" id="chMem"></div></div><div class="cards" id="statCards"></div>` : empty('gauge', 'Conteneur arrêté', 'Démarre-le pour voir son CPU et sa mémoire.');
  if (tab === 'info') {
    const ports = Object.entries(c.NetworkSettings.Ports || {}).filter(([, b]) => b).map(([k, b]) => `${b[0].HostPort} → ${k}`).join(', ') || '—';
    const mounts = (c.Mounts || []).map((m) => `${esc(m.Name || m.Source)} → ${esc(m.Destination)}`).join('<br>') || '—';
    const env = (c.Config.Env || []).map((e) => esc(e.replace(/^([^=]*(PASS|SECRET|TOKEN|KEY)[^=]*)=.*/i, '$1=••••••'))).join('<br>') || '—';
    const health = c.State.Health ? `${c.State.Health.Status} · ${c.State.Health.FailingStreak} échec(s) de suite` : 'Pas de healthcheck';
    body.innerHTML = `<div class="kv">
      <div class="k">ID</div><div class="v mono">${esc(c.Id)}</div>
      <div class="k">Image</div><div class="v mono">${esc(c.Config.Image)}</div>
      <div class="k">Commande</div><div class="v mono">${esc([...(c.Config.Entrypoint || []), ...(c.Config.Cmd || [])].join(' ') || '—')}</div>
      <div class="k">Créé</div><div class="v">${new Date(c.Created).toLocaleString('fr-FR')}</div>
      <div class="k">Démarré</div><div class="v">${on ? new Date(c.State.StartedAt).toLocaleString('fr-FR') : '—'}</div>
      <div class="k">Code de sortie</div><div class="v">${on ? '—' : esc(c.State.ExitCode)}${c.State.Error ? ` · <span style="color:var(--red)">${esc(c.State.Error)}</span>` : ''}</div>
      <div class="k">Healthcheck</div><div class="v">${esc(health)}</div>
      <div class="k">Ports</div><div class="v mono">${esc(ports)}</div>
      <div class="k">Réseaux</div><div class="v">${Object.entries(c.NetworkSettings.Networks || {}).map(([n, x]) => `${esc(n)} <span class="mono muted">${esc(x.IPAddress)}</span>`).join('<br>') || '—'}</div>
      <div class="k">Volumes</div><div class="v mono">${mounts}</div>
      <div class="k">Redémarrage</div><div class="v">${esc(c.HostConfig.RestartPolicy?.Name || 'no')}</div>
      <div class="k">Variables</div><div class="v mono">${env}</div></div>`;
  }
  if (tab === 'inspect') body.innerHTML = `<div class="logs"><pre class="json">${esc(JSON.stringify(c, null, 2))}</pre></div>`;
  await updateDetail(true);
}
function colorLine(l) {
  const m = l.match(/^(\d{4}-\d\d-\d\dT[\d:.]+Z) (.*)$/);
  let ts = '', msg = l;
  if (m) { ts = `<span class="ts">${new Date(m[1]).toLocaleTimeString('fr-FR')}</span> `; msg = m[2]; }
  const cls = /\b(error|err|fatal|exception|panic)\b/i.test(msg) ? 'err' : /\bwarn(ing)?\b/i.test(msg) ? 'warn' : '';
  return ts + (cls ? `<span class="${cls}">${esc(msg)}</span>` : esc(msg));
}
function sparkline(values, max, color) {
  const w = 300, h = 120, n = 40;
  const pts = values.slice(-n);
  if (!pts.length) return '';
  if (pts.length === 1) pts.unshift(pts[0]);
  const step = w / (n - 1), off = (n - pts.length) * step;
  const coords = pts.map((v, i) => `${(off + i * step).toFixed(1)},${(h - 4 - (Math.min(v, max) / (max || 1)) * (h - 8)).toFixed(1)}`);
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
    <path d="M${coords[0].split(',')[0]},${h} L${coords.join(' L')} L${w},${h} Z" fill="${color}" opacity=".15"/>
    <polyline points="${coords.join(' ')}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}
async function updateDetail(first) {
  if (!S.detail) return;
  const { id, tab } = S.detail;
  try {
    if (tab === 'logs') {
      const el = $('#logs'); if (!el) return;
      const txt = await api('logs', id, 800);
      el.innerHTML = txt.trim() ? txt.trimEnd().split('\n').map(colorLine).join('\n') : '<span class="ts">Aucun log pour le moment.</span>';
      if (first || $('#follow')?.checked) el.scrollTop = el.scrollHeight;
    } else if (tab === 'stats' && $('#chCpu')) {
      const s = await api('stats', id);
      hist.cpu.push(s.cpu); hist.mem.push(s.mem);
      $('#chCpu').innerHTML = `<h4>CPU <b>${s.cpu.toFixed(1)} %</b></h4>${sparkline(hist.cpu, Math.max(100, ...hist.cpu), '#3b7bff')}`;
      $('#chMem').innerHTML = `<h4>Mémoire <b>${bytes(s.mem)} / ${bytes(s.memLimit)}</b></h4>${sparkline(hist.mem, Math.max(...hist.mem) * 1.3, '#22c07a')}`;
      $('#statCards').innerHTML = `<div class="card"><div class="k">Réseau reçu</div><div class="v">${bytes(s.rx)}</div></div>
        <div class="card"><div class="k">Réseau envoyé</div><div class="v">${bytes(s.tx)}</div></div>
        <div class="card"><div class="k">Processus</div><div class="v">${s.pids}</div></div>`;
    }
  } catch (e) { if (first) toast(e.message, true); }
}

// ================= Lancer une image =================
async function runImageDialog(ref, imageId) {
  let exposed = [];
  try { exposed = Object.keys((await api('imageInspect', imageId)).Config?.ExposedPorts || {}).map((k) => k.split('/')[0]); } catch { /* pas grave */ }
  const base = ref.split('/').pop().split(':')[0].replace(/[^a-zA-Z0-9_.-]/g, '');
  const m = modal(`<header>${icon('play')}<h3>Lancer ${esc(ref)}</h3><button class="icon-btn" data-close>${icon('x')}</button></header>
    <div class="body">
      <div class="field"><label>Nom du conteneur (optionnel)</label><input class="input" id="rName" placeholder="${esc(base)}-1"></div>
      <div class="field"><label>Ports (hôte → conteneur)</label><div id="rPorts" style="display:flex;flex-direction:column;gap:6px"></div><a id="addPort">+ Ajouter un port</a></div>
      <div class="field"><label>Variables d'environnement (une par ligne, CLE=valeur)</label><textarea class="input" id="rEnv" rows="4" style="height:auto;padding:8px 10px;font-family:var(--mono)"></textarea></div>
      <div class="err-text" id="rErr"></div>
    </div>
    <footer><button class="btn" data-close>Annuler</button><button class="btn primary" id="rGo">${icon('play')}Lancer</button></footer>`);
  const addPort = (h = '', c = '') => {
    const row = document.createElement('div'); row.className = 'port-row';
    row.innerHTML = `<input class="input" placeholder="8080" value="${esc(h)}"> → <input class="input" placeholder="80" value="${esc(c)}"><button class="icon-btn">${icon('x')}</button>`;
    $('button', row).onclick = () => row.remove();
    $('#rPorts', m.el).appendChild(row);
  };
  exposed.length ? exposed.forEach((p) => addPort(p, p)) : addPort();
  $('#addPort', m.el).onclick = () => addPort();
  $('#rGo', m.el).onclick = async () => {
    const ports = [...m.el.querySelectorAll('.port-row')].map((r) => { const [h, c] = r.querySelectorAll('input'); return { host: h.value.trim(), container: c.value.trim() }; }).filter((p) => p.host && p.container);
    const env = $('#rEnv', m.el).value.split('\n').map((s) => s.trim()).filter((s) => s.includes('='));
    try {
      await api('runImage', { image: ref, name: $('#rName', m.el).value.trim() || undefined, ports, env });
      m.close(); toast(`${ref} lancé`); go('containers');
    } catch (e) { $('#rErr', m.el).textContent = e.message; }
  };
}

// ================= Téléchargement d'image =================
async function pullImage() {
  const ref = $('#pullRef')?.value.trim();
  if (!ref || S.pulling) return;
  S.pulling = { ref, layers: {}, status: 'Démarrage…' };
  drawPull();
  const r = await quai.pull(ref);
  S.pulling = null;
  if (r.ok) toast(`${ref} téléchargée`); else toast(`Échec : ${r.error}`, true);
  await refresh();
}
quai.onPullProgress((d) => {
  if (!S.pulling) return;
  if (d.id && d.progressDetail) S.pulling.layers[d.id] = `${d.status}${d.progress ? ' ' + d.progress.replace(/\[.*\]\s*/, '') : ''}`;
  else if (d.status) S.pulling.status = d.status;
  drawPull();
});
function drawPull() {
  const box = $('#pullBox'); if (!box) return;
  if (!S.pulling) { box.innerHTML = ''; return; }
  const layers = Object.entries(S.pulling.layers).slice(-8);
  box.innerHTML = `<div class="progress-box"><div style="margin-bottom:6px;display:flex;gap:8px;align-items:center">${icon('restart', 'spin')}<b>${esc(S.pulling.ref)}</b> · ${esc(S.pulling.status)}</div>
    ${layers.map(([id, s]) => `<div class="layer"><span>${esc(id)}</span><span>${esc(s)}</span></div>`).join('')}</div>`;
}

// ================= Comptes =================
function avatarHtml(p, size = 28) {
  return `<span class="avatar" style="width:${size}px;height:${size}px">${p.avatar ? `<img src="${esc(p.avatar)}" alt="">` : esc(p.name[0].toUpperCase())}</span>`;
}
function renderAccountBtn() {
  const p = S.account?.profile;
  $('#btnAccount').innerHTML = p ? `${avatarHtml(p)}${esc(p.name)}` : `<span class="avatar">${icon('user')}</span>Se connecter`;
}
async function loadAccount() {
  S.account = await api('getAccount');
  try { S.github = await api('githubStatus'); } catch { /* ignore */ }
  renderAccountBtn();
  if (!S.account.profile && !S.account.skipped) return showLogin();
  await maybeOnboard();
  S.gh = {}; loadGitAll(true);
}
function showLogin() {
  let el = $('.login:not(.lockscreen)');
  if (!el) { el = document.createElement('div'); el.className = 'login'; document.body.appendChild(el); }
  const conf = S.account.configured;
  el.innerHTML = `<div class="login-card">
    ${LOGO_IMG('logo-big')}
    <h1>Bienvenue sur Quai</h1>
    <p class="lead">Connecte-toi pour personnaliser ton espace,<br>ou continue sans compte.</p>
    <button class="sso github" id="lgGithub">${BRANDS.github}Continuer avec GitHub</button>
    <button class="sso google" id="lgGoogle">${BRANDS.google}Continuer avec Google</button>
    <div class="or">ou avec ton compte Docker Hub</div>
    <form id="lgDh"><input class="input" name="u" placeholder="Nom d'utilisateur Docker Hub" autocomplete="username">
      <input class="input" name="p" type="password" placeholder="Mot de passe ou token d'accès" autocomplete="current-password">
      <button class="sso dh" type="submit">Se connecter</button></form>
    <div class="err-text" id="lgErr"></div>
    ${!conf.google ? `<div class="note">Google demande une configuration unique : <a id="lgSetup">configurer</a></div>` : ''}
    <button class="skip" id="lgSkip">Continuer sans compte →</button>
  </div>`;
  const err = (m) => { $('#lgErr', el).textContent = m; };
  $('#lgSkip', el).onclick = async () => { await api('skipLogin'); el.remove(); await loadAccount(); };
  $('#lgSetup', el)?.addEventListener('click', () => openSettings());
  $('#lgGithub', el).onclick = () => (S.account.configured.github ? githubFlow(el) : openSettings('github'));
  $('#lgGoogle', el).onclick = async () => {
    if (!S.account.configured.google) return openSettings('google');
    err(''); $('#lgGoogle', el).innerHTML = `${BRANDS.google}En attente du navigateur…`;
    try { await api('googleLogin'); el.remove(); await loadAccount(); toast('Connecté avec Google'); }
    catch (e) { err(e.message); $('#lgGoogle', el).innerHTML = `${BRANDS.google}Continuer avec Google`; }
  };
  $('#lgDh', el).onsubmit = async (e) => {
    e.preventDefault(); err('');
    const f = e.target;
    try {
      await api('loginDockerHub', { username: f.u.value.trim(), password: f.p.value });
      f.p.value = ''; el.remove(); await loadAccount(); toast('Connecté à Docker Hub');
    } catch (x) { err(/unauthorized|incorrect/i.test(x.message) ? 'Identifiants incorrects' : x.message); }
  };
}
async function githubFlow(el) {
  const card = $('.login-card', el);
  let d;
  try { d = await api('githubStart'); } catch (e) { $('#lgErr', el).textContent = e.message; return; }
  card.innerHTML = `${LOGO_IMG('logo-big')}<h1>Connexion GitHub</h1>
    <p class="lead">Une page GitHub vient de s'ouvrir dans ton navigateur.<br>Entre ce code :</p>
    <div class="code-box">${esc(d.user_code)}</div>
    <p class="note">Pas de page ? <a id="ghOpen">Ouvrir ${esc(d.verification_uri)}</a></p>
    <div class="err-text" id="lgErr"></div>
    <button class="skip" id="ghCancel">← Retour</button>`;
  let stop = false, interval = (d.interval || 5) * 1000;
  $('#ghOpen', card).onclick = () => api('openExternal', d.verification_uri);
  $('#ghCancel', card).onclick = () => { stop = true; showLogin(); };
  const deadline = Date.now() + d.expires_in * 1000;
  while (!stop && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, interval));
    if (stop) return;
    try {
      const r = await api('githubPoll', { device_code: d.device_code });
      if (r.slowDown) interval += 5000;
      if (!r.pending) { el.remove(); await loadAccount(); toast(`Connecté en tant que ${r.profile.login}`); return; }
    } catch (e) { $('#lgErr', card).textContent = e.message; return; }
  }
}
async function openSettings(focus) {
  S.account = await api('getAccount');
  await refreshLockButton();
  try { S.appSettings = await api('getAppSettings'); } catch { S.appSettings = {}; }
  const a = S.account, p = a.profile;
  const theme = document.documentElement.dataset.theme;
  const m = modal(`<header>${icon('settings')}<h3>Réglages</h3><button class="icon-btn" data-close>${icon('x')}</button></header>
    <div class="body">
      <div class="field"><label>Compte</label>
        ${p ? `<div class="name-cell">${avatarHtml(p, 38)}
          <div><div class="title">${esc(p.name)}</div><div class="muted">${esc({ github: 'GitHub', google: 'Google', dockerhub: 'Docker Hub' }[p.provider])} · ${esc(p.login)}</div></div>
          <button class="btn" style="margin-left:auto" id="sLogout">Se déconnecter</button></div>`
          : `<div class="name-cell"><span class="muted">Pas connecté.</span><button class="btn primary" style="margin-left:auto" id="sLogin">Se connecter</button></div>`}
      </div>
      ${securitySection()}
      <div class="section-title" style="margin:8px 0 0">${icon('download')} Version</div>
      <div class="sec-actions"><span>Quai <b>v${esc(S.app?.version)}</b>${S.app?.packaged ? '' : ' (depuis les sources)'}</span><button class="btn" id="sUpd">Rechercher des mises à jour</button><button class="btn" id="sNews">Quoi de neuf ?</button></div>
      <div class="field"><label>Apparence</label><div class="seg" style="align-self:flex-start">
        <button data-theme-set="dark" class="${theme === 'dark' ? 'active' : ''}">${'Sombre'}</button><button data-theme-set="light" class="${theme === 'light' ? 'active' : ''}">Clair</button></div></div>
      <div class="field"><label>Application</label>
        <label class="toggle"><input type="checkbox" id="sAuto" ${S.appSettings?.autostart ? 'checked' : ''}><span class="sw"></span>Lancer Quai à l'ouverture de session</label>
        <label class="toggle"><input type="checkbox" id="sTray" ${S.appSettings?.tray ? 'checked' : ''}><span class="sw"></span>Rester dans la barre système quand je ferme la fenêtre</label></div>
      <div class="field"><label>Notifications</label><label class="toggle"><input type="checkbox" id="sNotif" ${localStorage.getItem('notif') !== 'off' ? 'checked' : ''}><span class="sw"></span>Me prévenir quand un conteneur plante ou devient « unhealthy »</label></div>
      <div class="section-title" style="margin:8px 0 0">Connexion GitHub</div>
      <div class="help">Quai utilise son appli GitHub officielle : rien à configurer. Pour utiliser ta propre appli OAuth (avec <b>Enable Device Flow</b> coché), colle son Client ID ci-dessous, sinon laisse vide.</div>
      <div class="field"><input class="input" id="sGh" placeholder="Client ID GitHub personnalisé (optionnel)" value="${esc(a.githubClientId)}"></div>
      <div class="section-title" style="margin:8px 0 0">Connexion Google</div>
      <div class="help">À faire une seule fois :<ol>
        <li>Ouvre <a data-ext="https://console.cloud.google.com/apis/credentials">console.cloud.google.com → Identifiants</a></li>
        <li>Configure l'écran de consentement (type <b>Externe</b>, ajoute-toi comme testeur)</li>
        <li><b>Créer des identifiants → ID client OAuth</b> → type <b>Application de bureau</b></li>
        <li>Copie l'ID client et le code secret ici</li></ol></div>
      <div class="field"><input class="input" id="sGid" placeholder="ID client Google (…apps.googleusercontent.com)" value="${esc(a.googleClientId)}"></div>
      <div class="field"><input class="input" id="sGsec" type="password" placeholder="${a.hasGoogleSecret ? 'Code secret enregistré (laisser vide pour le garder)' : 'Code secret du client Google'}"></div>
    </div>
    <footer><button class="btn" data-close>Fermer</button><button class="btn primary" id="sSave">Enregistrer</button></footer>`, { wide: true });
  m.el.querySelectorAll('[data-ext]').forEach((x) => x.addEventListener('click', () => api('openExternal', x.dataset.ext)));
  m.el.querySelectorAll('[data-theme-set]').forEach((b) => b.addEventListener('click', () => {
    setTheme(b.dataset.themeSet);
    m.el.querySelectorAll('[data-theme-set]').forEach((x) => x.classList.toggle('active', x === b));
  }));
  $('#sAuto', m.el).onchange = async (e) => { S.appSettings = await api('setAppSetting', 'autostart', e.target.checked); toast(e.target.checked ? 'Quai se lancera à la connexion' : 'Démarrage automatique désactivé'); };
  $('#sTray', m.el).onchange = async (e) => { S.appSettings = await api('setAppSetting', 'tray', e.target.checked); toast(e.target.checked ? 'Quai reste dans la barre système' : 'Fermer la fenêtre quitte Quai'); };
  wireSecurity(m);
  $('#sUpd', m.el).onclick = () => { m.close(); checkForUpdate(true); };
  $('#sNews', m.el).onclick = () => { m.close(); showWhatsNew(true); };
  $('#sNotif', m.el).onchange = (e) => localStorage.setItem('notif', e.target.checked ? 'on' : 'off');
  if (focus === 'github') $('#sGh', m.el).focus();
  if (focus === 'google') $('#sGid', m.el).focus();
  $('#sLogout', m.el)?.addEventListener('click', async () => { await api('logout'); m.close(); $('.login')?.remove(); await loadAccount(); });
  $('#sLogin', m.el)?.addEventListener('click', async () => { m.close(); S.account = await api('getAccount'); showLogin(); });
  $('#sSave', m.el).onclick = async () => {
    await api('saveOAuthConfig', { githubClientId: $('#sGh', m.el).value, googleClientId: $('#sGid', m.el).value, googleClientSecret: $('#sGsec', m.el).value });
    m.close(); toast('Réglages enregistrés');
    S.account = await api('getAccount'); renderAccountBtn();
    if ($('.login')) showLogin();
  };
}
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem('theme', t);
  $('#btnTheme').innerHTML = icon(t === 'dark' ? 'moon' : 'sun');
  if (typeof drawCharts === 'function') drawCharts();
}

// ================= Événements =================
const byGroup = (g) => S.containers.filter((c) => proj(c) === g);
document.addEventListener('click', async (e) => {
  const nav = e.target.closest('.sidebar a[data-page]');
  if (nav) return go(nav.dataset.page);
  const pnav = e.target.closest('#projectNav a[data-project]');
  if (pnav) return go('project', { project: pnav.dataset.project, projectTab: 'services' });
  const gt = e.target.closest('[data-goto]');
  if (gt) return go(gt.dataset.goto);
  const acc = e.target.closest('#main [data-access]');
  if (acc) {
    const key = acc.closest('.access-row').dataset.key;
    return setAccess({ [key]: acc.dataset.access }, acc.dataset.access === 'lock' ? 'Verrouillé : Quai ignore cet élément' : 'Partagé avec Quai');
  }
  const pend = e.target.closest('[data-pending]');
  if (pend) {
    const { key } = pend.dataset;
    if (pend.dataset.pending === 'later') { S.dismissed.add(key); return checkPending(); }
    return setAccess({ [key]: pend.dataset.pending }, pend.dataset.pending === 'lock' ? 'Verrouillé' : 'Ajouté à Quai').then(checkPending);
  }
  const t = e.target.closest('[data-action]');
  if (!t) return;
  const { action, id, name, group, what } = t.dataset;
  const afterDetail = async () => { if (S.view === 'container') await renderDetail(); };
  switch (action) {
    case 'start': case 'stop': case 'restart': case 'pause': case 'unpause':
      e.stopPropagation(); t.disabled = true;
      await act(() => api(action, id), { start: 'Démarré', stop: 'Arrêté', restart: 'Redémarré', pause: 'En pause', unpause: 'Repris' }[action]);
      await afterDetail(); break;
    case 'remove':
      if (await confirmBox('Supprimer le conteneur ?', `<b>${esc(name)}</b> sera arrêté et supprimé. Ses volumes nommés sont conservés.`)) {
        await act(() => api('remove', id), 'Conteneur supprimé'); if (S.view === 'container') go('containers');
      } break;
    case 'terminal': act(() => api('openTerminal', id)); break;
    case 'detail': e.stopPropagation(); openDetail(id, t.dataset.tab || 'logs'); break;
    case 'tab': S.detail.tab = t.dataset.tab; hist.cpu = []; hist.mem = []; renderDetail(); break;
    case 'filter': S.filter = t.dataset.f; localStorage.setItem('filter', S.filter); render(); break;
    case 'copy-logs': navigator.clipboard.writeText($('#logs').innerText); toast('Logs copiés'); break;
    case 'open-port': e.stopPropagation(); api('openExternal', `http://localhost:${t.dataset.port}`); break;
    case 'open-folder': quai.openFolder(t.dataset.dir); break;
    case 'open-url': e.stopPropagation(); api('openExternal', t.dataset.url); break;
    case 'lock-setup': lockOrSetup(); break;
    case 'stats-range': S.statsRange = Number(t.dataset.v); localStorage.setItem('statsRange', S.statsRange); S.statsData = null; render(); await loadStats(); render(); break;
    case 'add-project': {
      try { const r = await api('addProject'); if (r) { toast(`Projet ${r.name} ajouté`); await refresh(); go('project', { project: r.name, projectTab: 'services' }); } }
      catch (x) { toast(x.message, true); }
      break;
    }
    case 'clear-journal': if (await confirmBox("Vider l'historique ?", "L'historique des actions sera effacé.", 'Vider')) { await api('clearJournal'); S.journal = []; render(); } break;
    case 'github-connect': S.account = await api('getAccount'); showLogin(); break;
    case 'open-project': e.stopPropagation(); go('project', { project: t.dataset.project, projectTab: t.dataset.tab || 'services' }); break;
    case 'project-tab': S.projectTab = t.dataset.tab; clearInterval(projectLogTimer); render(); break;
    case 'compose': e.stopPropagation(); runCompose(t.dataset.project, t.dataset.op); break;
    case 'forget': e.stopPropagation(); await act(() => api('forgetProject', t.dataset.project), 'Projet retiré'); break;
    case 'toggle-group':
      if (e.target.closest('.row-actions') || e.target.closest('[data-action="open-project"]')) return;
      S.closedGroups.has(group) ? S.closedGroups.delete(group) : S.closedGroups.add(group);
      localStorage.setItem('closedGroups', JSON.stringify([...S.closedGroups]));
      render(); break;
    case 'remove-image':
      if (await confirmBox("Supprimer l'image ?", `<b>${esc(name)}</b> sera supprimée du disque.`)) await act(() => api('removeImage', id), 'Image supprimée'); break;
    case 'run-image': runImageDialog(t.dataset.ref, t.dataset.img); break;
    case 'pull': pullImage(); break;
    case 'remove-volume':
      if (await confirmBox('Supprimer le volume ?', `<b>${esc(name)}</b> et <b>toutes ses données</b> seront supprimés définitivement.`)) await act(() => api('removeVolume', name), 'Volume supprimé'); break;
    case 'remove-network':
      if (await confirmBox('Supprimer le réseau ?', `<b>${esc(name)}</b> sera supprimé.`)) await act(() => api('removeNetwork', id), 'Réseau supprimé'); break;
    case 'prune': {
      const labels = { containers: 'tous les conteneurs arrêtés', images: 'toutes les images non utilisées par un conteneur', volumes: 'tous les volumes anonymes non utilisés', networks: 'tous les réseaux non utilisés', builder: 'tout le cache de build' };
      if (await confirmBox('Nettoyer ?', `Cela supprimera <b>${labels[what]}</b>.`, 'Nettoyer')) {
        const r = await act(() => api('prune', what));
        if (r) toast(`Espace libéré : ${bytes(r.SpaceReclaimed || 0)}`);
      } break;
    }
    default: break;
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'statsProject') { S.statsProject = e.target.value; render(); }
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.id === 'pullRef') pullImage();
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); }
  if (mod && e.key.toLowerCase() === 'l') { e.preventDefault(); lockOrSetup(); }
  if (mod && e.key.toLowerCase() === 'r') { e.preventDefault(); refresh(); toast('Actualisé'); }
  if (mod && /^[1-7]$/.test(e.key)) { e.preventDefault(); go(['containers', 'images', 'volumes', 'networks', 'stats', 'system', 'access'][e.key - 1]); }
  if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName)) { e.preventDefault(); $('#search').focus(); }
  if (e.key === 'Escape') { if ($('#modalRoot').innerHTML) $('#modalRoot').innerHTML = ''; else if (S.search) { $('#search').value = ''; S.search = ''; render(); } }
});
$('#search').addEventListener('input', (e) => {
  S.search = e.target.value.trim().toLowerCase();
  if (S.view === 'container' || S.view === 'system') go('containers'); else render();
});
$('#btnSettings').onclick = () => openSettings();
$('#btnPalette').onclick = () => openPalette();
$('#btnCollapse').onclick = () => {
  const on = !document.body.classList.contains('nav-collapsed');
  document.body.classList.toggle('nav-collapsed', on);
  localStorage.setItem('navCollapsed', on ? '1' : '');
  setTimeout(drawCharts, 220);
};
if (localStorage.getItem('navCollapsed')) document.body.classList.add('nav-collapsed');
$('#btnLock').onclick = () => lockOrSetup();
// Le badge vérifie toujours GitHub avant de répondre : mise à jour s'il y en a une, sinon les nouveautés
$('#verBadge').onclick = async () => {
  const b = $('#verBadge'); b.classList.add('checking');
  try { await checkForUpdate(false, true); } finally { b.classList.remove('checking'); }
  if (updateInfo?.available) showUpdate(); else showWhatsNew(true);
};
$('#btnAccount').onclick = () => (S.account?.profile ? openSettings() : showLogin());
$('#btnTheme').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

// ================= Git & GitHub =================
async function loadGitAll(force = false) {
  for (const p of allProjectNames()) {
    if (!force && S.gitAt[p] && Date.now() - S.gitAt[p] < 30000) continue;
    S.gitAt[p] = Date.now();
    (async () => {
      try {
        const g = await api('gitInfo', p);
        const changed = JSON.stringify(g) !== JSON.stringify(S.git[p]);
        S.git[p] = g;
        if (g?.github && S.github.connected && S.view === 'project' && S.project === p) loadGh(p);
        if (changed && (S.view === 'containers' || (S.view === 'project' && S.projectTab !== 'logs'))) render();
      } catch { /* projet verrouillé ou dossier absent */ }
    })();
  }
}
const ghInflight = new Set();
async function loadGh(p, force = false) {
  if (ghInflight.has(p) || (!force && S.gh[p] && Date.now() - (S.gh[p].at || 0) < 60000)) return;
  ghInflight.add(p);
  try {
    const gh = await api('githubInfo', p);
    gh.at = Date.now();
    S.gh[p] = gh;
    if (S.view === 'project' && S.project === p && S.projectTab !== 'logs') render();
  } catch { S.gh[p] = { available: false, reason: 'error', at: Date.now() }; }
  finally { ghInflight.delete(p); }
}
function timeAgoIso(iso) { return ago(Date.parse(iso) / 1000); }
function ciPill(ci) {
  if (!ci) return '<span class="muted">Pas de CI</span>';
  if (ci.status !== 'completed') return `<a class="pill warn" data-action="open-url" data-url="${esc(ci.url)}">CI en cours</a>`;
  const ok = ci.conclusion === 'success';
  return `<a class="pill ${ok ? 'ok' : ci.conclusion === 'skipped' || ci.conclusion === 'cancelled' ? 'idle' : 'bad'}" data-action="open-url" data-url="${esc(ci.url)}">CI ${ok ? 'OK' : esc(ci.conclusion || '?')}</a>`;
}
function gitCard(p) {
  const g = S.git[p];
  if (!g) { loadGitAll(true); return ''; }
  const gh = S.gh[p];
  if (g.github && S.github.connected && !gh) setTimeout(() => loadGh(p), 0);
  const sync = !g.upstream ? '<span class="pill idle">Pas de branche distante</span>'
    : g.ahead && g.behind ? `<span class="pill warn">${g.ahead} à pousser · ${g.behind} à tirer</span>`
    : g.ahead ? `<span class="pill warn">${icon('upload')}${g.ahead} commit(s) non poussé(s)</span>`
    : g.behind ? `<span class="pill warn">${g.behind} commit(s) à tirer</span>`
    : '<span class="pill ok">À jour avec le distant</span>';
  let ghPart;
  if (!g.github) ghPart = '<div class="gh-note">Pas de dépôt GitHub (remote <code>origin</code>) pour ce projet.</div>';
  else if (!S.github.connected) {
    ghPart = `<div class="gh-note">${BRANDS.github}<span>Lie ton compte GitHub pour voir le <b>dernier push</b>, l'état de la <b>CI</b> et les <b>pull requests</b> de <b>${esc(g.github.owner)}/${esc(g.github.repo)}</b>.</span><button class="btn" data-action="github-connect">Connecter GitHub</button></div>`;
  } else if (!gh) ghPart = '<div class="gh-note muted">Chargement des infos GitHub…</div>';
  else if (!gh.available && gh.reason === 'error') ghPart = '<div class="gh-note">Impossible de joindre GitHub pour le moment.</div>';
  else if (!gh.available) ghPart = `<div class="gh-note">Ton compte GitHub n'a pas accès à <b>${esc(g.github.owner)}/${esc(g.github.repo)}</b>.</div>`;
  else {
    const lp = gh.lastPush;
    ghPart = `<div class="gh-grid">
      <div><div class="k">${BRANDS.github}Dernier push</div>${lp ? `<a class="push-line" data-action="open-url" data-url="${esc(lp.url)}"><span class="branch-tag">(${esc(lp.branch)})</span> <span class="mono">${esc(lp.short)}</span></a><div class="sub">${esc(lp.message)} · ${esc(lp.author)} · ${timeAgoIso(lp.date)}</div>${gh.localBranchPushed ? '' : `<div class="sub warn-text">${icon('upload')}<b>${esc(g.branch)}</b> n'a jamais été poussée</div>`}` : '<span class="muted">—</span>'}</div>
      <div><div class="k">${icon('check')}Intégration continue</div>${ciPill(gh.ci)}${gh.ci ? `<div class="sub">${esc(gh.ci.name)} · ${timeAgoIso(gh.ci.date)}</div>` : ''}</div>
      <div><div class="k">${icon('pr')}Pull requests</div>${gh.pulls ? `<a data-action="open-url" data-url="${esc(gh.pulls.url)}"><b>${gh.pulls.count}</b> ouverte(s)</a>${gh.pulls.mine ? `<div class="sub">dont ${gh.pulls.mine} à toi</div>` : ''}` : '<span class="muted">—</span>'}</div>
      <div class="gh-actions"><button class="btn" data-action="open-url" data-url="${esc(gh.repo.url)}">${BRANDS.github}Ouvrir sur GitHub</button><span class="sub">${gh.repo.private ? 'Privé' : 'Public'}</span></div>
    </div>`;
  }
  return `<div class="git-card">
    <div class="git-local">
      <span class="branch-tag big">${icon('branch')}${esc(g.branch)}</span>
      ${g.commit ? `<span class="mono">${esc(g.commit.short)}</span><span class="git-subject">${esc(g.commit.subject)}</span><span class="sub">${esc(g.commit.author)} · ${ago(g.commit.time)}</span>` : ''}
      <span class="grow"></span>${g.dirty ? `<span class="pill warn">${g.dirty} fichier(s) modifié(s)</span>` : ''}${sync}
    </div>${ghPart}</div>`;
}

// ================= Accès : partager ou verrouiller =================
function accessRow(it, decision) {
  const ic = it.kind === 'project' ? 'stack' : 'box';
  const sub = it.gone ? 'N\'existe plus sur la machine' : it.kind === 'project'
    ? it.containers.map((c) => `<span class="svc-chip" style="--c:${c.state === 'running' ? 'var(--green)' : 'var(--dim)'}">${esc(c.service || c.name)}</span>`).join('')
    : esc(it.containers[0]?.image || '');
  return `<div class="access-row ${decision === 'lock' ? 'locked' : ''}" data-key="${esc(it.key)}">
    <div class="ctr-ico ${it.kind === 'project' ? 'proj' : ''}">${icon(decision === 'lock' ? 'lock' : ic)}</div>
    <div class="access-main"><div class="title">${esc(it.name)} <span class="badge grey">${it.kind === 'project' ? 'Projet Compose' : 'Conteneur'}</span></div><div class="sub">${sub}</div>${it.workingDir ? `<div class="sub mono">${esc(it.workingDir)}</div>` : ''}</div>
    <div class="seg access-seg"><button data-access="allow" class="${decision === 'allow' ? 'active ok' : ''}">${icon('unlock')}Partager</button><button data-access="lock" class="${decision === 'lock' ? 'active bad' : ''}">${icon('lock')}Verrouiller</button></div>
  </div>`;
}
function pageAccess() {
  const items = S.access;
  const shared = items.filter((i) => i.decision === 'allow').length, locked = items.filter((i) => i.decision === 'lock').length;
  let html = head('Accès', 'Choisis ce que Quai a le droit de voir. Un élément verrouillé est complètement ignoré : pas de liste, pas de logs, pas d\'actions.')
    + `<div class="cards"><div class="card"><div class="k">${icon('unlock')}Partagés</div><div class="v">${shared}</div></div>
      <div class="card"><div class="k">${icon('lock')}Verrouillés</div><div class="v">${locked}</div></div>
      <div class="card"><div class="k">${icon('alert')}En attente</div><div class="v">${items.filter((i) => !i.decision && !i.gone).length}</div></div></div>`;
  if (!items.length) return html + empty('shield', 'Rien à partager', 'Aucun conteneur sur cette machine pour l\'instant.');
  return html + `<div class="access-list">${items.filter((i) => matches(i.name)).map((it) => accessRow(it, it.decision)).join('')}</div>`;
}
async function setAccess(decisions, msg) {
  await api('setAccess', decisions);
  S.access = await api('accessItems');
  if (msg) toast(msg);
  await refresh();
  render();
}

// Écran d'accueil : Quai a trouvé des conteneurs, on demande avant de les intégrer
async function maybeOnboard() {
  if (await api('onboarded')) return;
  const items = (await api('accessItems')).filter((i) => !i.gone);
  if (!items.length) { await api('setAccess', {}); return; }
  const choice = Object.fromEntries(items.map((i) => [i.key, 'allow']));
  const el = document.createElement('div'); el.className = 'login';
  const draw = () => {
    el.innerHTML = `<div class="login-card onboard">
      ${LOGO_IMG('logo-big')}
      <h1>Quai a trouvé ${items.length} élément(s) Docker</h1>
      <p class="lead">Choisis ce que Quai peut voir et piloter sur cette machine.<br>Ce que tu <b>verrouilles</b> reste invisible pour Quai. Tu pourras changer ça dans <b>Accès</b>.</p>
      <div class="access-list compact">${items.map((it) => accessRow(it, choice[it.key])).join('')}</div>
      <div class="onboard-actions"><button class="skip" id="obAll">Tout partager</button><button class="sso dh" id="obGo">Continuer · ${Object.values(choice).filter((v) => v === 'allow').length} partagé(s)</button></div>
    </div>`;
    el.querySelectorAll('[data-access]').forEach((b) => b.addEventListener('click', () => { choice[b.closest('.access-row').dataset.key] = b.dataset.access; draw(); }));
    $('#obAll', el).onclick = () => { items.forEach((i) => { choice[i.key] = 'allow'; }); draw(); };
    $('#obGo', el).onclick = async () => { await api('setAccess', choice); el.remove(); toast('Accès enregistrés'); await refresh(); };
  };
  draw();
  document.body.appendChild(el);
}

// Bandeau quand un nouveau projet ou conteneur apparaît
let pendingTimer = null;
function checkPending() {
  clearTimeout(pendingTimer);
  pendingTimer = setTimeout(async () => {
    if (document.querySelector('.login')) return;
    try { S.pending = (await api('pendingAccess')).filter((i) => !S.dismissed.has(i.key)); } catch { return; }
    const bar = $('#pendingBar');
    if (!S.pending.length) { bar.innerHTML = ''; return; }
    const it = S.pending[0];
    bar.innerHTML = `<div class="pending">${icon('shield')}<div><b>Nouveau ${it.kind === 'project' ? 'projet' : 'conteneur'} détecté : ${esc(it.name)}</b>
      <span class="sub">${it.kind === 'project' ? esc(it.containers.map((c) => c.service || c.name).join(', ')) : esc(it.containers[0]?.image || '')}${S.pending.length > 1 ? ` · +${S.pending.length - 1} autre(s)` : ''}</span></div>
      <span class="grow"></span><button class="btn green" data-pending="allow" data-key="${esc(it.key)}">${icon('unlock')}Partager avec Quai</button>
      <button class="btn danger" data-pending="lock" data-key="${esc(it.key)}">${icon('lock')}Verrouiller</button>
      <button class="icon-btn" data-pending="later" data-key="${esc(it.key)}" title="Plus tard">${icon('x')}</button></div>`;
  }, 300);
}
quai.onAccessPending(() => checkPending());

// ================= Notes de version (mini-markdown) =================
function mdLite(txt) {
  const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  let html = '', inList = false;
  for (const raw of String(txt || '').split('\n')) {
    const l = raw.trimEnd();
    const m = l.match(/^\s*[-*] (.*)$/);
    if (m) { if (!inList) { html += '<ul>'; inList = true; } html += `<li>${inline(m[1])}</li>`; continue; }
    if (/^\s{2,}\S/.test(raw) && inList) { html = html.replace(/<\/li>$/, ` ${inline(l.trim())}</li>`); continue; }
    if (inList) { html += '</ul>'; inList = false; }
    if (/^#{2,3} /.test(l)) html += `<h4>${inline(l.replace(/^#+ /, ''))}</h4>`;
    else if (l.trim()) html += `<p>${inline(l)}</p>`;
  }
  return html + (inList ? '</ul>' : '');
}

// ================= Version, nouveautés, mises à jour =================
async function initVersion() {
  try { S.app = await api('appVersion'); } catch { S.app = { version: '?' }; }
  $('#verBadge').textContent = `v${S.app.version}`;
}
async function showWhatsNew(force = false) {
  const w = await api('whatsNew');
  if (!force && w.firstRun) { await api('markSeen'); return; }
  if (!force && !w.isNew) return;
  const m = modal(`<header>${LOGO_IMG('modal-logo')}<h3>Quoi de neuf dans Quai v${esc(w.version)}</h3><button class="icon-btn" data-close>${icon('x')}</button></header>
    <div class="body notes">${w.previous && w.isNew ? `<div class="help">Mise à jour depuis la v${esc(w.previous)} réussie.</div>` : ''}${mdLite(w.notes) || '<p class="muted">Pas de notes pour cette version.</p>'}</div>
    <footer><a class="left" data-action="open-url" data-url="https://github.com/CReapeXx/quai/releases">Toutes les versions</a><button class="btn primary" data-close>Super</button></footer>`, { wide: true });
  void m;
  await api('markSeen');
}
let updateInfo = null;
let lastCheck = 0;
async function checkForUpdate(manual = false, silent = false) {
  lastCheck = Date.now();
  try {
    updateInfo = await api('checkUpdate');
    const prefs = await api('updatePrefs');
    $('#verBadge').classList.toggle('has-update', !!updateInfo.available);
    $('#verBadge').title = updateInfo.available ? `Mise à jour disponible : v${updateInfo.version}` : 'Quoi de neuf ?';
    if (silent) return;
    if (updateInfo.available && (manual || prefs.skippedVersion !== updateInfo.version)) showUpdate();
    else if (manual) toast(`Quai est à jour (v${S.app.version})`);
  } catch (e) { if (manual) toast(`Impossible de vérifier les mises à jour : ${e.message}`, true); }
}
function showUpdate() {
  const u = updateInfo;
  if (!u?.available || $('#modalRoot').innerHTML || document.querySelector('.login')) return;
  const m = modal(`<header>${icon('download')}<h3>Mise à jour disponible</h3><button class="icon-btn" data-close>${icon('x')}</button></header>
    <div class="body">
      <div class="upd-versions"><span class="ver big">v${esc(u.current)}</span>${icon('chevron')}<span class="ver big new">v${esc(u.version)}</span></div>
      <div class="notes">${mdLite(u.notes) || '<p class="muted">Pas de notes.</p>'}</div>
      ${u.signingRequired ? `<div class="sub">${icon('shield')} ${u.signed ? 'Release signée : la signature sera vérifiée avant l\'installation.' : 'Release non signée : installation refusée.'}</div>` : ''}
      <div id="updState"></div>
    </div>
    <footer><button class="btn left-btn" id="updSkip">Ignorer cette version</button><button class="btn" data-close>Plus tard</button>
      ${u.canInstall ? `<button class="btn primary" id="updGo">${icon('download')}Mettre à jour</button>` : `<button class="btn primary" data-action="open-url" data-url="${esc(u.url)}">Voir la release</button>`}</footer>`, { wide: true });
  $('#updSkip', m.el).onclick = async () => { await api('skipVersion', u.version); m.close(); toast(`v${u.version} ignorée`); };
  const go = $('#updGo', m.el);
  if (go) go.onclick = async () => {
    go.disabled = true; $('#updSkip', m.el).disabled = true;
    $('#updState', m.el).innerHTML = `<div class="upd-bar"><span id="updFill"></span></div><div class="sub" id="updText">Téléchargement…</div>`;
    try {
      await api('installUpdate');
      $('#updText').textContent = 'Installé ! Redémarrage de Quai…';
      $('#updFill').style.width = '100%';
    } catch (e) {
      $('#updState', m.el).innerHTML = `<div class="err-text">${esc(e.message)}</div>`;
      go.disabled = false; $('#updSkip', m.el).disabled = false;
    }
  };
}
quai.onUpdateProgress((p) => {
  const fill = $('#updFill'), text = $('#updText');
  if (!fill) return;
  if (p.phase === 'download' && p.size) { fill.style.width = `${Math.round((p.got / p.size) * 90)}%`; text.textContent = `Téléchargement… ${bytes(p.got)} / ${bytes(p.size)}`; }
  if (p.phase === 'verified') { text.textContent = 'Signature de la release vérifiée ✓ — téléchargement…'; }
  if (p.phase === 'install') { fill.style.width = '95%'; text.textContent = 'Intégrité vérifiée ✓ — autorise l\'installation dans la fenêtre du système…'; }
});

// ================= Verrou par code =================
async function showLockScreen() {
  if (document.querySelector('.lockscreen')) return;
  $('#modalRoot').innerHTML = '';
  document.querySelectorAll('.login').forEach((x) => x.remove());
  const el = document.createElement('div'); el.className = 'login lockscreen';
  el.innerHTML = `<div class="login-card">
    ${LOGO_IMG('logo-big')}
    <h1>${icon('lock')} Quai est verrouillé</h1>
    <p class="lead">Entre ton code pour accéder à tes conteneurs.</p>
    <form id="lkForm"><input class="input" id="lkCode" type="password" placeholder="Code" autocomplete="off" autofocus>
      <button class="sso dh" type="submit">Déverrouiller</button></form>
    <div class="err-text" id="lkErr"></div>
  </div>`;
  document.body.appendChild(el);
  $('#lkCode', el).focus();
  $('#lkForm', el).onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('unlock', $('#lkCode', el).value);
      el.remove();
      await boot();
    } catch (x) { $('#lkErr', el).textContent = x.message; $('#lkCode', el).value = ''; $('#lkCode', el).focus(); }
  };
}
quai.onLocked(() => { clearInterval(detailTimer); clearInterval(projectLogTimer); $('#main').innerHTML = ''; showLockScreen(); });
async function refreshLockButton() {
  try {
    const st = await api('lockStatus'); S.lock = st;
    $('#btnLock').title = st.enabled ? 'Verrouiller Quai (Ctrl+L)' : 'Protéger Quai par un code';
    $('#btnLock').classList.toggle('lock-off', !st.enabled);
  } catch { /* ignore */ }
}
function lockOrSetup() { if (S.lock?.enabled) api('lockNow'); else showLockSetup(); }
function showLockSetup() {
  const opts = [[5, '5 min'], [15, '15 min'], [30, '30 min'], [60, '1 h'], [0, 'Jamais']].map(([v, l]) => `<option value="${v}" ${v === 15 ? 'selected' : ''}>${l}</option>`).join('');
  const m = modal(`<header>${icon('lock')}<h3>Protéger Quai par un code</h3><button class="icon-btn" data-close>${icon('x')}</button></header>
    <div class="body">
      <div class="help">Sans ce code, personne ne pourra utiliser Quai sur ta session : listes, logs et actions sont bloqués.
        Quai se verrouille aussi à la mise en veille, quand tu verrouilles l'écran et après une période d'inactivité.</div>
      <div class="sec-grid"><input class="input" type="password" id="lsA" placeholder="Code (4 caractères min.)" autocomplete="off">
        <input class="input" type="password" id="lsB" placeholder="Confirme le code" autocomplete="off"></div>
      <div class="field"><label>Verrouillage auto après</label><select class="input" id="lsIdle" style="width:auto">${opts}</select></div>
      <div class="err-text" id="lsErr"></div>
    </div>
    <footer><button class="btn" data-close>Annuler</button><button class="btn primary" id="lsGo">${icon('lock')}Protéger et verrouiller</button></footer>`);
  $('#lsA', m.el).focus();
  $('#lsGo', m.el).onclick = async () => {
    const a = $('#lsA', m.el).value, b = $('#lsB', m.el).value;
    if (a !== b) { $('#lsErr', m.el).textContent = 'Les deux codes ne sont pas identiques.'; return; }
    try {
      await api('lockSet', { current: '', next: a, idleMinutes: Number($('#lsIdle', m.el).value) });
      m.close(); await refreshLockButton(); toast('Code enregistré : Quai se verrouille'); setTimeout(() => api('lockNow'), 600);
    } catch (e) { $('#lsErr', m.el).textContent = e.message; }
  };
}
function securitySection() {
  const st = S.lock || {};
  const idle = st.idleMinutes ?? 15;
  const opts = [[5, '5 min'], [15, '15 min'], [30, '30 min'], [60, '1 h'], [0, 'Jamais']].map(([v, l]) => `<option value="${v}" ${v === idle ? 'selected' : ''}>${l}</option>`).join('');
  return `<div class="section-title" style="margin:8px 0 0">${icon('shield')} Sécurité</div>
    <div class="help">Un code empêche quelqu'un d'utiliser Quai sur ta session : sans le code, Quai refuse toute action Docker.
      Quai se verrouille aussi quand tu verrouilles l'écran, quand le PC se met en veille et après une période d'inactivité.</div>
    ${st.enabled ? `
      <div class="sec-grid">
        <div class="field"><label>Verrouillage auto après</label><select class="input" id="secIdle">${opts}</select></div>
        <div class="field"><label>&nbsp;</label><button class="btn" id="secLockNow">${icon('lock')}Verrouiller maintenant</button></div>
      </div>
      <div class="sec-grid">
        <input class="input" type="password" id="secCur" placeholder="Code actuel" autocomplete="off">
        <input class="input" type="password" id="secNew" placeholder="Nouveau code (4 caractères min.)" autocomplete="off">
      </div>
      <div class="sec-actions"><button class="btn" id="secChange">Changer le code</button><button class="btn danger" id="secRemove">Retirer le code</button><span class="err-text" id="secErr"></span></div>`
    : `<div class="sec-grid">
        <input class="input" type="password" id="secNew" placeholder="Nouveau code (4 caractères min.)" autocomplete="off">
        <input class="input" type="password" id="secNew2" placeholder="Confirme le code" autocomplete="off">
      </div>
      <div class="sec-actions"><select class="input" id="secIdle" style="width:auto">${opts}</select><button class="btn primary" id="secSet">${icon('lock')}Protéger Quai par un code</button><span class="err-text" id="secErr"></span></div>`}`;
}
function wireSecurity(m) {
  const err = (t) => { $('#secErr', m.el).textContent = t; };
  $('#secSet', m.el)?.addEventListener('click', async () => {
    const a = $('#secNew', m.el).value, b = $('#secNew2', m.el).value;
    if (a !== b) return err('Les deux codes ne sont pas identiques.');
    try { await api('lockSet', { current: '', next: a, idleMinutes: Number($('#secIdle', m.el).value) }); toast('Quai est protégé par un code'); m.close(); refreshLockButton(); } catch (e) { err(e.message); }
  });
  $('#secChange', m.el)?.addEventListener('click', async () => {
    try { await api('lockSet', { current: $('#secCur', m.el).value, next: $('#secNew', m.el).value }); toast('Code changé'); m.close(); } catch (e) { err(e.message); }
  });
  $('#secRemove', m.el)?.addEventListener('click', async () => {
    try { await api('lockRemove', $('#secCur', m.el).value); toast('Code retiré'); m.close(); refreshLockButton(); } catch (e) { err(e.message); }
  });
  $('#secIdle', m.el)?.addEventListener('change', async (e) => { if (S.lock?.enabled) { await api('lockIdle', Number(e.target.value)); toast('Délai enregistré'); refreshLockButton(); } });
  $('#secLockNow', m.el)?.addEventListener('click', () => { m.close(); api('lockNow'); });
}

// ================= Temps réel =================
// Chaque événement Docker (create, start, die, destroy, health_status…) rafraîchit l'affichage tout de suite,
// quel que soit le projet ou la commande qui l'a déclenché (terminal, VS Code, docker compose, Quai…).
let liveTimer = null;
quai.onDockerEvent((ev) => {
  clearTimeout(liveTimer);
  liveTimer = setTimeout(() => {
    refresh();
    if (S.view === 'container') renderDetail();
  }, 150);
  if (ev.type === 'container' && ev.action === 'create' && ev.project && !S.projects[ev.project] && S.loaded) toast(`Nouveau projet détecté : ${ev.project}`);
});
quai.onEngineLive((live) => { S.live = live; setEngine(live); if (live) refresh(); });
quai.onOpenProject((p) => go('project', { project: p, projectTab: 'services' }));

// ================= Démarrage =================
const locked = () => !!document.querySelector('.lockscreen');
let booted = false;
async function boot() {
  try { [S.info, S.version] = await Promise.all([api('info'), api('version')]); } catch { /* moteur arrêté */ }
  try { S.live = await api('engineLive'); } catch { /* ignore */ }
  await refresh();
  refreshStats();
  await loadAccount();
  await refreshLockButton();
  if (!document.querySelector('.login')) await showWhatsNew();
  if (!booted) {
    booted = true;
    setTimeout(() => checkForUpdate(), 4000);
    setInterval(() => checkForUpdate(), 30 * 60 * 1000);
    // Au retour sur la fenêtre, revérifier si la dernière vérification date de plus de 30 min
    window.addEventListener('focus', () => { if (Date.now() - lastCheck > 30 * 60 * 1000) checkForUpdate(); });
  }
}
$('#main').innerHTML = '<div class="skeleton-head"></div><div class="skeleton-cards"><div></div><div></div><div></div><div></div></div><div class="skeleton-chart"></div>';
(async () => {
  document.querySelectorAll('[data-icon]').forEach((el) => { el.outerHTML = icon(el.dataset.icon); });
  setTheme(localStorage.getItem('theme') || 'dark');
  await initVersion();
  setInterval(() => { if (!locked() && !$('#modalRoot').innerHTML && !document.hidden) refresh(); }, 10000);
  setInterval(() => { if (!locked()) refreshStats(); }, 4000);
  setInterval(async () => { if (locked()) return; try { S.info = await api('info'); } catch { /* ignore */ } }, 15000);
  const st = await api('lockStatus').catch(() => ({}));
  S.lock = st;
  if (st.locked) showLockScreen(); else boot();
})();
