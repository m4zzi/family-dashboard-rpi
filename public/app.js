// ── Config ────────────────────────────────────────────────────────────────────
const PHOTO_INTERVAL   = 30_000;
const WEATHER_REFRESH  = 15 * 60_000;
const CALENDAR_REFRESH =  5 * 60_000;
const CLOCK_TICK       = 1_000;

// ── Shared state ──────────────────────────────────────────────────────────────
let weatherData        = null;
let calendarByDay      = new Map();
let calendarFetchedAt  = null;
let calendarUnavailable = false;
let calViewDate        = null;
let calSelectedKey     = null;
let expandedForecastDate = null;  // which day row has its hourly strip open
let birthdaysByDate      = {};   // keyed by "MM-DD" for calendar modal lookup

// ── Helpers ───────────────────────────────────────────────────────────────────
function fmtTime(isoString, allDay) {
  if (allDay) return 'All day';
  const d = new Date(isoString);
  let h = d.getHours();
  const ampm = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  const m = String(d.getMinutes()).padStart(2, '0');
  return m === '00' ? `${h} ${ampm}` : `${h}:${m} ${ampm}`;
}
function fmtHour(h) {
  if (h === 0)  return '12am';
  if (h < 12)   return `${h}am`;
  if (h === 12) return '12pm';
  return `${h - 12}pm`;
}
function groupEventsByDay(events, firstDay, windowEnd, fallbackDays = 14) {
  // Older calendar responses omit windowEnd until the server has restarted.
  const today = new Date();
  const until = windowEnd ? Date.parse(windowEnd) : today.setDate(today.getDate() + fallbackDays);
  const byDay = new Map();
  const first = new Date(firstDay);
  first.setHours(0, 0, 0, 0);
  for (const ev of events) {
    const start = new Date(ev.start);
    const end = ev.end ? new Date(ev.end) : start;
    // End is exclusive at midnight. A zero-duration event still occupies its start day.
    const last = Math.min(until, end > start ? end.getTime() - 1 : start.getTime());
    const day = new Date(Math.max(first, start));
    day.setHours(0, 0, 0, 0);
    for (; day <= last; day.setDate(day.getDate() + 1)) {
      const key = localDateKey(day);
      if (!byDay.has(key)) byDay.set(key, []);
      byDay.get(key).push(ev);
    }
  }
  return byDay;
}
function localDateKey(date) {
  return `${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
}
function dayHeading(dateKey) {
  const date = new Date();
  const today = localDateKey(date);
  date.setDate(date.getDate() + 1);
  const tomorrow = localDateKey(date);
  if (dateKey === today)    return 'Today';
  if (dateKey === tomorrow) return 'Tomorrow';
  const d = new Date(dateKey + 'T12:00:00');
  return d.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' });
}

// ── Clock ─────────────────────────────────────────────────────────────────────
function updateClock() {
  const now = new Date();
  let h = now.getHours();
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  const m = String(now.getMinutes()).padStart(2, '0');
  document.getElementById('time').textContent = `${h}:${m}`;
  document.getElementById('ampm').textContent = ampm;
  const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  document.getElementById('dateDay').textContent = days[now.getDay()];
  const months = ['January','February','March','April','May','June',
                  'July','August','September','October','November','December'];
  document.getElementById('dateFull').textContent =
    `${months[now.getMonth()]} ${now.getDate()}, ${now.getFullYear()}`;
}
setInterval(updateClock, CLOCK_TICK);
updateClock();

// ── Photo slideshow ───────────────────────────────────────────────────────────
const bg1 = document.getElementById('photoBg1');
const bg2 = document.getElementById('photoBg2');
const counter = document.getElementById('photoCounter');
let photos = [], photoIndex = -1, activeBg = bg1, hiddenBg = bg2;
let photoInFlight = false;

function preloadImage(url) {
  return new Promise(resolve => {
    const img = new Image();
    const timeout = setTimeout(() => {
      finish(null);
      img.removeAttribute('src');
    }, 20_000);
    function finish(loaded) {
      clearTimeout(timeout);
      img.onload = img.onerror = null;
      resolve(loaded);
    }
    img.onload  = () => finish(url);
    img.onerror = () => finish(null);
    img.src = url;
  });
}
function updateDots() {
  counter.innerHTML = '';
  if (photos.length <= 1) return;
  const total = Math.min(photos.length, 12);
  for (let i = 0; i < total; i++) {
    const dot = document.createElement('div');
    dot.className = 'photo-dot' + (i === photoIndex % total ? ' active' : '');
    counter.appendChild(dot);
  }
}
async function advancePhoto() {
  if (photoInFlight || !photos.length) return;
  photoInFlight = true;
  const list = photos;
  try {
    for (let attempt = 0; attempt < list.length && list === photos; attempt++) {
      photoIndex = (photoIndex + 1) % list.length;
      const loaded = await preloadImage(list[photoIndex]);
      if (list !== photos) break;
      if (loaded) {
        hiddenBg.style.backgroundImage = `url('${loaded}')`;
        hiddenBg.style.opacity = '1';
        activeBg.style.opacity = '0';
        [activeBg, hiddenBg] = [hiddenBg, activeBg];
        updateDots();
        return;
      }
      if (attempt + 1 < list.length) await new Promise(resolve => setTimeout(resolve, 3_000));
    }
  } finally {
    photoInFlight = false;
    if (list !== photos) advancePhoto();
  }
}
async function loadPhotos() {
  let refreshIn = 60_000;
  try {
    const res = await fetch('/api/photos?orientation=landscape');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const urls = await res.json();
    if (Array.isArray(urls) && urls.length > 0) {
      photos = urls;
      photoIndex = -1;
      advancePhoto();
      refreshIn = 60 * 60_000;
    }
  } catch (err) { console.warn('Photos unavailable:', err.message); }
  setTimeout(loadPhotos, refreshIn);
}
loadPhotos();
setInterval(advancePhoto, PHOTO_INTERVAL);

// ── Weather ───────────────────────────────────────────────────────────────────
let weatherExpiryTimer;
async function loadWeather() {
  try {
    const res = await fetch('/api/weather');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    document.getElementById('weatherIcon').textContent  = data.icon ?? '🌡️';
    document.getElementById('weatherTemp').textContent  = `${data.temp}°`;
    document.getElementById('weatherLabel').textContent = `${data.label} · feels ${data.feels}°`;

    const forecastEl = document.getElementById('weatherForecast');
    const dayNames = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const todayKey = localDateKey(new Date());
    forecastEl.innerHTML = data.daily.filter(day => day.date > todayKey).slice(0, 3).map(day => {
      const d = new Date(day.date + 'T12:00:00');
      return `<div class="forecast-day">
        <div class="forecast-day-name">${dayNames[d.getDay()]}</div>
        <div class="forecast-day-icon">${day.icon}</div>
        <div class="forecast-day-hi">${day.high}°</div>
        <div class="forecast-day-lo">${day.low}°</div>
      </div>`;
    }).join('');
    weatherData = data;
    document.getElementById('weatherBlock').style.display = '';
    clearTimeout(weatherExpiryTimer);
    weatherExpiryTimer = setTimeout(() => {
      document.getElementById('weatherBlock').style.display = 'none';
    }, 2 * 60 * 60_000);
  } catch (err) {
    console.warn('Weather unavailable:', err.message);
    if (!weatherData) document.getElementById('weatherBlock').style.display = 'none';
  }
}
loadWeather();
setInterval(loadWeather, WEATHER_REFRESH);

// ── Starship birthday tribute ────────────────────────────────────────────────
// This block is identical in app.js and portrait.js (a test compares them).
// The artwork is constant markup; names only ever go through textContent.
const STARSHIP_DELTA_SVG = `<svg viewBox="0 0 36 40" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="sbGold" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FFF1C2"/><stop offset=".35" stop-color="#FFD166"/><stop offset="1" stop-color="#F0A500"/>
    </linearGradient>
    <linearGradient id="sbRim" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#8896AD"/><stop offset=".5" stop-color="#F4F8FF"/><stop offset="1" stop-color="#8896AD"/>
    </linearGradient>
  </defs>
  <ellipse cx="18" cy="23" rx="16.6" ry="10.6" fill="#101B38" stroke="url(#sbRim)" stroke-width="1.6"/>
  <path d="M20 1C25 12 30 25 33.5 38.5C28.5 32 23.5 28.6 18 29.2C12 29.9 7 33.4 2.5 38.5C6 24 12 11 20 1Z" fill="url(#sbGold)" stroke="#8A5A00" stroke-width=".6" stroke-linejoin="round"/>
  <path d="M20 1C18.6 11 17.6 20 18 29.2C12 29.9 7 33.4 2.5 38.5C6 24 12 11 20 1Z" fill="#FFF6DA" opacity=".3"/>
  <path d="M19 12.5L20.6 18.4L26 20L20.6 21.6L19 27.5L17.4 21.6L12 20L17.4 18.4Z" fill="#E0FBFC" stroke="#4CC9F0" stroke-width=".8" stroke-linejoin="round"/>
</svg>`;
const STARSHIP_CRUISER_SVG = `<svg viewBox="0 0 180 64" aria-hidden="true" focusable="false">
  <defs>
    <linearGradient id="sbHull" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#F7FAFF"/><stop offset=".5" stop-color="#B9C6DA"/><stop offset="1" stop-color="#5C6B86"/>
    </linearGradient>
    <linearGradient id="sbUnder" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#8C9BB5"/><stop offset="1" stop-color="#3C4862"/>
    </linearGradient>
    <linearGradient id="sbWarp" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#2F7BFF"/><stop offset=".5" stop-color="#4CC9F0"/><stop offset="1" stop-color="#E0FBFC"/>
    </linearGradient>
    <linearGradient id="sbTrailCyan" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#4CC9F0" stop-opacity="0"/><stop offset="1" stop-color="#4CC9F0"/>
    </linearGradient>
    <linearGradient id="sbTrailGold" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#FFD166" stop-opacity="0"/><stop offset="1" stop-color="#FFD166"/>
    </linearGradient>
    <radialGradient id="sbDish">
      <stop offset="0" stop-color="#FFFFFF"/><stop offset=".45" stop-color="#4CC9F0"/><stop offset="1" stop-color="#1B5FC4"/>
    </radialGradient>
  </defs>
  <path d="M14 6L15 9L18 10L15 11L14 14L13 11L10 10L13 9ZM97 3L97.8 5.2L100 6L97.8 6.8L97 9L96.2 6.8L94 6L96.2 5.2ZM160 46L161.2 49.8L165 51L161.2 52.2L160 56L158.8 52.2L155 51L158.8 49.8Z" fill="#E0FBFC"/>
  <path d="M34 55L34.8 57.2L37 58L34.8 58.8L34 61L33.2 58.8L31 58L33.2 57.2Z" fill="#FFD166"/>
  <g transform="rotate(-6 90 32)">
    <path d="M4 12.4H46V13.8H4ZM0 21H33V22.6H0Z" fill="url(#sbTrailCyan)"/>
    <path d="M10 16.2H40V17.2H10ZM8 25.4H35V26.4H8ZM20 47H62V48H20Z" fill="url(#sbTrailGold)"/>
    <path d="M60 15L68 15L90 42L82 42Z" fill="url(#sbUnder)"/>
    <rect x="42" y="10.5" width="48" height="5.6" rx="2.8" fill="url(#sbUnder)"/>
    <path d="M86 10.5H87.2A2.8 2.8 0 0 1 87.2 16.1H86Z" fill="#B3202E"/>
    <rect x="48" y="12.3" width="32" height="1.8" rx=".9" fill="url(#sbWarp)"/>
    <path d="M124 31C119 36 114 39 110 43L86 42.5C94 40 100 36 105 30Z" fill="url(#sbHull)"/>
    <path d="M56 44.5C72 39.5 102 38.5 117 41.5C121 43.5 121 51.5 117 53.5C100 56.5 74 52.5 56 47Z" fill="url(#sbHull)"/>
    <path d="M62 46.6C80 48.8 100 49.6 112 48.8" fill="none" stroke="#55637D" stroke-width=".7"/>
    <path d="M76 43.6H100" fill="none" stroke="#FFE3A3" stroke-width="1" stroke-dasharray="1.6 1.8"/>
    <ellipse cx="118" cy="47.5" rx="5" ry="8" fill="#4CC9F0" opacity=".28"/>
    <ellipse cx="118" cy="47.5" rx="2.8" ry="5.6" fill="url(#sbDish)" stroke="#D9A441" stroke-width=".8"/>
    <path d="M94 28C104 36 158 36 168 28Z" fill="url(#sbUnder)"/>
    <ellipse cx="131" cy="26.5" rx="41" ry="6.6" fill="url(#sbHull)" stroke="#E9F0FB" stroke-width=".5"/>
    <path d="M113 22.4C119 18.4 143 18.4 149 22.4C143 25 119 25 113 22.4Z" fill="#DCE5F2" stroke="#8C9BB5" stroke-width=".4"/>
    <path d="M124 19.6C125 15 137 15 138 19.6Z" fill="#FFD166" stroke="#FFF6DA" stroke-width=".5"/>
    <path d="M131 24.8L131 32.6M116 24.6L107 31M146 24.6L155 31" stroke="#8C9BB5" stroke-width=".4"/>
    <path d="M97 28.2C108 32.8 154 32.8 165 28.2" fill="none" stroke="#FFE3A3" stroke-width="1.3" stroke-dasharray="1.8 2.6"/>
    <path d="M52 23L61 23L84 46L74 46Z" fill="url(#sbHull)"/>
    <rect x="30" y="18.4" width="58" height="7.6" rx="3.8" fill="url(#sbHull)"/>
    <path d="M82 18.4H84.2A3.8 3.8 0 0 1 84.2 26H82Z" fill="#E63946"/>
    <rect x="36" y="20.8" width="41" height="2.8" rx="1.4" fill="url(#sbWarp)"/>
  </g>
</svg>`;

// January 1 gets the tribute by default; `theme` in config.js turns it on or off.
function isStarshipBirthday(b) {
  return Boolean(b && b.daysUntil === 0 &&
    (b.theme === 'starship' || (!b.theme && b.month === 1 && b.day === 1)));
}
function stardate(date) {
  const y = date.getFullYear();
  // Calendar arithmetic in UTC, so daylight saving cannot shift the day count.
  const dayOfYear = (Date.UTC(y, date.getMonth(), date.getDate()) - Date.UTC(y, 0, 0)) / 86400000;
  return `${y}.${String(dayOfYear).padStart(2, '0')}`;
}
function bannerPart(tag, className, children = []) {
  const el = document.createElement(tag);
  el.className = className;
  for (const child of children) el.appendChild(child);
  return el;
}
function birthdayItem(b) {
  const span = bannerPart('span', b.daysUntil === 0 ? 'bday-item bday-today' : 'bday-item');
  if (b.daysUntil === 0)      span.textContent = `\u{1F382} ${b.name}'s birthday!`;
  else if (b.daysUntil === 1) span.textContent = `\u{1F381} ${b.name} tomorrow`;
  else                        span.textContent = `\u{1F381} ${b.name} in ${b.daysUntil}d`;
  return span;
}
function starshipCard(name) {
  const date = bannerPart('span', 'starship-stardate');
  date.textContent = `STARDATE ${stardate(new Date())} · CAPTAIN'S DAY`;
  const headline = bannerPart('div', 'starship-headline');
  headline.textContent = `Happy Birthday, ${name}!`;
  if (name.length > 12) headline.dataset.long = name.length > 40 ? 'longest' : 'long';
  const delta = bannerPart('span', 'starship-delta');
  delta.innerHTML = STARSHIP_DELTA_SVG;
  const cruiser = bannerPart('span', 'starship-cruiser');
  cruiser.innerHTML = STARSHIP_CRUISER_SVG;
  return bannerPart('div', 'starship-card', [
    bannerPart('span', 'starship-elbow'),
    bannerPart('div', 'starship-rail', [
      date,
      bannerPart('span', 'starship-pill starship-pill--violet'),
      bannerPart('span', 'starship-pill starship-pill--cyan'),
      bannerPart('span', 'starship-pill starship-pill--gold'),
    ]),
    bannerPart('div', 'starship-body', [delta, headline, cruiser]),
  ]);
}
function renderBirthdayBanner(banner, upcoming) {
  banner.hidden = upcoming.length === 0;
  banner.innerHTML = '';
  banner.classList.remove('birthday-banner--starship');
  const captains = upcoming.filter(isStarshipBirthday);
  const items = upcoming.filter(b => !isStarshipBirthday(b)).map(birthdayItem);
  if (captains.length === 0) {
    for (const item of items) banner.appendChild(item);
    return;
  }
  banner.classList.add('birthday-banner--starship');
  // One card even when two people share the day, so the kiosk height stays fixed.
  banner.appendChild(starshipCard(captains.map(b => b.name).join(' & ')));
  if (items.length) banner.appendChild(bannerPart('div', 'starship-upcoming', items));
}
// ── End of starship birthday tribute ─────────────────────────────────────────

