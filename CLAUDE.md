# Family Dashboard — Claude Context

> **Status (2026-10-11):** running at the Monte Nido rental on `192.168.2.164`, Pacific
> time. Meural push resumed 2026-11-21 for tissot-913 only; whistler-341 is still packed
> (see [MEURAL.md](MEURAL.md)).
> Since 2026-12-22, the kiosk also runs the night monitor overnight.
> [homelab architecture](../homelab/ARCHITECTURE.md) owns current hosting decisions.
>
> **Secrets migration remains open:** the existing application reads `config.js`;
> gitignore is not vault integration. Examples below describe that legacy mechanism.
> Store new credentials in Infisical, never in a file or commit; a runtime-loading
> migration requires separate implementation. See [the runbook](../homelab/docs/infisical.md).

## What this is
A full-screen family dashboard running in Chromium kiosk mode on a Raspberry Pi.
Node.js/Express backend serves a vanilla JS frontend. No build step.

**Frame install** (a Pi behind a TV as a photo frame, no calendar: the kiosk hides the events panel and month view when `calendars` is empty): see [`frame/README.md`](frame/README.md).

## RPi target
- Host: `m4zzi@192.168.2.164`
- OS: Debian 13 (trixie), aarch64, **Wayland session** (labwc compositor)
- Deploy path: `~/family-display/`
- Dashboard URL: http://192.168.2.164:3000
- Process manager: PM2 (`pm2 status`, `pm2 restart family-display`, `pm2 logs family-display`)
- Kiosk autostart: `~/.config/autostart/test.desktop`

## Display brightness and lights
- The HCD YM101 HDMI panel (1280×800) responds to DDC/CI on `/dev/i2c-20` at address `0x37`.
  VCP `0x10` controls brightness (0–100), `0x62` controls the panel's speaker volume
  (0–100, 85 on 2026-12-22), and `0xD6` controls power mode. The user `m4zzi` is in group
  `i2c`, so DDC/CI access needs no sudo. Raw DDC/CI reads and writes over I2C worked from
  Python without `ddcutil` installed. The package is available through apt. There is no
  `/sys/class/backlight`.
- Brightness was lowered from 80 to 20 on 2026-12-22 and was still 20 the next evening.
  Whether the setting survives a power cycle is unknown.
- The panel's power light has no known control. Its capabilities string lists no code
  for the light. Do not write to the manufacturer codes `F1`, `FD`, or `FF`.
- The Pi's red power and green activity lights have been off since 2026-12-22. They were
  switched off live through `/sys/class/leds/PWR` and `/sys/class/leds/ACT` with trigger
  `none` and brightness `0`. This requires sudo. The following lines were added at the
  end of `/boot/firmware/config.txt` under `[all]` to keep the lights off at boot.

  ```ini
  dtparam=pwr_led_trigger=default-on
  dtparam=pwr_led_activelow=off
  dtparam=act_led_trigger=default-on
  dtparam=act_led_activelow=off
  ```

  The backup `config.txt.bak-2026-12-22` is in the same directory. As of 2026-12-23, the
  Pi has yet to reboot with these settings.
- When the monitor rests, it puts a black layer over the picture. Lowering the backlight
  during rest is still planned.

## Deploy workflow (from Mac)
```bash
rsync -av --exclude=config.js --exclude='config.js.bak*' --exclude=node_modules \
  --exclude=.git --exclude=.worktrees \
  ~/Documents/Projects/coffee-display/ \
  m4zzi@192.168.2.164:~/family-display/
ssh m4zzi@192.168.2.164 "pm2 restart family-display"
```
CSS/JS changes don't need pm2 restart — just rsync + browser refresh.

**`config.js`: the Pi's copy is the source of truth** (since 2026-12-07). Deploys never copy it. Change it on
the Pi (back it up first: `cp -p config.js config.js.bak-<date>`), restart, then copy it back to the Mac with
`scp m4zzi@192.168.2.164:family-display/config.js .` so the two stay the same. It holds the Meural login,
private calendar feeds, the shared album links and family birthdays, so it never goes into this repo, which is
**public**. Before 2026-12-07 the two copies had drifted both ways (album links and frame list on the Pi,
birth years on the Mac); they were merged that day.

