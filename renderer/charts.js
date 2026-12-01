/* Graphiques de Quai : courbes temporelles en SVG, sans dépendance.
   - une couleur par conteneur, attribuée dans un ordre fixe (palette validée daltonisme, thème clair et sombre) ;
   - légende dès 2 séries, étiquettes en bout de courbe jusqu'à 4 séries ;
   - ligne verticale + infobulle au survol ; trous dans la courbe quand un conteneur était arrêté. */

const SERIES_COLORS = {
  dark: ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'],
  light: ['#2a78d6', '#eb6834', '#1baf7a', '#eda100', '#e87ba4', '#008300', '#6250d6', '#e34948'],
};
const OTHER_COLOR = { dark: '#7d8da1', light: '#8c9aad' };
const themeName = () => (document.documentElement.dataset.theme === 'light' ? 'light' : 'dark');
const seriesColor = (slot) => (slot < 0 ? OTHER_COLOR[themeName()] : SERIES_COLORS[themeName()][slot % 8]);

const CHARTS = new Map();
const escH = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function niceTicks(max, count = 4) {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) || 10 * mag;
  const ticks = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(+v.toFixed(10));
  if (ticks.at(-1) < max) ticks.push(ticks.at(-1) + step);
  return ticks;
}
function timeLabel(t, span) {
  const d = new Date(t);
  return span > 12 * 3600e3 ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
}

// opts : { series: [{ key, label, slot, pts: [[t, v]] }], from, to, fmt, gap, height }
function lineChartHtml(id, opts) {
  CHARTS.set(id, opts);
  const multi = opts.series.length >= 2;
  const legend = multi ? `<div class="lc-legend">${opts.series.map((s) => `<span class="lc-key"><i style="background:${seriesColor(s.slot)}"></i>${escH(s.label)}</span>`).join('')}</div>` : '';
  return `${legend}<div class="lc" id="${id}" style="height:${opts.height || 220}px"></div>`;
}

function drawCharts() {
  for (const [id, o] of CHARTS) {
    const el = document.getElementById(id);
    if (!el) { CHARTS.delete(id); continue; }
    drawChart(el, o);
  }
}

