const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createCamerasHandler } = require('../server');

process.env.TZ = 'America/Los_Angeles';
const logic = import('../public/babycam/monitor-logic.js');

// ── /api/cameras ─────────────────────────────────────────────────────────────

const twoCams = [{ id: 'cam_a', label: 'Ann' }, { id: 'cam_b', label: 'Ben' }];
function camerasAnswer(babycam) {
  let body;
  createCamerasHandler({ babycam })({}, { json(data) { body = JSON.parse(JSON.stringify(data)); } });
  return body;
}

test('/api/cameras: defaults, valid values and camera fields', () => {
  assert.deepEqual(camerasAnswer(undefined), { cameras: [] });
  assert.deepEqual(camerasAnswer({ cameras: [] }), { cameras: [] });
  assert.deepEqual(camerasAnswer({ cameras: [{ ...twoCams[0], url: 'rtsp://secret' }] }), {
    port: 1984, autoCloseHours: 2, nightLevel: 'dim', dimLevel: 0.3, idleSeconds: 15, cameras: [twoCams[0]],
  });
  const set = { port: 1985, autoCloseHours: 3, closeAt: '08:00', nightLevel: 'dark', dimLevel: 0.5, idleSeconds: 30, cameras: twoCams };
  assert.deepEqual(camerasAnswer(set), set);
});

test('/api/cameras: bad values are dropped, clamped or defaulted', () => {
  const answer = extra => camerasAnswer({ cameras: twoCams, ...extra });
  for (const ok of ['00:00', '23:59']) assert.equal(answer({ closeAt: ok }).closeAt, ok);
  for (const bad of ['24:00', '8:00', '08:60', '08:00 AM', '', 800, null]) {
    assert.ok(!('closeAt' in answer({ closeAt: bad })), `closeAt ${bad}`);
  }
  for (const [given, want] of [[0, 0.05], [2, 1], ['0.5', 0.3], [NaN, 0.3]]) {
    assert.equal(answer({ dimLevel: given }).dimLevel, want, `dimLevel ${given}`);
  }
  for (const [given, want] of [[1, 5], [9999, 600], ['20', 15]]) {
    assert.equal(answer({ idleSeconds: given }).idleSeconds, want, `idleSeconds ${given}`);
  }
  assert.equal(answer({ nightLevel: 'off' }).nightLevel, 'dim');
});

// ── monitor-logic.js ─────────────────────────────────────────────────────────

test('closing time: next occurrence, across midnight and DST', async () => {
  const { nextCloseTime } = await logic;
  // UTC instants worked out by hand: PST = UTC-8, PDT = UTC-7.
  const cases = [
    ['evening to next morning', '08:00', '2026-12-22T22:00:00-08:00', '2026-12-23T16:00:00Z'],
    ['after midnight, same day', '08:00', '2026-12-23T01:00:00-08:00', '2026-12-23T16:00:00Z'],
    ['opened at that very minute', '08:00', '2026-12-23T08:00:00-08:00', '2026-12-24T16:00:00Z'],
    ['across new year', '00:00', '2026-12-31T21:00:00-08:00', '2027-01-01T08:00:00Z'],
    // Clocks go forward 2027-03-14 02:00: 22:00 PST to 08:00 PDT is 9 hours.
    ['spring forward', '08:00', '2027-03-13T22:00:00-08:00', '2027-03-14T15:00:00Z'],
    // 02:30 does not exist that night; an hour later is 03:30 PDT.
    ['skipped time', '02:30', '2027-03-13T22:00:00-08:00', '2027-03-14T10:30:00Z'],
    // Clocks go back 2026-11-01 02:00: 22:00 PDT to 08:00 PST is 11 hours.
    ['fall back', '08:00', '2026-10-31T22:00:00-07:00', '2026-11-01T16:00:00Z'],
  ];
  for (const [name, hhmm, now, want] of cases) {
    assert.equal(new Date(nextCloseTime(hhmm, Date.parse(now))).toISOString(), want.replace('Z', '.000Z'), name);
  }
});