// ── Birthdays ────────────────────────────────────────────────────────────────
const birthdayBanner = document.getElementById('birthdayBanner');
async function loadBirthdays() {
  try {
    const res = await fetch('/api/birthdays');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const birthdays = await res.json();
    // Build lookup for calendar modal
    birthdaysByDate = {};
    for (const b of birthdays) {
      const key = `${String(b.month).padStart(2,'0')}-${String(b.day).padStart(2,'0')}`;
      if (!birthdaysByDate[key]) birthdaysByDate[key] = [];
      birthdaysByDate[key].push(b.name);
    }

    renderBirthdayBanner(birthdayBanner, birthdays.filter(b => b.daysUntil <= 14));
  } catch (err) {
    console.warn('Birthdays unavailable:', err.message);
    birthdayBanner.hidden = true;
  }
}
loadBirthdays();
setInterval(loadBirthdays, 60 * 60_000); // refresh hourly

// ── Calendar strip ────────────────────────────────────────────────────────────
// With no feeds in config.js (a frame), the server answers `unconfigured`: the
// events panel and the month-view button go away so the photo has the space.
// A failed request leaves the current state alone.
let calendarConfigured = true;
function showCalendar(configured) {
  calendarConfigured = configured;
  document.getElementById('eventsPanel').hidden = !configured;
  document.getElementById('fabCalendar').hidden = !configured;
  if (!configured) closeCalendarModal();
}
async function loadCalendar() {
  const container = document.getElementById('eventsInner');
  try {
    const res = await fetch('/api/calendar');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { events, unconfigured, error, windowEnd } = await res.json();
    container.innerHTML = '';
    showCalendar(!unconfigured);
    if (unconfigured) return;
    const byDay = groupEventsByDay(events, new Date(), windowEnd);
    if (byDay.size === 0) {
      container.innerHTML = `<div class="day-col">
        <div class="day-label today">Upcoming</div>
        <div class="no-events">${error ? 'Calendar unavailable' : 'Nothing scheduled — enjoy your day!'}</div>
      </div>`;
      return;
    }

    const todayKey = localDateKey(new Date());

    for (const dateKey of [...byDay.keys()].sort()) {
      const dayEvents = byDay.get(dateKey);
      const col = document.createElement('div');
      col.className = 'day-col';

      const label = document.createElement('div');
      label.className = 'day-label' + (dateKey === todayKey ? ' today' : '');
      label.textContent = dayHeading(dateKey);
      col.appendChild(label);

      for (const ev of dayEvents) {
        const item    = document.createElement('div');
        item.className = 'event-item';
        const accent  = document.createElement('div');
        accent.className = 'event-accent';
        accent.style.background = ev.color;
        const body    = document.createElement('div');
        body.className = 'event-body';
        const timeEl  = document.createElement('div');
        timeEl.className = 'event-time' + (ev.allDay ? ' allday' : '');
        timeEl.textContent = fmtTime(ev.start, ev.allDay);
        const titleEl = document.createElement('div');
        titleEl.className = 'event-title';
        titleEl.textContent = ev.title;
        body.append(timeEl, titleEl);
        item.append(accent, body);
        col.appendChild(item);
      }
      container.appendChild(col);
    }
  } catch (err) {
    console.warn('Calendar unavailable:', err.message);
    container.innerHTML = `<div class="day-col">
      <div class="day-label">Calendar</div>
      <div class="no-events">Calendar unavailable</div>
    </div>`;
  }
}
loadCalendar();
setInterval(loadCalendar, CALENDAR_REFRESH);

