'use strict';
// Draws the app icon and writes it as PNG files and a Windows .ico: `npx electron scripts/make-icon.js <folder>`
// The knight is the white knight of the cm-chessboard piece set (CC BY-SA 3.0, see README).

const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const out = path.resolve(process.argv[process.argv.length - 1]);
const sprite = fs.readFileSync(require.resolve('cm-chessboard/assets/pieces/standard.svg'), 'utf8');

const page = (size) => `<!doctype html><html><body style="margin:0;background:transparent;overflow:hidden">
<div style="position:absolute;left:-9999px;top:0">${sprite}</div>
<svg width="${size}" height="${size}" viewBox="0 0 512 512" xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#93c85a"/><stop offset="1" stop-color="#5b8a33"/></linearGradient></defs>
  <rect width="512" height="512" rx="112" fill="url(#g)"/>
  <use href="#wn" transform="translate(46 41) scale(10)"/>
</svg></body></html>`;

function render(size) {
  return new Promise((resolve, reject) => {
    const win = new BrowserWindow({ width: size, height: size, show: false, transparent: true, frame: false, webPreferences: { offscreen: true } });
    let latest = null;
    win.webContents.on('paint', (_event, _dirty, image) => { latest = image; });
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        win.close();
        latest ? resolve(latest.toPNG()) : reject(new Error('nothing was drawn'));
      }, 600);
    });
    win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page(size))}`);
  });
}

/** A .ico file can hold PNG pictures directly. */
function ico(pictures) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pictures.length, 4);
  let offset = 6 + 16 * pictures.length;
  const entries = pictures.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry[0] = size === 256 ? 0 : size;
    entry[1] = size === 256 ? 0 : size;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });
  return Buffer.concat([header, ...entries, ...pictures.map((p) => p.png)]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  const sizes = [16, 24, 32, 48, 64, 128, 180, 192, 256, 512];
  // A window cannot be made tiny, so draw once large and scale down.
  const master = await render(512);
  const pngs = {};
  for (const size of sizes) {
    pngs[size] = size === 512 ? master : nativeImage.createFromBuffer(master).resize({ width: size, height: size, quality: 'best' }).toPNG();
    fs.writeFileSync(path.join(out, `icon-${size}.png`), pngs[size]);
  }
  fs.writeFileSync(path.join(out, 'icon.ico'), ico([16, 24, 32, 48, 64, 128, 256].map((size) => ({ size, png: pngs[size] }))));
  console.log('wrote', sizes.length, 'PNG files and icon.ico to', out);
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
