// Giao dien Universal Monitor. Du lieu: ut_protocol.js (Session), ket noi: ut_transport.js (UTLink).
// Moi khu vuc tu sinh tu du lieu that nhan duoc; khong co gia tri mac dinh / gia.
(() => {
'use strict';
const $ = id => document.getElementById(id);
const S = new UT.Session();
const asm = new UT.LineAssembler(line => S.ingest(line, Date.now(), 'rx'));
let linkInfo = {state: 'idle'};
const link = new UTLink({
  onText: text => asm.push(text),
  onState: (state, info) => { linkInfo = Object.assign({state}, info); onLinkState(state, info); },
});
const isSim = () => link.kind === 'Mô phỏng';

// ---------- thong bao ----------
function say(text, err) { const m = $('msg'); m.textContent = text; m.className = 'show' + (err ? ' err' : ''); clearTimeout(say.t); say.t = setTimeout(() => (m.className = ''), 9000); }
async function guard(fn) { try { await fn(); } catch (e) { if (e && e.name === 'NotFoundError') return; say(e && e.message ? e.message : String(e), true); } }

// ---------- lenh gui xe: chi firmware co bo doc lenh dong ($...) ----------
// Firmware doc lenh 1 ky tu (test_all, xe_full...) se hieu nham "$ID" thanh phim 'D' (chay motor!),
// nen Web KHONG BAO GIO tu gui gi khi chua biet firmware hoac firmware khong nam trong danh sach nay.
const LINE_COMMANDS = {
  STATIC_ROUTE: {
    hello() { send(link.kind === 'BLE' ? '$LINK,BLE' : '$LINK,UART'); send('$GET'); },
    poll() { if (S.fw && S.fw.state !== 'RUN_ROUTE') send('$SENSORS', true); },
  },
  DIEU_KHIEN_WEB: {hello() {}, poll() {}},
};
function send(line, quiet) {
  if (linkInfo.state !== 'open') return;
  if (!quiet) S.ingest(line, Date.now(), 'tx');   // lenh lap (poll $SENSORS, $D) khong lam ngap Raw
  link.send(line).catch(e => say('Gửi lỗi: ' + e.message, true));
}
let helloDoneFor = null;
setInterval(() => {
  if (linkInfo.state !== 'open' || !S.fw) return;
  const p = LINE_COMMANDS[S.fw.id];
  if (!p) return;
  const key = S.fw.id + '|' + S.stats.restarts + '|' + link.connectedAt;
  if (helloDoneFor !== key) { helloDoneFor = key; p.hello(); }
  p.poll();
}, 500);

// ---------- ket noi ----------
async function fresh(fn) { S.reset(); resetUi(); await fn(); }
$('btnBle').onclick = () => guard(() => fresh(() => link.connectBle()));
$('btnSerial').onclick = () => guard(() => fresh(() => link.connectSerial(+$('baud').value)));
$('btnClose').onclick = () => guard(() => link.close());
$('btnReconnect').onclick = () => guard(() => link.reconnect());
for (const [k, p] of Object.entries(UTSim.PROFILES)) $('simSel').add(new Option(p.label, k));
$('btnSim').onclick = () => guard(() => fresh(() => link.connectSim('Mô phỏng · ' + $('simSel').value, push => UTSim.start($('simSel').value, push))));
$('btnSend').onclick = () => { const v = $('cmd').value.trim(); if (v) { send(v); $('cmd').value = ''; } };
$('cmd').addEventListener('keydown', e => { if (e.key === 'Enter') $('btnSend').click(); });
function onLinkState(state, info) {
  const open = state === 'open';
  $('btnClose').disabled = state === 'idle';
  $('btnReconnect').disabled = !(link.device || link.port) || state === 'connecting';
  $('btnSend').disabled = !open;
  $('dot').className = 'dot ' + state;
  $('simBadge').hidden = !isSim();
  if (state === 'lost') say(info.gaveUp ? 'Mất kết nối và không nối lại được. Kiểm tra nguồn xe rồi bấm Kết nối lại.' : 'Mất kết nối, đang tự kết nối lại… Dữ liệu cũ vẫn được giữ.', true);
  if (open) { asm.pending = ''; $('msg').className = ''; }
}

// ---------- tieu de: firmware dang chay ----------
function renderHeader() {
  const fw = S.fw, st = $('fwState');
  if (!fw) {
    $('fwSrc').textContent = linkInfo.state === 'open' ? 'Đang chờ nhận diện…' : '—';
    $('fwTitle').textContent = linkInfo.state === 'open' ? 'Firmware chưa gửi #HELLO/#ID: dữ liệu thô vẫn hiện bên dưới' : 'Chưa kết nối';
    st.textContent = '—'; st.className = 'badge'; return;
  }
  $('fwSrc').textContent = fw.src || (fw.id === 'UNKNOWN' ? 'Không rõ' : fw.id);
  const parts = [UT.firmwareTitle(fw)];
  if (fw.ver) parts.push('v' + fw.ver);
  if (fw.env) parts.push('env ' + fw.env);
  parts.push(fw.legacy ? 'giao thức cũ' : fw.proto);
  if (linkInfo.state !== 'open') parts.push('(đã ngắt)');
  $('fwTitle').textContent = parts.join(' · ');
  const s = fw.state || '—';
  st.textContent = s + (fw.stateDetail ? ' · ' + fw.stateDetail : '');
  st.className = 'badge ' + (/FAULT|ERR/.test(s) ? 'bad' : /DEGRADED|WAIT|BOOT|INIT|CALIB|COAST/.test(s) ? 'warn' : 'ok');
}
const ago = t => { if (!t) return '—'; const s = (Date.now() - t) / 1000; return s < 1 ? 'vừa xong' : s < 60 ? s.toFixed(1) + ' s trước' : Math.round(s / 60) + ' phút trước'; };
const dur = t => { if (!t) return '—'; const s = Math.floor((Date.now() - t) / 1000); return `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
function renderConn() {
  const fw = S.fw || {};
  $('cState').textContent = {idle: 'Chưa kết nối', connecting: 'Đang kết nối…', open: 'Đã kết nối', lost: 'Mất kết nối – đang thử lại'}[linkInfo.state] || linkInfo.state;
  $('cName').textContent = link.name || '—';
  $('cKind').textContent = link.kind || '—';
  $('cFw').textContent = fw.id ? `${fw.id}${fw.src ? ' (' + fw.src + ')' : ''}` : '—';
  $('cVer').textContent = fw.ver || '—';
  $('cBaud').textContent = fw.baud ? fw.baud : '—';
  $('cUp').textContent = linkInfo.state === 'open' ? dur(link.connectedAt) : '—';
  $('cLast').textContent = ago(S.lastRxAt);
  const p = S.fw && LINE_COMMANDS[S.fw.id];
  $('cmdHint').textContent = !S.fw ? 'Web không tự gửi lệnh tới firmware chưa nhận diện.'
    : p ? 'Firmware nhận lệnh dòng ($...). Web tự gửi lệnh đọc trạng thái.'
    : S.fw.caps.includes('KEYMENU') ? 'Firmware nhận phím 1 ký tự (vd 1, a, x). Web không tự gửi lệnh.' : 'Web không tự gửi lệnh tới firmware này.';
}

// ---------- inspector ----------
function kvHtml(el, rows) { el.replaceChildren(...rows.flatMap(([k, v]) => { const dt = document.createElement('dt'), dd = document.createElement('dd'); dt.textContent = k; dd.textContent = v === undefined || v === null || v === '' ? '—' : v; return [dt, dd]; })); }
function renderInspector() {
  const fw = S.fw || {};
  kvHtml($('insKv'), [['Firmware ID', fw.id], ['Tên', S.fw ? UT.firmwareTitle(fw) : ''], ['File nguồn', fw.src], ['PlatformIO env', fw.env],
    ['Phiên bản', fw.ver], ['Giao thức', fw.proto], ['Uptime (thiết bị)', Number.isFinite(fw.uptime) ? (fw.uptime / 1000).toFixed(1) + ' s' : ''],
    ['Trạng thái', fw.state ? fw.state + (fw.stateDetail ? ' · ' + fw.stateDetail : '') : ''], ['Nhóm dữ liệu', (fw.caps || []).join(', ')],
    ['Trường dữ liệu', S.fields.size ? [...S.fields.keys()].join(', ') : '']]);
  const st = S.stats, warn = S.events.filter(e => e.level === 'warn').length, err = S.events.filter(e => e.level === 'error').length;
  kvHtml($('insStats'), [['Dòng nhận', st.lines], ['UT1 #D', st.structured], ['Dòng cũ có cấu trúc', st.legacy], ['Văn bản/chưa nhận diện', st.text],
    ['Sai checksum', st.corrupt], ['Khung #D bị mất (theo seq)', st.seqLost], ['Sai thứ tự', st.seqOutOfOrder], ['Số lần khởi động lại', st.restarts],
    ['Cảnh báo / lỗi', `${warn} / ${err}`]]);
  const rows = S.events.slice(-80).reverse().map(e => {
    const tr = document.createElement('tr'); tr.className = 'ev-' + e.level;
    for (const v of [new Date(e.t).toLocaleTimeString(), e.name, e.detail]) { const td = document.createElement('td'); td.textContent = v; tr.append(td); }
    return tr;
  });
  $('insEvents').replaceChildren(...rows);
}

// ---------- dashboard tu sinh ----------
const GROUP_ORDER = ['distance', 'encoder', 'speed', 'motor', 'gyro', 'accel', 'position', 'battery', 'input', 'system', 'other', 'param'];
const GROUP_NAME = {distance: 'Khoảng cách', encoder: 'Encoder', speed: 'Tốc độ', motor: 'Động cơ / PWM', gyro: 'Con quay', accel: 'Gia tốc',
  position: 'Vị trí', battery: 'Pin', input: 'Đầu vào', system: 'Hệ thống', other: 'Khác', param: 'Tham số firmware'};
const groupOf = fl => fl.key.startsWith('P.') ? 'param' : (GROUP_NAME[fl.group] ? fl.group : 'other');
const cards = new Map();
function fmt(v) { if (typeof v !== 'number') return String(v); const a = Math.abs(v); return a >= 1000 || Number.isInteger(v) ? String(Math.round(v * 10) / 10) : a >= 10 ? v.toFixed(1) : v.toFixed(a >= 1 ? 2 : 3); }
function renderDash() {
  const body = $('dashBody');
  if (!S.fields.size) { if (!body.querySelector('.empty')) { body.innerHTML = '<div class="empty">Chưa có số liệu. Thẻ thông số tự xuất hiện khi firmware gửi dữ liệu.</div>'; cards.clear(); } return; }
  body.querySelector('.empty')?.remove();
  const now = Date.now();
  for (const fl of S.fields.values()) {
    let c = cards.get(fl.key);
    if (!c) {
      const g = groupOf(fl);
      let box = body.querySelector(`.group[data-g="${g}"] .cards`);
      if (!box) {
        const grp = document.createElement('div'); grp.className = 'group'; grp.dataset.g = g;
        grp.innerHTML = `<h3>${GROUP_NAME[g]}</h3><div class="cards"></div>`;
        const after = [...body.children].find(x => GROUP_ORDER.indexOf(x.dataset.g) > GROUP_ORDER.indexOf(g));
        body.insertBefore(grp, after || null);
        box = grp.querySelector('.cards');
      }
      const el = document.createElement('div'); el.className = 'card';
      el.innerHTML = '<div class="k"></div><div class="v"></div>';
      el.querySelector('.k').textContent = fl.key.replace(/^P\./, '');
      box.append(el);
      c = {el, v: el.querySelector('.v')};
      cards.set(fl.key, c);
    }
    const stale = now - fl.t > 3000;
    c.el.className = 'card' + (fl.valid ? '' : ' invalid') + (stale ? ' stale' : '') + (typeof fl.value === 'string' ? ' text' : '');
    c.el.title = `${fl.key} · nguồn ${fl.source} · ${fl.count} mẫu · ${ago(fl.t)}${fl.valid ? '' : ' · KHÔNG HỢP LỆ / chưa đọc được'}`;
    c.v.textContent = fl.valid ? fmt(fl.value) : 'không hợp lệ';
    if (fl.valid && fl.unit && typeof fl.value === 'number') { const u = document.createElement('span'); u.className = 'u'; u.textContent = fl.unit; c.v.append(u); }
  }
  $('dashCount').textContent = `· ${S.fields.size} thông số`;
}

// ---------- bieu do: moi nhom 1 bieu do, moi truong 1 duong bat/tat duoc ----------
const COLORS = ['#4cc3ff', '#ffb020', '#6fdc8c', '#ff6b7d', '#c792ea', '#f5d77a', '#7fdbca', '#ff9e64'];
const charts = new Map();
let chartPaused = false;
$('chartPause').onclick = () => { chartPaused = !chartPaused; $('chartPause').classList.toggle('on', chartPaused); $('chartPause').textContent = chartPaused ? 'Tiếp tục' : 'Tạm dừng'; };
function ensureCharts() {
  for (const fl of S.fields.values()) {
    if (!fl.hist.length || fl.key.startsWith('P.')) continue;
    const g = groupOf(fl);
    let ch = charts.get(g);
    if (!ch) {
      $('chartBody').querySelector('.empty')?.remove();
      const el = document.createElement('div'); el.className = 'chart';
      el.innerHTML = `<div class="row" style="justify-content:space-between"><strong>${GROUP_NAME[g]}</strong><span class="dim range"></span></div><div class="legend"></div><canvas></canvas>`;
      $('chartBody').append(el);
      ch = {el, canvas: el.querySelector('canvas'), legend: el.querySelector('.legend'), range: el.querySelector('.range'), series: new Map()};
      charts.set(g, ch);
    }
    if (!ch.series.has(fl.key)) {
      const color = COLORS[ch.series.size % COLORS.length];
      const lab = document.createElement('label');
      lab.innerHTML = `<input type="checkbox" ${ch.series.size < 6 ? 'checked' : ''}><i style="background:${color}"></i>`;
      lab.append(document.createTextNode(fl.key + (fl.unit ? ' (' + fl.unit + ')' : '')));
      ch.legend.append(lab);
      ch.series.set(fl.key, {color, box: lab.querySelector('input')});
    }
  }
}
function drawCharts() {
  if (chartPaused) return;
  const win = +$('win').value, now = Date.now(), t0 = now - win;
  for (const ch of charts.values()) {
    const cv = ch.canvas, dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
    if (!w) continue;
    if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
    const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    let lo = Infinity, hi = -Infinity;
    const on = [...ch.series].filter(([, s]) => s.box.checked).map(([k, s]) => [S.fields.get(k), s]).filter(([fl]) => fl);
    for (const [fl] of on) for (const [t, v] of fl.hist) if (t >= t0) { if (v < lo) lo = v; if (v > hi) hi = v; }
    if (!Number.isFinite(lo)) { ch.range.textContent = 'không có dữ liệu trong cửa sổ'; continue; }
    if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
    const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const X = t => 40 + (t - t0) / win * (w - 46), Y = v => 6 + (hi - v) / (hi - lo) * (h - 18);
    c.strokeStyle = 'rgba(226,236,245,.1)'; c.fillStyle = '#7f95ab'; c.font = '10px sans-serif'; c.lineWidth = 1;
    for (let k = 0; k <= 3; ++k) { const v = lo + (hi - lo) * k / 3, y = Y(v); c.beginPath(); c.moveTo(40, y); c.lineTo(w, y); c.stroke(); c.fillText(fmt(v), 2, y + 3); }
    for (const [fl, s] of on) {
      c.strokeStyle = s.color; c.lineWidth = 1.6; c.beginPath();
      let first = true;
      for (const [t, v] of fl.hist) { if (t < t0) continue; const x = X(t), y = Y(v); if (first) { c.moveTo(x, y); first = false; } else c.lineTo(x, y); }
      c.stroke();
    }
    ch.range.textContent = `${fmt(lo + pad)} … ${fmt(hi - pad)}`;
  }
}

// ---------- raw monitor ----------
const KIND_FILTER = {data: ['data', 'legacy', 'meta', 'id'], status: ['status', 'event', 'id'], log: ['log'], text: ['text'], corrupt: ['corrupt'], tx: ['tx']};
let rawShown = 0, rawPaused = false, rawFrom = 0;
const MAX_DOM = 700;
const rawMatch = e => { const f = $('rawFilter').value, q = $('rawSearch').value.toLowerCase(); return (!f || KIND_FILTER[f].includes(e.kind)) && (!q || e.text.toLowerCase().includes(q)); };
function rawLine(e) {
  const d = document.createElement('div'); d.className = e.kind;
  const ts = document.createElement('span'); ts.className = 'ts';
  ts.textContent = new Date(e.t).toLocaleTimeString('vi-VN', {hour12: false}) + (e.dir === 'tx' ? ' >> ' : '    ');
  d.append(ts, document.createTextNode(e.text));
  return d;
}
function rebuildRaw() { $('raw').replaceChildren(); rawShown = rawFrom; renderRaw(true); }
function renderRaw(force) {
  if (rawPaused && !force) return;
  const box = $('raw'), atEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 30;
  const last = S.lineNo;
  if (last <= rawShown) return;
  const firstKept = S.raw.length ? S.raw[0].n : last + 1;
  const start = Math.max(rawShown + 1, firstKept), frag = document.createDocumentFragment();
  for (let i = start - firstKept; i < S.raw.length; ++i) { const e = S.raw[i]; if (rawMatch(e)) frag.append(rawLine(e)); }
  rawShown = last;
  box.append(frag);
  while (box.childElementCount > MAX_DOM) box.firstElementChild.remove();
  if (atEnd || force) box.scrollTop = box.scrollHeight;
  $('rawInfo').textContent = `${S.stats.lines} dòng nhận · bộ nhớ giữ ${S.raw.length} dòng cuối`;
}
$('rawPause').onclick = () => { rawPaused = !rawPaused; $('rawPause').classList.toggle('on', rawPaused); $('rawPause').textContent = rawPaused ? 'Tiếp tục' : 'Tạm dừng'; if (!rawPaused) renderRaw(); };
$('rawClear').onclick = () => { rawFrom = S.lineNo; rebuildRaw(); };
$('rawFilter').onchange = rebuildRaw;
$('rawSearch').oninput = () => { clearTimeout(rebuildRaw.t); rebuildRaw.t = setTimeout(rebuildRaw, 200); };
function download(ext, type, text) {
  const a = document.createElement('a'), stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  a.href = URL.createObjectURL(new Blob([text], {type}));
  a.download = `ut-${(S.fw && S.fw.id) || 'unknown'}-${stamp}.${ext}`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
$('expTxt').onclick = () => download('txt', 'text/plain', S.exportTxt());
$('expCsv').onclick = () => download('csv', 'text/csv', S.exportCsv());
$('expJson').onclick = () => download('json', 'application/json', S.exportJson());

// ---------- panel rieng theo firmware ----------
let special = {id: null, draw: null, cleanup: null};
const FIELD = {w: 1800, h: 1200};
function mapDrawer(canvas) {
  return () => {
    const dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w) return;
    if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    const c = canvas.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, w, h);
    const sc = Math.min(w / (FIELD.w + 200), h / (FIELD.h + 300)), ox = 100 * sc, oy = h - 150 * sc;
    const P = (x, y) => [ox + x * sc, oy - y * sc];
    c.strokeStyle = 'rgba(255,255,255,.5)'; c.lineWidth = 1.5; const [ax, ay] = P(0, FIELD.h); c.strokeRect(ax, ay, FIELD.w * sc, FIELD.h * sc);
    c.fillStyle = 'rgba(255,107,125,.12)'; const [fx, fy] = P(600, 600); c.fillRect(fx, fy, 600 * sc, 600 * sc);
    c.strokeStyle = '#f5d77a'; c.setLineDash([6, 5]); c.lineWidth = 2; c.beginPath();
    for (const g of S.path) { if (!g) continue; for (let s = 0; s <= g.len; s += 15) { const [x, y] = g.k ? [g.x0 + (Math.sin(g.h0 + g.k * s) - Math.sin(g.h0)) / g.k, g.y0 - (Math.cos(g.h0 + g.k * s) - Math.cos(g.h0)) / g.k] : [g.x0 + s * Math.cos(g.h0), g.y0 + s * Math.sin(g.h0)]; const [px, py] = P(x, y); s ? c.lineTo(px, py) : c.moveTo(px, py); } }
    c.stroke(); c.setLineDash([]);
    const line = (pts, color) => { if (pts.length < 2) return; c.strokeStyle = color; c.lineWidth = 2.5; c.beginPath(); pts.forEach(([x, y], i) => { const [px, py] = P(x, y); i ? c.lineTo(px, py) : c.moveTo(px, py); }); c.stroke(); };
    if (S.savedMap) line(S.savedMap.points, 'rgba(199,146,234,.8)');
    line(S.trail, '#4cc3ff');
    for (const o of S.obstacles.concat(S.savedMap ? S.savedMap.obstacles : [])) { const [px, py] = P(o.x - 50, o.y + 50); c.fillStyle = 'rgba(255,176,32,.6)'; c.fillRect(px, py, 100 * sc, 100 * sc); }
    const p = S.trail[S.trail.length - 1];
    if (p) { const [px, py] = P(p[0], p[1]); c.fillStyle = '#6fdc8c'; c.beginPath(); c.arc(px, py, 6, 0, 7); c.fill(); }
    c.fillStyle = '#9fb3c8'; c.font = '11px sans-serif';
    c.fillText(S.trail.length ? 'xanh: đường đi trực tiếp' + (S.savedMap ? ' · tím: bản đồ đã lưu' : '') : 'Chưa có vị trí: xe gửi X/Y khi đang chạy', 8, 14);
  };
}
function btn(label, onclick, cls) { const b = document.createElement('button'); b.textContent = label; b.onclick = onclick; if (cls) b.className = cls; return b; }
function buildSpecial() {
  const id = S.fw ? S.fw.id : null;
  if (special.id === id) return;
  if (special.cleanup) special.cleanup();
  special = {id, draw: null, cleanup: null};
  const box = $('special'); box.replaceChildren();
  if (!id || id === 'UNKNOWN') return;
  const h = document.createElement('h2'); h.textContent = 'Chức năng riêng · ' + UT.firmwareTitle(S.fw); box.append(h);
  if (id === 'STATIC_ROUTE' || id === 'DIEU_KHIEN_WEB' || id === 'XE_FULL' || id === 'HYBRID_2LAPS') {
    const grid = document.createElement('div'); grid.className = 'sp-grid';
    const cv = document.createElement('canvas'); cv.className = 'map'; grid.append(cv);
    const side = document.createElement('div'); grid.append(side); box.append(grid);
    special.draw = mapDrawer(cv);
    if (id === 'STATIC_ROUTE') {
      side.append(rowOf([btn('Kiểm tra tín hiệu', () => send('$PING')), btn('Đọc tham số', () => send('$GET')), btn('Đọc bản đồ đã lưu', () => send('$MAP'))]),
        rowOf([btn('Bắt đầu lộ trình', () => send('$START'), 'primary'), btn('Dừng', () => send('$STOP'), 'danger'), btn('Đo VL53 thô', () => send('$RANGE'))]),
        note('Khi xe đứng yên, Web tự đọc encoder, gyro và 4 VL53 ($SENSORS). Khi chạy: vị trí, tốc độ, PWM từ log CSV.'),
        linkOf('Phân tích lộ trình đầy đủ (Theo dõi xe)', 'xe_live.html'), linkOf('Sa bàn mô phỏng & chỉnh tham số', 'sa_ban.html'));
    } else if (id === 'DIEU_KHIEN_WEB') {
      side.append(drivePad(), rowOf([btn('Lái (DRIVE)', () => send('$MODE,DRIVE')), btn('Đẩy tay (HAND)', () => send('$MODE,HAND')), btn('Dừng', () => send('$STOP'), 'danger')]),
        rowOf([btn('Về START', () => send('$ZERO')), btn('Hiệu chuẩn gyro', () => send('$CALIB')), speedBox()]),
        note('Giữ W/A/S/D (hoặc bấm nút). Nhả phím là xe dừng; mất lệnh 0,4 s xe tự dừng.'), linkOf('Trang Lái tay cũ', 'dieu_khien.html'));
    } else side.append(note('Firmware thi đấu cũ nhận lệnh 1 ký tự từ ứng dụng Bluetooth. Web chỉ đọc dữ liệu, không tự gửi lệnh.'));
  }
  if (S.fw.caps.includes('KEYMENU')) {
    const keys = document.createElement('div'); keys.className = 'keys';
    for (const [k, t] of [['h', 'Menu'], ['1', 'SW1'], ['2', 'LED'], ['3', 'Encoder tay'], ['4', 'MPU'], ['5', 'J8'], ['6', 'J9'], ['7', 'J10'], ['8', 'J11'], ['9', '4 VL53'],
      ['a', 'Motor từng bánh*'], ['c', '2 bánh*'], ['d', 'Tất cả*'], ['b', 'Xe chạy**'], ['0', 'Chạy hết'], ['r', 'Kết quả'], ['+', 'PWM+'], ['-', 'PWM−']]) keys.append(btn(`${k} · ${t}`, () => send(k)));
    keys.append(btn('x · HỦY', () => send('x'), 'danger'));
    box.append(keys, note('* nâng bánh xe trước · ** đặt xe xuống sàn. Kết quả PASS/FAIL hiện ở Firmware Inspector.'));
  }
}
function rowOf(items) { const r = document.createElement('div'); r.className = 'row'; r.style.margin = '6px 0'; r.append(...items); return r; }
function note(t) { const p = document.createElement('p'); p.className = 'dim'; p.style.fontSize = '12px'; p.textContent = t; return p; }
function linkOf(t, href) { const a = document.createElement('a'); a.href = href; a.target = '_blank'; a.textContent = t; const p = document.createElement('div'); p.style.margin = '4px 0'; p.append(a); return p; }
function speedBox() {
  const i = document.createElement('input'); i.type = 'number'; i.min = 200; i.max = 1500; i.step = 50; i.value = 450; i.style.width = '80px'; i.title = 'CPS 200..1500';
  return rowOf([i, btn('Đặt tốc độ', () => send('$SPEED,' + i.value))]);
}
function drivePad() {
  const held = new Set(), pad = document.createElement('div'); pad.className = 'pad';
  const vec = () => [(held.has('w') ? 1 : 0) - (held.has('s') ? 1 : 0), (held.has('a') ? 1 : 0) - (held.has('d') ? 1 : 0)];
  let timer = null;
  const update = () => {
    const [f, t] = vec(); send(`$D,${f},${t}`, true);
    if ((f || t) && !timer) timer = setInterval(() => { const [a, b] = vec(); send(`$D,${a},${b}`, true); }, 100);
    if (!f && !t && timer) { clearInterval(timer); timer = null; }
  };
  const press = k => { if (!held.has(k)) { held.add(k); update(); } }, release = k => { if (held.delete(k)) update(); };
  for (const [k, label, col] of [['w', 'W', 2], ['a', 'A', 1], ['s', 'S', 2], ['d', 'D', 3]]) {
    const b = btn(label, null); b.style.gridColumn = col; if (k !== 'w') b.style.gridRow = 2;
    b.onpointerdown = () => press(k); b.onpointerup = b.onpointerleave = () => release(k);
    pad.append(b);
  }
  const kd = e => { if (e.target.tagName === 'INPUT') return; const k = e.key.toLowerCase(); if ('wasd'.includes(k) && k.length === 1) { e.preventDefault(); press(k); } };
  const ku = e => release(e.key.toLowerCase());
  const blur = () => { held.clear(); update(); };
  addEventListener('keydown', kd); addEventListener('keyup', ku); addEventListener('blur', blur);
  special.cleanup = () => { removeEventListener('keydown', kd); removeEventListener('keyup', ku); removeEventListener('blur', blur); clearInterval(timer); };
  return pad;
}
// Panel VL53: hien khi co bat ky truong J8..J11 (moi firmware co cam bien khoang cach)
function renderTof() {
  const keys = ['J8', 'J9', 'J10', 'J11'].filter(k => S.fields.has(k));
  let box = $('tofBox');
  if (!keys.length) { if (box) box.remove(); return; }
  if (!box) {
    box = document.createElement('div'); box.id = 'tofBox';
    box.innerHTML = '<h2 style="margin-top:12px">4 cảm biến VL53L0X</h2><div class="tof"></div>';
    $('special').append(box);
  }
  const grid = box.querySelector('.tof');
  grid.replaceChildren(...['J8', 'J9', 'J10', 'J11'].map(k => {
    const fl = S.fields.get(k), st = S.fields.get(k + '_ST'), c = document.createElement('div'); c.className = 'card' + (!fl || !fl.valid ? ' invalid' : '');
    const v = fl && fl.valid ? fl.value : null;
    c.innerHTML = `<div class="k"></div><div class="v"></div><div class="dim" style="font-size:12px"></div><div class="bar"><div></div></div>`;
    c.querySelector('.k').textContent = k;
    c.querySelector('.v').textContent = v === null ? (fl ? 'không hợp lệ' : 'không có') : fmt(v) + ' mm';
    c.children[2].textContent = st ? 'Trạng thái: ' + st.value : fl ? ago(fl.t) : '';
    c.querySelector('.bar div').style.width = v === null ? '0' : Math.min(100, v / 10) + '%';
    return c;
  }));
}

// ---------- vong ve ----------
function resetUi() {
  cards.clear(); charts.clear(); $('chartBody').innerHTML = '<div class="empty">Biểu đồ tự tạo cho mỗi nhóm số liệu dạng số.</div>';
  $('dashBody').innerHTML = ''; rawFrom = 0; rawShown = 0; $('raw').replaceChildren(); special.id = undefined; helloDoneFor = null;
}
S.on((kind, d) => { if (kind === 'fw' && d.changed && cards.size) { cards.clear(); charts.clear(); $('dashBody').innerHTML = ''; $('chartBody').innerHTML = ''; } });
setInterval(() => { renderHeader(); renderConn(); renderDash(); renderInspector(); buildSpecial(); renderTof(); ensureCharts(); }, 300);
(function frame() { renderRaw(); drawCharts(); if (special.draw) special.draw(); requestAnimationFrame(frame); })();
// ---------- man hinh nhap ma ----------
// Khoa don gian phia trinh duyet (chan nguoi la mo nham link), KHONG phai bao mat that:
// ai doc ma nguon van vao duoc. Doi ma: thay LOCK_HASH = fnv('MA_MOI') (in ra bang console).
const LOCK_HASH = '7e6aeba5';  // fnv('2712')
const fnv = s => { let h = 0x811c9dc5; for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); };
const unlock = () => { $('lock').remove(); try { sessionStorage.setItem('utUnlocked', LOCK_HASH); } catch {} };
try { if (sessionStorage.getItem('utUnlocked') === LOCK_HASH) unlock(); } catch {}
if ($('lock')) $('lockForm').onsubmit = e => {
  e.preventDefault();
  if (fnv($('lockCode').value.trim().toUpperCase()) === LOCK_HASH) unlock();
  else { $('lockErr').hidden = false; $('lockCode').select(); }
};
// ?sim=TEST_MPU: tu chay mo phong (kiem thu giao dien tu dong, demo)
const simParam = new URLSearchParams(location.search).get('sim');
if (simParam && UTSim.PROFILES[simParam]) { $('simSel').value = simParam; $('btnSim').click(); }
if (!navigator.bluetooth) $('btnBle').title = 'Trình duyệt này không có Web Bluetooth (dùng Google Chrome)';
})();