// ── Hourly strip builder ──────────────────────────────────────────────────────
function buildHourlyStrip(date) {
  const hours = weatherData?.hourlyByDay?.[date];
  if (!hours || hours.length === 0) return null;

  const nowHour   = new Date().getHours();
  const todayKey  = localDateKey(new Date());
  const isToday   = date === todayKey;

  const strip = document.createElement('div');
  strip.className = 'hourly-strip';

  for (const h of hours) {
    const card = document.createElement('div');
    const isPast = isToday && h.hour < nowHour;
    const isNow  = isToday && h.hour === nowHour;
    card.className = 'hour-card'
      + (isNow  ? ' is-now'  : '')
      + (isPast ? ' is-past' : '');

    const precip = h.precip > 10 ? `💧${h.precip}%` : '';
    card.innerHTML = `
      <div class="hour-label">${fmtHour(h.hour)}</div>
      <div class="hour-icon">${h.icon}</div>
      <div class="hour-temp">${h.temp}°</div>
      <div class="hour-precip">${precip}</div>`;
    strip.appendChild(card);

    // Scroll current hour into centre of the strip — only scroll the strip
    // horizontally; never use scrollIntoView which also scrolls parent modal
    if (isNow) requestAnimationFrame(() => {
      strip.scrollLeft = card.offsetLeft - strip.offsetWidth / 2 + card.offsetWidth / 2;
    });
  }

  attachDragScroll(strip, { axis: 'x', isolated: true });  // isolated: stops propagation to modal's vertical handler
  return strip;
}

