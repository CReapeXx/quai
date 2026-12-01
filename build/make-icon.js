// Génère build/icon.png et les tailles hicolor (512 → 32) à partir de build/icon.svg
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
const SIZES = [512, 256, 128, 64, 48, 32];

app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'), 'utf8');
  const w = new BrowserWindow({ width: 512, height: 512, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html,' + encodeURIComponent(`<body style="margin:0;background:transparent;overflow:hidden">${svg.replace('width="512" height="512"', 'width="512" height="512" style="display:block"')}</body>`));
  await new Promise((r) => setTimeout(r, 600));
  const img = await w.capturePage({ x: 0, y: 0, width: 512, height: 512 });
  fs.mkdirSync(path.join(__dirname, 'icons'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'icon.png'), img.resize({ width: 512, height: 512, quality: 'best' }).toPNG());
  for (const s of SIZES) fs.writeFileSync(path.join(__dirname, 'icons', `${s}.png`), img.resize({ width: s, height: s, quality: 'best' }).toPNG());
  app.quit();
});