function drawChart(el, o) {
  const W = el.clientWidth || 600, H = el.clientHeight || 220;
  const direct = o.series.length >= 1 && o.series.length <= 4;
  const M = { l: 56, r: direct ? 118 : 14, t: 12, b: 28 };
  const iw = Math.max(50, W - M.l - M.r), ih = Math.max(40, H - M.t - M.b);
  const maxV = Math.max(o.minMax || 0, ...o.series.flatMap((s) => s.pts.map((p) => p[1])));
  const ticks = niceTicks(maxV * 1.08);
  const yMax = ticks.at(-1) || 1;
  const x = (t) => M.l + ((t - o.from) / (o.to - o.from)) * iw;
  const y = (v) => M.t + ih - (v / yMax) * ih;

  const grid = ticks.map((v) => `<line class="lc-grid" x1="${M.l}" x2="${M.l + iw}" y1="${y(v)}" y2="${y(v)}"/><text class="lc-ax" x="${M.l - 8}" y="${y(v) + 4}" text-anchor="end">${escH(o.fmt(v, true))}</text>`).join('');
  const nX = Math.max(2, Math.min(6, Math.floor(iw / 110)));
  const xt = Array.from({ length: nX + 1 }, (_, i) => o.from + ((o.to - o.from) * i) / nX)
    .map((t, i) => `<text class="lc-ax" x="${x(t)}" y="${H - 8}" text-anchor="${i === 0 ? 'start' : i === nX ? 'end' : 'middle'}">${timeLabel(t, o.to - o.from)}</text>`).join('');

  const paths = o.series.map((s) => {
    let d = '', prev = null;
    for (const [t, v] of s.pts) {
      const jump = !prev || t - prev > (o.gap || Infinity);
      d += `${jump ? 'M' : 'L'}${x(t).toFixed(1)},${y(v).toFixed(1)}`;
      prev = t;
    }
    return `<path class="lc-line" d="${d}" stroke="${seriesColor(s.slot)}"/>`;
  }).join('');

  // Étiquettes directes en bout de courbe (texte en encre, pastille de couleur), sans chevauchement
  let labels = '';
  if (direct) {
    const ends = o.series.filter((s) => s.pts.length).map((s) => ({ s, yy: y(s.pts.at(-1)[1]) })).sort((a, b) => a.yy - b.yy);
    // Espacement minimal de 15 px, en gardant toutes les étiquettes dans la zone du graphique
    for (let i = 1; i < ends.length; i++) if (ends[i].yy - ends[i - 1].yy < 15) ends[i].yy = ends[i - 1].yy + 15;
    const bottom = M.t + ih;
    if (ends.length && ends.at(-1).yy > bottom) {
      ends[ends.length - 1].yy = bottom;
      for (let i = ends.length - 2; i >= 0; i--) if (ends[i + 1].yy - ends[i].yy < 15) ends[i].yy = ends[i + 1].yy - 15;
    }
    labels = ends.map(({ s, yy }) => `<circle cx="${M.l + iw + 10}" cy="${yy}" r="3.5" fill="${seriesColor(s.slot)}"/><text class="lc-lbl" x="${M.l + iw + 18}" y="${yy + 4}">${escH(s.label.length > 13 ? s.label.slice(0, 12) + '…' : s.label)}</text>`).join('');
  }

  el.innerHTML = `<svg width="${W}" height="${H}" role="img" aria-label="${escH(o.aria || '')}">${grid}<line class="lc-base" x1="${M.l}" x2="${M.l + iw}" y1="${y(0)}" y2="${y(0)}"/>${paths}${labels}${xt}
    <g class="lc-hover" style="display:none"><line class="lc-cross" y1="${M.t}" y2="${M.t + ih}"/><g class="lc-dots"></g></g>
    <rect class="lc-hit" x="${M.l}" y="${M.t}" width="${iw}" height="${ih}" fill="transparent"/></svg><div class="lc-tip" style="display:none"></div>`;

  // Survol : point le plus proche dans le temps pour chaque série
  const svg = el.querySelector('svg'), hov = el.querySelector('.lc-hover'), tip = el.querySelector('.lc-tip');
  const all = [...new Set(o.series.flatMap((s) => s.pts.map((p) => p[0])))].sort((a, b) => a - b);
  el.querySelector('.lc-hit').addEventListener('mousemove', (e) => {
    if (!all.length) return;
    const r = svg.getBoundingClientRect();
    const t = o.from + ((e.clientX - r.left - M.l) / iw) * (o.to - o.from);
    let best = all[0];
    for (const v of all) if (Math.abs(v - t) < Math.abs(best - t)) best = v;
    const rows = o.series.map((s) => {
      let p = null;
      for (const q of s.pts) if (!p || Math.abs(q[0] - best) < Math.abs(p[0] - best)) p = q;
      return p && Math.abs(p[0] - best) <= (o.gap || Infinity) / 2 ? { s, v: p[1], t: p[0] } : null;
    }).filter(Boolean).sort((a, b) => b.v - a.v);
    hov.style.display = '';
    hov.querySelector('.lc-cross').setAttribute('x1', x(best));
    hov.querySelector('.lc-cross').setAttribute('x2', x(best));
    hov.querySelector('.lc-dots').innerHTML = rows.map((r2) => `<circle cx="${x(r2.t)}" cy="${y(r2.v)}" r="4.5" fill="${seriesColor(r2.s.slot)}" class="lc-dot"/>`).join('');
    tip.style.display = '';
    tip.innerHTML = `<div class="lc-tip-t">${new Date(best).toLocaleString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit', day: '2-digit', month: '2-digit' })}</div>` +
      rows.map((r2) => `<div class="lc-tip-r"><i style="background:${seriesColor(r2.s.slot)}"></i><span>${escH(r2.s.label)}</span><b>${escH(o.fmt(r2.v))}</b></div>`).join('');
    const tx = x(best) + 14, flip = tx + 220 > W;
    tip.style.left = `${flip ? x(best) - 14 - tip.offsetWidth : tx}px`;
    tip.style.top = `${M.t}px`;
  });
  el.querySelector('.lc-hit').addEventListener('mouseleave', () => { hov.style.display = 'none'; tip.style.display = 'none'; });
}

// Mini-courbe pour les lignes de tableau (une seule série, pas de légende)
function sparkHtml(pts, color, w = 64, h = 20) {
  if (!pts || pts.length < 2) return '';
  const t0 = pts[0][0], t1 = pts.at(-1)[0] || t0 + 1, max = Math.max(1, ...pts.map((p) => p[1]));
  const d = pts.map((p, i) => `${i ? 'L' : 'M'}${(((p[0] - t0) / (t1 - t0 || 1)) * (w - 2) + 1).toFixed(1)},${(h - 2 - (p[1] / max) * (h - 4)).toFixed(1)}`).join('');
  return `<svg class="spark" width="${w}" height="${h}" aria-hidden="true"><path d="${d}" stroke="${color}"/></svg>`;
}

let chartResizeTimer = null;
window.addEventListener('resize', () => { clearTimeout(chartResizeTimer); chartResizeTimer = setTimeout(drawCharts, 120); });
