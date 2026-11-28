// Ket noi cho Universal Monitor: BLE GATT (Web Bluetooth), cong noi tiep (Web Serial), mo phong.
// - BLE: module UART-BLE (HC-05/BT05/HM-10 ban BLE, dich vu FFE0/FFF0/Nordic UART...). Bluetooth
//   Classic SPP KHONG co GATT nen khong dung duoc Web Bluetooth: tren macOS hay ghep doi no trong
//   Cai dat Bluetooth roi chon cong /dev/cu.* bang nut "Kết nối Serial".
// - Tu ket noi lai khi mat song (BLE: cung thiet bi, khong hoi lai; Serial: cung cong).
(function (root) {
'use strict';
const BLE_SERVICES = [0xffe0, 0xfff0, 0xffe5, 0x18f0,
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e',   // Nordic UART
  '49535343-fe7d-4ae5-8fa9-9fafd205e455'];  // Microchip transparent UART
const enc = new TextEncoder();

class Link {
  // handlers: {onText(text), onState(state, info), onError(msg)}
  constructor(handlers) {
    this.h = handlers; this.kind = null; this.state = 'idle'; this.name = '';
    this.device = null; this.port = null; this.io = null; this.wantOpen = false; this.retry = null;
    this.writes = Promise.resolve(); this.connectedAt = 0; this.baud = 38400; this.sim = null;
  }
  set(state, extra) { this.state = state; this.h.onState(state, Object.assign({kind: this.kind, name: this.name}, extra || {})); }

  async connectBle() {
    if (!navigator.bluetooth) throw new Error('Trình duyệt không có Web Bluetooth. Mở bằng Google Chrome trên máy tính và bật Bluetooth.');
    const device = await navigator.bluetooth.requestDevice({acceptAllDevices: true, optionalServices: BLE_SERVICES});
    await this.close();
    this.kind = 'BLE'; this.device = device; this.name = device.name || 'BLE UART';
    device.addEventListener('gattserverdisconnected', () => this.lost());
    this.wantOpen = true;
    await this.openBle();
  }
  async openBle() {
    this.set('connecting');
    const server = await this.device.gatt.connect();
    for (const service of await server.getPrimaryServices()) {
      let chars;
      try { chars = await service.getCharacteristics(); } catch { continue; }
      const input = chars.find(c => c.properties.notify || c.properties.indicate);
      const output = chars.find(c => c.properties.writeWithoutResponse || c.properties.write);
      if (!input || !output) continue;
      const decoder = new TextDecoder();
      input.addEventListener('characteristicvaluechanged', e => this.h.onText(decoder.decode(e.target.value, {stream: true})));
      await input.startNotifications();
      this.io = {
        async write(bytes) {   // goi BLE toi da 20 byte
          for (let i = 0; i < bytes.length; i += 20) {
            const part = bytes.subarray(i, i + 20);
            if (output.properties.writeWithoutResponse) await output.writeValueWithoutResponse(part);
            else await output.writeValueWithResponse(part);
          }
        },
        close: async () => { try { await input.stopNotifications(); } catch {} if (this.device.gatt.connected) this.device.gatt.disconnect(); },
      };
      this.connectedAt = Date.now();
      this.set('open', {service: String(service.uuid)});
      return;
    }
    this.device.gatt.disconnect();
    throw new Error('Đã nối module nhưng không thấy dịch vụ BLE UART có cả chiều gửi và nhận (module có thể là Bluetooth Classic SPP: dùng Kết nối Serial).');
  }

  async connectSerial(baud) {
    if (!navigator.serial) throw new Error('Trình duyệt không có Web Serial. Mở bằng Google Chrome trên máy tính.');
    const port = await navigator.serial.requestPort();
    await this.close();
    this.kind = 'Serial'; this.port = port; this.baud = baud; this.name = 'Serial ' + baud;
    this.wantOpen = true;
    await this.openSerial();
  }
  async openSerial() {
    this.set('connecting');
    const port = this.port;
    await port.open({baudRate: this.baud});
    const reader = port.readable.getReader(), writer = port.writable.getWriter(), decoder = new TextDecoder();
    let closing = false;
    const reading = (async () => {
      try { for (;;) { const {done, value} = await reader.read(); if (done) break; this.h.onText(decoder.decode(value, {stream: true})); } }
      catch { /* rut day */ }
      finally { try { reader.releaseLock(); } catch {} }
    })();
    const release = async () => { try { writer.releaseLock(); } catch {} try { await port.close(); } catch {} };
    reading.then(async () => { if (!closing) { closing = true; await release(); this.lost(); } });
    this.io = {
      write: bytes => writer.write(bytes),
      close: async () => { if (closing) return; closing = true; try { await reader.cancel(); } catch {} await reading; await release(); },
    };
    this.connectedAt = Date.now();
    this.set('open');
  }

  // Mo phong: ham gen(push) tra ve ham dung. Dung de thu giao dien khi chua bat xe.
  connectSim(name, start) {
    return this.close().then(() => {
      this.kind = 'Mô phỏng'; this.name = name; this.wantOpen = true;
      const stop = start(text => this.h.onText(text));
      this.io = {write: async () => {}, close: async () => stop()};
      this.connectedAt = Date.now();
      this.set('open');
    });
  }

  send(line) {
    const next = this.writes.then(async () => {
      if (!this.io || this.state !== 'open') throw new Error('Chưa kết nối.');
      await this.io.write(enc.encode(line + '\n'));
    });
    this.writes = next.catch(() => {});
    return next;
  }
  lost() {
    if (this.state === 'idle') return;
    this.io = null;
    if (!this.wantOpen) { this.set('idle'); return; }
    this.set('lost');
    this.scheduleRetry(1);
  }
  scheduleRetry(attempt) {
    clearTimeout(this.retry);
    if (!this.wantOpen || attempt > 30) { if (this.wantOpen) this.set('lost', {gaveUp: true}); return; }
    this.retry = setTimeout(async () => {
      try { await this.reopen(); } catch { if (this.state !== 'open') { this.set('lost', {attempt}); this.scheduleRetry(attempt + 1); } }
    }, Math.min(1000 * attempt, 5000));
  }
  async reopen() {
    if (this.kind === 'BLE' && this.device) return this.openBle();
    if (this.kind === 'Serial' && this.port) return this.openSerial();
    throw new Error('Chưa có thiết bị để kết nối lại.');
  }
  async reconnect() {
    clearTimeout(this.retry);
    if (this.io) { const io = this.io; this.io = null; try { await io.close(); } catch {} }
    this.wantOpen = true;
    await this.reopen();
  }
  async close() {
    this.wantOpen = false; clearTimeout(this.retry);
    const io = this.io; this.io = null;
    if (io) { try { await io.close(); } catch {} }
    if (this.state !== 'idle') this.set('idle');
  }
}
root.UTLink = Link;
})(typeof globalThis !== 'undefined' ? globalThis : this);
