// Cai tien gan them vao trang Theo doi xe (xe_live.html), giu nguyen giao dien cu:
//  - man hinh nhap ma (2712)
//  - dai "Dang chay: <file>.cpp" + firmware, phien ban, trang thai, baud (Universal Telemetry #HELLO/#ID)
//  - khung "So lieu firmware" (moi firmware, tu tao the) + "Du lieu tho" (moi dong UART, tim, tam dung, xuat)
// Can ut_protocol.js truoc file nay. Du lieu lay qua RouteLink.tap (route_link.js).
(() => {
'use strict';
const S = new UT.Session();
const asm = new UT.LineAssembler(line => S.ingest(line));
window.UTSession = S;

// ---------- CSS (dung bien mau cua trang cu) ----------
const css = document.createElement('style');
css.textContent = `
#utLock { position: fixed; inset: 0; z-index: 100; background: var(--page); display: flex; align-items: center; justify-content: center; padding: 16px; }
#utLock form { background: var(--panel); border: 1px solid var(--line); border-radius: 10px; padding: 18px; width: 100%; max-width: 340px; display: grid; gap: 10px; }
#utLock input { background: var(--page); border: 1px solid var(--line); border-radius: 6px; padding: 8px 10px; color: var(--chalk); font: inherit; font-size: 18px; letter-spacing: 4px; text-align: center; }
#utBar { display: flex; flex-wrap: wrap; gap: 6px 16px; align-items: center; margin: 10px 16px 0; padding: 8px 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--panel); }
#utBar .src { font-size: 17px; font-weight: 600; font-family: ui-monospace, Menlo, Consolas, monospace; color: var(--tape, #ffd34d); }
#utBar .dim { color: var(--dim); }
#utExtra:has(> .panel:only-child) { grid-template-columns: minmax(0, 1fr); }
#utExtra { margin: 0 16px 24px; display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 14px; }
@media (max-width: 1100px) { #utExtra { grid-template-columns: minmax(0, 1fr); } }
#utExtra .panel h2 { display: flex; justify-content: space-between; gap: 8px; flex-wrap: wrap; align-items: center; }
#utCards { display: grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap: 6px; }
#utCards div { border: 1px solid var(--line); border-radius: 7px; padding: 5px 8px; min-width: 0; }
#utCards b { display: block; font-size: 12px; color: var(--dim); font-weight: 400; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#utCards span { font-size: 18px; font-weight: 600; font-variant-numeric: tabular-nums; }
#utCards .bad span { color: var(--warn); font-size: 14px; } #utCards .old { opacity: .45; }
#utRaw { height: 260px; overflow: auto; background: rgba(0,0,0,.25); border: 1px solid var(--line); border-radius: 6px; padding: 6px 8px; font: 12px/1.45 ui-monospace, Menlo, Consolas, monospace; white-space: pre-wrap; overflow-wrap: anywhere; }
#utRaw:empty::before { content: "Chưa có dữ liệu: bấm Kết nối BLE khi xe đã bật."; color: var(--dim); }
#utRaw .corrupt { color: var(--fault, #ff6b7d); text-decoration: line-through; } #utRaw .tx { color: var(--tape, #ffd34d); }
#utRaw .log { color: var(--warn); } #utRaw .id, #utRaw .status, #utRaw .event { color: var(--ok); }
.ut-tools { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.ut-tools input { background: var(--page); border: 1px solid var(--line); border-radius: 6px; padding: 4px 8px; color: var(--chalk); font: inherit; min-width: 0; }
`;
document.head.append(css);

// ---------- ma vao trang ----------
const LOCK_HASH = '7e6aeba5';  // fnv('2712'). Doi ma: thay bang fnv('MA_MOI'). Khoa don gian, khong phai bao mat.
const fnv = s => { let h = 0x811c9dc5; for (const ch of s) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(16).padStart(8, '0'); };
let unlocked = false;
try { unlocked = sessionStorage.getItem('utUnlocked') === LOCK_HASH; } catch {}
if (!unlocked) {
  const lock = document.createElement('div'); lock.id = 'utLock';
  lock.innerHTML = '<form><strong style="font-size:18px">Theo dõi xe</strong><span style="color:var(--dim)">Nhập mã để xem trạng thái xe.</span>' +
    '<input id="utCode" type="password" inputmode="numeric" autocomplete="off" aria-label="Mã truy cập"><button>Vào</button>' +
    '<span id="utErr" style="color:var(--fault,#ff6b7d)" hidden>Mã không đúng.</span></form>';
  document.body.append(lock);
  lock.querySelector('form').onsubmit = e => {
    e.preventDefault();
    if (fnv(lock.querySelector('#utCode').value.trim()) === LOCK_HASH) { lock.remove(); try { sessionStorage.setItem('utUnlocked', LOCK_HASH); } catch {} }
    else { lock.querySelector('#utErr').hidden = false; lock.querySelector('#utCode').select(); }
  };
  setTimeout(() => lock.querySelector('#utCode').focus(), 50);
}

// ---------- dai "Dang chay" ----------
const bar = document.createElement('div'); bar.id = 'utBar';
bar.innerHTML = '<span class="dim">Đang chạy:</span><span class="src" id="utSrc">chưa kết nối</span><span id="utTitle" class="dim"></span>' +
  '<span class="state-badge" id="utState">—</span><span id="utBaud" class="dim"></span><span id="utLast" class="dim" style="margin-left:auto"></span>';
document.querySelector('header').after(bar);

// ---------- so lieu firmware + du lieu tho ----------
const extra = document.createElement('section'); extra.id = 'utExtra';
extra.innerHTML = `
<div class="panel"><h2>Số liệu firmware <span class="dim" id="utCount" style="font-size:12px;font-weight:400"></span></h2>
  <div id="utCards"><span style="color:var(--dim)">Thẻ số liệu tự hiện theo dữ liệu xe gửi (mọi firmware).</span></div>
  <h2 style="margin-top:12px">Sự kiện gần nhất</h2><div id="utEvents" style="font-size:13px;max-height:140px;overflow:auto"></div></div>
${window.UT_ADDON_NO_RAW ? '' : `<div class="panel"><h2>Dữ liệu thô
  <span class="ut-tools"><button id="utPause">Tạm dừng</button><button id="utClear">Xóa</button>
  <input id="utFind" placeholder="Tìm…" aria-label="Tìm trong dữ liệu thô"><button id="utTxt">TXT</button><button id="utCsv">CSV</button><button id="utJson">JSON</button></span></h2>
  <div id="utRaw"></div></div>`}`;
document.querySelector('main').after(extra);

const $ = id => document.getElementById(id);
const ago = t => { if (!t) return ''; const s = (Date.now() - t) / 1000; return 'gói cuối ' + (s < 1 ? 'vừa xong' : s < 60 ? s.toFixed(0) + ' s trước' : Math.round(s / 60) + ' phút trước'); };
const fmt = v => typeof v !== 'number' ? String(v) : Number.isInteger(v) || Math.abs(v) >= 100 ? String(Math.round(v * 10) / 10) : v.toFixed(Math.abs(v) >= 10 ? 1 : 2);
let connected = false, paused = false, shown = 0, from = 0;

const tap = text => { connected = true; asm.push(text); };
window.UTFeed = tap;                        // trang tu ket noi (xem_xe.html) goi ham nay
if (window.RouteLink) window.RouteLink.tap = tap;  // xe_live.html (route_link.js)

function render() {
  const fw = S.fw;
  $('utSrc').textContent = fw ? (fw.src || fw.id) : connected ? 'đang chờ nhận diện…' : 'chưa kết nối';
  $('utTitle').textContent = fw ? [UT.firmwareTitle(fw), fw.ver && 'v' + fw.ver, fw.env && 'env ' + fw.env].filter(Boolean).join(' · ') : '';
  $('utState').textContent = fw && fw.state ? fw.state + (fw.stateDetail ? ' · ' + fw.stateDetail : '') : '—';
  $('utBaud').textContent = fw && fw.baud ? fw.baud + ' baud' : '';
  $('utLast').textContent = ago(S.lastRxAt);
  // the so lieu
  if (S.fields.size) {
    const now = Date.now();
    $('utCards').replaceChildren(...[...S.fields.values()].filter(f => !f.key.startsWith('P.')).map(f => {
      const d = document.createElement('div'); d.className = (f.valid ? '' : 'bad') + (now - f.t > 3000 ? ' old' : '');
      d.title = `${f.key} · ${f.group} · ${f.valid ? '' : 'không hợp lệ / chưa đọc được · '}${ago(f.t)}`;
      const b = document.createElement('b'), s = document.createElement('span');
      b.textContent = f.key + (f.unit ? ' (' + f.unit + ')' : ''); s.textContent = f.valid ? fmt(f.value) : 'không hợp lệ';
      d.append(b, s); return d;
    }));
    $('utCount').textContent = S.fields.size + ' thông số';
  }
  $('utEvents').replaceChildren(...S.events.slice(-30).reverse().map(e => {
    const p = document.createElement('div');
    p.style.color = e.level === 'error' ? 'var(--fault,#ff6b7d)' : e.level === 'warn' ? 'var(--warn)' : '';
    p.textContent = `${new Date(e.t).toLocaleTimeString('vi-VN', {hour12: false})}  ${e.name}  ${e.detail}`;
    return p;
  }));
  // du lieu tho
  if (!$('utRaw')) return;
  if (paused || S.lineNo <= shown) return;
  const box = $('utRaw'), end = box.scrollTop + box.clientHeight >= box.scrollHeight - 30, q = $('utFind').value.toLowerCase();
  const first = S.raw.length ? S.raw[0].n : S.lineNo + 1, frag = document.createDocumentFragment();
  for (let i = Math.max(shown + 1, from + 1, first) - first; i < S.raw.length; ++i) {
    const e = S.raw[i];
    if (q && !e.text.toLowerCase().includes(q)) continue;
    const d = document.createElement('div'); d.className = e.kind; d.textContent = e.text; frag.append(d);
  }
  shown = S.lineNo; box.append(frag);
  while (box.childElementCount > 600) box.firstElementChild.remove();
  if (end) box.scrollTop = box.scrollHeight;
}
setInterval(render, 300);

if ($('utRaw')) {
$('utPause').onclick = () => { paused = !paused; $('utPause').textContent = paused ? 'Tiếp tục' : 'Tạm dừng'; };
$('utClear').onclick = () => { from = shown = S.lineNo; $('utRaw').replaceChildren(); };
$('utFind').oninput = () => { shown = from; $('utRaw').replaceChildren(); };
const save = (ext, type, text) => {
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], {type}));
  a.download = `xe-${(S.fw && S.fw.id) || 'unknown'}-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.${ext}`;
  a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};
$('utTxt').onclick = () => save('txt', 'text/plain', S.exportTxt());
$('utCsv').onclick = () => save('csv', 'text/csv', S.exportCsv());
$('utJson').onclick = () => save('json', 'application/json', S.exportJson());
}

// Baud mac dinh = 38400 (platformio.ini [uart]) cho day USB-UART
const baud = $('baud');
if (baud && ![...baud.options].some(o => o.value === '38400' && (o.selected = true))) baud.add(new Option('38400', '38400', true, true));
})();
