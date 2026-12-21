'use strict';
(async () => {
  const CAP = 1024;       // 保持するサンプル数(最大表示範囲 10分=600 より多め。固定長でGCを発生させない)
  const HEADER = 34;      // 集計期間ドロップダウンの領域
  const TITLE_H = 22;     // グラフタイトルの領域
  const AXIS_H = 32;      // 下部の時刻ラベルの領域
  const PAD_R = 8;        // 右余白
  const STATS_X = 16;     // 統計表示の左余白
  const MIN_GRID_PX = 20; // Y軸ラベルの最小間隔(これより詰まる場合は間引く)
  const FONT_AXIS = '15px "Segoe UI", Meiryo, sans-serif';
  const FONT_STATS = '12px "Segoe UI", Meiryo, sans-serif';
  const FONT_TITLE = 'bold 13px "Segoe UI", Meiryo, sans-serif';

  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('2d', { alpha: false });
  const panel = document.getElementById('panel');
  const gear = document.getElementById('gear');
  const rangeBox = document.getElementById('range');
  const rangeSel = document.getElementById('rangeMin');
  const errEl = document.getElementById('err');
  const fields = ['name', 'host', 'yStep', 'maxMs', 'bgColor', 'barColor', 'failColor', 'textColor'];

  // リングバッファ: 値(NaN = 失敗)と取得時刻
  const data = new Float32Array(CAP);
  const times = new Float64Array(CAP);
  let head = 0;   // 次に書き込む位置
  let count = 0;

  let { settings, defaults } = await window.api.getSettings();
  let W = 0, H = 0;

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    W = canvas.clientWidth; H = canvas.clientHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    draw();
  }

  const idx = (i) => (head - 1 - i + CAP) % CAP; // i = 0 が最新
  const at = (i) => data[idx(i)];
  const p2 = (n) => (n < 10 ? '0' : '') + n;
  function hms(t) {
    const d = new Date(t);
    return `${p2(d.getHours())}:${p2(d.getMinutes())}:${p2(d.getSeconds())}`;
  }

  function applyTheme() {
    const s = settings;
    document.body.style.background = s.bgColor;
    gear.style.color = s.textColor;
    rangeBox.style.color = s.textColor;
    rangeSel.value = String(s.rangeMin);
  }

  function draw() {
    if (document.hidden || !W) return; // 非表示中は描画しない
    const s = settings;
    ctx.fillStyle = s.bgColor;
    ctx.fillRect(0, 0, W, H);

    const slots = s.rangeMin * 60;          // 1秒1本なので 分×60 本
    const n = Math.min(count, slots);
    const yStep = s.yStep || 5;

    // 縦軸の最大値: 表示中の最大値を目盛り間隔の倍数に切り上げ
    let max = s.maxMs;
    if (!max) {
      let m = 0;
      for (let i = 0; i < n; i++) { const v = at(i); if (v > m) m = v; }
      max = Math.max(1, Math.ceil(m / yStep)) * yStep;
      if (max <= m) max += yStep; // ちょうど目盛りと同じ値なら1段上げて余白を確保
    }

    // プロット領域
    ctx.font = FONT_AXIS;
    const gutter = Math.ceil(ctx.measureText(`${max}ms`).width) + 10;
    const plotL = gutter, plotR = W - PAD_R, plotW = plotR - plotL;
    const plotT = HEADER + TITLE_H + 8, plotB = H - AXIS_H;
    const plotH = plotB - plotT;
    if (plotW <= 0 || plotH <= 0) return;
    const yOf = (v) => plotB - Math.min(1, v / max) * plotH;

    // 左上: 現在値と、集計期間内の avg / min / max / loss
    let sum = 0, ok = 0, mn = Infinity, mx = 0;
    for (let i = 0; i < n; i++) {
      const v = at(i);
      if (v !== v) continue;
      ok++; sum += v; if (v < mn) mn = v; if (v > mx) mx = v;
    }
    const cur = n ? at(0) : NaN;
    const fmt = (v) => (ok ? String(v) : '-');
    ctx.fillStyle = s.textColor;
    ctx.font = FONT_STATS;
    ctx.textBaseline = 'middle';
    // 各項目を固定幅の欄に置き、値は欄の右端に揃える(桁数が変わっても位置がブレない)
    // [ラベル, 値, 欄幅を決めるための最大想定文字列]
    const stats = [
      ['', !n ? '-' : cur !== cur ? 'timeout' : cur === 0 ? '<1ms' : cur + 'ms', 'timeout'],
      ['avg', fmt(ok && (sum / ok).toFixed(1)), '999.9'],
      ['min', fmt(mn), '999'],
      ['max', fmt(mx), '999'],
      ['loss', (n ? Math.round((n - ok) / n * 100) : 0) + '%', '100%'],
    ];
    let x = STATS_X;
    const sy = HEADER / 2 + 2;
    for (const [label, val, tmpl] of stats) {
      if (label) {
        ctx.globalAlpha = 0.6;
        ctx.textAlign = 'left';
        ctx.fillText(label, x, sy);
        ctx.globalAlpha = 1;
        x += ctx.measureText(label).width + 5;
      }
      x += ctx.measureText(tmpl).width;
      ctx.textAlign = 'right';
      ctx.fillText(val, x, sy);
      x += 14;
    }

    // タイトル
    ctx.font = FONT_TITLE;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(s.name || s.host, W / 2, HEADER + TITLE_H / 2);

    // Y軸ラベル(0ms から yStep ごと。詰まる場合は yStep の倍数で間引く)
    let step = yStep;
    while (step / max * plotH < MIN_GRID_PX) step += yStep;
    ctx.font = FONT_AXIS;
    ctx.textAlign = 'right';
    for (let v = 0; v <= max + 1e-9; v += step) {
      ctx.fillText(`${v}ms`, gutter - 6, Math.round(yOf(v)));
    }

    // 棒グラフ(右端が最新)。色ごとにまとめてパスを作り fill 1回で描く
    const slot = plotW / slots;
    const gap = slot >= 2.5 ? Math.max(1, Math.round(slot * 0.3)) : 0;
    const snap = slot >= 2; // 十分太いときはピクセル境界に揃えてくっきり描く
    const round = slot - gap >= 3 && typeof ctx.roundRect === 'function';
    const barPath = (i, top) => {
      let x0 = plotR - (i + 1) * slot, x1 = plotR - i * slot;
      if (snap) { x0 = Math.round(x0); x1 = Math.round(x1); }
      const w = x1 - x0 - gap, h = plotB - top;
      if (round) ctx.roundRect(x0 + gap, top, w, h, [Math.min(w / 2, 3, h), Math.min(w / 2, 3, h), 0, 0]);
      else ctx.rect(x0 + gap, top, w, h);
    };
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const v = at(i);
      if (v === v) barPath(i, Math.min(plotB - 1, yOf(v)));
    }
    ctx.fillStyle = s.barColor;
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      if (at(i) !== at(i)) barPath(i, plotT);
    }
    ctx.fillStyle = s.failColor;
    ctx.globalAlpha = 0.6;
    ctx.fill();
    ctx.globalAlpha = 1;

    // X軸ラベル: 左端 = 表示中で最古の取得時刻、右端 = 最新の取得時刻
    if (n) {
      ctx.fillStyle = s.textColor;
      ctx.textBaseline = 'middle';
      const ty = plotB + AXIS_H / 2 + 4;
      // 位置は常に左端・右端に固定
      ctx.textAlign = 'right';
      ctx.fillText(hms(times[idx(0)]), W - 4, ty);
      ctx.textAlign = 'left';
      ctx.fillText(hms(times[idx(n - 1)]), 4, ty);
    }
  }

  window.api.onPing((v) => {
    data[head] = v == null ? NaN : v;
    times[head] = Date.now();
    head = (head + 1) % CAP;
    if (count < CAP) count++;
    draw();
  });

  // ---- 集計期間 ----
  rangeSel.onchange = async () => {
    const r = await window.api.setSettings({ rangeMin: Number(rangeSel.value) });
    if (r.ok) settings = r.settings;
    rangeSel.blur();
    draw();
  };

  // ---- 設定パネル ----
  function fill(s) {
    for (const k of fields) document.getElementById(k).value = s[k];
  }
  function read() {
    const o = {};
    for (const k of fields) o[k] = document.getElementById(k).value;
    o.maxMs = Number(o.maxMs) || 0;
    o.yStep = Number(o.yStep) || defaults.yStep;
    return o;
  }
  gear.onclick = () => { fill(settings); errEl.textContent = ''; panel.classList.add('open'); };
  document.getElementById('cancel').onclick = () => panel.classList.remove('open');
  document.getElementById('reset').onclick = () => fill(defaults);
  panel.onsubmit = async (e) => {
    e.preventDefault();
    const next = read();
    const hostChanged = next.host.trim() !== settings.host;
    const r = await window.api.setSettings(next);
    if (!r.ok) { errEl.textContent = r.error; return; }
    settings = r.settings;
    if (hostChanged) { head = 0; count = 0; } // 宛先が変わったら履歴をクリア
    panel.classList.remove('open');
    applyTheme();
    draw();
  };

  let rt = 0;
  window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(resize, 50); });
  document.addEventListener('visibilitychange', draw);
  applyTheme();
  resize();
})();