test('clock text, volume steps and the no-signal message', async () => {
  const { formatClock, stepVolume, noSignalMessage } = await logic;
  assert.equal(formatClock(Date.parse('2026-12-23T08:00:00-08:00')), '8:00 AM');
  assert.equal(formatClock(Date.parse('2026-12-23T00:05:00-08:00')), '12:05 AM');
  assert.equal(formatClock(Date.parse('2026-12-23T12:30:00-08:00')), '12:30 PM');
  assert.equal(stepVolume(1, 1), 1);
  assert.equal(stepVolume(1, -1), 0.9);
  assert.equal(stepVolume(0.4, -1), 0.3);
  assert.equal(stepVolume(0.1, -1), 0.1);
  assert.equal(noSignalMessage([]), '');
  assert.equal(noSignalMessage(['Ben']), 'Ben: no signal, retrying');
  assert.equal(noSignalMessage(['Ann', 'Ben']), 'Ann and Ben: no signal, retrying');
});

test('awake until idle, or while a tile has no signal', async () => {
  const { isAwake, shadeOpacity } = await logic;
  const at = (now, noSignal = false) => isAwake({ now, lastTouch: 1000, idleMs: 15000, noSignal });
  assert.equal(at(15999), true);
  assert.equal(at(16000), false);
  assert.equal(at(500000, true), true);
  assert.equal(shadeOpacity({ awake: true, nightLevel: 'dark', dimLevel: 0.3 }), 0);
  assert.equal(shadeOpacity({ awake: false, nightLevel: 'dark', dimLevel: 0.3 }), 1);
  assert.equal(shadeOpacity({ awake: false, nightLevel: 'dim', dimLevel: 0.25 }), 0.75);
});

test('watchdog: stall, retries every 15 s, no signal at 60 s, recovery', async () => {
  const { newWatch, stepWatch } = await logic;
  // [seconds, currentTime, expected status, expected reconnect]
  const script = [
    [5, 4, 'ok', false],
    [10, 9, 'ok', false],            // last progress at 10 s
    [15, 9, 'ok', false],
    [20, 9, 'ok', false],
    [25, 9, 'reconnecting', true],   // 15 s without progress
    [30, 0, 'reconnecting', false],  // reset by the reconnect, which is not progress
    [35, 0, 'reconnecting', false],
    [40, 0, 'reconnecting', true],   // 15 s after the last attempt
    [55, 0, 'reconnecting', true],
    [65, 0, 'reconnecting', false],
    [70, 0, 'nosignal', true],       // 60 s without progress
    [85, 0, 'nosignal', true],       // keeps trying
    [90, 1, 'ok', false],
    [95, 1, 'ok', false],
    [105, 1, 'reconnecting', true],
  ];
  let watch = newWatch(0);
  for (const [s, time, status, reconnect] of script) {
    const step = stepWatch(watch, s * 1000, time);
    watch = step.watch;
    assert.deepEqual([watch.status, step.reconnect], [status, reconnect], `at ${s} s`);
  }
});

test('watchdog: a drop in currentTime means the player reconnected by itself', async () => {
  const { newWatch, stepWatch } = await logic;
  const run = script => {
    let watch = newWatch(0);
    for (const [s, time, status, reconnect] of script) {
      const step = stepWatch(watch, s * 1000, time);
      watch = step.watch;
      assert.deepEqual([watch.status, step.reconnect], [status, reconnect], `at ${s} s`);
    }
  };
  const stall = [
    [900, 900, 'ok', false],           // last progress at 900 s
    [905, 900, 'ok', false],
    [910, 900, 'ok', false],
    [915, 2, 'reconnecting', false],   // 15 s without progress, but already restarted
  ];
  run([...stall, [920, 7, 'ok', false], [925, 12, 'ok', false]]);
  run([                                // restarted, then dead
    ...stall,
    [920, 2, 'reconnecting', false],
    [925, 2, 'reconnecting', false],
    [930, 2, 'reconnecting', true],    // 15 s after the player's own reconnect was seen
    [945, 0, 'reconnecting', false],   // restarted once more
    [955, 0, 'reconnecting', false],
    [960, 0, 'nosignal', true],        // 60 s since the last progress
  ]);
});

