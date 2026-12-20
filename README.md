# Family Dashboard for Raspberry Pi

> **Deployment status.** The Pi has run at the Monte Nido rental on `192.168.2.164`
> since 2026-10-11, on Pacific time. Meural push resumed on 2026-11-21 for tissot-913
> only. The other frame, whistler-341, is still packed. See the [Meural runbook](MEURAL.md).
> [Homelab architecture](../homelab/ARCHITECTURE.md) owns current hosting decisions.
>
> **Secrets migration remains open:** the existing application reads `config.js`;
> gitignore is not vault integration. Examples below describe that legacy mechanism.
> Store new credentials in Infisical, never in a file or commit; a runtime-loading
> migration requires separate implementation. See [the runbook](../homelab/docs/infisical.md).

A full-screen family display built for a Raspberry Pi. Shows a rotating iCloud photo slideshow as the background with a live clock, weather, and upcoming calendar events layered on top — designed to replace DakBoard with something more personal and fully self-hosted.

![Stack: Node.js + Express + Vanilla JS](https://img.shields.io/badge/stack-Node.js%20%2B%20Vanilla%20JS-brightgreen)

## Features

- **Family photos** — pulls from an iCloud Shared Album, rotates every 30s with a cinematic 2.8s cross-fade; photo counter dots shown bottom-right
- **Live clock** — large Cormorant Garamond serif, updates every second
- **Weather** — current conditions + 3-day forecast strip; tap to open an 8-day detail modal with hourly breakdown per day via [Open-Meteo](https://open-meteo.com/) (free, no API key)
- **Calendar strip** — upcoming events from any iCal feed (Google Calendar, Apple iCloud, or both), swipe left/right between days
- **Calendar month view** — floating button opens a full month grid; tap any day to see its events; navigate months with arrow buttons
- **Birthdays** — upcoming birthdays shown as a banner; today's birthday highlighted in amber
- **Warm editorial design** — frosted glass panels, radial vignette, staggered entrance animations, Cormorant Garamond + DM Sans
- **Touch-first** — all scrollable areas use a custom Pointer Events drag handler that works reliably on Linux/Wayland kiosk (CSS native scroll is unreliable in that environment)
- **Kiosk-ready** — Chromium fullscreen autostart on boot via `.desktop` entry, PM2 for server persistence
- **Meural digital frame support** — every-15-min local postcard push of portrait snapshots to Netgear Meural frames, with a nightly cloud gallery backup (see below)

## Requirements

- Raspberry Pi running Raspberry Pi OS / Debian 13 (trixie)
- Node.js 20 (`sudo apt install nodejs npm`)
- A network connection

## Setup

### 1. Clone and configure

```bash
git clone https://github.com/m4zzi/family-dashboard-rpi.git
cd family-dashboard-rpi
cp config.example.js config.js
```

Edit `config.js` with your details:

```js
module.exports = {
  icloudAlbumUrl: 'https://photos.icloud.com/shared/album/YOUR_SHORT_GUID',

  calendars: [
    { url: 'https://...', name: 'Family', color: '#34A853' },
    { url: 'https://...', name: 'Personal', color: '#4285F4' },
    // add as many as you want
  ],

  weather: {
    latitude:  38.9517,
    longitude: -92.3341,
    city: 'Columbia',
    timezone: 'America/Chicago',
  },
};
```

**iCloud photos** — Set `icloudAlbumUrl` to the public album link shown above or its bare shortGUID. For an older link such as `https://www.icloud.com/sharedalbum/#YOUR_TOKEN`, leave `icloudAlbumUrl` empty and set `icloudAlbumToken` to the part after `#`.

For public album links configured with `icloudAlbumUrl`, the server uses the asset's JPEG renditions if available. Otherwise it uses the master's JPEG renditions, including the original if its file type is `public.jpeg`. In either case it picks the smallest long side of at least 1920 px, or the largest available if all are smaller.

Apple’s signed image URLs expire after about 15 minutes. For these albums, `/api/photos` returns stable links under `/api/photos/img/`. Opening one redirects to the current signed URL, so the kiosk can keep using the same photo list and the Meural can load each snapshot with a valid link.

The kiosk requests `/api/photos?orientation=landscape` and the Meural requests `/api/photos?orientation=portrait`. Square photos fit both. Each page gets the full album when no photo matches. Plain `/api/photos` and legacy token albums always return the full list of photo URLs.

**Google Calendar iCal URL** — Calendar Settings → Integrate calendar → *Secret address in iCal format*

**Apple iCal URL** — right-click calendar → Share → Public Calendar → copy URL → change `webcal://` to `https://`

### 2. Install and run

```bash
npm install
npm start
```

Open `http://localhost:3000` in a browser.

### 3. Autostart on Raspberry Pi (optional)

Install PM2 to keep the server running across reboots:

```bash
sudo npm install -g pm2
pm2 start server.js --name family-display
pm2 save
sudo pm2 startup
```

For Chromium kiosk mode on boot, create `~/.config/autostart/test.desktop`:

```ini
[Desktop Entry]
Type=Application
Name=Family Display
Exec=chromium --ozone-platform=wayland --kiosk --incognito --noerrdialogs --disable-infobars --no-first-run --disable-session-crashed-bubble --password-store=basic --touch-events=enabled --app=http://localhost:3000
```

> **Wayland note** — Raspberry Pi OS Bookworm / Debian 13 runs a Wayland compositor. `--ozone-platform=wayland` is required for Chromium to enter true fullscreen kiosk mode without a title bar clipping the top of the page. Without it, XWayland is used and the window may be offset. `--password-store=basic` suppresses the GNOME keyring dialog on boot. `--touch-events=enabled` ensures touch input is activated on Linux.

For a Pi behind a TV as a photo frame (no calendar, no touch), see [frame/README.md](frame/README.md).

## Meural digital frame support

`meural-push.js` takes N portrait screenshots of `/portrait.html` via Puppeteer and pushes them to Netgear Meural frames. On each run it sends a **local postcard push** directly to each frame's IP (`/remote/postcard`) — this is the live display path, no cloud involved. Cloud gallery work (upload, clearing yesterday's items, gallery assign, full frame resync) happens **only on the nightly 22:00 run** (or when passing a manual `resync` arg), because cloud item changes sync to the frames and kick them out of the postcard preview.

### Setup

Add a `meural` block to `config.js`:

```js
meural: {
  email:           'your@email.com',
  password:        'yourpassword',
  cognitoClientId: '487bd4kvb1fnop6mbgk8gu5ibf',  // Meural's Cognito app client
  cognitoRegion:   'eu-west-1',
  galleryName:     'Dashboard',
  devices: [
    { id: 44255, name: 'frame-1', ip: '192.168.x.x' },
    { id: 41840, name: 'frame-2', ip: '192.168.x.x' },
  ],
  // Pi-specific — use system Chromium instead of puppeteer's bundled one
  chromiumPath: '/usr/bin/chromium',
  portraitUrl:  'http://localhost:3000',  // omit to use localhost default
},
```

Find your device IDs: log in at [my.meural.netgear.com](https://my.meural.netgear.com) or call `GET /v0/user/devices` with a valid token.

### Running

```bash
# One-off (6 shots)
node meural-push.js 6

# On Mac — uses bundled Chromium
npm install puppeteer --save-dev

# On Pi — uses system Chromium (lighter)
sudo apt install chromium
npm install puppeteer-core --save-dev
```

### Every-15-min cron on Pi (PM2)

```bash
pm2 start meural-push.js --name meural-push --cron '*/15 5-22 * * *' --no-autorestart -- 6
pm2 save
```

## Configuration reference

| Key | Default | Description |
|-----|---------|-------------|
| `icloudAlbumUrl` | `''` | Public photos.icloud.com shared album URL or bare shortGUID |
| `icloudAlbumToken` | — | Legacy sharedstreams token, used when `icloudAlbumUrl` is empty or omitted |
| `calendars` | `[]` | Array of `{ url, name, color }` iCal feeds |
| `birthdays` | `[]` | Array of `{ name, month, day, year? }` birthdays. The family's canonical list; `year` (optional, birth year) is not shown on the display. Roadschool mirrors it in `app/public/app/themes/catalog.js` |
| `weather.latitude` | — | Your city's latitude |
| `weather.longitude` | — | Your city's longitude |
| `weather.city` | — | Display name shown in weather modal |
| `weather.timezone` | — | IANA timezone string |
| `photoInterval` | `30000` | Ms between photo transitions |
| `calendarDays` | `14` | Days ahead shown in the events strip |
| `port` | `3000` | Server port |
| `meural.devices` | `[]` | Array of `{ id, name, ip }` Meural frames |
| `meural.galleryName` | `'Dashboard'` | Cloud gallery name to manage |
| `meural.chromiumPath` | — | Path to system Chromium (Pi only) |
| `meural.portraitUrl` | `http://localhost:3000` | Base URL for portrait screenshots |

## Interactions

| Gesture | Action |
|---------|--------|
| Tap weather block (top right) | Opens 8-day forecast modal |
| Tap a forecast row | Expands hourly weather strip for that day |
| Swipe left/right on hourly strip | Scroll through hours |
| Swipe left/right on events strip | Navigate between days |
| Tap calendar button (bottom right) | Opens month grid modal |
| Tap a day in month grid | Shows that day's events below grid |
| Tap `‹` / `›` in month modal | Navigate months |
| Tap backdrop or ✕ | Close any modal |

## Security note

`config.js` is gitignored and will never be committed. Your iCal URLs contain private tokens — treat them like passwords. They are only fetched server-side; the raw URLs never reach the browser.

## Planned features

- **Apple Reminders on portrait** — new `/api/reminders` endpoint parses `VTODO` components from the existing iCloud Reminders iCal feed (already configured as the "Home" calendar). Portrait layout splits the bottom area into two columns: events on the left, incomplete reminders on the right.
- **Home Assistant local sensors** — fetch Aqara temperature sensors via the HA REST API (`GET /api/states/{entity_id}`, long-lived token auth). New `/api/sensors` endpoint with ~1min cache. Display indoor vs outdoor temp on both kiosk and portrait. Blocked on migrating Home Assistant to pve2 first.

## Tech stack

- **Backend**: Node.js 20, Express, [ical-expander](https://github.com/nicmeister/ical-expander)
- **Weather**: [Open-Meteo](https://open-meteo.com/) — free, no account needed
- **Fonts**: [Cormorant Garamond](https://fonts.google.com/specimen/Cormorant+Garamond) + [DM Sans](https://fonts.google.com/specimen/DM+Sans) via Google Fonts
- **Frontend**: Vanilla JS, no build step, no framework
