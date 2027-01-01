// ── Portrait view for Meural static snapshots ───────────────────────────────
// No clock (static image), shows: date, weather, forecast, birthdays, events

// ── Helpers ──────────────────────────────────────────────────────────────────
function fmtTime(isoString, allDay) {
  if (allDay) return 'All day';
  const d = new Date(isoString);
  let h = d.getHours();
  const ampm = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  const m = String(d.getMinutes()).padStart(2, '0');
  return m === '00' ? `${h} ${ampm}` : `${h}:${m} ${ampm}`;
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

// ── Date ─────────────────────────────────────────────────────────────────────
function updateDate() {
  const now = new Date();
  const days = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
  document.getElementById('dateDay').textContent = days[now.getDay()];
  const months = ['January','February','March','April','May','June',
                  'July','August','September','October','November','December'];
  document.getElementById('dateFull').textContent =
    `${months[now.getMonth()]} ${now.getDate()}, ${now.getFullYear()}`;
}
updateDate();

// ── Photo background ─────────────────────────────────────────────────────────
const bg1 = document.getElementById('photoBg1');
let photos = [];

async function loadPhotos() {
  try {
    const res = await fetch('/api/photos?orientation=portrait');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const urls = await res.json();
    if (Array.isArray(urls) && urls.length > 0) {
      photos = urls;
      // Pick a random photo for the static snapshot
      const url = photos[Math.floor(Math.random() * photos.length)];
      bg1.style.backgroundImage = `url('${url}')`;
    }
  } catch (err) { console.warn('Photos unavailable:', err.message); }
}

// ── Weather ──────────────────────────────────────────────────────────────────
async function loadWeather() {
  try {
    const res = await fetch('/api/weather');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    document.getElementById('weatherIcon').textContent = data.icon ?? '🌡️';
    document.getElementById('weatherTemp').textContent = `${data.temp}°`;
    document.getElementById('weatherLabel').textContent = `${data.label} · feels ${data.feels}°`;

    // Forecast strip — show 5 days
    const strip = document.getElementById('forecastStrip');
    const dayNames = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const todayKey = localDateKey(new Date());

    strip.innerHTML = data.daily.slice(0, 5).map(day => {
      const d = new Date(day.date + 'T12:00:00');
      const isToday = day.date === todayKey;
      const name = isToday ? 'Today' : dayNames[d.getDay()];
      return `<div class="fc-item${isToday ? ' is-today' : ''}">
        <span class="fc-name">${name}</span>
        <span class="fc-icon">${day.icon}</span>
        <span class="fc-temps"><span class="fc-hi">${day.high}°</span><span class="fc-lo">${day.low}°</span></span>
      </div>`;
    }).join('');
  } catch (err) {
    console.warn('Weather unavailable:', err.message);
  }
}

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
    renderBirthdayBanner(birthdayBanner, birthdays.filter(b => b.daysUntil <= 14));
  } catch (err) {
    console.warn('Birthdays unavailable:', err.message);
    birthdayBanner.hidden = true;
  }
}

// ── Calendar events ──────────────────────────────────────────────────────────
async function loadCalendar() {
  const container = document.getElementById('eventsPanel');
  try {
    const res = await fetch('/api/calendar');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { events, error, windowEnd } = await res.json();
    container.innerHTML = '';

    const byDay = groupEventsByDay(events || [], new Date(), windowEnd);
    if (byDay.size === 0) {
      container.innerHTML = `<div class="day-heading today">Upcoming</div>
        <div class="no-events">${error ? 'Calendar unavailable' : 'Nothing scheduled'}</div>`;
      return;
    }

    const todayKey = localDateKey(new Date());

    // Show up to 3 days
    let dayCount = 0;
    for (const dateKey of [...byDay.keys()].sort()) {
      const dayEvents = byDay.get(dateKey);
      if (dayCount >= 3) break;

      const heading = document.createElement('div');
      heading.className = 'day-heading' + (dateKey === todayKey ? ' today' : '');
      heading.textContent = dayHeading(dateKey);
      container.appendChild(heading);

      const maxEvents = dayCount === 0 ? 3 : 2;
      for (const ev of dayEvents.slice(0, maxEvents)) {
        const row = document.createElement('div');
        row.className = 'event-row';

        const bar = document.createElement('div');
        bar.className = 'event-bar';
        bar.style.background = ev.color;

        const timeEl = document.createElement('div');
        timeEl.className = 'event-time' + (ev.allDay ? ' allday' : '');
        timeEl.textContent = fmtTime(ev.start, ev.allDay);

        const titleEl = document.createElement('div');
        titleEl.className = 'event-title';
        titleEl.textContent = ev.title;

        row.append(bar, timeEl, titleEl);
        container.appendChild(row);
      }
      if (dayEvents.length > maxEvents) {
        const more = document.createElement('div');
        more.className = 'no-events';
        more.textContent = `+${dayEvents.length - maxEvents} more`;
        container.appendChild(more);
      }

      dayCount++;
    }
  } catch (err) {
    console.warn('Calendar unavailable:', err.message);
    container.innerHTML = '<div class="no-events">Calendar unavailable</div>';
  }
}

// ── Signal readiness for Puppeteer ───────────────────────────────────────────
// Puppeteer can wait for this before screenshotting
Promise.all([loadPhotos(), loadWeather(), loadBirthdays(), loadCalendar()])
  .then(() => { document.body.dataset.ready = 'true'; })
  .catch(() => { document.body.dataset.ready = 'true'; });