// ── Weather modal ─────────────────────────────────────────────────────────────
const weatherBackdrop = document.getElementById('weatherBackdrop');
const DAY_NAMES_FULL  = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];

function buildForecastRow(day, index, isExpanded) {
  const d       = new Date(day.date + 'T12:00:00');
  const isToday = day.date === localDateKey(new Date());
  const label   = isToday ? 'Today' : DAY_NAMES_FULL[d.getDay()];
  const precip  = day.precip > 0 ? `💧 ${day.precip}% rain` : '';

  const row = document.createElement('div');
  row.className = 'forecast-row' + (isToday ? ' is-today' : '');
  row.style.animationDelay = `${index * 0.055}s`;
  row.dataset.date = day.date;

  row.innerHTML = `
    <div class="fr-main">
      <div class="fr-day">${label}</div>
      <div class="fr-icon">${day.icon}</div>
      <div class="fr-meta">
        <div class="fr-label">${day.label}</div>
        ${precip ? `<div class="fr-precip">${precip}</div>` : ''}
      </div>
      <div class="fr-temps">
        <div class="fr-hi">${day.high}°</div>
        <div class="fr-lo">${day.low}°</div>
      </div>
    </div>`;

  // Add hourly strip if this day is expanded
  if (isExpanded) {
    const strip = buildHourlyStrip(day.date);
    if (strip) row.appendChild(strip);
  }

  // Toggle hourly on tap
  row.addEventListener('click', () => {
    if (expandedForecastDate === day.date) {
      expandedForecastDate = null;
    } else {
      expandedForecastDate = day.date;
    }
    renderWeatherModal();
  });

  return row;
}

