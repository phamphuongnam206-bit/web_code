// ASCII line protocol of src/test_static_route.cpp, over BLE UART or a serial port.
(() => {
  'use strict';
  const services = [
    0xffe0, 0xfff0, 0xffe5, 0x18f0,
    '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART
    '49535343-fe7d-4ae5-8fa9-9fafd205e455', // Microchip transparent UART
  ];
  const encoder = new TextEncoder();

  async function openBle(receive, onLost) {
    if (!navigator.bluetooth) throw new Error('Mở trang bằng Google Chrome trên máy tính và bật Bluetooth.');
    const device = await navigator.bluetooth.requestDevice({acceptAllDevices: true, optionalServices: services});
    const decoder = new TextDecoder();
    let rx;
    const notify = event => receive(decoder.decode(event.target.value, {stream: true}));
    function clean() {
      if (rx) rx.removeEventListener('characteristicvaluechanged', notify);
      device.removeEventListener('gattserverdisconnected', lost);
      if (device.gatt.connected) device.gatt.disconnect();
    }
    function lost() { clean(); onLost(); }
    try {
      const server = await device.gatt.connect();
      for (const service of await server.getPrimaryServices()) {
        const chars = await service.getCharacteristics();
        const input = chars.find(c => c.properties.notify || c.properties.indicate);
        const output = chars.find(c => c.properties.writeWithoutResponse || c.properties.write);
        if (!input || !output) continue;
        rx = input;
        rx.addEventListener('characteristicvaluechanged', notify);
        await rx.startNotifications();
        device.addEventListener('gattserverdisconnected', lost);
        return {
          name: 'BLE · ' + (device.name || 'UART'),
          close: clean,
          async write(bytes) {
            for (let i = 0; i < bytes.length; i += 20) {
              const part = bytes.subarray(i, i + 20);
              if (output.properties.writeWithoutResponse) await output.writeValueWithoutResponse(part);
              else await output.writeValueWithResponse(part);
            }
          },
        };
      }
      throw new Error('Module đã kết nối nhưng chưa tìm thấy dịch vụ BLE UART có cả chiều gửi và nhận.');
    } catch (error) { clean(); throw error; }
  }

  async function openSerial(baud, receive, onLost) {
    if (!navigator.serial) throw new Error('Mở trang bằng Chrome trên máy tính để chọn cổng nối tiếp.');
    const port = await navigator.serial.requestPort();
    await port.open({baudRate: baud});
    const reader = port.readable.getReader(), writer = port.writable.getWriter();
    const decoder = new TextDecoder();
    let closing = false;
    const reading = (async () => {
      try {
        for (;;) {
          const {done, value} = await reader.read();
          if (done) break;
          receive(decoder.decode(value, {stream: true}));
        }
      } catch { /* physical disconnect */ }
      finally { reader.releaseLock(); }
    })();
    async function releasePort() {
      writer.releaseLock();
      try { await port.close(); } catch { /* already disconnected */ }
    }
    reading.then(async () => {
      if (closing) return;
      closing = true;
      onLost();
      await releasePort();
    });
    return {
      name: 'Serial · ' + baud,
      write: bytes => writer.write(bytes),
      async close() {
        if (closing) return;
        closing = true;
        try { await reader.cancel(); } catch {}
        await reading;
        await releasePort();
      },
    };
  }

  // Start with read-only commands. #PONG also tells us when the STM32 found its UART baud.
  async function open({ble, baud, sensors = false, onText, onClose}) {
    let io, active = true, configured = false, ready = false, busy = false;
    let pending = '', timer, writes = Promise.resolve();
    // Universal Telemetry: firmware dang chay (#HELLO/#ID,<FW>,...). Chi tu gui lenh khi la STATIC_ROUTE:
    // firmware doc phim 1 ky tu (test_all, xe_full...) se hieu nham "$LINK,BLE" ('B' = cho xe chay!).
    let fwId = null;
    const linkCommand = ble ? '$LINK,BLE' : '$LINK,UART';
    function send(line) {
      const next = writes.then(async () => {
        if (!active || !io) throw new Error('Đã ngắt kết nối.');
        await io.write(encoder.encode(line + '\n'));
      });
      writes = next.catch(() => {});
      return next;
    }
    function receive(text) {
      if (!active) return;
      pending += text;
      let newline;
      while ((newline = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, newline).trim();
        pending = pending.slice(newline + 1);
        if (line.startsWith('#HELLO,')) { ready = false; configured = false; }
        if (line.startsWith('#HELLO,') || line.startsWith('#ID,')) fwId = line.split(',')[1] || null;
        if (line.startsWith('#RC,') || line.startsWith('#RC_HELLO')) fwId = 'DIEU_KHIEN_WEB';
        if (line.startsWith('#PONG,')) ready = true;
        if (line === (ble ? '#ACK,LINK_BLE' : '#ACK,LINK_UART') && !configured) {
          configured = true;
          send('$GET').catch(() => {});
        }
      }
      if (pending.length > 4000) pending = '';
      onText(text);
      if (window.RouteLink.tap) window.RouteLink.tap(text);
    }
    function end() {
      if (!active) return;
      active = false;
      clearInterval(timer);
      onClose();
    }
    async function poll() {
      if (!active || busy || fwId !== 'STATIC_ROUTE') return;
      const command = !ready ? '$PING' : !configured ? linkCommand : sensors ? '$SENSORS' : null;
      if (!command) return;
      busy = true;
      try { await send(command); } catch { /* disconnect or next poll will retry */ }
      finally { busy = false; }
    }
    io = ble ? await openBle(receive, end) : await openSerial(baud, receive, end);
    if (!active) { await io.close(); throw new Error('Thiết bị đã ngắt kết nối.'); }
    timer = setInterval(poll, 500);
    setTimeout(poll, 0);
    return {name: io.name, send, async close() { end(); await io.close(); }};
  }
  window.RouteLink = {open};
})();
