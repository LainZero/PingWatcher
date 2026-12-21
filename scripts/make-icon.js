'use strict';
// assets/icon.svg から assets/icon.png (256px) と assets/icon.ico (16〜256px) を生成する。
// 実行: npm run icon   (Electron の Chromium で SVG を描画するので追加の依存は不要)
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ASSETS = path.join(__dirname, '..', 'assets');
const SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

// PNG を格納した ICO ファイルを組み立てる(Windows Vista 以降は PNG 埋め込みに対応)
function buildIco(pngs) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);            // 1 = アイコン
  header.writeUInt16LE(pngs.length, 4);
  const dir = Buffer.alloc(16 * pngs.length);
  let offset = 6 + dir.length;
  pngs.forEach(({ size, buf }, i) => {
    const o = i * 16;
    dir.writeUInt8(size >= 256 ? 0 : size, o);     // 幅 (0 = 256)
    dir.writeUInt8(size >= 256 ? 0 : size, o + 1); // 高さ
    dir.writeUInt8(0, o + 2);
    dir.writeUInt8(0, o + 3);
    dir.writeUInt16LE(1, o + 4);                   // プレーン数
    dir.writeUInt16LE(32, o + 6);                  // ビット深度
    dir.writeUInt32LE(buf.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += buf.length;
  });
  return Buffer.concat([header, dir, ...pngs.map((p) => p.buf)]);
}

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const svg = fs.readFileSync(path.join(ASSETS, 'icon.svg'), 'utf8');
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await win.loadURL('data:text/html,<html><body></body></html>');

  const script = `(async () => {
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,' + ${JSON.stringify(Buffer.from(svg).toString('base64'))};
    await img.decode();
    const out = {};
    for (const s of ${JSON.stringify(SIZES)}) {
      const c = document.createElement('canvas');
      c.width = c.height = s;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, s, s);
      out[s] = c.toDataURL('image/png').split(',')[1];
    }
    return out;
  })()`;
  const result = await win.webContents.executeJavaScript(script);
  const pngs = SIZES.map((size) => ({ size, buf: Buffer.from(result[size], 'base64') }));

  fs.writeFileSync(path.join(ASSETS, 'icon.png'), pngs.find((p) => p.size === 256).buf);
  fs.writeFileSync(path.join(ASSETS, 'icon.ico'), buildIco(pngs));
  console.log('generated: assets/icon.png, assets/icon.ico');
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