test('watchdog: a camera that never starts follows the same path', async () => {
  const { newWatch, stepWatch } = await logic;
  let watch = newWatch(0);
  const seen = [];
  for (let s = 5; s <= 60; s += 5) {
    const step = stepWatch(watch, s * 1000, 0);
    watch = step.watch;
    if (step.reconnect) seen.push(s);
    if (s === 10) assert.equal(watch.status, 'connecting');
  }
  assert.deepEqual(seen, [15, 30, 45, 60]);
  assert.equal(watch.status, 'nosignal');
});

// ── babycam.js with the real vendored player, on a minimal fake page ─────────
// Covers wiring only. Layout, real playback and real autoplay rules need a browser.

class Target {
  handlers = [];
  addEventListener(type, fn, opts) {
    this.handlers.push({ type, fn, capture: opts === true, once: opts?.once });
  }
  fire(type, props = {}) {
    const chain = [];
    for (let el = this; el; el = el.parent) chain.push(el);
    let stopped = false;
    const event = { type, isPrimary: true, ...props, stopPropagation() { stopped = true; } };
    const run = (el, wanted) => el.handlers.filter(h => h.type === type && wanted(h)).forEach(h => h.fn(event));
    for (const el of chain.slice(1).reverse()) { run(el, h => h.capture); if (stopped) return; }
    run(this, () => true);
    if (type !== 'click') return;                       // media and pointer events are not needed bubbling
    for (const el of chain.slice(1)) { if (stopped) return; run(el, h => !h.capture); }
  }
}
class FakeElement extends Target {
  constructor() {
    super();
    this.children = [];
    this.attrs = {};
    this.classes = new Set();
    this.style = { setProperty(k, v) { this[k] = v; } };
    this.classList = {
      toggle: (c, on) => { if (on) this.classes.add(c); else this.classes.delete(c); },
      contains: c => this.classes.has(c),
    };
    this.stubs = {};
  }
  get isConnected() { return this.parent ? this.parent.isConnected : Boolean(this.root); }
  append(...els) { els.forEach(el => this.appendChild(el)); }
  appendChild(el) {
    this.children.push(el);
    el.parent = this;
    if (el.isConnected) el.attached();
  }
  attached() { this.connectedCallback?.(); this.children.forEach(c => c.attached()); }
  insertBefore() {}
  querySelector(sel) { return (this.stubs[sel] ??= {}); }
  getAttribute(name) { return this.attrs[name] ?? null; }
}
class FakeVideo extends FakeElement {
  currentTime = 0; muted = false; volume = 1; plays = 0; refuse = null;
  set src(v) {
    this.attrs.src = v;
    this.currentTime = 0;
    if (v === '') queueMicrotask(() => this.fire('error'));   // "empty src", as browsers do
  }
  async play() { if (this.refuse && !this.muted) throw Object.assign(new Error(), { name: this.refuse }); }
}

const flush = () => new Promise(resolve => setImmediate(resolve));

