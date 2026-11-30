'use strict';

const XeTelemetry = (() => {
  const driving = /^(STRAIGHT|DECIDE|AVOID_(OUT|BACK|LEFT|RIGHT)|REVERSE|TURN_RIGHT|FINAL|REJOIN|RUN_ROUTE|REC)$/;
  const terminal = /^(DONE|STOP)$/;
  const start = {x: 300, y: -65, yaw: 90};
  const startZone = {radiusMm: 75, settleMs: 600, maxPoseGapMs: 750};

  function parse(raw) {
    const fields = raw.replace(/\*[\da-f]{2}$/i, '').split(',');
    const [tag, value, state] = fields;
    const detail = fields.slice(3).join(',');
    const frame = {tag, value, state, detail};
    if (/^#(RC|EVT|STATUS)$/.test(tag) && /^\d+$/.test(value)) frame.time = Number(value);
    if (tag === '#ID' && fields[3] === 'UT1' && /^\d+$/.test(fields[5])) frame.time = Number(fields[5]);
    if (tag === '#RC' && frame.time !== undefined && fields.length === 20 &&
        fields.slice(3, 19).every(v => v.trim() !== '' && Number.isFinite(Number(v)))) {
      const [x, y, yaw, encL, encR, cpsL, cpsR, rate, pwmL, pwmR, ...sensors] = fields.slice(3, 19).map(Number);
      frame.pose = {fromRc: true, mode: state, x, y, yaw: yaw / 10, encL, encR, cpsL, cpsR,
        gyro: rate / 10, pwmL, pwmR, r: sensors.slice(0, 4), tgtL: sensors[4], tgtR: sensors[5], flag: fields[19]};
    }
    return frame;
  }

  const legacyColumns = 'TIME_MS,X_MM,Y_MM,YAW_DEG,WAYPOINT,LEFT_SPEED,RIGHT_SPEED,HEADING_ERROR,CROSS_TRACK_ERROR,TARGET_CPS_L,TARGET_CPS_R,PWM_L,PWM_R,PHASE,ACTUAL_CPS_L,ACTUAL_CPS_R,S_MM,OFFSET_MM,RANGE0,RANGE1,RANGE2,RANGE3'.split(',');
  const stripStamp = raw => raw.replace(/^\d{2}:\d{2}:\d{2}(?:\.\d+)?\t/, '');
  const number = v => v != null && String(v).trim() !== '' ? Number(v) : NaN;

  function fieldPose(get, mode) {
    const x = get('X_MM', 'X'), y = get('Y_MM', 'Y');
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return {x, y, mode, yaw: get('YAW_DEG', 'YAW', 'H'), encL: get('ENC_L', 'RAW_TOTAL_L', 'TOTAL_L'),
      encR: get('ENC_R', 'RAW_TOTAL_R', 'TOTAL_R'), cpsL: get('ACTUAL_CPS_L', 'CPS_L'), cpsR: get('ACTUAL_CPS_R', 'CPS_R'),
      gyro: get('GZ', 'GYRO_Z_DPS'), pwmL: get('PWM_L'), pwmR: get('PWM_R'),
      tgtL: get('TARGET_CPS_L', 'TGT_L'), tgtR: get('TARGET_CPS_R', 'TGT_R'),
      r: [0, 1, 2, 3].map(i => get('J' + (8 + i), 'RANGE' + i))};
  }

  class Session {
    constructor(zone = startZone) {
      this.zone = zone;
      this.all = [];
      this.runs = [];
      this.config = new Map();
      this.startBoundary = 0;
      this.trail = [];
      this.resetStatus();
    }

    parse(raw) {
      const line = stripStamp(raw);
      const frame = parse(line);
      if (globalThis.UT?.checksumState(line) === false) return {tag: frame.tag, corrupt: true};
      if (frame.tag === '#D') {
        const fields = Object.fromEntries(line.replace(/\*[\da-f]{2}$/i, '').split(',').slice(3)
          .filter(field => field.includes('=')).map(field => field.split('=', 2)));
        frame.time = number(frame.value);
        frame.seq = number(frame.state);
        frame.fields = fields;
      } else if (!line.startsWith('#')) {
        const values = line.split(',').map(value => value.trim().replace(/^"|"$/g, ''));
        const columns = values.map(value => value.toUpperCase().replace(/^(T_MS|MS|TIMESTAMP_MS)$/, 'TIME_MS'));
        if (columns.includes('TIME_MS') && (columns.includes('X_MM') || columns.includes('X'))) {
          this.csv = columns;
          frame.csvHeader = true;
        } else if (/^-?\d/.test(values[0]) && (this.csv || values.length === legacyColumns.length)) {
          const columns = this.csv || legacyColumns;
          if (values.length !== columns.length) return frame;
          const fields = Object.fromEntries(columns.map((key, i) => [key, values[i]]));
          frame.csvTime = number(fields.TIME_MS);
          frame.pose = fieldPose((...keys) => keys.map(key => number(fields[key])).find(Number.isFinite) ?? NaN,
            fields.STATE || fields.MODE || fields.PHASE || 'RUN_ROUTE');
          if (frame.pose) frame.state = frame.pose.mode;
        }
      }
      return frame;
    }

    resetStatus() {
      this.state = this.reason = this.side = this.operation = this.mpu = this.rateSource = '';
      this.tofStates = {};
      this.proposal = '';
      this.plan = null;
      this.segments = [];
      this.obstacles = [];
      this.csv = null;
      this.fields = {};
      this.seq = null;
      this.hasEnded = false;
      this.lastTime = this.lastPoseTime = this.insideSince = undefined;
      this.pose = null;
      this.straight = {turn: 1000, final: 400};
      this.routeReported = this.fieldReported = false;
      this.leftStart = this.returned = false;
    }

    gap(message) {
      const row = '#WEB_LOG,' + message;
      this.all.push(row);
      if (this.active) {
        this.active.rows.push(row);
        this.active.incomplete = true;
      }
      this.lastPoseTime = this.insideSince = undefined;
    }

    finish() {
      if (this.active) {
        this.hasEnded = true;
        this.active.closed = true;
        this.startBoundary = this.all.length;
      }
      this.active = null;
    }

    begin(missing) {
      if (this.active) {
        this.gap(this.active.ending ? 'Chưa nhận được pose cuối trước lượt mới' : 'Thiếu mốc kết thúc trước lượt mới');
        this.finish();
      }
      // Keep the received startup burst in arrival order, including unrecognized firmware lines.
      const startup = this.all.slice(this.startBoundary);
      const alreadyIncluded = new Set(startup);
      const rows = Array.from(this.config.values()).filter(row => !alreadyIncluded.has(row)).concat(startup);
      if (missing) rows.push('#WEB_LOG,Thiếu đầu lượt hoặc mất mốc RUN_START');
      this.active = {rows, ending: false, incomplete: missing};
      this.hasEnded = false;
      this.proposal = '';
      this.plan = null;
      this.obstacles = [];
      this.runs.push(this.active);
      this.trail = [];
      this.leftStart = this.returned = false;
      this.insideSince = this.lastPoseTime = undefined;
      this.side = this.reason = '';
    }

    add(raw, frame) {
      const {tag, state, value, detail, time, csvTime} = frame;
      if (frame.corrupt) {
        this.gap('Dòng telemetry sai checksum');
        this.all.push(raw);
        if (this.active) this.active.rows.push(raw);
        return;
      }
      const event = tag === '#EVT' || tag === '#STATUS';
      const mapStart = event && state === 'REC_START';
      const mapStop = event && state === 'REC_STOP';
      const explicit = (event && state === 'RUN_START') || mapStart || tag === '#ROUTE_STARTED';
      const endEvent = event && terminal.test(state);
      const reset = tag === '#HELLO' || tag === '#RC_HELLO' ||
        (time !== undefined && this.lastTime !== undefined && this.lastTime - time > 1000 &&
         !(this.lastTime > 0xffff0000 && time < 0x10000));
      frame.reset = reset;
      if (reset) {
        if (this.active) this.gap('Xe khởi động lại trước khi nhận đủ phần cuối lượt');
        this.finish();
        const segments = this.segments;
        const firmware = this.firmware;
        this.config.clear();
        this.startBoundary = this.all.length;
        this.resetStatus();
        if (tag !== '#RC_HELLO' && (tag !== '#HELLO' || value === firmware)) this.segments = segments;
        this.trail = [];
      }
      if (tag === '#ID' || tag === '#HELLO') {
        const id = stripStamp(raw).split(',');
        this.firmware = id[1];
        this.environment = id[8];
        if (tag === '#ID' && !this.config.has('#HELLO') && !this.config.has('#ID')) this.config.set('#ID', raw);
      }
      if (time !== undefined && Number.isFinite(time)) this.lastTime = time;
      if (frame.fields) {
        if (Number.isInteger(frame.seq)) {
          const distance = this.seq === null ? 1 : (frame.seq - this.seq + 65536) % 65536;
          if (this.active && distance > 1 && distance < 32768) this.gap('Thiếu ' + (distance - 1) + ' khung UT1 trước seq ' + frame.seq);
          this.seq = frame.seq;
        }
        Object.assign(this.fields, frame.fields);
        frame.pose = fieldPose((...keys) => keys.filter(key => key in this.fields).map(key => number(this.fields[key]))[0] ?? NaN, this.state);
      }
      const pose = frame.pose;
      if (tag === '#RC' && !pose) this.gap('Mất một mẫu #RC do dòng lỗi');
      if (frame.csvHeader) this.config.set('CSV_HEADER', raw);
      const configEvent = event && /^(ROUTE|FIELD|VL53_MASK|CONFIG|MODE|RUN_MODE)$/.test(state);
      if (/^#(PARAM|CONFIG|MODE|RUN_MODE|META|HELLO|RC_HELLO|RC_VL53_MASK)$/.test(tag) || configEvent) {
        this.config.set(tag + ',' + (configEvent ? state :
          /^#(PARAM|CONFIG|META)$/.test(tag) ? value : ''), raw);
      }
      if (explicit) {
        this.begin(false);
        frame.started = true;
        this.state = mapStart ? 'REC' : 'RUN_START';
        this.active.map = mapStart;
        this.lastPoseTime = time;
      } else if (this.active && Number.isFinite(csvTime) && csvTime + 1000 < this.lastPoseTime) {
        this.begin(true);
      } else if (!this.active && (tag === '#START_POSE' || (tag === '#PATH_SEG' && value === '0') ||
          ((pose || event) && driving.test(pose?.mode || state) && (state !== 'REC' || Boolean(pose))) ||
          (pose && terminal.test(pose.mode) && !this.hasEnded && !terminal.test(this.state)) ||
          (pose && Number.isFinite(csvTime) && !this.hasEnded) ||
          mapStop || (tag === '#MAP_BEGIN' && this.firmware === 'DO_MAP' && !this.hasEnded) ||
          (endEvent && !terminal.test(this.state)))) {
        this.begin(true);
        this.active.map = pose?.mode === 'REC' || mapStop || tag === '#MAP_BEGIN';
      }

      if (pose?.fromRc && this.active && !this.active.ending && this.lastPoseTime !== undefined &&
          time - this.lastPoseTime > this.zone.maxPoseGapMs) {
        this.gap('Thiếu mẫu #RC trong khoảng uptime ' + this.lastPoseTime + '–' + time + ' ms');
      }

      this.all.push(raw);
      if (this.active) this.active.rows.push(raw);
      if (tag === '#STATUS' && state) this.state = state;
      if (event) this.updateEvent(state, detail);
      if (tag === '#WEB_LOG') {
        if (this.active) this.active.incomplete = true;
        if (value.startsWith('Xe khởi động lại')) {
          this.state = 'STOP';
          this.reason = 'RS';
        }
      }
      if (tag === '#PATH_SEG') {
        if (value === '0') this.segments = [];
        const [x, y, heading, len, radius] = stripStamp(raw).split(',').slice(2).map(number);
        if (/^\d{1,3}$/.test(value) && [x, y, heading, len, radius].every(Number.isFinite) && len > 0 && len < 10000) {
          this.segments[Number(value)] = {x, y, heading, len, radius};
        }
      }
      if (tag === '#OBSTACLE') {
        const [x, y] = detail.split(',').map(number);
        if ([x, y].every(Number.isFinite)) this.obstacles.push({x, y});
      }
      if (tag === '#ROUTE_FINISHED') this.state = 'DONE';
      if (/^#ROUTE_(FAULT|STOPPED)$/.test(tag)) this.state = 'STOP';
      if (tag === '#STOP_REASON') this.reason = value;
      if (/^#DROPPED_(SAMPLES|EVENTS)$/.test(tag) && Number(value) > 0 && this.active) this.active.incomplete = true;
      if (tag === '#MODE' || tag === '#RUN_MODE' || tag === '#CONFIG') this.updateEvent(tag.slice(1), frame.value + ',' + detail);
      if (tag === '#RC_READY') this.state = 'READY';
      if (tag === '#PARAM' && Number.isFinite(number(state))) {
        if (value === 'TURN_AT_MM') this.straight = {...this.straight, turn: number(state)};
        if (value === 'FINAL_MM') this.straight = {...this.straight, final: number(state)};
      }

      if (this.active?.map) {
        if (mapStop || tag === '#MAP_BEGIN' || (state === 'READY' && (pose?.fromRc || event))) {
          this.active.ending = true;
          this.state = 'MAP_DUMP';
        }
        if (tag === '#MAP_BEGIN') this.active.mapPoints = 0;
        if (tag === '#MAPPT') this.active.mapPoints = (this.active.mapPoints || 0) + 1;
        if (tag === '#MAP_END') {
          if (this.active.mapPoints !== number(value)) this.gap('Thiếu điểm #MAPPT trong bản đồ');
          this.state = 'MAP_DONE';
          this.finish();
        }
      }
      if (endEvent || /^#ROUTE_(FINISHED|STOPPED|FAULT)$/.test(tag)) {
        if (this.active) this.active.ending = true;
      }
      if (tag === '#STOP_REASON' || tag === '#WAIT_START' || (pose && state === 'READY' && this.active && !this.active.map)) {
        if (this.active && !this.active.ending) this.gap('Thiếu mốc kết thúc trước khi xe về trạng thái chờ');
        this.finish();
      }

      if (pose) {
        this.pose = pose;
        if (this.active && !this.active.firstPose) {
          this.active.firstPose = {x: pose.x, y: pose.y, time: time ?? csvTime};
        }
        if (pose.mode && (!this.active?.ending || terminal.test(pose.mode)) &&
            !(pose.mode === 'READY' && this.state === 'MAP_DONE')) this.state = pose.mode;
        if (this.firmware === 'DO_MAP' || pose.mode === 'REC' || this.active?.map) {
          // DO_MAP stores the recorded point count in the target-CPS slot.
          pose.cpsL = pose.cpsR = pose.tgtL = pose.tgtR = NaN;
        }
        if (pose.flag === 'PUSH') this.operation = 'OBSERVE · Đẩy tay';
        if (terminal.test(pose.mode)) this.reason = pose.flag === pose.mode ? this.reason : pose.flag || this.reason;
        if (this.active && terminal.test(pose.mode)) {
          if (!this.active.ending) {
            const row = '#WEB_LOG,Thiếu sự kiện kết thúc, xác định từ trạng thái mẫu cuối';
            this.active.incomplete = true;
            this.active.rows.push(row);
            this.all.push(row);
          }
          this.finish();
        }
        this.track(pose, time ?? csvTime);
        this.lastPoseTime = time ?? csvTime;
      }
      if (!this.active && (tag === '#WAIT_START' || tag === '#RC_READY' ||
          (tag === '#STATUS' && state === 'READY') || (pose?.fromRc && /^(READY|STOP|DONE|CALIB)$/.test(pose.mode)))) {
        this.startBoundary = this.all.length;
      }
    }

    updateEvent(state, detail) {
      if (state === 'FIELD') {
        this.fieldReported = true;
        const turn = detail.match(/_LEN(\d+)$/);
        if (turn) this.straight = {...this.straight, turn: Number(turn[1])};
      }
      if (state === 'ROUTE') this.routeReported = /^\d+_MM$/.test(detail);
      if (state === 'V2_MODE') this.operation = {AUTO_STEER: 'AUTO', PUSH: 'OBSERVE · Đẩy tay', LOG_ONLY: 'OBSERVE · Chỉ lập phương án'}[detail] || '';
      if (state === 'RUN_START' && detail === 'PUSH') this.operation = 'OBSERVE · Đẩy tay';
      const op = detail.match(/\b(OBSERVE|AUTO)\b/);
      if (op && /^(MODE|RUN_MODE|CONFIG|RUN_START|READY|AVOID_PLAN)$/.test(state)) this.operation = op[1];
      if (state === 'DECIDE' && /\b(LOG_ONLY|PUSH)\b/.test(detail) && !this.operation.startsWith('OBSERVE')) this.operation = 'OBSERVE';
      if (state === 'AVOID_PLAN') {
        if (/\b(LOG_ONLY|PUSH)\b/.test(detail) && !this.operation.startsWith('OBSERVE')) this.operation = 'OBSERVE';
        const point = detail.match(/@(-?\d+);(-?\d+)\s*$/);
        this.plan = point ? [Number(point[1]), Number(point[2])] : null;
        this.proposal = ({L: 'trái', R: 'phải'})[detail.trim().split(/\s+/)[0]] || '';
      }
      if (/^(OBS_GONE|REJOINED|STOP|DONE)$/.test(state)) {
        this.proposal = '';
        this.plan = null;
      }
      if (state === 'REJOINED' || state === 'REJOIN_AT') this.state = 'STRAIGHT';
      if (state === 'AVOID_BACK') this.state = state;
      if (state === 'AVOID_LEFT' || state === 'AVOID_RIGHT') {
        this.operation = 'AUTO';
        this.proposal = '';
        this.side = state === 'AVOID_LEFT' ? 'trái' : 'phải';
        this.state = state;
      }
      if (terminal.test(state) || /^(DECIDE|READY|REJOIN)$/.test(state)) {
        this.state = state;
        this.reason = detail;
      }
      if (state === 'RUN_START' || state === 'REC_START' || state === 'READY' || state === 'WARN') {
        if (/\bNO_GYRO\b|\bMPU_INIT\b/.test(detail)) this.mpu = 'MPU chưa sẵn sàng tại sự kiện';
        else if (/\bGYRO\b/.test(detail)) this.mpu = 'MPU sẵn sàng tại sự kiện';
      }
      if (state === 'MPU_STATUS') this.mpu = detail;
      if (state === 'YAW_SOURCE') this.rateSource = {MPU: 'MPU6050', GYRO: 'MPU6050', ENCODER: 'Encoder'}[detail] || '';
      if (state === 'TOF_STATUS') {
        const [channel, status] = detail.split(',');
        const label = {NO_TARGET: 'Không có số đo', STALE: 'Mẫu cũ', ERROR: 'Kênh lỗi'}[status];
        if (/^J(8|9|10|11)$/.test(channel)) this.tofStates[channel] = label;
      }
    }

    track(pose, time) {
      const origin = this.segments[0] || start;
      const inside = Math.hypot(pose.x - origin.x, pose.y - origin.y) <= this.zone.radiusMm;
      if (!inside) this.leftStart = true;
      if (!this.hasEnded || !inside || !this.leftStart) this.insideSince = undefined;
      else {
        const gap = time - this.lastPoseTime;
        if (this.insideSince === undefined || !(gap > 0 && gap <= this.zone.maxPoseGapMs)) this.insideSince = time;
        if (!this.returned && time - this.insideSince >= this.zone.settleMs) {
          this.trail = [];
          this.returned = true;
        }
      }
      if (this.returned) return;
      const p = this.trail[this.trail.length - 1];
      if (!p || Math.hypot(p[0] - pose.x, p[1] - pose.y) > 4) {
        this.trail.push([pose.x, pose.y]);
        if (this.trail.length > 6000) this.trail.shift();
      }
    }
  }

  return {parse, Session, start};
})();
