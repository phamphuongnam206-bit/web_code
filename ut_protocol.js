// Universal Telemetry (UT1) - phan tich dong du lieu UART/BLE cho Universal Monitor.
// Khong phu thuoc DOM: dung chung cho trinh duyet va Node (tools/web/test_ut_protocol.js).
// Doc ca giao thuc moi (#HELLO/#ID/#META/#D/#STATUS/#EVT/#LOG, co checksum *CK) lan cac dong cu
// (#SENSORS, #RANGE, #RC, CSV co tieu de, #STATE, #PONG, #WARN, #ERR, KEY=VALUE, Serial.print).
// MOI dong deu duoc giu trong Raw log, ke ca dong chua nhan dien hoac sai checksum.
(function (root) {
'use strict';

const LIMITS = {pending: 4096, rawLines: 5000, history: 1500, events: 300};

// Ten de doc cho cac firmware da biet. Firmware la van hien ten ID + ten file .cpp.
const FIRMWARE_NAMES = {
  STATIC_ROUTE: 'Lộ trình tự động', DIEU_KHIEN_WEB: 'Điều khiển thủ công qua Web',
  TEST_ALL: 'Kiểm tra toàn bộ linh kiện', TEST_ENCODER: 'Kiểm tra encoder', TEST_MOTOR_PI: 'Kiểm tra động cơ PI',
  TEST_MPU: 'Kiểm tra MPU6050', TEST_LED: 'Kiểm tra LED', TEST_VL53: 'Kiểm tra 4 VL53L0X',
  TEST_VL53_ENCODER: 'Kiểm tra encoder + VL53', TEST_DISTANCE: 'Kiểm tra khoảng cách',
  HYBRID_2LAPS: 'Thi đấu cũ: hybrid 2 vòng', XE_FULL: 'Thi đấu cũ: xe_full', FIRMWARE_MAU: 'Firmware mẫu',
};

// ---- Lap rap dong tu cac goi BLE/Serial bi chia nho ----
class LineAssembler {
  constructor(onLine) { this.onLine = onLine; this.pending = ''; this.overflows = 0; }
  push(text) {
    this.pending += text;
    let i;
    while ((i = this.pending.search(/[\r\n]/)) !== -1) {
      const line = this.pending.slice(0, i);
      this.pending = this.pending.slice(i + 1);
      if (line.length) this.onLine(line);
    }
    if (this.pending.length > LIMITS.pending) {  // khong co xuong dong: day la rac, van dua ra Raw
      this.onLine(this.pending); this.pending = ''; this.overflows++;
    }
  }
  flush() { if (this.pending) { this.onLine(this.pending); this.pending = ''; } }
}

// null = khong co checksum (dong cu), true/false = dung/sai
function checksumState(line) {
  const m = /\*([0-9A-Fa-f]{2})$/.exec(line);
  if (!m || line[0] !== '#') return null;
  let x = 0;
  for (let k = 1; k < m.index; ++k) x ^= line.charCodeAt(k);
  return x === parseInt(m[1], 16);
}
const stripChecksum = line => line.replace(/\*[0-9A-Fa-f]{2}$/, '');

function parseValue(v) {
  if (v === undefined) return {value: null, valid: false};
  v = String(v).trim();
  if (v === '' || v === '-' || /^nan$/i.test(v)) return {value: null, valid: false};
  if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(v)) return {value: parseFloat(v), valid: true};
  return {value: v, valid: true};  // chu: trang thai (OK, TIMEOUT, DRIVE...)
}

// Don vi suy tu ten khoa khi firmware khong gui #META (CSV, KEY=VALUE).
function inferUnit(key) {
  const k = key.toUpperCase();
  if (/_MM$|^J(8|9|10|11)$|^RANGE\d$|^FRONT_MIN$/.test(k)) return 'mm';
  if (/_CM$/.test(k)) return 'cm';
  if (/_DEG$|^YAW$|^H$/.test(k)) return '°';
  if (/CPS/.test(k)) return 'cps';
  if (/^PWM|_PWM$/.test(k)) return 'pwm';
  if (/_MS$|^DT$|^TIME_MS$/.test(k)) return 'ms';
  if (/_US$/.test(k)) return 'µs';
  if (/^G[XYZ]$/.test(k)) return '°/s';
  if (/^A[XYZ]$|^ACC$/.test(k)) return 'g';
  if (/^ENC_|^TOTAL_|^DELTA_|TICKS/.test(k)) return 'cnt';
  return '';
}
function inferGroup(key) {
  const k = key.toUpperCase();
  if (/^J(8|9|10|11)(_ST)?$|^RANGE\d|FRONT|_MM_RAW/.test(k)) return 'distance';
  if (/^ENC|TOTAL|DELTA|TICKS/.test(k)) return 'encoder';
  if (/^PWM|_PWM$|MOTOR/.test(k)) return 'motor';
  if (/CPS|SPEED/.test(k)) return 'speed';
  if (/^G[XYZ]$|GYRO|YAW_RATE/.test(k)) return 'gyro';
  if (/^A[XYZ]$|^ACC/.test(k)) return 'accel';
  if (/^X(_MM)?$|^Y(_MM)?$|^H$|YAW|HEADING|^S(_MM)?$|CROSS|OFFSET|WAYPOINT/.test(k)) return 'position';
  if (/BAT|VOLT/.test(k)) return 'battery';
  return 'other';
}

// cot mac dinh cua test_static_route: dung khi web noi vao giua chung, chua thay dong tieu de
const STATIC_ROUTE_COLS = 'TIME_MS,X_MM,Y_MM,YAW_DEG,WAYPOINT,LEFT_SPEED,RIGHT_SPEED,HEADING_ERROR,CROSS_TRACK_ERROR,TARGET_CPS_L,TARGET_CPS_R,PWM_L,PWM_R,PHASE,ACTUAL_CPS_L,ACTUAL_CPS_R,S_MM,OFFSET_MM,RANGE0,RANGE1,RANGE2,RANGE3'.split(',');
const CSV_HEADER = /^[A-Z][A-Z0-9_]*(,[A-Z][A-Z0-9_]*){2,}$/;
const RANGE_KEYS = ['J8', 'J9', 'J10', 'J11'];

// ---- Phien lam viec: trang thai firmware + bang so lieu + log ----
class Session {
  constructor() { this.reset(); this.listeners = new Set(); }
  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(kind, data) { for (const fn of this.listeners) fn(kind, data); }
  reset() {
    this.fw = null;            // {id, ver, proto, baud, uptime, state, src, env, caps[], legacy}
    this.fields = new Map();   // key -> {key, value, valid, unit, group, t, source, hist: [[t, v]]}
    this.meta = new Map();     // key -> {unit, group}
    this.raw = [];             // {n, t, dir, kind, text, ok}
    this.events = [];          // {t, level, name, detail}
    this.path = []; this.obstacles = []; this.trail = [];
    this.csvCols = null; this.csvTimeCol = -1;
    this.lineNo = 0; this.lastRxAt = 0; this.mapDump = null; this.savedMap = null;
    this.hasStructured = false;  // firmware da gui #D: khong tach KEY=VALUE tu log nua
    this.stats = {lines: 0, structured: 0, legacy: 0, text: 0, corrupt: 0, seqGaps: 0, seqLost: 0,
                  seqOutOfOrder: 0, restarts: 0, dropped: 0};
    this.lastSeq = null; this.lastUptime = null; this.observedBaud = null;
  }
  // t = Date.now() phia trinh duyet; dir 'rx' (xe gui) hoac 'tx' (Web gui)
  ingest(line, t = Date.now(), dir = 'rx') {
    line = String(line).replace(/[\r\n]+$/, '');
    const entry = {n: ++this.lineNo, t, dir, kind: 'text', text: line, ok: true};
    this.raw.push(entry);
    if (this.raw.length > LIMITS.rawLines) this.raw.splice(0, this.raw.length - LIMITS.rawLines);
    if (dir === 'tx') { entry.kind = 'tx'; this.emit('raw', entry); return entry; }
    this.lastRxAt = t; this.stats.lines++;
    try { entry.kind = this.classify(line, t, entry); }
    catch (e) { entry.kind = 'corrupt'; entry.ok = false; this.stats.corrupt++; }
    this.emit('raw', entry);
    return entry;
  }
  classify(line, t, entry) {
    const ck = checksumState(line);
    if (ck === false) { entry.ok = false; this.stats.corrupt++; return 'corrupt'; }
    const body = ck ? stripChecksum(line) : line;
    if (body[0] !== '#') return this.plainText(body, t);
    const f = body.split(',');
    const tag = f[0];
    switch (tag) {
      case '#HELLO': case '#ID': return this.onId(tag, f, t, ck);
      case '#META': {
        if (!f[1]) return 'corrupt';
        this.meta.set(f[1], {unit: f[2] || '', group: f[3] || ''});
        const fl = this.fields.get(f[1]);
        if (fl) { fl.unit = f[2] || fl.unit; fl.group = f[3] || fl.group; }
        this.emit('meta', f[1]); return 'meta';
      }
      case '#D': return this.onData(f, t);
      case '#STATUS': this.setState(f[2], f[3] || '', t); return 'status';
      case '#EVT': this.addEvent(t, 'info', f[2] || '?', f.slice(3).join(',')); return 'event';
      case '#LOG': {
        const lv = {E: 'error', W: 'warn', I: 'info', D: 'debug'}[f[2]] || 'info';
        this.addEvent(t, lv, 'LOG', f.slice(3).join(',')); return 'log';
      }
    }
    return this.legacy(tag, f, t, body);
  }
  onId(tag, f, t, ck) {
    // UT1: #ID,FW,VER,UT1,BAUD,UPTIME,STATE,SRC,ENV,CAPS  |  cu: #HELLO,STATIC_ROUTE,2
    const ut = f[3] === 'UT1';
    const info = {id: f[1] || 'UNKNOWN', ver: f[2] || '', proto: ut ? 'UT1' : 'legacy',
                  baud: ut ? +f[4] : null, uptime: ut ? +f[5] : null, state: ut ? f[6] : (this.fw && this.fw.state) || '',
                  src: ut ? f[7] : '', env: ut ? f[8] : '', caps: ut && f[9] ? f[9].split('|').filter(Boolean) : [],
                  legacy: !ut, seenAt: t, checksum: ck === true};
    const prev = this.fw;
    const restarted = tag === '#HELLO' && prev && this.stats.lines > 1 ||
                      (prev && info.uptime !== null && prev.uptime !== null && info.uptime + 500 < prev.uptime);
    const changed = !prev || prev.id !== info.id || (info.src && prev.src && prev.src !== info.src);
    if (changed && prev) {  // da nap firmware khac: bang so lieu cu khong con dung
      this.fields.clear(); this.meta.clear(); this.path = []; this.trail = []; this.obstacles = [];
      this.csvCols = null; this.hasStructured = false;
    }
    if (this.csvCols === STATIC_ROUTE_COLS && info.id !== 'STATIC_ROUTE') {  // cot doan sai: bo so lieu doan
      for (const c of STATIC_ROUTE_COLS) this.fields.delete(c);
      this.csvCols = null; this.trail = [];
    }
    if (restarted || changed || tag === '#HELLO') this.observedBaud = null;  // khoi dong lai: ve baud ban dau
    if (this.observedBaud && info.baud !== null) info.baud = this.observedBaud;  // #BAUD: firmware da tu doi baud
    if (restarted) { this.stats.restarts++; this.lastSeq = null; this.addEvent(t, 'warn', 'RESTART', 'Firmware vừa khởi động lại'); }
    this.fw = Object.assign({}, prev && !changed ? prev : {}, info);
    if (info.uptime !== null) this.lastUptime = info.uptime;
    this.emit('fw', {fw: this.fw, changed, restarted});
    return 'id';
  }
  onData(f, t) {
    const up = +f[1], seq = +f[2];
    if (!Number.isFinite(up) || !Number.isFinite(seq)) return 'corrupt';
    if (this.lastSeq !== null) {
      const d = (seq - this.lastSeq + 65536) % 65536;
      if (d === 0 || d > 32768) this.stats.seqOutOfOrder++;
      else if (d > 1) { this.stats.seqGaps++; this.stats.seqLost += d - 1; }
    }
    if (this.lastSeq === null || ((seq - this.lastSeq + 65536) % 65536) < 32768) this.lastSeq = seq;
    this.hasStructured = true; this.stats.structured++;
    for (const kv of f.slice(3)) {
      const i = kv.indexOf('=');
      if (i <= 0) continue;
      const key = kv.slice(0, i).trim(), pv = parseValue(kv.slice(i + 1));
      this.setField(key, pv.value, pv.valid, t, 'UT1', up);
    }
    return 'data';
  }
  setField(key, value, valid, t, source, deviceT) {
    let fl = this.fields.get(key);
    if (!fl) {
      const m = this.meta.get(key) || {};
      fl = {key, value: null, valid: false, unit: m.unit || inferUnit(key), group: m.group || inferGroup(key),
            t: 0, source, hist: [], count: 0};
      this.fields.set(key, fl);
      this.emit('newField', fl);
    }
    fl.value = value; fl.valid = valid; fl.t = t; fl.source = source; fl.count++;
    if (deviceT !== undefined) fl.deviceT = deviceT;
    if (valid && typeof value === 'number') {
      fl.hist.push([t, value]);
      if (fl.hist.length > LIMITS.history) fl.hist.splice(0, fl.hist.length - LIMITS.history);
    }
    this.emit('field', fl);
  }
  setState(state, detail, t) {
    if (!this.fw) this.fw = {id: 'UNKNOWN', proto: 'none', caps: [], legacy: true};
    const before = this.fw.state;
    this.fw.state = state || ''; this.fw.stateDetail = detail || '';
    if (before !== this.fw.state) this.addEvent(t, /FAULT|ERR/.test(state) ? 'error' : 'info', 'STATE', state + (detail ? ' · ' + detail : ''));
    this.emit('fw', {fw: this.fw});
  }
  addEvent(t, level, name, detail) {
    this.events.push({t, level, name, detail: detail || ''});
    if (this.events.length > LIMITS.events) this.events.splice(0, this.events.length - LIMITS.events);
    this.emit('event', this.events[this.events.length - 1]);
  }
  legacyFw(id) {  // firmware cu chua co UT1: nhan dien qua dau hieu dong rieng
    if (!this.fw || this.fw.id === 'UNKNOWN') {
      this.fw = {id, ver: '', proto: 'legacy', caps: [], legacy: true, state: (this.fw && this.fw.state) || ''};
      this.emit('fw', {fw: this.fw, changed: true});
    }
  }
  num(v) { const p = parseValue(v); return typeof p.value === 'number' ? p.value : null; }
  range(key, v, t, source) {
    const n = this.num(v);
    this.setField(key, n !== null && n >= 0 ? n : null, n !== null && n >= 0, t, source);
  }
  legacy(tag, f, t, body) {
    this.stats.legacy++;
    switch (tag) {
      case '#SENSORS': {  // ticksL,ticksR,rawZ,correctedZ,J8,J9,J10,J11 (o trong = chua co)
        if (f.length !== 9) return 'corrupt';
        this.legacyFw('STATIC_ROUTE');
        const set = (k, v) => { const n = this.num(v); this.setField(k, n, n !== null, t, 'legacy'); };
        set('ENC_L', f[1]); set('ENC_R', f[2]); set('GYRO_RAW', f[3]); set('GZ', f[4]);
        RANGE_KEYS.forEach((k, i) => this.range(k, f[5 + i], t, 'legacy'));
        return 'legacy';
      }
      case '#RANGE':
        if (f.length !== 5) return 'corrupt';
        RANGE_KEYS.forEach((k, i) => this.range(k + '_RAW', f[1 + i], t, 'legacy'));
        return 'legacy';
      case '#RC': {  // dieu_khien_web
        if (f.length < 20) return 'corrupt';
        this.legacyFw('DIEU_KHIEN_WEB');
        const n = i => this.num(f[i]);
        const put = (k, v) => this.setField(k, v, v !== null && Number.isFinite(v), t, 'legacy');
        put('X', n(3)); put('Y', n(4)); put('YAW', n(5) === null ? null : n(5) / 10);
        put('ENC_L', n(6)); put('ENC_R', n(7)); put('CPS_L', n(8)); put('CPS_R', n(9));
        put('GZ', n(10) === null ? null : n(10) / 10); put('PWM_L', n(11)); put('PWM_R', n(12));
        RANGE_KEYS.forEach((k, i) => this.range(k, f[13 + i], t, 'legacy'));
        put('TGT_L', n(17)); put('TGT_R', n(18));
        this.setField('MODE', f[2], true, t, 'legacy'); this.setField('FLAGS', f[19], true, t, 'legacy');
        this.trailPoint(n(3), n(4), t);
        if (this.fw && this.fw.state !== f[2] && /^(DRIVE|HAND|CALIB)$/.test(f[2])) this.setState(f[2], '', t);
        return 'legacy';
      }
      case '#RC_HELLO': this.legacyFw('DIEU_KHIEN_WEB'); this.addEvent(t, 'warn', 'BOOT', 'Xe vừa khởi động (dieu_khien_web)'); return 'legacy';
      case '#STATE': this.setState(f[1], f[2] || '', t); return 'status';
      case '#PONG': if (this.fw) { this.fw.state = f[1] || this.fw.state; this.emit('fw', {fw: this.fw}); } this.addEvent(t, 'info', 'PONG', f[1] || ''); return 'status';
      case '#WARN': this.addEvent(t, 'warn', f[1] || 'WARN', f.slice(2).join(',')); return 'log';
      case '#ERR': this.addEvent(t, 'error', f[1] || 'ERR', f.slice(2).join(',')); return 'log';
      case '#ACK': this.addEvent(t, 'info', 'ACK', f.slice(1).join(',')); return 'event';
      case '#PARAM': if (f[1]) { const v = this.num(f[2]); this.setField('P.' + f[1], v, v !== null, t, 'param'); } return 'legacy';
      case '#PATH_SEG': {
        const v = f.slice(1).map(Number);
        if (v.length >= 6 && v.every(Number.isFinite)) { this.path[v[0]] = {x0: v[1], y0: v[2], h0: v[3] * Math.PI / 180, len: v[4], k: v[5] ? 1 / v[5] : 0}; this.emit('path', this.path); }
        return 'legacy';
      }
      case '#OBSTACLE': {
        const o = {id: f[1], kind: f[2], x: +f[3], y: +f[4]};
        if (Number.isFinite(o.x)) { this.obstacles.push(o); this.addEvent(t, 'warn', 'OBSTACLE', `#${o.id} ${o.kind} (${o.x}, ${o.y})`); }
        return 'event';
      }
      case '#ROUTE_STARTED': this.trail = []; this.obstacles = []; this.addEvent(t, 'info', 'ROUTE_STARTED', 'Lượt ' + (f[1] || '')); this.setState('RUN_ROUTE', '', t); return 'event';
      case '#ROUTE_FINISHED': case '#ROUTE_FAULT': case '#ROUTE_STOPPED': case '#FAULT':
        this.addEvent(t, tag === '#ROUTE_FINISHED' ? 'info' : tag === '#ROUTE_STOPPED' ? 'warn' : 'error', tag.slice(1), ''); return 'event';
      case '#BAUD': {  // test_static_route tu do baud: #ID van ghi baud luc build, dung so nay
        const b = +f[1];
        if (b > 0) { this.observedBaud = b; if (this.fw) { this.fw.baud = b; this.emit('fw', {fw: this.fw}); } }
        this.addEvent(t, 'info', 'BAUD', f[1] || ''); return 'event';
      }
      case '#STOP_REASON': case '#AVOID_FAIL': case '#WAYPOINT_END': case '#CAL_DONE': case '#GYRO_BIAS':
      case '#MAP_EMPTY': case '#RC_READY': case '#RC_VL53_MASK': case '#RANGE_READY_MASK': case '#MODE': case '#SPEED':
        this.addEvent(t, tag === '#AVOID_FAIL' ? 'warn' : 'info', tag.slice(1), f.slice(1).join(',')); return 'event';
      case '#MAP_BEGIN': this.mapDump = {run: f[1], points: [], obstacles: [], result: null}; return 'legacy';
      case '#MAP_PT': if (this.mapDump) { const v = f.map(Number); if (Number.isFinite(v[2]) && Number.isFinite(v[3])) this.mapDump.points.push([v[2], v[3]]); } return 'legacy';
      case '#MAP_OBS': if (this.mapDump) this.mapDump.obstacles.push({id: f[1], kind: f[2], x: +f[3], y: +f[4]}); return 'legacy';
      case '#MAP_RESULT': if (this.mapDump) this.mapDump.result = f.slice(1).join(','); return 'legacy';
      case '#MAP_END':
        if (this.mapDump) { this.savedMap = this.mapDump; this.mapDump = null; this.addEvent(t, 'info', 'MAP', `Bản đồ lượt ${this.savedMap.run}: ${this.savedMap.points.length} điểm`); this.emit('map', this.savedMap); }
        return 'event';
    }
    if (f.length === 2 && /^#[A-Z_]+$/.test(tag)) { this.setField(tag.slice(1), parseValue(f[1]).value, f[1] !== '', t, 'legacy'); return 'legacy'; }
    this.stats.legacy--; this.stats.text++;
    return 'text';  // the '#...' chua biet: van hien trong Raw
  }
  trailPoint(x, y, t) {
    if (x === null || y === null || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const p = this.trail[this.trail.length - 1];
    if (!p || Math.hypot(p[0] - x, p[1] - y) > 3) { this.trail.push([x, y, t]); if (this.trail.length > 6000) this.trail.splice(0, 1000); }
  }
  plainText(line, t) {
    if (CSV_HEADER.test(line)) {  // tieu de CSV (TIME_MS,X_MM,...): cac dong so sau do thanh truong du lieu
      this.csvCols = line.split(','); this.csvTimeCol = this.csvCols.indexOf('TIME_MS');
      return 'legacy';
    }
    if (!this.csvCols && (!this.fw || this.fw.id === 'STATIC_ROUTE') && /^-?\d/.test(line) &&
        line.split(',').length === STATIC_ROUTE_COLS.length) {
      this.csvCols = STATIC_ROUTE_COLS; this.csvTimeCol = 0;
    }
    if (this.csvCols && /^-?\d/.test(line)) {
      const f = line.split(',');
      if (f.length === this.csvCols.length) {
        this.stats.legacy++;
        this.csvCols.forEach((c, i) => { if (i !== this.csvTimeCol) { const p = parseValue(f[i]); this.setField(c, p.value, p.valid, t, 'csv'); } });
        const g = c => { const i = this.csvCols.indexOf(c); return i < 0 ? null : this.num(f[i]); };
        if (g('X_MM') !== null) this.trailPoint(g('X_MM'), g('Y_MM'), t);
        return 'legacy';
      }
    }
    // Serial.print tu do: chi tach KEY=VALUE khi firmware CHUA gui #D (firmware khong co UT1)
    if (!this.hasStructured && line.indexOf('=') > 0) {
      let found = 0;
      for (const seg of line.split('|')) {
        const s = seg.trim(), prefix = /^([A-Za-z][\w]*)\s+[A-Za-z_]+=/.exec(s);
        const re = /([A-Za-z][\w]*)=(-?\d+(?:\.\d+)?)/g;
        let m;
        while ((m = re.exec(s))) {
          const key = ((prefix ? prefix[1] + '.' : '') + m[1]).toUpperCase();
          this.setField(key, parseFloat(m[2]), true, t, 'log'); found++;
        }
      }
      if (found) { this.stats.text++; return 'text'; }
    }
    this.stats.text++;
    return 'text';
  }
  // ---- xuat file ----
  exportTxt() { return this.raw.map(e => `${new Date(e.t).toISOString()} ${e.dir === 'tx' ? '>>' : '<<'} ${e.text}`).join('\n') + '\n'; }
  exportCsv() {
    const rows = ['time_iso,key,value,unit,group,source'];
    for (const fl of this.fields.values()) for (const [t, v] of fl.hist) rows.push(`${new Date(t).toISOString()},${fl.key},${v},${fl.unit},${fl.group},${fl.source}`);
    return rows.join('\n') + '\n';
  }
  exportJson() {
    const fields = {};
    for (const fl of this.fields.values()) fields[fl.key] = {value: fl.value, valid: fl.valid, unit: fl.unit, group: fl.group, source: fl.source, history: fl.hist};
    return JSON.stringify({exportedAt: new Date().toISOString(), firmware: this.fw, stats: this.stats, fields,
                           events: this.events, raw: this.raw, savedMap: this.savedMap}, null, 1);
  }
}

function firmwareTitle(fw) {
  if (!fw) return 'Chưa nhận diện';
  return FIRMWARE_NAMES[fw.id] || fw.id;
}

const api = {LineAssembler, Session, checksumState, parseValue, inferUnit, inferGroup, firmwareTitle, FIRMWARE_NAMES, LIMITS};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.UT = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
