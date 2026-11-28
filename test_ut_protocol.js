// Kiem thu giao thuc Universal Telemetry phia Web (Node, khong can trinh duyet / phan cung):
//   node tools/web/test_ut_protocol.js
// Du lieu = luong mo phong ut_sim.js (dinh dang that cua tung firmware) + cac truong hop loi.
'use strict';
const UT = require('./ut_protocol.js');
const Sim = require('./ut_sim.js');
let fails = 0;
const ok = (cond, name, extra) => { console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? '  ' + extra : '')); if (!cond) fails++; };

// Phat 1 profile: boot + n tick, chia goi ngau nhien 1..20 byte (nhu BLE notify).
function feed(profile, ticks, session = new UT.Session()) {
  const asm = new UT.LineAssembler(l => session.ingest(l, 1000 + session.lineNo));
  const p = Sim.PROFILES[profile];
  let text = p.boot(1200);
  for (let k = 1; k <= ticks; ++k) text += p.tick(1200 + k * 200, k);
  for (let i = 0; i < text.length;) { const n = 1 + Math.floor(Math.random() * 20); asm.push(text.slice(i, i + n)); i += n; }
  return {session, lines: text.split(/\r\n/).filter(Boolean).length};
}

// 1. Moi firmware: nhan dien + so lieu co cau truc + khong mat dong Raw
const expect = {
  STATIC_ROUTE: ['STATIC_ROUTE', 'test_static_route.cpp', ['ENC_L', 'J8', 'GZ', 'X_MM', 'PWM_L']],
  DIEU_KHIEN_WEB: ['DIEU_KHIEN_WEB', 'dieu_khien_web.cpp', ['X', 'ENC_L', 'PWM_R', 'J8', 'MODE']],
  TEST_ENCODER: ['TEST_ENCODER', 'test_encoder_raw.cpp', ['ENC_L', 'ENC_R', 'DELTA_L']],
  TEST_MOTOR_PI: ['TEST_MOTOR_PI', 'test_motor_pi.cpp', ['ACTUAL_CPS_L', 'PWM_L', 'STATE']],
  TEST_MPU: ['TEST_MPU', 'test_mpu.cpp', ['AX', 'GZ', 'TEMP']],
  TEST_VL53: ['TEST_VL53', 'test_vl53.cpp', ['J8', 'J9', 'J8_ST']],
  TEST_ALL: ['TEST_ALL', 'test_all.cpp', ['ENC_L']],
};
for (const [name, [id, src, keys]] of Object.entries(expect)) {
  const {session: s, lines} = feed(name, 60);
  ok(s.fw && s.fw.id === id, `${name}: nhan dien firmware`, s.fw && `${s.fw.id} / ${s.fw.src}`);
  ok(s.fw && s.fw.src === src, `${name}: hien ten file .cpp dang chay`);
  ok(keys.every(k => s.fields.has(k)), `${name}: co cac truong ${keys.join(',')}`, [...s.fields.keys()].slice(0, 14).join(','));
  ok(s.raw.length === lines, `${name}: Raw du ${lines} dong`, `${s.raw.length}`);
  ok(s.stats.corrupt === 0, `${name}: khong bao loi checksum sai`);
}
// gia tri khong hop le khong bi bien thanh so
{
  const {session: s} = feed('TEST_VL53', 5);
  ok(s.fields.get('J10').valid === false && s.fields.get('J10').value === null, 'VL53: cam bien OFF hien "khong hop le", khong co so gia');
  const {session: d} = feed('DIEU_KHIEN_WEB', 5);
  ok(d.fields.get('J9').valid === false && d.fields.get('J11').valid === false, 'dieu_khien_web: -1/-2 la khong hop le');
  ok(d.fields.get('YAW').value > 90 && d.fields.get('GZ').unit === '°/s', 'dieu_khien_web: yaw*10 va don vi gyro dung');
}
// 2. Firmware chua tich hop UT: van doc Raw va tach KEY=VALUE
{
  const {session: s, lines} = feed('UNKNOWN', 20);
  ok(!s.fw, 'Firmware la: khong bia ten firmware');
  ok(s.raw.length === lines, 'Firmware la: Raw khong bo sot dong');
  ok(s.fields.has('SPEED') && s.fields.has('TEMP'), 'Firmware la: tach KEY=VALUE tu Serial.print');
}
// 3. Checksum sai, dong cat ngang, rac nhi phan
{
  const s = new UT.Session();
  s.ingest(Sim.seal('#D,100,1,ENC_L=5').trim());
  s.ingest('#D,200,2,ENC_L=999*00');                // checksum sai
  s.ingest('#D,300,3,ENC_');                         // cat ngang (khong checksum) -> khong ghi gia tri
  s.ingest('\u0000ÿþ garbage');
  ok(s.fields.get('ENC_L').value === 5, 'Checksum sai/cat ngang: khong ghi de gia tri dung');
  ok(s.stats.corrupt === 1 && s.raw.length === 4, 'Checksum sai: dem 1 loi va van giu dong trong Raw');
}
// 4. Sequence: mat khung va sai thu tu
{
  const s = new UT.Session();
  for (const q of [1, 2, 5, 4, 6]) s.ingest(Sim.seal(`#D,${q * 100},${q},V=${q}`).trim());
  ok(s.stats.seqLost === 2 && s.stats.seqOutOfOrder === 1, 'Sequence: phat hien 2 khung mat, 1 khung sai thu tu', JSON.stringify(s.stats));
}
// 5. Khoi dong lai va doi firmware
{
  const s = new UT.Session();
  const hello = (fw, src, up) => Sim.seal(`#HELLO,${fw},1,UT1,38400,${up},BOOT,${src},env,ENC`).trim();
  s.ingest(hello('TEST_ENCODER', 'test_encoder_raw.cpp', 10));
  s.ingest(Sim.seal('#D,100,0,ENC_L=7').trim());
  s.ingest(Sim.seal('#ID,TEST_ENCODER,1,UT1,38400,9000,RUN,test_encoder_raw.cpp,env,ENC').trim());
  s.ingest(hello('TEST_ENCODER', 'test_encoder_raw.cpp', 12));
  ok(s.stats.restarts === 1 && s.fields.has('ENC_L'), 'Khoi dong lai: dem 1 lan, giu bang so lieu');
  s.ingest(hello('TEST_MPU', 'test_mpu.cpp', 10));
  ok(s.fw.id === 'TEST_MPU' && s.fw.src === 'test_mpu.cpp' && !s.fields.has('ENC_L'), 'Doi firmware: nhan ten moi, xoa truong cu');
}
// 5b. Tu do baud: #BAUD ghi de baud trong #ID cho toi lan khoi dong lai
{
  const s = new UT.Session();
  const idl = up => Sim.seal(`#ID,STATIC_ROUTE,2,UT1,38400,${up},WAIT_START,test_static_route.cpp,test_static_route,ENC`).trim();
  s.ingest(idl(1000)); s.ingest('#BAUD,9600'); s.ingest(idl(3000));
  ok(s.fw.baud === 9600, 'Tu do baud: hien baud thuc te tu #BAUD');
  s.ingest(Sim.seal('#HELLO,STATIC_ROUTE,2,UT1,38400,10,BOOT,test_static_route.cpp,test_static_route,ENC').trim());
  ok(s.fw.baud === 38400, 'Tu do baud: khoi dong lai thi ve baud luc build');
}
// 6. Firmware cu khong co UT1 (#HELLO,STATIC_ROUTE,2 va #RC)
{
  const s = new UT.Session();
  s.ingest('#HELLO,STATIC_ROUTE,2');
  ok(s.fw.id === 'STATIC_ROUTE' && s.fw.legacy, 'HELLO cu: nhan dien STATIC_ROUTE (giao thuc cu)');
}
// 6b. Noi vao giua test_static_route: dong CSV 22 cot van duoc doc khi chua thay tieu de
{
  const s = new UT.Session();
  s.ingest('100,299.9,-64.6,90.2,1,2.2,7.2,21.4,-0.1,36.5,103.5,27,30,TRACK,10.0,32.4,0.4,0.0,-1,320,320,304');
  ok(s.fields.has('X_MM') && s.fields.has('Y_MM') && s.trail.length > 0,
     'STATIC_ROUTE: dong 22 cot khong co tieu de van co X_MM, Y_MM va diem trail');
}
// 7. Tai lon: 50 000 dong khong tang bo nho vo han, xu ly nhanh
{
  const s = new UT.Session(), t0 = Date.now();
  for (let k = 0; k < 50000; ++k) s.ingest(Sim.seal(`#D,${k},${k % 65536},A=${k},B=${k * 2}`).trim(), t0 + k);
  const ms = Date.now() - t0;
  ok(s.raw.length <= UT.LIMITS.rawLines && s.fields.get('A').hist.length <= UT.LIMITS.history, 'Tai lon: bo dem Raw va lich su co gioi han');
  ok(ms < 4000, 'Tai lon: 50 000 dong xu ly < 4 s', ms + ' ms');
}
// 8. Xuat file
{
  const {session: s} = feed('TEST_MPU', 10);
  ok(s.exportTxt().split('\n').length > 10 && s.exportCsv().startsWith('time_iso,key') && JSON.parse(s.exportJson()).firmware.id === 'TEST_MPU', 'Xuat TXT/CSV/JSON');
}
// 9. Dau ra THAT cua thu vien C++ (test/ut_host.cpp, do tools/run_host_tests.py truyen vao)
if (process.argv[2]) {
  const s = new UT.Session(), text = require('fs').readFileSync(process.argv[2], 'utf8');
  const asm = new UT.LineAssembler(l => s.ingest(l)); asm.push(text); asm.flush();
  ok(s.stats.corrupt === 0 && s.stats.structured > 0, 'C++ UT1: moi checksum khop parser Web', `${s.stats.lines} dong`);
  ok(s.fw && s.fw.id === 'HOST_TEST' && s.fw.src === 'ut_host.cpp' && s.fw.env === 'host', 'C++ UT1: #HELLO co ten file .cpp va env');
  ok(s.fields.get('ENC_L').value === -1250 && s.fields.get('AX').value === -0.013 && s.fields.get('J8').valid === false &&
     s.fields.get('MODE').value === 'DRIVE' && s.fields.get('ENC_L').unit === 'cnt', 'C++ UT1: gia tri, don vi, "-" khong hop le');
  ok([...s.fields.keys()].every(k => /^[A-Z0-9_]+$/.test(k)), 'C++ UT1: khung dai tach dong khong cat ngang khoa');
}
console.log(fails ? `\n${fails} kiem thu THAT BAI` : '\nTat ca kiem thu giao thuc Web dat');
process.exit(fails ? 1 : 0);
