const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');

process.env.TZ = 'America/Los_Angeles';
const settle = () => new Promise(resolve => setImmediate(resolve));

class Element {
  children = [];
  dataset = {};
  style = {};
  listeners = {};
  classes = new Set();
  classList = { add: c => this.classes.add(c), remove: c => this.classes.delete(c) };
  set innerHTML(html) { this.html = html; this.children = []; }
  get innerHTML() { return this.html ?? ''; }
  append(...els) { this.children.push(...els); }
  appendChild(el) { this.append(el); }
  addEventListener(event, fn) { this.listeners[event] = fn; }
}

const calendar = { events: [], failed: [], windowEnd: '2026-11-26T12:00:00-08:00' };
const weather = {
  icon: 'sun', daily: [21, 22, 23, 24, 25].map(day => ({ date: '2026-11-' + day, high: day, icon: 'day' + day })),
};
async function display(script, replies = {}, initialDate = '2026-11-22T12:00:00') {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  let time = new Date(initialDate).valueOf();
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [time])); }
    static now() { return time; }
  }
  const defaults = { '/api/photos': [], '/api/weather': weather, '/api/birthdays': [], '/api/calendar': calendar };
  const requests = [];
  const images = [];
  const timers = new Map();
  let nextId = 0;
  function timer(fn, delay) {
    timers.set(++nextId, { fn, delay });
    return nextId;
  }
  const context = vm.createContext({
    Date: Clock,
    document: {
      body: new Element(), getElementById: element, createElement: () => new Element(),
      addEventListener() {}, querySelectorAll: () => [],
    },
    Image: class {
      constructor() { images.push(this); }
      removeAttribute(name) { delete this[name]; }
    },
    setInterval: timer, setTimeout: timer, clearTimeout: id => timers.delete(id),
    console: { warn() {} },
    async fetch(url) {
      requests.push(url);
      const route = url.split('?')[0];
      const result = replies[route] ?? defaults[route];
      if (result instanceof Error) throw result;
      return { ok: true, json: async () => result };
    },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../public', script), 'utf8'), context);
  await settle();
  return {
    element, requests, images, replies,
    run: js => vm.runInContext(js, context),
    tick(ms) { time += ms; },
    async fire(delay, once = false, name) {
      const entries = [...timers].filter(([, timer]) => timer.delay === delay && (!name || timer.fn.name === name));
      assert.equal(entries.length, 1, 'one active timer at ' + delay + 'ms');
      const [id, timer] = entries[0];
      if (once) timers.delete(id);
      timer.fn();
      await settle();
    },
  };
}

test('photo lists retry on error and empty, then refresh hourly while old photos still cycle', async () => {
  const d = await display('app.js', { '/api/photos': new Error('offline') });
  d.replies['/api/photos'] = [];
  await d.fire(60_000, true);
  d.replies['/api/photos'] = ['first', 'second'];
  await d.fire(60_000, true);
  assert.equal(d.images[0].src, 'first');
  d.images[0].onload();
  await settle();
  // The birthday refresh also runs hourly. Select the photo refresh by its request.
  d.replies['/api/photos'] = [];
  await d.fire(60 * 60_000, true, 'loadPhotos');
  await d.fire(30_000);
  assert.equal(d.images.at(-1).src, 'second');
  d.replies['/api/photos'] = ['replacement'];
  await d.fire(60_000, true);
  d.images.at(-1).onload();
  await settle();
  if (d.images.at(-1).src !== 'replacement') await d.fire(30_000);
  assert.equal(d.images.at(-1).src, 'replacement');
});

test('a stalled preload releases the slideshow after a list replacement', async () => {
  const d = await display('app.js', { '/api/photos': ['stalled'] });
  const stalled = d.images[0];
  d.replies['/api/photos'] = ['fresh'];
  await d.fire(60 * 60_000, true, 'loadPhotos');
  assert.equal(d.images.length, 1);
  await d.fire(20_000, true);
  assert.equal(stalled.src, undefined);
  assert.deepEqual(d.images.slice(1).map(img => img.src), ['fresh']);
});

test('image preload and delayed retries form one bounded pass', async () => {
  const d = await display('app.js', { '/api/photos': ['a', 'b'] });
  await d.fire(30_000);
  assert.deepEqual(d.images.map(i => i.src), ['a']);
  d.images[0].onerror();
  await settle();
  await d.fire(30_000);
  assert.equal(d.images.length, 1);
  await d.fire(3_000, true);
  assert.deepEqual(d.images.map(i => i.src), ['a', 'b']);
  d.images[1].onerror();
  await settle();
  assert.equal(d.images.length, 2);
  await d.fire(30_000);
  assert.deepEqual(d.images.map(i => i.src), ['a', 'b', 'a']);
});

test('portrait fetches each panel once before setting data-ready', async () => {
  const d = await display('portrait.js');
  assert.deepEqual(d.requests.sort(), ['/api/birthdays', '/api/calendar', '/api/photos?orientation=portrait', '/api/weather']);
  assert.equal(d.run('document.body.dataset.ready'), 'true');
});

for (const script of ['app.js', 'portrait.js']) {
  test(script + ' labels tomorrow across both DST changes', async () => {
    for (const [today, tomorrow] of [['2026-03-07T23:30:00', '2026-03-08'], ['2026-11-01T00:30:00', '2026-11-02']]) {
      const d = await display(script, {}, today);
      assert.equal(d.run('dayHeading("' + tomorrow + '")'), 'Tomorrow');
    }
  });

  test(script + ' displays events from a server still serving the previous calendar response', async () => {
    const events = [{ start: '2026-11-23T12:00:00', title: 'Lunch' }];
    const d = await display(script, { '/api/calendar': { events } });
    const el = d.element(script === 'app.js' ? 'eventsInner' : 'eventsPanel');
    assert.ok(el.children.length);
  });

  test(script + ' reports a total calendar outage', async () => {
    const d = await display(script, { '/api/calendar': { ...calendar, error: true } });
    const el = d.element(script === 'app.js' ? 'eventsInner' : 'eventsPanel');
    assert.match(el.innerHTML, /Calendar unavailable/);
    if (script === 'app.js') {
      await d.run('openCalendarModal()');
      assert.match(d.element('calDayPanel').innerHTML, /Calendar unavailable/);
    }
  });

  test(script + ' groups ongoing, all-day, overnight, and instant events inside the view', async () => {
    const event = (title, start, end, allDay = false) => ({ title, start, end, allDay });
    const events = [
      event('Trip', '2026-11-20T00:00:00', '2026-11-24T00:00:00', true),
      event('Night', '2026-11-22T22:00:00', '2026-11-23T02:00:00'),
      event('Midnight finish', '2026-11-23T14:00:00', '2026-11-24T00:00:00'),
      event('Instant', '2026-11-24T00:00:00', '2026-11-24T00:00:00'),
      event('Long stay', '2026-11-25T08:00:00', '2027-02-01T00:00:00'),
    ];
    const d = await display(script, { '/api/calendar': { ...calendar, events } });
    if (script === 'app.js') {
      const cols = d.element('eventsInner').children;
      assert.deepEqual(cols.map(col => col.children[0].textContent),
        ['Today', 'Tomorrow', 'Tuesday, Nov 24', 'Wednesday, Nov 25', 'Thursday, Nov 26']);
      assert.deepEqual(cols.map(col => col.children.slice(1).map(row => row.children[1].children[1].textContent)), [
        ['Trip', 'Night'], ['Trip', 'Night', 'Midnight finish'], ['Instant'], ['Long stay'], ['Long stay'],
      ]);
      await d.run('openCalendarModal()');
      const select = day => d.element('calGrid').children.find(c => c.children[0]?.textContent === day).listeners.click();
      select(21);
      assert.equal(d.element('calDayPanel').children.at(-1).children[2].textContent, 'Trip');
      select(24);
      assert.equal(d.element('calDayPanel').children.length, 1);
    } else {
      const rows = d.element('eventsPanel').children;
      assert.deepEqual(rows.filter(el => el.className.startsWith('day-heading')).map(el => el.textContent),
        ['Today', 'Tomorrow', 'Tuesday, Nov 24']);
      assert.deepEqual(rows.filter(el => el.className === 'event-row').map(el => el.children[2].textContent),
        ['Trip', 'Night', 'Trip', 'Night', 'Instant']);
    }
  });
}

test('month modal caches empty successes for five minutes and indexes distant birthdays', async () => {
  const d = await display('app.js', { '/api/birthdays': [{ name: 'June', month: 6, day: 7, daysUntil: 197 }] });
  assert.equal(d.run('birthdaysByDate["06-07"]?.[0]'), 'June');
  const open = () => d.run('openCalendarModal()');
  await open();
  await open();
  const queries = () => d.requests.filter(url => url.startsWith('/api/calendar?'));
  assert.deepEqual(queries(), ['/api/calendar?days=90&pastDays=21']);
  d.replies['/api/calendar'] = { ...calendar, events: [{ start: '2026-11-23T12:00:00', title: 'Lunch' }] };
  d.tick(300_001);
  await open();
  assert.equal(queries().length, 2);
  d.tick(300_001);
  await open();
  assert.equal(queries().length, 3);
});

test('weather renders future days, opens on today and hides after two hours until recovery', async () => {
  const d = await display('app.js');
  const forecast = d.element('weatherForecast').innerHTML;
  assert.doesNotMatch(forecast, /day22/);
  assert.match(forecast, /day23/);
  assert.match(forecast, /day25/);
  d.run("expandedForecastDate = '2026-11-24'; openWeatherModal()");
  assert.equal(d.run('expandedForecastDate'), '2026-11-22');
  d.replies['/api/weather'] = new Error('offline');
  d.tick(119 * 60_000);
  await d.run('loadWeather()');
  assert.equal(d.element('weatherBlock').style.display, '');
  d.tick(2 * 60_000);
  await d.fire(2 * 60 * 60_000, true);
  await d.run('loadWeather()');
  assert.equal(d.element('weatherBlock').style.display, 'none');
  d.replies['/api/weather'] = weather;
  await d.run('loadWeather()');
  assert.equal(d.element('weatherBlock').style.display, '');
});

// ── Birthday banner ──────────────────────────────────────────────────────────
const NEW_YEAR = '2027-01-01T10:00:00';
const STARSHIP = 'birthday-banner--starship';
const alex = { name: 'Alex', month: 1, day: 1, daysUntil: 0 };
const all = el => [el, ...el.children.flatMap(all)];
const byClass = (el, name) => all(el).filter(e => (e.className ?? '').split(' ').includes(name));
const texts = els => els.map(e => e.textContent);
const publicFile = name => fs.readFileSync(path.join(__dirname, '../public', name), 'utf8');

for (const script of ['app.js', 'portrait.js']) {
  const banner = async (birthdays, date = NEW_YEAR) => {
    const d = await display(script, { '/api/birthdays': birthdays }, date);
    return { d, el: d.element('birthdayBanner') };
  };

  test(script + ' renders the starship tribute on January 1 and keeps the other birthdays', async () => {
    const { el } = await banner([
      alex,
      { name: 'Sam', month: 1, day: 2, daysUntil: 1 },
      { name: 'Robin', month: 1, day: 10, daysUntil: 9 },
      { name: 'Later', month: 3, day: 1, daysUntil: 59 },
    ]);
    assert.equal(el.hidden, false);
    assert.ok(el.classes.has(STARSHIP));
    assert.equal(byClass(el, 'starship-card').length, 1);
    assert.deepEqual(texts(byClass(el, 'starship-headline')), ['Happy Birthday, Alex!']);
    assert.deepEqual(texts(byClass(el, 'starship-stardate')), ["STARDATE 2027.01 · CAPTAIN'S DAY"]);
    for (const [name, viewBox] of [['starship-delta', '0 0 36 40'], ['starship-cruiser', '0 0 180 64']]) {
      const [art] = byClass(el, name);
      assert.ok(art.innerHTML.startsWith(`<svg viewBox="${viewBox}" aria-hidden="true"`), name);
    }
    assert.deepEqual(texts(byClass(el, 'bday-item')), ['\u{1F381} Sam tomorrow', '\u{1F381} Robin in 9d']);
  });

  test(script + ' renders the tribute on any date when the theme asks for it', async () => {
    for (const [date, stardate] of [['2026-02-03T10:00:00', '2026.34'], ['2026-11-22T23:30:00', '2026.326'], ['2028-12-31T00:30:00', '2028.366']]) {
      const { el } = await banner([{ name: 'Captain', month: 6, day: 7, daysUntil: 0, theme: 'starship' }], date);
      assert.ok(el.classes.has(STARSHIP));
      assert.deepEqual(texts(byClass(el, 'starship-headline')), ['Happy Birthday, Captain!']);
      assert.deepEqual(texts(byClass(el, 'starship-stardate')), [`STARDATE ${stardate} · CAPTAIN'S DAY`]);
      assert.equal(byClass(el, 'starship-upcoming').length, 0);
    }
  });

  test(script + ' puts shared starship birthdays on one card and keeps a classic one beside it', async () => {
    const { el } = await banner([alex, { ...alex, name: 'Sam' }, { ...alex, name: 'Robin', theme: 'classic' }]);
    assert.deepEqual(texts(byClass(el, 'starship-headline')), ['Happy Birthday, Alex & Sam!']);
    assert.deepEqual(texts(byClass(el, 'bday-today')), ["\u{1F382} Robin's birthday!"]);
  });

  test(script + ' marks long and joined names so the headline can step down in size', async () => {
    const step = async (...names) => {
      const { el } = await banner(names.map(name => ({ ...alex, name })));
      const [headline] = byClass(el, 'starship-headline');
      assert.equal(headline.textContent, `Happy Birthday, ${names.join(' & ')}!`);
      return headline.dataset.long;
    };
    assert.equal(await step('Alex'), undefined);
    assert.equal(await step('Alex', 'Sam'), undefined);
    assert.equal(await step('Alexandra', 'Christopher'), 'long');
    assert.equal(await step('Bartholomew', 'Alexandrina', 'Christopher', 'Maximiliana'), 'longest');
  });

  test(script + ' keeps the classic banner for every other birthday', async () => {
    for (const b of [
      { name: 'Alex', month: 6, day: 7, daysUntil: 0 },
      { ...alex, theme: 'classic' },
      { ...alex, month: 1, day: 2 },
    ]) {
      const { el } = await banner([b]);
      assert.ok(!el.classes.has(STARSHIP));
      assert.deepEqual(el.children.map(c => [c.className, c.textContent]),
        [['bday-item bday-today', "\u{1F382} Alex's birthday!"]]);
    }
    // Not today yet: the theme waits for the day itself.
    const { el } = await banner([{ ...alex, daysUntil: 3, theme: 'starship' }]);
    assert.ok(!el.classes.has(STARSHIP));
    assert.deepEqual(texts(el.children), ['\u{1F381} Alex in 3d']);
  });

  test(script + ' drops the tribute when the day is over', async () => {
    const { d, el } = await banner([alex]);
    d.replies['/api/birthdays'] = [{ name: 'Sam', month: 1, day: 5, daysUntil: 3 }];
    await d.run('loadBirthdays()');
    assert.ok(!el.classes.has(STARSHIP));
    assert.deepEqual(texts(el.children), ['\u{1F381} Sam in 3d']);

    d.replies['/api/birthdays'] = [alex];
    await d.run('loadBirthdays()');
    assert.ok(el.classes.has(STARSHIP));
    d.replies['/api/birthdays'] = [];
    await d.run('loadBirthdays()');
    assert.ok(!el.classes.has(STARSHIP));
    assert.equal(el.hidden, true);
  });

  test(script + ' never puts a name into markup', async () => {
    const name = '<script>alert(1)</script><img src=x onerror=alert(1)>';
    const { el } = await banner([{ ...alex, name }, { name, month: 1, day: 5, daysUntil: 4 }]);
    assert.deepEqual(texts(byClass(el, 'starship-headline')), [`Happy Birthday, ${name}!`]);
    assert.deepEqual(texts(byClass(el, 'bday-item')), [`\u{1F381} ${name} in 4d`]);
    for (const part of all(el)) assert.doesNotMatch(part.innerHTML, /<script|<img|onerror|alert/i);
  });
}

test('the kiosk and the portrait page share one copy of the tribute code', () => {
  const block = script => {
    const found = publicFile(script).match(/\/\/ ── Starship birthday tribute[\s\S]*\/\/ ── End of starship birthday tribute/);
    assert.ok(found, script + ' has the block');
    return found[0];
  };
  assert.equal(block('app.js'), block('portrait.js'));
});

test('the tribute cards have room for long joined names', () => {
  const rule = (css, selector) => {
    const start = css.indexOf('\n' + selector + ' {');
    assert.ok(start >= 0, selector);
    return css.slice(start, css.indexOf('}', start));
  };
  const px = (body, property) => {
    const found = body.match(new RegExp('[\\s;{]' + property + ':\\s*([\\d.]+)px'));
    assert.ok(found, property + ' in ' + body);
    return Number(found[1]);
  };
  const kiosk = publicFile('style.css');
  const card = rule(kiosk, '.starship-card');
  for (const body of [rule(kiosk, '.birthday-banner--starship'), card]) {
    assert.match(body, /[\s;]width: fit-content/);
    assert.doesNotMatch(body, /[\s;]max-width: 460px/);
  }
  assert.ok(px(card, 'height') <= 96, 'the card ends above the events panel');
  // 54.4px page padding, the card, a 16px gap, then at least 480px for the other birthdays.
  assert.ok(54.4 + px(card, 'max-width') + 16 + 480 <= 1280);

  // Outside the headline: 32px + 10px margins, two 10px gaps, the 36px and 146px drawings.
  const column = px(card, 'max-width') - 244;
  const room = px(rule(kiosk, '.starship-body'), 'height');
  assert.ok(room + 18 <= px(card, 'height'), 'the body fits under the 18px rail');
  assert.ok(px(rule(kiosk, '.starship-headline'), 'max-height') <= room);
  // Widest line and line count measured from the font files (uppercase, 0.03em spacing).
  // Georgia Bold is the wider fallback for when the web font does not load.
  for (const [selector, widestEm, lines] of [
    ['.starship-headline[data-long]', 429 / 22, 2],            // HAPPY BIRTHDAY, ALEXANDRA & / CHRISTOPHER!
    ['.starship-headline[data-long="longest"]', 346 / 16, 3],  // the four names above
  ]) {
    const headline = rule(kiosk, selector);
    assert.ok(widestEm * px(headline, 'font-size') <= column, selector + ' width');
    assert.ok(lines * px(headline, 'line-height') + 2 <= room, selector + ' height');
  }

  // Portrait: the card grows with its text, so only the longest word must fit the 440px column.
  const portrait = publicFile('portrait.css');
  for (const selector of ['.starship-card', '.starship-body', '.starship-headline']) {
    assert.doesNotMatch(rule(portrait, selector), /[\s;](max-)?height:/, selector);
  }
  assert.ok(458 / 60 * px(rule(portrait, '.starship-headline'), 'font-size') <= 440, 'CHRISTOPHER! stays whole');
});

test('tribute styles are static on the portrait page and never override hidden', () => {
  assert.doesNotMatch(publicFile('portrait.css'), /animation|@keyframes|transition/);
  for (const css of ['style.css', 'portrait.css']) {
    const text = publicFile(css);
    assert.match(text, /\.birthday-banner\[hidden\] \{ display: none; \}/);
    const rules = [...text.matchAll(/([^{}]*(?:starship)[^{}]*)\{([^{}]*)\}/g)];
    assert.ok(rules.length > 10, css);
    for (const [, selector, body] of rules) {
      assert.doesNotMatch(body, /backdrop-filter/, css + selector);
      if (/\.birthday-banner--starship\s*$/.test(selector)) assert.doesNotMatch(body, /display/, css);
    }
  }
});

test('/api/birthdays passes an optional theme through and leaves the other fields alone', t => {
  const { createBirthdaysHandler } = require('../server.js');
  t.mock.timers.enable({ apis: ['Date'], now: new Date(NEW_YEAR).valueOf() });
  const get = config => {
    let body;
    createBirthdaysHandler(config)({}, { json: data => { body = data; } });
    return body;
  };
  assert.deepEqual(get({
    birthdays: [
      { name: 'Robin', month: 12, day: 31, theme: 'classic' },
      { name: 'Sam', month: 1, day: 3, year: 2016, theme: 42 },
      { name: 'Alex', month: 1, day: 1 },
      { name: 'Captain', month: 1, day: 2, theme: 'starship' },
      { name: 'Kim', month: 1, day: 4, theme: '' },
    ],
  }), [
    { name: 'Alex', month: 1, day: 1, daysUntil: 0 },
    { name: 'Captain', month: 1, day: 2, daysUntil: 1, theme: 'starship' },
    { name: 'Sam', month: 1, day: 3, daysUntil: 2 },
    { name: 'Kim', month: 1, day: 4, daysUntil: 3 },
    { name: 'Robin', month: 12, day: 31, daysUntil: 364, theme: 'classic' },
  ]);
  assert.deepEqual(get({}), []);
});

test('tracked source files carry no franchise terms', () => {
  const root = path.join(__dirname, '..');
  // One bracketed letter per term keeps this list from matching itself.
  const terms = /star ?[t]rek|star[f]leet|enter[p]rise|us[s] |ncc-?[1]701|vul[c]an|spo[c]k|kir[k]|pica[r]d|kling[o]n|romu[l]an|bor[g]|federa[t]ion|phas[e]r|photon [t]orpedo|lca[r]s|comba[d]ge/i;
  assert.match('Star ' + 'Trek', terms);
  const files = execFileSync('git', ['ls-files', '*.js', '*.css', '*.html'], { cwd: root, encoding: 'utf8' }).trim().split('\n');
  for (const file of ['server.js', 'config.example.js', 'public/app.js', 'public/portrait.js', 'public/style.css', 'public/portrait.css', 'test/displays.test.js']) {
    assert.ok(files.includes(file), file);
  }
  assert.ok(!files.includes('config.js'), 'the private configuration is never tracked');
  for (const file of files) assert.doesNotMatch(fs.readFileSync(path.join(root, file), 'utf8'), terms, file);
});