## Chromium autostart flags (important)
```
chromium --ozone-platform=wayland --kiosk --incognito --noerrdialogs
  --disable-infobars --no-first-run --disable-session-crashed-bubble
  --password-store=basic --touch-events=enabled --app=http://localhost:3000
```
- `--ozone-platform=wayland` — **required** on Debian 13 Wayland; without it Chromium falls back to XWayland and the kiosk window may have a title bar that clips the top of the page content
- `--password-store=basic` — suppresses GNOME keyring dialog on boot
- `--touch-events=enabled` — activates touch input on Linux

## File structure
```
server.js          — Express API + in-memory cache
config.js          — legacy runtime configuration; credential migration remains open
config.example.js  — committed template (no secrets)
meural-push.js     — Puppeteer screenshot + Meural cloud upload script
meural-diag.js     — Meural /items upload diagnostic
public/
  index.html       — dashboard markup (kiosk)
  style.css        — kiosk styles
  app.js           — client-side data fetching + rendering (kiosk)
  portrait.html    — Meural portrait layout (1080×1920 static snapshot)
  portrait.css     — portrait styles — no glass, editorial, photo-as-hero
  portrait.js      — portrait data fetching; sets data-ready for Puppeteer
frame/             — frame install: install.sh, uninstall.sh, config.frame.example.js, README.md
package.json
```

## API routes
- `GET /api/photos`          — shuffled list of iCloud shared album photo links
- `GET /api/photos/img/:id`  — redirects to the current signed image URL for an `icloudAlbumUrl` photo
- `GET /api/weather`         — Open-Meteo (no API key), cache 15min; includes `hourlyByDay` map
- `GET /api/calendar?days=N&pastDays=P` — iCal events from local midnight P days ago (0–31, default 0) through `windowEnd` (N days ahead, 1–120, default 14). `failed` lists feed names. If all configured feeds fail, the response includes `error: true` and the next request retries. Successful and partially successful feed loads are cached for 5 minutes.
- `GET /api/birthdays`       — birthday list from config.js, returns daysUntil for each
- `GET /api/cameras`         — night monitor settings from `config.babycam` (stream ids, labels, validated options); `{ cameras: [] }` when not configured

## Meural portrait pipeline
> **Operations runbook: [`MEURAL.md`](MEURAL.md)** — the two delivery paths, the five failure modes + how to tell them apart, and the postcard-resilience design. Read that first when a frame shows the wrong thing.

`meural-push.js` runs on the Pi every 15 min via PM2 cron (`*/15 5-22 * * *`, 5am–10pm). **The local postcard is the live display (primary); the cloud gallery is a nightly backup/fallback** — see [`MEURAL.md`](MEURAL.md) for the full model. Every run:
1. Cognito auth → pin `previewDuration`/`imageDuration` to 24h so the postcard holds
2. Take N screenshots of `/portrait.html` via Puppeteer (waits for `data-ready`)
3. **Postcard each frame** (`http://{device.ip}/remote/postcard`) = the live display, cloud-independent
4. Heartbeat `framesOk` (did the postcard reach both frames)

The **22:00 run only** (or a manual `resync` arg) additionally touches the cloud: find/dedup the "Dashboard" gallery, one upload probe (first 500 ⇒ back off), delete yesterday's item, full frame resync (re-attach gallery + `change_gallery`), heartbeat `cloudOk`.

