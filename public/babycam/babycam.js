// babycam.js — all-night camera monitor (KIOSK ONLY).
// Loads its config from /api/cameras; if that returns nothing, the feature stays
// dark (FAB hidden) — so a fresh clone without a `babycam` block in config.js shows
// nothing. This file is referenced only by index.html, never portrait.html, so the
// Meural snapshot pipeline can never capture the camera.
//
// Every open starts from the same state: all cameras, sound on, full volume, night
// level from config. The rules (idle, closing time, watchdog) are in monitor-logic.js.

import {
  CHECK_MS, nextCloseTime, formatClock, isAwake, shadeOpacity, stepVolume,
  noSignalMessage, newWatch, stepWatch,
} from './monitor-logic.js';

const $ = id => document.getElementById(id);
const overlay   = $('babycamOverlay');
const stage     = $('babycamStage');
const shade     = $('babycamShade');
const alertEl   = $('babycamAlert');
const timerEl   = $('babycamTimer');
const nightBtn  = $('babycamNight');
const nightEl   = $('babycamNightLabel');
const volumeEl  = $('babycamVolume');
const volDown   = $('babycamVolDown');
const volUp     = $('babycamVolUp');
const extendBtn = $('babycamExtend');
const closeBtn  = $('babycamClose');
const fab       = $('fabBabyCam');

const svg = body => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5z"/>${body}</svg>`;
const SPEAKER_ON  = svg('<path d="M15.5 9a4.2 4.2 0 0 1 0 6M18.3 6.5a7.8 7.8 0 0 1 0 11"/>');
const SPEAKER_OFF = svg('<path d="M16 9.5l5 5M21 9.5l-5 5"/>');

const STATUS_TEXT = { ok: '', connecting: 'connecting…', reconnecting: 'reconnecting…', nosignal: 'No signal' };

let cfg = null;          // the /api/cameras answer
let tiles = [];          // [{ cam, el, vs, statusEl, speaker, sound, watch }], built on first open
let focused = null;      // the tile filling the stage, or null for all cameras
let volume = 1;
let nightLevel = 'dim';
let lastTouch = 0;       // performance.now() of the last touch
let closeAt = 0;         // epoch ms
let timers = [];         // running intervals; empty while the overlay is closed

async function init() {
  let r;
  try { r = await fetch('/api/cameras'); } catch { return; }
  if (!r.ok) return;
  try { cfg = await r.json(); } catch { return; }
  if (!cfg || !Array.isArray(cfg.cameras) || cfg.cameras.length === 0) return;

  fab.hidden = false;
  fab.addEventListener('click', open);
  closeBtn.addEventListener('click', close);
  extendBtn.addEventListener('click', () => { closeAt += 3600 * 1000; render(); });
  nightBtn.addEventListener('click', () => { nightLevel = nightLevel === 'dim' ? 'dark' : 'dim'; render(); });
  volDown.addEventListener('click', () => setVolume(stepVolume(volume, -1)));
  volUp.addEventListener('click', () => setVolume(stepVolume(volume, +1)));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !overlay.hidden) close(); });

  // A tap while resting only wakes the screen. Waking happens on pointerdown, so a
  // long or sliding press works too; the click that may follow is dropped here,
  // before it can reach the control or tile that has just appeared under the finger.
  let wakeTap = false;
  overlay.addEventListener('pointerdown', e => {
    if (e.isPrimary) wakeTap = !awake();
    touch();
  }, true);
  overlay.addEventListener('click', e => {
    if (wakeTap || !awake()) e.stopPropagation();
    wakeTap = false;
    touch();
  }, true);
}

// ── Tiles ────────────────────────────────────────────────────────────────────

function buildTile(cam) {
  const make = (tag, cls, text = '') => {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    return el;
  };
  const tile = { cam, sound: true, watch: null };
  tile.el = make('div', 'babycam-tile');
  tile.statusEl = make('div', 'babycam-status');
  tile.speaker = make('button', 'babycam-btn babycam-speaker');
  const vs = tile.vs = document.createElement('video-stream');
  vs.mode = 'webrtc,mse';   // webrtc = low-latency + audio; mse fallback also carries audio
  vs.background = true;     // never pause by itself if the page is hidden; close() disconnects
  tile.el.append(vs, make('div', 'babycam-label', cam.label), tile.statusEl, tile.speaker);
  stage.appendChild(tile.el);   // the player creates its <video> here

  vs.video.controls = false;    // the browser's own controls would take the taps
  vs.video.addEventListener('playing', () => applySound(tile));
  // Clears "connecting…" as soon as the picture moves instead of at the next check.
  vs.video.addEventListener('timeupdate', () => {
    if (timers.length && tile.watch.status !== 'ok') checkTile(tile);
  });
  tile.el.addEventListener('click', () => { focused = focused === tile ? null : tile; render(); });
  tile.speaker.addEventListener('click', e => {
    e.stopPropagation();
    tile.sound = !tile.sound;
    applySound(tile);
  });

  // Two guards for reconnecting without a pause, which the vendored player does not
  // expect. Its handlers act on whatever socket is current, so a late event from the
  // old connection would break the new one:
  // 1. the old socket's `close` arrives after the new socket exists;
  const playerOnclose = vs.onclose;
  vs.onclose = () => vs.ws?.readyState === WebSocket.CLOSED && playerOnclose.call(vs);
  // 2. ondisconnect() blanks the video's src, which raises an "empty src" error, and
  //    the player answers any video error by closing the current socket.
  vs.addEventListener('error', e => { if (vs.video.getAttribute('src') === '') e.stopPropagation(); }, true);
  return tile;
}

