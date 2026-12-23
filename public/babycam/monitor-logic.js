// monitor-logic.js — the night monitor's decisions, with no DOM access so that
// test/babycam.test.js can run them in Node. babycam.js does the wiring.
//
// `now` is a monotonic clock in ms (performance.now()) for the watchdog and the
// idle timer, so a clock correction on the Pi cannot hide a stall. Only the closing
// time uses wall-clock time (Date.now()).

export const CHECK_MS     = 5_000;    // how often each tile's playback is checked
export const STALL_MS     = 15_000;   // no progress for this long → reconnect
export const RETRY_MS     = 15_000;   // at most one forced reconnect per this long
export const NO_SIGNAL_MS = 60_000;   // no progress for this long → "No signal"

/** Next time the local clock reads `hhmm`, strictly after `nowMs` (epoch ms).
 *  Built from calendar parts, so a night with a DST change is 9 or 11 hours long
 *  where it should be. A time skipped by DST (02:30 in March) lands an hour later. */
export function nextCloseTime(hhmm, nowMs) {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(nowMs);
  const at = days => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days, h, m).getTime();
  return at(0) > nowMs ? at(0) : at(1);
}

/** Epoch ms → "8:00 AM" in local time. */
export function formatClock(ms) {
  const d = new Date(ms);
  const h = d.getHours();
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Awake for `idleMs` after the last touch, and for as long as any tile has no signal. */
export function isAwake({ now, lastTouch, idleMs, noSignal }) {
  return noSignal || now - lastTouch < idleMs;
}

/** Opacity of the black layer over the pictures. */
export function shadeOpacity({ awake, nightLevel, dimLevel }) {
  if (awake) return 0;
  return nightLevel === 'dark' ? 1 : 1 - dimLevel;
}

/** One step of 0.1 up (+1) or down (-1), kept within 0.1 to 1.0. */
export function stepVolume(volume, direction) {
  return Math.min(10, Math.max(1, Math.round(volume * 10) + direction)) / 10;
}

/** "Ben: no signal, retrying"; '' when every tile is fine. */
export function noSignalMessage(labels) {
  if (labels.length === 0) return '';
  const names = labels.length === 1 ? labels[0]
    : `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}`;
  return `${names}: no signal, retrying`;
}

/** Watchdog state for a tile whose first connection starts at `now`. */
export function newWatch(now) {
  return { status: 'connecting', lastTime: 0, lastProgress: now, lastAttempt: now };
}

/** One look at a tile. Returns the next state and whether to force a reconnect now.
 *  A reconnect puts currentTime back to 0. That drop is not progress: only moving
 *  forward from the last value seen is. A drop when a retry is due means the player
 *  reconnected by itself, so it counts as that attempt instead of forcing another. */
export function stepWatch(watch, now, currentTime) {
  if (currentTime > watch.lastTime) {
    return { watch: { ...watch, status: 'ok', lastTime: currentTime, lastProgress: now }, reconnect: false };
  }
  const stalled = now - watch.lastProgress;
  const due = stalled >= STALL_MS && now - watch.lastAttempt >= RETRY_MS;
  let status = watch.status;
  if (stalled >= NO_SIGNAL_MS) status = 'nosignal';
  else if (stalled >= STALL_MS) status = 'reconnecting';
  return {
    watch: { ...watch, status, lastTime: currentTime, lastAttempt: due ? now : watch.lastAttempt },
    reconnect: due && currentTime === watch.lastTime,
  };
}
