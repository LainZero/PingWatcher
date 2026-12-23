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
  const LOSS_WINDOW = 60;  // 棒の色を決めるロス率の対象(その棒までの直近の回数)
  const BAR_RADIUS = 4;    // 棒の上端の角丸

  // ロス率(%)→色。30段階(0% = 緑 … 29%以上 = 赤)
  const LOSS_PALETTE = [
    '#10B981', '#10BA73', '#10BF66', '#10C158', '#0EC449', '#16C837', '#2ACC28', '#47CF1B', '#63D216', '#7CD51A',
    '#97D81F', '#B0DB26', '#C7DE2D', '#DBE134', '#E4D63C', '#E7CA46', '#E9BE4E', '#EAB24F', '#EBA651', '#EB9A54',
    '#EC8D57', '#ED8059', '#ED735C', '#ED665E', '#ED5960', '#ED4B62', '#EE3E63', '#EE3064', '#EE2264', '#EF4444',
  ];
  const STEPS = LOSS_PALETTE.length;
  const lossIndex = (rate) => Math.min(Math.ceil(rate), STEPS - 1); // 1% ごとに1段階

  // 設定色が既定ならその表を使い、変更されていれば
  // 棒の色 → 失敗時の色 を色相の近い側を通って30段階に補間する
  const hex2hsl = (h) => {
    const r = parseInt(h.slice(1, 3), 16) / 255, g = parseInt(h.slice(3, 5), 16) / 255, b = parseInt(h.slice(5, 7), 16) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
    if (!d) return [0, 0, l];
    const s = d / (1 - Math.abs(2 * l - 1));
    const hue = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return [hue * 60, s, l];
  };
  const hsl2hex = (h, s, l) => {
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    return '#' + [r, g, b].map((v) => Math.round((v + m) * 255).toString(16).padStart(2, '0')).join('');
  };
  let paletteKey = '', palette = LOSS_PALETTE;
  function getPalette(base, fail) {
    const key = (base + fail).toUpperCase();
    if (key === paletteKey) return palette;
    paletteKey = key;
    if (key === (LOSS_PALETTE[0] + LOSS_PALETTE[STEPS - 1]).toUpperCase()) return (palette = LOSS_PALETTE);
    const [h0, s0, l0] = hex2hsl(base), [h1, s1, l1] = hex2hsl(fail);
    let dh = h1 - h0;
    if (dh > 180) dh -= 360; else if (dh < -180) dh += 360;
    palette = [];
    for (let k = 0; k < STEPS; k++) {
      const t = k / (STEPS - 1);
      palette.push(hsl2hex((h0 + dh * t + 360) % 360, s0 + (s1 - s0) * t, l0 + (l1 - l0) * t));
    }
    return palette;
  }

  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('2d', { alpha: false });
  const panel = document.getElementById('panel');
  const gear = document.getElementById('gear');
  const rangeBox = document.getElementById('range');
  const rangeSel = document.getElementById('rangeMin');
  const errEl = document.getElementById('err');
  const tip = document.getElementById('tip');
  const tipTime = document.getElementById('tipTime');
  const tipColor = document.getElementById('tipColor');
  const tipVal = document.getElementById('tipVal');
  const fields = ['name', 'host', 'yStep', 'maxMs', 'bgColor', 'barColor', 'failColor', 'textColor'];

  // リングバッファ: 値(NaN = 失敗)と取得時刻
  const data = new Float32Array(CAP);
  const times = new Float64Array(CAP);
  // 描画用の作業領域(毎回確保しない)。barIdx: 棒ごとの色番号(STEPS = 失敗)、barVal: 棒の高さに使う値
  const barIdx = new Uint8Array(CAP);
  const barVal = new Float32Array(CAP);
  let head = 0;   // 次に書き込む位置
  let count = 0;

  let { settings, defaults } = await window.api.getSettings();
  let W = 0, H = 0;
  let geo = null;             // 直近の描画の座標情報(ツールチップの当たり判定用)
  let mouseX = -1, mouseY = -1; // グラフ上のマウス位置(-1 = 乗っていない)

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

  const msText = (v) => (v !== v ? 'timeout' : v === 0 ? '<1ms' : v + 'ms');

  // マウス位置の棒の取得時刻と ping 値を表示する。グラフは描き直さず、この要素だけを動かす
  function updateTip() {
    const g = geo;
    const i = g && mouseX >= g.plotL && mouseX < g.plotR && mouseY >= g.plotT && mouseY <= g.plotB
      ? Math.floor((g.plotR - mouseX) / g.slot) : -1;
    if (i < 0 || i >= g.n) { tip.style.display = 'none'; return; }
    tipTime.textContent = hms(times[idx(i)]);
    tipVal.textContent = msText(at(i));
    tipColor.style.background = barIdx[i] === STEPS ? settings.failColor : g.pal[barIdx[i]];
    tip.style.display = 'block';
    // 棒の上端の右横に出す。右にはみ出すときは左横にする
    const bx = g.plotR - (i + 0.5) * g.slot;
    const by = g.plotB - Math.min(1, barVal[i] / g.max) * (g.plotB - g.plotT);
    const w = tip.offsetWidth, h = tip.offsetHeight;
    const right = bx + 8 + w <= W;
    tip.className = right ? 'right' : 'left';
    const tx = right ? bx + 8 : bx - 8 - w;
    const ty = Math.max(0, Math.min(H - h, by - h / 2));
    tip.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px)`;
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
    geo = null;
    drawGraph();
    updateTip(); // 棒が1本ずつ左へ流れるので、マウスの下の棒に合わせ直す
  }

  function drawGraph() {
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
      ['', n ? msText(cur) : '-', 'timeout'],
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

    // 棒ごとの色と高さを決める
    //   成功した回: その棒までの直近 LOSS_WINDOW 回のロス率で30段階の色
    //   失敗した回: 失敗時の色。高さは直前に成功した回の値(なければ最大値まで)
    // 古い側から新しい側へ1回走査し、ロス率は窓をずらしながら数える
    let fails = 0, lastOk = NaN;
    for (let j = count - 1; j >= 0; j--) {
      const v = at(j);
      if (v !== v) fails++;
      if (j + LOSS_WINDOW < count && at(j + LOSS_WINDOW) !== at(j + LOSS_WINDOW)) fails--; // 窓から外れた回
      if (j < n) {
        if (v === v) {
          barIdx[j] = lossIndex(fails * 100 / Math.min(LOSS_WINDOW, count - j));
          barVal[j] = v;
        } else {
          barIdx[j] = STEPS;
          barVal[j] = lastOk === lastOk ? lastOk : max;
        }
      }
      if (v === v) lastOk = v;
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
      const r = Math.min(w / 2, BAR_RADIUS, h);
      if (round) ctx.roundRect(x0 + gap, top, w, h, [r, r, 0, 0]);
      else ctx.rect(x0 + gap, top, w, h);
    };
    const pal = getPalette(s.barColor, s.failColor);
    geo = { plotL, plotR, plotT, plotB, slot, n, max, pal };
    let used = 0; // 使われている色番号のビット(STEPS+1 = 31 個まで)。使っていない色の走査を省く
    for (let i = 0; i < n; i++) used |= 1 << barIdx[i];
    for (let k = 0; k <= STEPS; k++) {
      if (!((used >>> k) & 1)) continue;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        if (barIdx[i] === k) barPath(i, Math.min(plotB - 1, yOf(barVal[i])));
      }
      ctx.fillStyle = k === STEPS ? s.failColor : pal[k];
      ctx.fill();
    }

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

  // ---- ツールチップ ----
  canvas.addEventListener('mousemove', (e) => { mouseX = e.offsetX; mouseY = e.offsetY; updateTip(); });
  canvas.addEventListener('mouseleave', () => { mouseX = mouseY = -1; updateTip(); });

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
