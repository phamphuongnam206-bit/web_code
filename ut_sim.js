// Mo phong luong UART cua tung firmware (dung dinh dang that, co checksum) de thu Web Monitor
// khi chua bat xe va de kiem thu tu dong (tools/web/test_ut_protocol.js). Du lieu MO PHONG luon
// duoc Web gan nhan "MÔ PHỎNG" - khong bao gio tron vao du lieu that.
(function (root) {
'use strict';
function seal(body) {
  let x = 0;
  for (let k = 1; k < body.length; ++k) x ^= body.charCodeAt(k);
  return body + '*' + x.toString(16).toUpperCase().padStart(2, '0') + '\r\n';
}
const plain = s => s + '\r\n';
const id = (tag, fw, ver, up, state, src, env, caps) =>
  seal(`#${tag},${fw},${ver},UT1,38400,${up},${state},${src},${env},${caps}`);
const r = (a, b) => a + Math.random() * (b - a);

// Moi profile: boot(up) -> text, tick(up, k) -> text (goi moi 200 ms)
const PROFILES = {
  STATIC_ROUTE: {
    label: 'Lộ trình tự động (test_static_route)',
    boot: up => id('HELLO', 'STATIC_ROUTE', '2', up, 'BOOT', 'test_static_route.cpp', 'test_static_route', 'ENC|IMU|TOF4|MOTOR|MAP') +
      plain('#CALIBRATING_GYRO') + plain('#WAIT_START') +
      plain('#PATH_SEG,0,300,-65,90,400,0') + plain('#PATH_SEG,1,300,335,90,300,-250'),
    tick(up, k) {
      let s = '';
      if (k % 10 === 0) s += id('ID', 'STATIC_ROUTE', '2', up, k < 25 ? 'WAIT_START' : 'RUN_ROUTE', 'test_static_route.cpp', 'test_static_route', 'ENC|IMU|TOF4|MOTOR|MAP');
      if (k < 25) s += plain(`#SENSORS,${k * 3},${k * 3 + 1},0.4,0.0,${180 + k},${-1},${220 - k},${175}`);
      else {
        if (k === 25) s += plain('#ROUTE_STARTED,1') + plain('TIME_MS,X_MM,Y_MM,YAW_DEG,WAYPOINT,LEFT_SPEED,RIGHT_SPEED,PWM_L,PWM_R,RANGE0,RANGE1,RANGE2,RANGE3');
        const t = (k - 25) * 200, y = -65 + t * 0.08;
        s += plain(`${t},${(300 + Math.sin(t / 900) * 6).toFixed(1)},${y.toFixed(1)},${(90 + r(-2, 2)).toFixed(1)},1,${r(78, 82).toFixed(1)},${r(78, 82).toFixed(1)},${Math.round(r(110, 120))},${Math.round(r(110, 120))},250,300,310,260`);
        if (k === 40) s += plain('#OBSTACLE,3,FIXED,300,350,0,0');
      }
      return s;
    },
  },
  DIEU_KHIEN_WEB: {
    label: 'Điều khiển thủ công (dieu_khien_web)',
    boot: up => plain('#RC_HELLO,dieu_khien_web') + id('HELLO', 'DIEU_KHIEN_WEB', '1', up, 'BOOT', 'dieu_khien_web.cpp', 'dieu_khien_web', 'ENC|IMU|TOF4|MOTOR|DRIVE') + plain('#RC_VL53_MASK,15') + plain('#RC_READY'),
    tick(up, k) {
      const x = 300 + k * 2, y = -65 + k * 4;
      let s = plain(`#RC,${up},DRIVE,${x},${y},${900 + k},${k * 40},${k * 41},${200},${205},${Math.round(r(-5, 5))},${115},${118},${150 + (k % 30)},-1,210,-2,200,200,OK`);
      if (k % 10 === 0) s += id('ID', 'DIEU_KHIEN_WEB', '1', up, 'DRIVE', 'dieu_khien_web.cpp', 'dieu_khien_web', 'ENC|IMU|TOF4|MOTOR|DRIVE');
      return s;
    },
  },
  TEST_ENCODER: {
    label: 'Kiểm tra encoder (test_encoder_raw)',
    boot: up => id('HELLO', 'TEST_ENCODER', '1', up, 'BOOT', 'test_encoder_raw.cpp', 'test_encoder', 'ENC|MOTOR') +
      seal('#META,ENC_L,cnt,encoder') + seal('#META,ENC_R,cnt,encoder') + plain('BOOT: MOTOR + HARDWARE ENCODER TEST') + seal(`#STATUS,${up},RUN,MOTORS_ON`),
    tick(up, k) {
      let s = plain(`LEFT_TRAI total=${k * 250} delta=250 | RIGHT_PHAI total=${k * 248} delta=248 | dt=200ms`);
      s += seal(`#D,${up},${k},ENC_L=${k * 250},ENC_R=${k * 248},DELTA_L=250,DELTA_R=248,PWM_L=120,PWM_R=120,DT=200`);
      if (k % 10 === 0) s += id('ID', 'TEST_ENCODER', '1', up, 'RUN', 'test_encoder_raw.cpp', 'test_encoder', 'ENC|MOTOR');
      return s;
    },
  },
  TEST_MOTOR_PI: {
    label: 'Kiểm tra động cơ PI (test_motor_pi)',
    boot: up => id('HELLO', 'TEST_MOTOR_PI', '1', up, 'BOOT', 'test_motor_pi.cpp', 'test_motor_pi', 'ENC|MOTOR|PI') + plain('') + plain('WAIT_SW1') +
      seal(`#STATUS,${up},RUN,PI_200CPS`) + plain('START') +
      plain('TIME_MS,STATE,TARGET_CPS,ACTUAL_CPS_L,ACTUAL_CPS_R,PWM_L,PWM_R,RAW_TOTAL_L,RAW_TOTAL_R,RAW_SIGN_L,RAW_SIGN_R,DIFF_PERCENT_X100,FAULT,TARGET_CPS_L,TARGET_CPS_R'),
    tick(up, k) {
      const tgt = Math.min(200, k * 20);
      let s = plain(`${k * 200},RUN,${tgt},${Math.round(tgt * r(0.95, 1.02))},${Math.round(tgt * r(0.95, 1.02))},${60 + Math.round(tgt / 4)},${62 + Math.round(tgt / 4)},${k * 40},${k * 39},-1,1,150,NONE,${tgt},${tgt}`);
      if (k % 10 === 0) s += id('ID', 'TEST_MOTOR_PI', '1', up, 'RUN', 'test_motor_pi.cpp', 'test_motor_pi', 'ENC|MOTOR|PI');
      return s;
    },
  },
  TEST_MPU: {
    label: 'Kiểm tra MPU6050 (test_mpu)',
    boot: up => id('HELLO', 'TEST_MPU', '1', up, 'BOOT', 'test_mpu.cpp', 'test_mpu', 'IMU') + seal('#META,AX,g,accel') + seal('#META,GZ,dps,gyro') +
      plain('=== TEST MPU6050 - J17 ===') + plain('MPU6050 OK!') + seal(`#STATUS,${up},RUN,MPU_OK`),
    tick(up, k) {
      const gz = Math.sin(k / 8) * 40;
      let s = plain(`AX=0.012 AY=-0.020 AZ=0.998 | GX=0.10 GY=-0.05 GZ=${gz.toFixed(2)} | T=31.5 C`);
      s += seal(`#D,${up},${k},AX=0.012,AY=-0.020,AZ=0.998,GX=0.10,GY=-0.05,GZ=${gz.toFixed(2)},TEMP=31.5`);
      if (k % 10 === 0) s += id('ID', 'TEST_MPU', '1', up, 'RUN', 'test_mpu.cpp', 'test_mpu', 'IMU');
      return s;
    },
  },
  TEST_VL53: {
    label: 'Kiểm tra 4 VL53L0X (test_vl53)',
    boot: up => id('HELLO', 'TEST_VL53', '1', up, 'BOOT', 'test_vl53.cpp', 'test_vl53', 'TOF4') + plain('STM32 STARTED') +
      plain('INITIALIZATION FINISHED') + seal(`#D,${up},0,READY_MASK=11`) + seal(`#STATUS,${up},DEGRADED,SENSOR_MISSING`),
    tick(up, k) {
      const a = Math.round(180 + Math.sin(k / 5) * 60), c = Math.round(175 + Math.cos(k / 7) * 40);
      let s = plain(`TEST=${k} | J8=RAW=${a} mm ST=11 OK | J9=RAW=220 mm ST=11 OK | J10=OFF | J11=TIMEOUT`);
      s += seal(`#D,${up},${2 * k + 1},J8=${a},J9=220,J10=-,J11=-`);
      s += seal(`#D,${up},${2 * k + 2},J8_ST=OK,J9_ST=OK,J10_ST=OFF,J11_ST=TIMEOUT`);
      if (k % 10 === 0) s += id('ID', 'TEST_VL53', '1', up, 'DEGRADED', 'test_vl53.cpp', 'test_vl53', 'TOF4');
      void c;
      return s;
    },
  },
  TEST_ALL: {
    label: 'Kiểm tra toàn bộ linh kiện (test_all)',
    boot: up => id('HELLO', 'TEST_ALL', '1', up, 'BOOT', 'test_all.cpp', 'test_all', 'SW|LED|ENC|IMU|TOF4|MOTOR|KEYMENU') +
      plain('### TEST LINH KIEN - STM32F103C8T6 ###') + plain('================= MENU TEST LINH KIEN =================') + seal(`#STATUS,${up},MENU,`),
    tick(up, k) {
      let s = '';
      if (k === 5) s += seal(`#STATUS,${up},TEST,3`) + plain('[3] TEST ENCODER BANG TAY (15 s). Motor TAT.');
      if (k > 5 && k < 20) s += plain(`  ${k - 5}s: TRAI tong=+${(k - 5) * 120} (+120/s TIEN)  PHAI tong=+${(k - 5) * 118} (+118/s TIEN)`) + seal(`#D,${up},${k},ENC_L=${(k - 5) * 120},ENC_R=${(k - 5) * 118}`);
      if (k === 20) s += plain('==> KET QUA Encoder quay tay: PASS') + seal(`#EVT,${up},PASS,Encoder quay tay`) + seal(`#STATUS,${up},MENU,`);
      if (k % 10 === 0) s += id('ID', 'TEST_ALL', '1', up, k > 5 && k < 20 ? 'TEST' : 'MENU', 'test_all.cpp', 'test_all', 'SW|LED|ENC|IMU|TOF4|MOTOR|KEYMENU');
      return s;
    },
  },
  UNKNOWN: {
    label: 'Firmware mới chưa tích hợp UT (chỉ Serial.print)',
    boot: () => plain('Hello from my new code') + plain('setup done'),
    tick: (up, k) => plain(`loop ${k} speed=${(k % 50) * 2} temp=${(25 + k / 100).toFixed(2)}`) + (k % 15 === 0 ? plain('some debug text without values') : ''),
  },
};

// Bat dau phat: chia van ban thanh cac goi 1..20 byte (nhu BLE), tra ve ham dung.
function start(name, push, opts = {}) {
  const p = PROFILES[name];
  let k = 0, up = 1200;
  const chunked = text => { let i = 0; while (i < text.length) { const n = 1 + Math.floor(Math.random() * 20); push(text.slice(i, i + n)); i += n; } };
  chunked(p.boot(up));
  const timer = setInterval(() => { up += 200; chunked(p.tick(up, ++k)); }, opts.periodMs || 200);
  return () => clearInterval(timer);
}
const api = {PROFILES, start, seal};
if (typeof module !== 'undefined' && module.exports) module.exports = api;
root.UTSim = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
