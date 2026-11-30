'use strict';

const XeReplay = (() => {
  function read(text) {
    const session = new XeTelemetry.Session();
    let hasPose = false;
    for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\n|\r/)) {
      if (!raw.trim()) continue;
      const frame = session.parse(raw);
      session.add(raw, frame);
      hasPose ||= Boolean(frame.pose);
    }
    if (session.active) {
      session.gap('File kết thúc trước khi nhận đủ mốc kết thúc lượt');
      session.finish();
    }
    if (!session.runs.length && hasPose) return [{rows: session.all, incomplete: true}];
    return session.runs;
  }

  const viewKeys = ['state', 'reason', 'side', 'operation', 'proposal', 'mpu', 'rateSource', 'plan',
    'firmware', 'environment', 'routeReported', 'fieldReported', 'straight'];
  const eventTag = /^(AVOID_.*|REJOIN.*|DECIDE|STAY|OBS|DONE|STOP|STOP_BEFORE|GOAL|TOO_CLOSE|REC_START|REC_STOP)$/;

  function build(run) {
    const session = new XeTelemetry.Session();
    const samples = [], events = [], points = [];
    let firstTime, lastTime = 0, context = null;
    for (const raw of run.rows) {
      const frame = session.parse(raw);
      session.add(raw, frame);
      const {tag, pose, state, detail, value} = frame;
      const tick = frame.csvTime ?? frame.time;
      if ((pose || tag === '#EVT' && /^(RUN_START|REC_START)$/.test(state)) && Number.isFinite(tick)) firstTime ??= tick;
      const timed = Number.isFinite(tick) && firstTime !== undefined;
      if (timed) lastTime = Math.max(lastTime, tick - firstTime);
      const resetMarker = tag === '#WEB_LOG' && value.startsWith('Xe khởi động lại');
      const isEvent = resetMarker || (tag === '#EVT' || tag === '#STATUS') && eventTag.test(state) ||
        /^#(ROUTE_(FINISHED|STOPPED|FAULT)|STOP_REASON|AVOID_FAIL)$/.test(tag);
      if (isEvent) events.push({time: lastTime, label: (tag === '#EVT' || tag === '#STATUS' ? state : tag.slice(1)) +
        ((tag === '#EVT' || tag === '#STATUS' ? detail : value) ? ' · ' + (detail || value) : '')});
      if (!context || viewKeys.some(key => context[key] !== session[key]) ||
          /^(#PATH_SEG|#OBSTACLE)$/.test(tag) || state === 'TOF_STATUS' || frame.reset) {
        context = Object.fromEntries(viewKeys.map(key => [key, session[key]]));
        Object.assign(context, {tofStates: {...session.tofStates}, segments: session.segments.slice(),
          obstacles: session.obstacles.slice()});
      }
      if (pose) {
        points.push([pose.x, pose.y]);
        samples.push({time: lastTime, pose, context, count: points.length});
      } else if (samples.length && !frame.reset && (isEvent || samples[samples.length - 1].context !== context)) {
        const last = samples[samples.length - 1];
        samples.push({...last, time: lastTime, context});
      }
    }
    return {samples, events, points, duration: samples.length ? samples[samples.length - 1].time : 0, incomplete: run.incomplete};
  }

  function at(samples, time) {
    let lo = 0, hi = samples.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (samples[mid].time <= time) lo = mid + 1;
      else hi = mid;
    }
    return samples[Math.max(0, lo - 1)];
  }

  return {read, build, at};
})();