function renderWeatherModal() {
  document.getElementById('weatherModalTitle').textContent =
    `Weekly Forecast · ${weatherData.city}`;

  const container = document.getElementById('forecastRows');
  container.innerHTML = '';

  weatherData.daily.forEach((day, i) => {
    const isExpanded = expandedForecastDate === day.date;
    container.appendChild(buildForecastRow(day, i, isExpanded));
  });
}

function openWeatherModal() {
  if (!weatherData) return;
  expandedForecastDate = localDateKey(new Date());
  renderWeatherModal();
  weatherBackdrop.hidden = false;
}
function closeWeatherModal() {
  weatherBackdrop.hidden = true;
}

document.getElementById('weatherBlock').addEventListener('click', openWeatherModal);
document.getElementById('weatherClose').addEventListener('click', e => { e.stopPropagation(); closeWeatherModal(); });
weatherBackdrop.addEventListener('click', e => { if (e.target === weatherBackdrop) closeWeatherModal(); });

// ── Calendar month modal ──────────────────────────────────────────────────────
const calendarBackdrop = document.getElementById('calendarBackdrop');

async function openCalendarModal() {
  if (!calendarConfigured) return;
  calendarBackdrop.hidden = false;
  const today = new Date();
  const windowStart = new Date(today.getFullYear(), today.getMonth(), 1);
  calViewDate = new Date(windowStart);

  if (calendarFetchedAt === null || Date.now() - calendarFetchedAt >= CALENDAR_REFRESH) {
    try {
      const res = await fetch(`/api/calendar?days=90&pastDays=${today.getDate() - 1}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const { events, error, windowEnd } = await res.json();
      calendarByDay = groupEventsByDay(events, windowStart, windowEnd, 90);
      calendarUnavailable = Boolean(error && !events.length);
      calendarFetchedAt = calendarUnavailable ? null : Date.now();
    } catch (err) {
      console.warn('Calendar modal fetch failed:', err.message);
      calendarByDay.clear();
      calendarUnavailable = true;
      calendarFetchedAt = null;
    }
  }
  renderCalendarMonth('none');
}
function closeCalendarModal() {
  calendarBackdrop.hidden = true;
  calSelectedKey = null;
}

function renderCalendarMonth(direction) {
  const year  = calViewDate.getFullYear();
  const month = calViewDate.getMonth();
  const MONTHS = ['January','February','March','April','May','June',
                  'July','August','September','October','November','December'];
  document.getElementById('calMonthTitle').textContent = `${MONTHS[month]} ${year}`;

  const firstDow    = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayKey    = localDateKey(new Date());

  const grid = document.getElementById('calGrid');
  // Apply directional slide class
  grid.className = 'cal-grid'
    + (direction === 'forward'  ? ' slide-forward'  : '')
    + (direction === 'backward' ? ' slide-backward' : '');
  grid.innerHTML = '';

  const totalCells = Math.ceil((firstDow + daysInMonth) / 7) * 7;

  for (let i = 0; i < totalCells; i++) {
    const cell   = document.createElement('div');
    const dayNum = i - firstDow + 1;

    if (dayNum < 1 || dayNum > daysInMonth) {
      cell.className = 'cal-cell empty';
      grid.appendChild(cell);
      continue;
    }

    const dateKey   = `${year}-${String(month+1).padStart(2,'0')}-${String(dayNum).padStart(2,'0')}`;
    const isToday   = dateKey === todayKey;
    const isSelected = dateKey === calSelectedKey;
    const dayEvents  = calendarByDay.get(dateKey) || [];

    cell.className = 'cal-cell'
      + (isToday    ? ' is-today'  : '')
      + (isSelected ? ' selected'  : '');

    const numEl = document.createElement('div');
    numEl.className = 'cal-num';
    numEl.textContent = dayNum;
    cell.appendChild(numEl);

    // Birthday dot for this cell
    const cellBdayKey = `${String(month+1).padStart(2,'0')}-${String(dayNum).padStart(2,'0')}`;
    const cellBdays = birthdaysByDate[cellBdayKey];

    if (dayEvents.length > 0 || cellBdays) {
      const dotsEl = document.createElement('div');
      dotsEl.className = 'cal-dots';
      if (cellBdays) {
        const dot = document.createElement('div');
        dot.className = 'cal-dot';
        dot.style.background = 'var(--accent)';
        dotsEl.appendChild(dot);
      }
      dayEvents.slice(0, 4).forEach(ev => {
        const dot = document.createElement('div');
        dot.className = 'cal-dot';
        dot.style.background = ev.color;
        dotsEl.appendChild(dot);
      });
      if (dayEvents.length > 4) {
        const more = document.createElement('span');
        more.className = 'cal-more';
        more.textContent = `+${dayEvents.length - 4}`;
        dotsEl.appendChild(more);
      }
      cell.appendChild(dotsEl);
    }

    cell.addEventListener('click', () => selectCalDay(dateKey, dayEvents, cell));
    grid.appendChild(cell);
  }

  if (calSelectedKey) {
    renderCalDayPanel(calSelectedKey, calendarByDay.get(calSelectedKey) || []);
  } else {
    document.getElementById('calDayPanel').innerHTML = calendarUnavailable
      ? '<div class="cal-empty-day">Calendar unavailable</div>' : '';
  }
}

function selectCalDay(dateKey, events, cell) {
  document.querySelectorAll('.cal-cell.selected').forEach(c => c.classList.remove('selected'));
  cell.classList.add('selected');
  calSelectedKey = dateKey;
  renderCalDayPanel(dateKey, events);
}

function renderCalDayPanel(dateKey, events) {
  const panel = document.getElementById('calDayPanel');
  const [y, mo, d] = dateKey.split('-').map(Number);
  const title = new Date(y, mo - 1, d)
    .toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  panel.innerHTML = `<div class="cal-day-title">${title}</div>`;

  // Show birthdays for this date
  const bdayKey = `${String(mo).padStart(2,'0')}-${String(d).padStart(2,'0')}`;
  const bdays = birthdaysByDate[bdayKey];
  if (bdays) {
    for (const name of bdays) {
      const row = document.createElement('div');
      row.className = 'cal-day-event cal-day-birthday';
      const dot = document.createElement('div');
      dot.className = 'cal-day-dot';
      dot.style.background = 'var(--accent)';
      const timeEl = document.createElement('div');
      timeEl.className = 'cal-day-time';
      timeEl.textContent = '\u{1F382}';
      const titleEl = document.createElement('div');
      titleEl.className = 'cal-day-event-title';
      titleEl.textContent = `${name}'s birthday`;
      titleEl.style.color = 'var(--accent)';
      row.append(dot, timeEl, titleEl);
      panel.appendChild(row);
    }
  }

  if (events.length === 0 && (calendarUnavailable || !bdays)) {
    panel.innerHTML += `<div class="cal-empty-day">${calendarUnavailable ? 'Calendar unavailable' : 'Nothing scheduled'}</div>`;
    return;
  }
  for (const ev of events) {
    const row     = document.createElement('div');
    row.className = 'cal-day-event';
    const dot     = document.createElement('div');
    dot.className = 'cal-day-dot';
    dot.style.background = ev.color;
    const timeEl  = document.createElement('div');
    timeEl.className = 'cal-day-time';
    timeEl.textContent = fmtTime(ev.start, ev.allDay);
    const titleEl = document.createElement('div');
    titleEl.className = 'cal-day-event-title';
    titleEl.textContent = ev.title;
    row.append(dot, timeEl, titleEl);
    panel.appendChild(row);
  }
}

// Month navigation with directional slide
document.getElementById('monthPrev').addEventListener('click', () => {
  calViewDate.setMonth(calViewDate.getMonth() - 1);
  calSelectedKey = null;
  renderCalendarMonth('backward');
});
document.getElementById('monthNext').addEventListener('click', () => {
  calViewDate.setMonth(calViewDate.getMonth() + 1);
  calSelectedKey = null;
  renderCalendarMonth('forward');
});

document.getElementById('fabCalendar').addEventListener('click', openCalendarModal);
document.getElementById('calendarClose').addEventListener('click', e => { e.stopPropagation(); closeCalendarModal(); });
calendarBackdrop.addEventListener('click', e => { if (e.target === calendarBackdrop) closeCalendarModal(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeWeatherModal(); closeCalendarModal(); }
});

// ── Drag-scroll helper ────────────────────────────────────────────────────────
// CSS native scroll is unreliable on Chromium/Linux kiosk — Pointer Events API
// handles mouse drag and touch in one path, no text-selection fights.
//
// axis:'x'  — setPointerCapture so drag works even if pointer leaves element.
//             Pass isolated:true to stop pointerdown bubbling (prevents a
//             parent vertical handler from stealing the pointer capture).
// axis:'y'  — uses document-level move/up listeners instead of setPointerCapture
//             so child click handlers (e.g. forecast rows) still fire normally.
function attachDragScroll(el, { axis = 'x', snapChildSelector = null, isolated = false } = {}) {
  const horiz = axis === 'x';
  let startPos    = null;
  let startScroll = 0;
  let moved       = false;

  el.addEventListener('pointerdown', e => {
    if (isolated) e.stopPropagation();   // prevent parent handler stealing capture
    startPos    = horiz ? e.clientX : e.clientY;
    startScroll = horiz ? el.scrollLeft : el.scrollTop;
    moved       = false;
    if (horiz) {
      el.setPointerCapture(e.pointerId);
      el.style.scrollSnapType = 'none';
    }
  }, { passive: true });

  // Vertical uses document so pointer can drift outside modal without losing drag
  const moveTarget = horiz ? el : document;
  const upTarget   = horiz ? el : document;

  moveTarget.addEventListener('pointermove', e => {
    if (startPos === null) return;
    const delta = startPos - (horiz ? e.clientX : e.clientY);
    if (Math.abs(delta) > 6) moved = true;
    if (horiz) el.scrollLeft = startScroll + delta;
    else       el.scrollTop  = startScroll + delta;
  }, { passive: true });

  function onEnd() {
    if (startPos === null) return;
    if (horiz) {
      el.style.scrollSnapType = '';
      if (moved && snapChildSelector) {
        const child = el.querySelector(snapChildSelector);
        const gap   = child ? parseFloat(getComputedStyle(el).gap) || 0 : 0;
        const colW  = child ? child.offsetWidth + gap : 1;
        el.scrollTo({ left: Math.round(el.scrollLeft / colW) * colW, behavior: 'smooth' });
      }
      // Absorb the ghost click that fires after a horizontal drag on some platforms
      if (moved) el.addEventListener('click', e => e.stopPropagation(), { capture: true, once: true });
    }
    startPos = null;
  }

  upTarget.addEventListener('pointerup',     onEnd);
  upTarget.addEventListener('pointercancel', onEnd);
}

// Events strip — horizontal, snap to day columns
attachDragScroll(document.getElementById('eventsInner'), { axis: 'x', snapChildSelector: '.day-col' });

// Modals — vertical free-scroll (document listeners, no capture = child clicks still work)
attachDragScroll(document.getElementById('weatherModal'),  { axis: 'y' });
attachDragScroll(document.getElementById('calendarModal'), { axis: 'y' });
