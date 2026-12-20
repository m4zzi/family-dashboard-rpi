// A frame has no calendar feeds: the kiosk hides the events panel and the
// month-view button. The kitchen kiosk, with feeds, keeps both.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

process.env.TZ = 'America/Los_Angeles';
const settle = () => new Promise(resolve => setImmediate(resolve));

class Element {
  children = [];
  dataset = {};
  style = {};
  listeners = {};
  classList = { add() {}, remove() {} };
  set innerHTML(html) { this.html = html; this.children = []; }
  get innerHTML() { return this.html ?? ''; }
  append(...els) { this.children.push(...els); }
  appendChild(el) { this.append(el); }
  addEventListener(event, fn) { this.listeners[event] = fn; }
}

// The server's answer when config.calendars is empty (server.js).
const UNCONFIGURED = { events: [], failed: [], unconfigured: true };
const CONFIGURED = {
  events: [{ start: '2026-11-23T12:00:00', title: 'Lunch' }],
  failed: [], unconfigured: false, windowEnd: '2026-12-06T12:00:00-08:00',
};

async function kiosk(calendar) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const time = new Date('2026-11-22T12:00:00').valueOf();
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  }
  const replies = {
    '/api/photos': [], '/api/weather': { daily: [] }, '/api/birthdays': [], '/api/calendar': calendar,
  };
  const requests = [];
  const timers = [];
  const timer = (fn, delay) => timers.push({ fn, delay });
  const context = vm.createContext({
    Date: Clock,
    document: {
      body: new Element(), getElementById: element, createElement: () => new Element(),
      addEventListener() {}, querySelectorAll: () => [],
    },
    Image: class { removeAttribute() {} },
    setInterval: timer, setTimeout: timer, clearTimeout() {},
    console: { warn() {} },
    async fetch(url) {
      requests.push(url);
      const result = replies[url.split('?')[0]];
      if (result instanceof Error) throw result;
      return { ok: true, json: async () => result };
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public/app.js'), 'utf8'), context);
  await settle();
  return {
    element, requests, replies,
    run: js => vm.runInContext(js, context),
    async refreshCalendar() {
      const refresh = timers.filter(t => t.fn.name === 'loadCalendar');
      assert.equal(refresh.length, 1);
      refresh[0].fn();
      await settle();
    },
  };
}
const modalQueries = d => d.requests.filter(url => url.startsWith('/api/calendar?'));

test('no calendar feeds: events panel and month button are hidden, month view cannot open', async () => {
  const d = await kiosk(UNCONFIGURED);
  assert.equal(d.element('eventsPanel').hidden, true);
  assert.equal(d.element('fabCalendar').hidden, true);
  assert.equal(d.element('eventsInner').children.length, 0);
  assert.doesNotMatch(d.element('eventsInner').innerHTML, /Nothing scheduled|Add your calendars/);
  await d.run('openCalendarModal()');
  assert.notEqual(d.element('calendarBackdrop').hidden, false);
  assert.deepEqual(modalQueries(d), []);
});

test('a failed calendar request keeps the panel hidden on a frame', async () => {
  const d = await kiosk(UNCONFIGURED);
  d.replies['/api/calendar'] = new Error('offline');
  await d.refreshCalendar();
  assert.equal(d.element('eventsPanel').hidden, true);
  assert.equal(d.element('fabCalendar').hidden, true);
});

test('adding a feed later brings the panel and month view back on the next refresh', async () => {
  const d = await kiosk(UNCONFIGURED);
  d.replies['/api/calendar'] = CONFIGURED;
  await d.refreshCalendar();
  assert.equal(d.element('eventsPanel').hidden, false);
  assert.equal(d.element('fabCalendar').hidden, false);
  assert.equal(d.element('eventsInner').children.length, 1);
  await d.run('openCalendarModal()');
  assert.equal(d.element('calendarBackdrop').hidden, false);
  assert.equal(modalQueries(d).length, 1);
});

test('with feeds configured the panel, button and month view stay as before', async () => {
  const d = await kiosk(CONFIGURED);
  assert.equal(d.element('eventsPanel').hidden, false);
  assert.equal(d.element('fabCalendar').hidden, false);
  assert.equal(d.element('eventsInner').children.length, 1);
  await d.run('openCalendarModal()');
  assert.equal(d.element('calendarBackdrop').hidden, false);
});

test('removing every feed closes an open month view', async () => {
  const d = await kiosk(CONFIGURED);
  await d.run('openCalendarModal()');
  d.replies['/api/calendar'] = UNCONFIGURED;
  await d.refreshCalendar();
  assert.equal(d.element('calendarBackdrop').hidden, true);
  assert.equal(d.element('eventsPanel').hidden, true);
});