> Cloud work is nightly-gated because **any cloud item add/delete syncs to the frames and kicks them out of the postcard preview** — per-run uploads had them popping random gallery art all day (mode #4 in MEURAL.md, surfaced 2026-07-03 when Meural's `/items` recovered from its 6/15 outage). The per-run assign-gallery + sync was removed earlier (2026-06-18) for the related stale-pin race.

- Run manually: `node meural-push.js` (optional arg = screenshot count, default 1)
- Logs: `pm2 logs meural-push`
- Uses `puppeteer-core` + system `/usr/bin/chromium` on Pi; `puppeteer` on Mac
- Config: `config.js` → `meural` block (`email`, `password`, `devices`, `chromiumPath`, `portraitUrl`) + `gatus` block (heartbeat URLs)

### Call architecture
- **Postcard (primary, live display)** → direct HTTP `POST http://{device.ip}/remote/postcard` on the local network — no cloud, no auth, no size limit
- **Gallery management** (auth, create/clear gallery, upload items, sync) → Meural cloud API at `api.meural.com/v0` — backup path only; currently broken on `/items` (mode #2)
- All `/remote/...` local device endpoints need no auth and work whenever the frame is powered + on-network (verified against the `ha-meural`/`pymeural` client)

## iCloud photo API flow
Set `icloudAlbumUrl` in `config.js` for a public link of the form `https://photos.icloud.com/shared/album/<shortGUID>` or a bare shortGUID. `icloudAlbumUrl` can also be an array of links: the server fetches every album, drops duplicate photos, and shuffles them into one list. If one album fails it is logged and skipped; the request fails only when all of them fail. Since 2026-12-07 the Pi mixes two albums ("Chaotic and Light" and "Cali Holiday Minis"). The server resolves it through CloudKit, then uses the returned zone and anonymous token to count and page through asset/master pairs on the returned partition. Movies are skipped. The server uses the asset's JPEG renditions if available. Otherwise it uses the master's JPEG renditions, including `Original` only when its file type is `public.jpeg`. From the selected record it picks the smallest JPEG with a long side of at least 1920 px, or the largest if all are smaller.

`/api/photos` returns a shuffled JSON array of stable server routes of the form `/api/photos/img/<encoded asset recordName>`. Apple’s signed download URLs expire after about 15 minutes. Each route sends a 302 redirect with `Cache-Control: no-store` so the kiosk can reuse its list throughout the day. The server refreshes the album on demand two minutes before the earliest signed URL expires, with a cache lifetime between one minute and one hour. An image request can refresh sooner if its own URL is within two minutes of expiry. A link without an expiry is valid for ten minutes from fetch.

The kiosk requests `?orientation=landscape` and the Meural requests `?orientation=portrait`. Squares match both. Omitting the filter or finding no match returns the full album.

For legacy links such as `https://www.icloud.com/sharedalbum/#TOKEN`, leave `icloudAlbumUrl` empty or omit it and set `icloudAlbumToken` to the fragment after `#`. The legacy path returns the full shuffled URL list for either orientation.

1. POST `https://sharedstreams.icloud.com/{token}/sharedstreams/webstream` `{"streamCtag":null}`
2. If HTTP 330 → redirect host is in `X-Apple-MMe-Host` response field
3. Repeat POST to get `photos[]` with `derivatives` — pick derivative with largest `fileSize`
4. POST `webasseturls` with `photoGuids[]` → `items[checksum]{url_location, url_path}`
5. Final URL: `https://{url_location}{url_path}`

## Calendar setup
All 6 feeds configured in `config.js` on the RPi:
- **Thomaz** (blue `#4285F4`) — Google personal + iCloud personal
- **Family** (green `#34A853`) — Google family group + iCloud family
- **Home** (orange `#FB923C`) — iCloud Reminders
- **Holidays** (amber `#FBBC05`) — Google US holidays
- `calendarDays: 14` — events strip shows 14 days ahead
- Calendar month modal requests 90 days ahead plus the days since the first of this month, and refreshes on open after 5 minutes.
- iCal feeds parsed with `ical-expander` (handles RRULE recurring events)

## Weather
- Provider: Open-Meteo (free, no API key)
- Location: Monte Nido CA — lat 34.0786, lon -118.6881, tz America/Los_Angeles
- Units: Fahrenheit, mph
- Server fetches: current + 8 daily + hourly (temp, weather_code, precip_probability)
- `hourlyByDay` — object keyed by `"YYYY-MM-DD"`, each value is array of `{hour, temp, precip, icon, label}`
- Weather modal: 8-day cards, tapping a row expands its hourly strip; today auto-expands on open
- `expandedForecastDate` — global state tracking which row is expanded (only one at a time)

## Touch / scroll implementation (critical for Chromium/Linux kiosk)
CSS native `overflow: auto` scroll does not work reliably on Chromium/Linux Wayland kiosk. All scrollable areas use a custom `attachDragScroll(el, options)` function in `app.js` built on the Pointer Events API.

### attachDragScroll(el, { axis, snapChildSelector, isolated })
- `axis: 'x'` (default) — horizontal scroll using `setPointerCapture` so drag works even if pointer drifts outside element; temporarily disables `scroll-snap-type` during drag for 1:1 tracking, re-enables on release then snaps
- `axis: 'y'` — vertical scroll using **document-level** `pointermove`/`pointerup` listeners instead of `setPointerCapture`; this is intentional — without capture, child click handlers (forecast rows, calendar cells) fire normally
- `snapChildSelector` — on pointerup, snaps to nearest child matching selector (x-axis only)
- `isolated: true` — calls `e.stopPropagation()` on `pointerdown` to prevent a parent element's drag handler from stealing pointer capture (used on the hourly strip inside the weather modal)

### Where it's attached
| Element | axis | isolated | snap |
|---------|------|----------|------|
| `#eventsInner` | x | no | `.day-col` |
| `.hourly-strip` (each instance) | x | **yes** | none |
| `#weatherModal` | y | no | none |
| `#calendarModal` | y | no | none |

### Other scroll-related CSS
- `overflow: clip` on `.events-panel` (not `hidden`) — clips visually without becoming a scroll container that intercepts child scroll gestures
- `user-select: none` on `body` — prevents text selection competing with drag gestures
- `touch-action: pan-x pinch-zoom` on `.events-inner` — hint to browser for horizontal intent

## Design system
- **Clock/temp/day-numbers font**: Cormorant Garamond (Google Fonts) — editorial serif
- **UI font**: DM Sans (Google Fonts) — warm, not generic like Inter
- **Accent color**: `#F0A500` amber — "Today" label, clock/date divider, hover states, current hour highlight
- **Glass panels**: `rgba(12,9,6,0.60)` warm-dark + `backdrop-filter: blur(28px)`
- **Text**: `#FFFBF4` warm white (not clinical pure white)
- **Overlays**: radial vignette (`z-index:2`) + directional top/bottom gradients (`z-index:3`)
- **Animations**: `revealUp` stagger on load; `rowIn` stagger on forecast rows; `gridSlideIn`/`gridSlideInBack` on calendar month navigation
- **Photo transition**: 2.8s cross-fade between two layered `<div>` background elements (`#photoBg1`, `#photoBg2`)
- **Event cards**: colored left-border bar (3px, not dot) — color maps to calendar name

## Known issues / debugging notes
- **Node fetches fail (`fetch failed`/`ETIMEDOUT`) while curl works — weather/calendar stale, meural-push logs a Cognito auth failure:** broken IPv6 (router advertises ULA-only `fd…` prefix, no v6 internet; Node tries AAAA first, curl falls back to v4). Both `server.js` and `meural-push.js` pin `dns.setDefaultResultOrder('ipv4first')` at the top — keep that line if refactoring. On auth failure, meural-push skips duration pinning and cloud gallery work. The screenshot, local postcard and `framesOk` heartbeat still run. Full diagnosis: MEURAL.md failure mode #5. (2026-07-09)
- **Meural frame shows stale images (old date/weather):** postcard push is failing for that device. Check: (1) `pm2 logs meural-push` — look for `postcard: fetch failed` or timeout on that device; (2) ping the device IP from the Pi — `ping 192.168.3.59`; (3) if unreachable, the frame has dropped off Unifi (known fixed-IP bug on whistler-341) — reboot the frame, it will reconnect on the same IP; (4) run `node meural-push.js 6` manually to push immediately after it reconnects.
- A `page.goto` timeout logs a warning and the push waits for portrait data, then screenshots anyway. A refused connection or portrait HTTP status ≥400 is fatal.
- **Nightly backup logs `Cloud backup stopped; continuing with postcard: Upload failed: 500`:** Meural's **cloud upload API is down** (their side — `POST api.meural.com/v0/items` returns a 500 HTML gateway page for real images; a 1×1 test pixel still 201s, so auth/account are fine, their image-ingestion backend is broken). Not our code. A failure preparing the gallery, uploading a screenshot or adding it to the gallery logs a warning and stops further uploads. The push still sends the screenshot by local postcard and reports delivery via `framesOk`. Gallery uploads + `clearOldItems` + nightly resync auto-resume once Meural's `/items` returns 201 again. To check the cloud: `node meural-push.js 1 resync` (plain runs skip the cloud gallery) — `✓ cloud is UP` vs the ⚠ warning. (Diagnosed 2026-06-17; broke ~6/15 19:00; recovered by 7/3.)
- **Frame stuck on a WEEKS-old image, reboot doesn't help, cloud looks fine:** different failure from above — the frame's *local* gallery cache is wedged, hoarding stale snapshots, and is cycling its own junk instead of the current items. Tell-tale: the displayed image no longer exists in the cloud gallery (the push deletes old items each run), and `GET http://<ip>/remote/get_frame_items_by_gallery_json/617125/` returns **more items than the cloud gallery has** (e.g. 24 local vs 6 cloud; the bloated frame also shows low `freeSpace` in `GET api.meural.com/v0/user/devices`). Reboot AND a gallery-bounce (change_gallery to another id and back) both fail to clear it. **Fix:** force a full purge + re-pull — `node meural-push.js 6 resync` (or the Meural cloud API: `DELETE /devices/{id}/galleries/{gal}` → `POST /devices/{id}/sync` → re-add → sync). Verify the frame-local count drops back to match the cloud (6). **Auto-prevention:** the 22:00 run (last cron tick) now runs `resyncDevices()` automatically (`NIGHTLY_RESYNC_HOUR` in `meural-push.js`), so a drifting frame self-heals overnight. (Diagnosed 2026-06-12: the 21" tissot-913 was frozen on a May-24 image for ~3 weeks while the cloud was current the whole time.)
- If the weather modal header appears cut off on the Pi: likely `scrollIntoView` on the current hour card scrolling the modal vertically. Fix: use `strip.scrollLeft = card.offsetLeft - strip.offsetWidth/2 + card.offsetWidth/2` instead of `scrollIntoView`.
- If touch scroll isn't working at all: check `--touch-events=enabled` is in the Chromium autostart.
- If kiosk window has a title bar clipping content: check `--ozone-platform=wayland` is in the autostart and that the session is actually Wayland (`echo $WAYLAND_DISPLAY` should return `wayland-0`).
- If swiping selects text instead of scrolling: `user-select: none` on body should prevent this; also check `overflow: clip` (not `hidden`) on `.events-panel`.

## Baby-cam overlay (kiosk-only — live UniFi cameras)
The night monitor: the floating button opens a fullscreen view of every configured camera, with sound, all night. The camera labels and go2rtc stream ids live in `config.js` on the Pi (two cameras today). Code: `public/babycam/babycam.js` (page wiring), `public/babycam/monitor-logic.js` (the rules, no DOM, tested in `test/babycam.test.js`), the vendored go2rtc player next to them, and `/api/cameras`. Off unless `config.babycam` is set.
- **View:** all cameras side by side, all with sound. Tap a tile to fill the stage and tap again to go back; the covered cameras keep playing. Each tile has a speaker button; one volume applies to all. Every open starts the same way: all cameras, sound on, volume 100%, night level from config.
- **Awake / resting:** full brightness with controls for `idleSeconds` after the last touch, then the controls hide and the picture dims (`dim`) or goes black with the sound still on (`dark`). The first tap only wakes the screen. Dimming is a black layer with opacity: no CSS `filter` or `backdrop-filter` over live video, the Pi's GPU is too weak.
- **Watchdog:** every 5 s each tile's `currentTime` must have advanced. After 15 s without progress the tile reconnects (at most every 15 s). After 60 s it shows "No signal", and the screen stays awake with "Camera 1: no signal, retrying" until the picture is back. It watches the picture only: a camera that loses just its sound is not noticed.
- **First overnight run (2026-12-22 to 23).** The monitor ran all night on the Pi with two streams.
  go2rtc logged 64 RTSP read timeouts from the recorder, including 47 between 23:00 and midnight.
  The affected stream recovered after each timeout. Trigger any future alert only on sustained
  loss, when a feed reaches the 60 s "No signal" state.
- **Config keys** (`config.babycam`; validated in `/api/cameras`): `port`, `cameras: [{ id, label }]`, `closeAt: 'HH:MM'` (local; stay open until the next time the clock reads that, shown as "until 8:00 AM"), `autoCloseHours` (default 2; the countdown and "+1h" used when `closeAt` is not set), `nightLevel` (`dim` or `dark`, default `dim`), `dimLevel` (0.05–1, default 0.3), `idleSeconds` (5–600, default 15).
- **Streaming = go2rtc on the Pi** (arm64 binary under pm2 as `go2rtc`, config `~/go2rtc.yaml`), **bound localhost-only** (`127.0.0.1:1984`/`:8555`) so the feed is reachable only from the Pi. The yaml must also set `rtsp: listen: "127.0.0.1:8554"`: go2rtc's default re-serves every stream to the LAN on `:8554` (found open and fixed on the Pi 2026-12-22). It pulls RTSP from the **UNVR (`192.168.2.73:7447`)**, address reserved in UniFi on 2026-12-22 (it was `.58`). On-demand: one stream per camera while the overlay is open, none after it closes.
- **Meural-safe by design:** the overlay is only in `index.html`; `meural-push.js` screenshots `/portrait.html`, which has no camera → the frames can never capture it.
- Gotchas: go2rtc needs `api.origin: "*"` (dashboard `:3000`→go2rtc `:1984` is cross-origin, else 403); reconnecting a tile requires `vs.ondisconnect()` before setting `.src` (VideoRTC won't reconnect otherwise), plus the two guards in `buildTile` that keep late events from the old connection away from the new one; reload the kiosk by **rebooting the Pi** (there is no `wtype` there, and SSH-launched chromium returns exit 255 without always attaching to the Wayland seat).
- The owner's private agent memory holds household-specific details such as camera names and
  display placement. Keep those details out of this public repo.

## Planned features (not yet implemented)
- **Audible alert when a camera feed stays lost** (owner asked 2026-12-22)
- **Lower the display backlight over DDC/CI while the monitor rests**
- **Apple Reminders on portrait** — `/api/reminders` endpoint parses `VTODO` from the existing iCloud Reminders iCal feed; portrait splits bottom area into events (left) + reminders (right) columns
- **Home Assistant local sensors** — `/api/sensors` fetches Aqara temp sensors via `GET http://homeassistant.home/api/states/{entity_id}` with a long-lived Bearer token; show indoor vs outdoor temp on kiosk + portrait; blocked on HA migration to pve2

## GitHub
- Repo: https://github.com/m4zzi/family-dashboard-rpi
- `config.js` is gitignored — never commit it
- The repo is public: no secrets, feed URLs, album links or family details in tracked files
- After changes: rsync to RPi → browser refresh (+ pm2 restart if server.js changed) → git commit → git push (the rsync above skips `config.js`)