async function monitor(t, config = {}) {
  const sockets = [];
  class FakeSocket extends Target {
    static CONNECTING = 0; static OPEN = 1; static CLOSING = 2; static CLOSED = 3;
    readyState = 0;
    constructor(url) { super(); this.url = url; sockets.push(this); }
    send() {}
    close() {
      if (this.readyState >= 2) return;
      this.readyState = 2;
      queueMicrotask(() => { this.readyState = 3; this.fire('close'); });
    }
  }
  const page = {};
  const byId = id => (page[id] ??= Object.assign(new FakeElement(), { root: true, id }));
  const registry = {};
  const documentFake = Object.assign(new Target(), {
    getElementById: byId,
    createElement: tag => tag === 'video' ? new FakeVideo() : new (registry[tag] ?? FakeElement)(),
  });
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: Date.parse('2026-12-22T22:00:00-08:00') });
  t.mock.method(console, 'debug', () => {});
  t.mock.method(console, 'error', () => {});
  const put = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  put('document', documentFake);
  put('window', { navigator: { userAgent: '' } });
  put('location', { hostname: 'localhost' });
  put('HTMLElement', FakeElement);
  put('WebSocket', FakeSocket);
  put('customElements', { define(name, cls) { registry[name] = cls; } });
  put('performance', { now: () => Date.now() - Date.parse('2026-12-22T21:00:00-08:00') });
  t.mock.method(globalThis, 'fetch', async () => ({
    ok: true,
    json: async () => camerasAnswer({ cameras: twoCams, ...config }),
  }));

  byId('babycamOverlay').hidden = true;
  byId('fabBabyCam').hidden = true;
  for (const id of ['babycamStage', 'babycamClose', 'babycamNight', 'babycamVolDown', 'babycamVolUp', 'babycamExtend']) {
    byId(id).parent = byId('babycamOverlay');
  }
  // The query makes each test load its own copy, with its own state.
  await import(`../public/babycam/video-stream.js?${encodeURIComponent(t.name)}`);
  await import(`../public/babycam/babycam.js?${encodeURIComponent(t.name)}`);
  await flush();

  const overlay = byId('babycamOverlay');
  const m = {
    byId, overlay, sockets,
    live: () => sockets.filter(s => s.readyState < 2),
    tiles: () => byId('babycamStage').children.map(el => {
      const [vs, label, status, speaker] = el.children;
      return { el, vs, video: vs.video, label, status, speaker };
    }),
    async tap(el) {
      el.fire('pointerdown');
      el.fire('click');
      await flush();
    },
    /** Let `s` seconds pass; the listed tiles keep playing. */
    async wait(s, playing = m.tiles()) {
      for (let i = 0; i < s; i++) {
        playing.forEach(tile => { tile.video.currentTime += 1; });
        t.mock.timers.tick(1000);
        await flush();
      }
    },
  };
  return m;
}

test('monitor: opens every camera with sound, closes every stream', async t => {
  const m = await monitor(t, { closeAt: '08:00' });
  assert.equal(m.byId('fabBabyCam').hidden, false);
  await m.tap(m.byId('fabBabyCam'));
  assert.equal(m.overlay.hidden, false);
  assert.deepEqual(m.live().map(s => s.url), [
    'ws://localhost:1984/api/ws?src=cam_a', 'ws://localhost:1984/api/ws?src=cam_b',
  ]);
  assert.deepEqual(m.tiles().map(x => [x.label.textContent, x.video.muted, x.video.volume, x.video.controls]),
    [['Ann', false, 1, false], ['Ben', false, 1, false]]);
  assert.equal(m.byId('babycamTimer').textContent, 'until 8:00 AM');
  assert.equal(m.byId('babycamExtend').hidden, true);

  m.sockets[1].close();           // go2rtc drops one: the player schedules its own reconnect
  await flush();
  await m.tap(m.byId('babycamClose'));
  assert.equal(m.overlay.hidden, true);
  assert.equal(m.live().length, 0);
  await m.wait(120, []);
  assert.equal(m.live().length, 0, 'nothing reconnects after closing');
});

test('monitor: closes by itself at closeAt, or after autoCloseHours plus +1h', async t => {
  await t.test('closeAt', async t => {
    const m = await monitor(t, { closeAt: '22:02' });
    await m.tap(m.byId('fabBabyCam'));
    await m.wait(119);
    assert.equal(m.overlay.hidden, false);
    await m.wait(1);
    assert.equal(m.overlay.hidden, true);
    assert.equal(m.live().length, 0);
  });
  await t.test('countdown', async t => {
    const m = await monitor(t);
    await m.tap(m.byId('fabBabyCam'));
    assert.equal(m.byId('babycamTimer').textContent, 'auto-close 2:00:00');
    assert.equal(m.byId('babycamExtend').hidden, false);
    await m.tap(m.byId('babycamExtend'));
    assert.equal(m.byId('babycamTimer').textContent, 'auto-close 3:00:00');
  });
});

