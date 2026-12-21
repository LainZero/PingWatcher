'use strict';
const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// ---- 軽量化のためのスイッチ ----
// GPUプロセスのメモリを抑える(1秒に1回の2D描画なのでソフトウェアで十分)
app.disableHardwareAcceleration();
// GPUプロセスをメインプロセスに統合してプロセス数とメモリを削減
app.commandLine.appendSwitch('in-process-gpu');
// 予備レンダラープロセスを作らない / ネットワークサービスをメインプロセス内で動かす
app.commandLine.appendSwitch('disable-features', 'SpareRendererForSitePerProcess');
app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2');
app.commandLine.appendSwitch('js-flags', '--max-old-space-size=64');

const DEFAULTS = {
  host: '8.8.8.8',
  name: '',     // グラフのタイトル(空なら宛先を表示)
  bgColor: '#333333',
  barColor: '#10B981',  // ロス率 0% の色
  failColor: '#EF4444', // 失敗した回と、ロス率 29% 以上の色
  textColor: '#FFFFFF',
  maxMs: 0,     // 0 = 自動スケール
  yStep: 5,     // Y軸の目盛り間隔(ms)
  rangeMin: 3,  // 表示範囲(分): 3 / 5 / 10
};
const RANGES = [3, 5, 10];

// Chromium のキャッシュ等の保存先は %APPDATA%\pingwatcher に固定
app.setPath('userData', path.join(app.getPath('appData'), 'pingwatcher'));

// settings.json は実行ファイルと同じフォルダに置く
//   ポータブル版: 起動したexeのフォルダ(本体は一時フォルダに展開されて動くため環境変数で取得)
//   インストール版・展開済み版: Ping Watcher.exe のフォルダ
//   開発時(npm start): プロジェクトのルート
function exeDir() {
  if (process.env.PORTABLE_EXECUTABLE_DIR) return process.env.PORTABLE_EXECUTABLE_DIR;
  if (app.isPackaged) return path.dirname(process.execPath);
  return app.getAppPath();
}
const SETTINGS_FILE = 'settings.json';
let settingsPath = path.join(exeDir(), SETTINGS_FILE);
// 書き込めない場所(Program Files など)に置かれた場合の退避先
const fallbackPath = path.join(app.getPath('userData'), SETTINGS_FILE);
let settings = { ...DEFAULTS };
let win = null;
let pingProc = null;
let restartTimer = null;

