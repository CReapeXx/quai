// Sécurité de Quai : verrou par code, vérification des appels IPC, validation des entrées.
const crypto = require('crypto');

const LOCK_FREE = new Set([
  // Ce qui reste accessible quand Quai est verrouillé
  'lockStatus', 'unlock', 'appVersion', 'whatsNew', 'checkUpdate',
]);

function createSecurity({ loadConfig, saveConfig, onLock }) {
  let unlocked = false;
  let failures = 0;
  let blockedUntil = 0;

  const lockCfg = () => loadConfig().lock || null;
  const enabled = () => !!lockCfg()?.hash;
  const isLocked = () => enabled() && !unlocked;

  function hash(code, salt) {
    return crypto.scryptSync(String(code), Buffer.from(salt, 'hex'), 64, { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }).toString('hex');
  }
  function check(code) {
    const l = lockCfg();
    if (!l) return true;
    const h = Buffer.from(hash(code, l.salt), 'hex');
    const ref = Buffer.from(l.hash, 'hex');
    return h.length === ref.length && crypto.timingSafeEqual(h, ref);
  }
  function validCode(code) {
    if (typeof code !== 'string' || code.length < 4 || code.length > 128) throw new Error('Le code doit faire au moins 4 caractères.');
  }

  return {
    LOCK_FREE,
    isLocked,
    status: () => ({ enabled: enabled(), locked: isLocked(), idleMinutes: lockCfg()?.idleMinutes ?? 15, blockedFor: Math.max(0, Math.ceil((blockedUntil - Date.now()) / 1000)) }),
    unlock(code) {
      if (!enabled()) { unlocked = true; return true; }
      if (Date.now() < blockedUntil) throw new Error(`Trop d'essais. Réessaie dans ${Math.ceil((blockedUntil - Date.now()) / 1000)} s.`);
      if (check(code)) { unlocked = true; failures = 0; return true; }
      failures++;
      // Après 5 échecs : attente qui double à chaque nouvel échec (30 s, 60 s, 120 s…, max 15 min)
      if (failures >= 5) blockedUntil = Date.now() + Math.min(15 * 60, 30 * 2 ** (failures - 5)) * 1000;
      throw new Error('Code incorrect.');
    },
    lockNow() { if (enabled()) { unlocked = false; onLock?.(); } return isLocked(); },
    setCode(current, next, idleMinutes) {
      if (enabled() && !check(current)) throw new Error('Code actuel incorrect.');
      validCode(next);
      const salt = crypto.randomBytes(16).toString('hex');
      const c = loadConfig();
      c.lock = { salt, hash: hash(next, salt), idleMinutes: Number.isFinite(idleMinutes) ? idleMinutes : (c.lock?.idleMinutes ?? 15) };
      saveConfig(c);
      unlocked = true;
      return true;
    },
    setIdle(minutes) {
      const c = loadConfig();
      if (!c.lock) return false;
      c.lock.idleMinutes = Math.max(0, Math.min(24 * 60, Number(minutes) || 0));
      saveConfig(c);
      return true;
    },
    removeCode(current) {
      if (enabled() && !check(current)) throw new Error('Code incorrect.');
      const c = loadConfig();
      delete c.lock;
      saveConfig(c);
      unlocked = true;
      return true;
    },
  };
}

// ---------- Validation des entrées venant de l'interface ----------
const RE_ID = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/; // id ou nom de conteneur / volume / réseau
const RE_PROJECT = /^[a-z0-9][a-z0-9_-]{0,62}$/; // règle de nommage des projets Compose
const RE_IMAGE = /^[a-zA-Z0-9][a-zA-Z0-9_.\/:@-]{0,254}$/;
function assertId(v, what = 'identifiant') { if (typeof v !== 'string' || !RE_ID.test(v.replace(/^sha256:/, ''))) throw new Error(`${what} invalide`); return v; }
function assertProject(v) { if (typeof v !== 'string' || !RE_PROJECT.test(v)) throw new Error('Nom de projet invalide'); return v; }
function assertImage(v) { if (typeof v !== 'string' || !RE_IMAGE.test(v)) throw new Error('Nom d\'image invalide'); return v; }
function safeExternalUrl(url) {
  try {
    const u = new URL(url);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname)) return true;
  } catch { /* URL invalide */ }
  return false;
}

module.exports = { createSecurity, assertId, assertProject, assertImage, safeExternalUrl };