test('monitor: a tap while resting only wakes', async t => {
  const m = await monitor(t);
  await m.tap(m.byId('fabBabyCam'));
  const [ann, ben] = m.tiles();
  const resting = () => m.overlay.classes.has('resting');
  await m.wait(14);
  assert.equal(resting(), false);
  await m.wait(1);
  assert.equal(resting(), true);
  assert.equal(m.byId('babycamShade').style.opacity, 0.7);

  for (const el of [ann.el, ann.speaker, m.byId('babycamClose')]) {
    await m.tap(el);
    assert.equal(resting(), false);
    assert.equal(m.byId('babycamShade').style.opacity, 0);
    assert.equal(m.overlay.hidden, false);
    assert.equal(ann.el.classes.has('focused'), false);
    assert.equal(ann.video.muted, false);
    await m.wait(15);
    assert.equal(resting(), true);
  }

  await m.tap(ann.el);            // wakes
  await m.tap(ann.el);            // focuses
  assert.equal(ann.el.classes.has('focused'), true);
  assert.equal(m.live().length, 2, 'the other camera stays connected');
  assert.equal(ben.video.muted, false);
  await m.tap(ann.el);
  assert.equal(ann.el.classes.has('focused'), false);

  await m.tap(m.byId('babycamNight'));
  assert.equal(m.byId('babycamNightLabel').textContent, 'Night: Dark');
  await m.wait(15);
  assert.equal(m.byId('babycamShade').style.opacity, 1);
});

test('monitor: a frozen tile reconnects, reports no signal and recovers with its settings', async t => {
  const m = await monitor(t);
  await m.tap(m.byId('fabBabyCam'));
  const [ann, ben] = m.tiles();
  await m.tap(ben.speaker);
  await m.tap(m.byId('babycamVolDown'));
  await m.wait(20);
  const annSocket = m.live()[0];
  const before = m.sockets.length;

  await m.wait(20, [ann]);        // Ben frozen
  assert.equal(ben.status.textContent, 'reconnecting…');
  assert.equal(m.sockets.length, before + 1);
  assert.equal(m.live().length, 2, 'the new socket survives the old one closing and the blank-src error');
  assert.equal(ben.vs.ws, m.sockets.at(-1));
  assert.equal(m.overlay.classes.has('resting'), true);

  await m.wait(45, [ann]);
  assert.equal(ben.status.textContent, 'No signal');
  assert.equal(m.byId('babycamAlert').textContent, 'Ben: no signal, retrying');
  assert.equal(m.byId('babycamAlert').hidden, false);
  assert.equal(m.overlay.classes.has('resting'), false);
  assert.ok(m.sockets.length - before <= 5, 'at most one attempt every 15 s');
  assert.equal(m.live()[0], annSocket, 'the healthy camera is left alone');

  await m.wait(6);
  assert.equal(ben.status.textContent, '');
  assert.equal(m.byId('babycamAlert').hidden, true);
  assert.equal(m.overlay.classes.has('resting'), true);
  assert.deepEqual([ann.video.muted, ben.video.muted], [false, true]);
  assert.deepEqual([ann.video.volume, ben.video.volume], [0.9, 0.9]);
});

test('monitor: sound refused falls back to muted; an interrupted play does not', async t => {
  const m = await monitor(t);
  await m.tap(m.byId('fabBabyCam'));
  const [ann, ben] = m.tiles();
  ann.video.refuse = 'NotAllowedError';
  ann.video.fire('playing');
  ben.video.muted = true;         // what the player does after an interrupted play()
  ben.video.fire('playing');
  await flush();
  assert.equal(ann.video.muted, true);
  assert.equal(ann.speaker.classes.has('off'), true);
  assert.equal(ben.video.muted, false);
  assert.equal(ben.speaker.classes.has('off'), false);
});

test('camera elements exist only on the kiosk page', () => {
  const page = name => fs.readFileSync(path.join(__dirname, '../public', name), 'utf8');
  assert.match(page('index.html'), /babycam\.js/);
  assert.doesNotMatch(page('portrait.html') + page('portrait.js'), /babycam|video-stream|api\/cameras/);
});