function readJson(p) {
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

function loadSettings() {
  // exeと同じフォルダ → 退避先(以前のバージョンの保存先でもある)の順に探す
  let saved = readJson(settingsPath);
  if (!saved) {
    saved = readJson(fallbackPath);
    if (saved) {
      settings = { ...DEFAULTS, ...saved };
      migrateColors();
      saveSettings(); // exeと同じフォルダへ移す(書き込めなければ退避先のまま)
      return;
    }
  }
  settings = { ...DEFAULTS, ...(saved || {}) };
  if (migrateColors()) saveSettings();
}

// v1.0.0 の既定色(棒 #00FF00 / 失敗 #FF3333)のままなら、新しい既定色に置き換える。
// 設定ファイルには全項目が保存されるため、こうしないと既定色の変更が既存ユーザーに反映されない
function migrateColors() {
  const up = (v) => String(v || '').toUpperCase();
  if (up(settings.barColor) === '#00FF00' && up(settings.failColor) === '#FF3333') {
    settings.barColor = DEFAULTS.barColor;
    settings.failColor = DEFAULTS.failColor;
    return true;
  }
  return false;
}

function saveSettings() {
  const json = JSON.stringify(settings, null, 2);
  try {
    fs.writeFileSync(settingsPath, json);
  } catch (e) {
    if (settingsPath === fallbackPath) { console.error('settings save failed:', e); return; }
    console.error(`cannot write ${settingsPath}, using ${fallbackPath}:`, e.code);
    settingsPath = fallbackPath;
    try {
      fs.mkdirSync(path.dirname(fallbackPath), { recursive: true });
      fs.writeFileSync(fallbackPath, json);
    } catch (e2) {
      console.error('settings save failed:', e2);
    }
  }
}

function send(value) {
  if (win && !win.isDestroyed()) win.webContents.send('ping', value);
}

// ホスト名として妥当な文字だけ許可(ping.exe へ渡す引数の安全確保)
function isValidHost(h) {
  return typeof h === 'string' && /^[A-Za-z0-9.\-:%\[\]]{1,253}$/.test(h) && !h.startsWith('-');
}

// ping.exe を1プロセスだけ常駐させ (-t)、毎秒出力される行を読む。
// 毎秒プロセスを起動するより CPU/メモリ負荷がはるかに小さい。
function startPing() {
  stopPing();
  if (!isValidHost(settings.host)) {
    send(null);
    return;
  }
  const proc = spawn('ping.exe', ['-t', '-w', '1000', settings.host], {
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  pingProc = proc;

  let buf = '';
  let headerSeen = false;
  // 出力はコンソールのコードページ (日本語環境では CP932)。
  // 解析に必要な "=12ms" / "<1ms" は ASCII なので latin1 で十分。
  proc.stdout.setEncoding('latin1');
  proc.stdout.on('data', (chunk) => {
    if (pingProc !== proc) return; // 宛先変更で停止済みのプロセス
    buf += chunk;
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      if (!headerSeen) { headerSeen = true; continue; } // "Pinging x with 32 bytes..." 行
      const m = /([=<])\s*(\d+)\s*ms/i.exec(line);
      if (m) send(m[1] === '<' ? 0 : Number(m[2]));
      else send(null); // タイムアウト / 到達不能 / 一般エラー
    }
  });

  proc.on('exit', () => {
    if (pingProc !== proc) return; // 意図的な停止
    pingProc = null;
    // 名前解決失敗などで終了した場合は失敗として記録し、5秒後に再試行
    send(null);
    restartTimer = setTimeout(startPing, 5000);
  });
}

function stopPing() {
  clearTimeout(restartTimer);
  restartTimer = null;
  if (pingProc) {
    const p = pingProc;
    pingProc = null;
    p.kill();
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 680,
    height: 300,
    minWidth: 520,
    minHeight: 180,
    backgroundColor: settings.bgColor,
    title: `Ping Watcher v${app.getVersion()}`, // バージョンは package.json の version
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  // タイトルは "Ping Watcher v<バージョン>" で固定(ページ側の <title> で書き換えさせない)
  win.on('page-title-updated', (e) => e.preventDefault());
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('closed', () => { win = null; });
}

ipcMain.handle('get-settings', () => ({ settings, defaults: DEFAULTS }));
ipcMain.handle('set-settings', (_e, next) => {
  const prevHost = settings.host;
  const clean = {};
  for (const k of Object.keys(DEFAULTS)) {
    if (next && k in next) clean[k] = next[k];
  }
  if ('host' in clean) {
    clean.host = String(clean.host).trim();
    if (!isValidHost(clean.host)) return { ok: false, error: '宛先が不正です' };
  }
  if ('name' in clean) clean.name = String(clean.name).trim().slice(0, 64);
  for (const k of ['bgColor', 'barColor', 'failColor', 'textColor']) {
    if (k in clean && !/^#[0-9A-Fa-f]{6}$/.test(clean[k])) delete clean[k];
  }
  if ('maxMs' in clean) clean.maxMs = Math.max(0, Math.min(100000, Number(clean.maxMs) || 0));
  if ('yStep' in clean) clean.yStep = Math.max(1, Math.min(10000, Number(clean.yStep) || DEFAULTS.yStep));
  if ('rangeMin' in clean) {
    clean.rangeMin = Number(clean.rangeMin);
    if (!RANGES.includes(clean.rangeMin)) delete clean.rangeMin;
  }
  settings = { ...settings, ...clean };
  saveSettings();
  if (settings.host !== prevHost) startPing();
  if (win) win.setBackgroundColor(settings.bgColor);
  return { ok: true, settings };
});

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  loadSettings();
  createWindow();
  startPing();
});

app.on('window-all-closed', () => {
  stopPing();
  app.quit();
});
app.on('before-quit', stopPing);