const streamUrl = id => `ws://${location.hostname}:${cfg.port}/api/ws?src=${encodeURIComponent(id)}`;

function connect(tile) {
  // Close any live socket/peer first — the player's onconnect() bails while
  // this.ws/this.pc still exist, so without this the new stream never opens.
  disconnect(tile);
  tile.vs.src = streamUrl(tile.cam.id);           // → onconnect() opens a fresh socket
  applySound(tile);
}

function disconnect(tile) {
  tile.vs.wsURL = '';                             // disarms a reconnect the player already scheduled
  tile.vs.ondisconnect();
}

/** Put the tile's sound and the volume on its <video>. Runs again on every `playing`
 *  event, because the player mutes itself whenever a play() call is interrupted. */
function applySound(tile) {
  const v = tile.vs.video;
  v.volume = volume;
  v.muted = !tile.sound;
  tile.speaker.innerHTML = tile.sound ? SPEAKER_ON : SPEAKER_OFF;
  tile.speaker.classList.toggle('off', !tile.sound);
  tile.speaker.title = `${tile.cam.label}: sound ${tile.sound ? 'on' : 'off'}`;
  if (!tile.sound) return;
  v.play().catch(err => {
    // Only a refusal counts. An interrupted play() is followed by a new `playing`.
    if (err.name !== 'NotAllowedError' || !tile.sound) return;
    tile.sound = false;
    applySound(tile);
    v.play().catch(() => {});                     // muted playback is always allowed
  });
}

function setVolume(v) {
  volume = v;
  tiles.forEach(applySound);
  render();
}

function checkTile(tile) {
  const { watch, reconnect } = stepWatch(tile.watch, performance.now(), tile.vs.video.currentTime);
  tile.watch = watch;
  if (reconnect) connect(tile);
  else if (tile.vs.video.muted === tile.sound) applySound(tile);   // muted behind our back
  render();
}

// ── Overlay ──────────────────────────────────────────────────────────────────

const noSignalTiles = () => tiles.filter(t => t.watch.status === 'nosignal');

const awake = () => isAwake({
  now: performance.now(), lastTouch, idleMs: cfg.idleSeconds * 1000, noSignal: noSignalTiles().length > 0,
});

function touch() {
  lastTouch = performance.now();
  if (timers.length) render();
}

function open() {
  if (timers.length) return;
  overlay.hidden = false;
  if (tiles.length === 0) {
    stage.style.setProperty('--cols', Math.ceil(Math.sqrt(cfg.cameras.length)));
    tiles = cfg.cameras.map(buildTile);
  }
  focused = null;
  volume = 1;
  nightLevel = cfg.nightLevel;
  lastTouch = performance.now();
  closeAt = cfg.closeAt ? nextCloseTime(cfg.closeAt, Date.now())
    : Date.now() + (cfg.autoCloseHours || 2) * 3600 * 1000;
  extendBtn.hidden = Boolean(cfg.closeAt);
  tiles.forEach(tile => {
    tile.sound = true;                            // sound is the point; attempted inside this tap
    tile.watch = newWatch(lastTouch);
    connect(tile);
  });
  timers = [setInterval(tick, 1000), setInterval(() => tiles.forEach(checkTile), CHECK_MS)];
  render();
}

function close() {
  overlay.hidden = true;
  timers.forEach(clearInterval);
  timers = [];
  tiles.forEach(disconnect);                      // stop every stream now (go2rtc drops the sources)
}

function tick() {
  if (Date.now() >= closeAt) close();
  else render();
}

function render() {
  const isUp = awake();
  overlay.classList.toggle('resting', !isUp);
  shade.style.opacity = shadeOpacity({ awake: isUp, nightLevel, dimLevel: cfg.dimLevel });

  tiles.forEach(tile => {
    tile.el.classList.toggle('focused', tile === focused);
    tile.statusEl.textContent = STATUS_TEXT[tile.watch.status];
  });
  alertEl.textContent = noSignalMessage(noSignalTiles().map(t => t.cam.label));
  alertEl.hidden = !alertEl.textContent;

  nightEl.textContent = nightLevel === 'dark' ? 'Night: Dark' : 'Night: Dim';
  volumeEl.textContent = `Volume ${Math.round(volume * 100)}%`;
  volDown.classList.toggle('off', volume <= 0.1);   // not `disabled`: a tap there must still count as a touch
  volUp.classList.toggle('off', volume >= 1);
  timerEl.textContent = cfg.closeAt ? `until ${formatClock(closeAt)}` : countdown(closeAt - Date.now());
}

function countdown(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `auto-close ${Math.floor(s/3600)}:${String(Math.floor(s%3600/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`;
}

init();
