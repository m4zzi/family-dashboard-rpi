# AGENTS.md — context for Codex & other coding agents

> The Pi runs at the rental on `192.168.2.164`. See the [status banner in `CLAUDE.md`](CLAUDE.md).
>
> **Secrets migration remains open:** the existing application reads `config.js`;
> gitignore is not vault integration. Examples below describe that legacy mechanism.
> Store new credentials in Infisical, never in a file or commit; a runtime-loading
> migration requires separate implementation. See [the runbook](../homelab/docs/infisical.md).

> This is the agent entry point (Codex, Hermes, any non-Claude agent).
> **Read `CLAUDE.md` in this repo first** — it is the source of truth (Pi details,
> API routes, Meural pipeline, touch/scroll internals, known failure modes).

## What this repo is
Family dashboard for a Raspberry Pi kiosk (`m4zzi@192.168.2.164`, `:3000`) — Node/Express
backend + vanilla JS frontend, no build step. Also pushes portrait snapshots to two Netgear
Meural frames (`meural-push.js`). Runbook for frame problems: `MEURAL.md`.

## Deploy (no CI — rsync to the Pi)
```bash
rsync -av --exclude=config.js --exclude='config.js.bak*' --exclude=node_modules \
  --exclude=.git --exclude=.worktrees \
  ~/Documents/Projects/coffee-display/ \
  m4zzi@192.168.2.164:~/family-display/
ssh m4zzi@192.168.2.164 "pm2 restart family-display"
```
- CSS/JS-only changes: rsync + browser refresh is enough; `server.js` changes need the pm2 restart.
- The Pi's `config.js` is the source of truth. Deploys never copy it. Keep `config.js`
  out of Git and use `config.example.js` as the committed template.

## Secrets
Runtime credentials for this service live in the Pi's gitignored `config.js`.
Never hardcode or commit credentials. Use placeholders in committed files.
For the vault procedure, see the [Infisical runbook](../homelab/docs/infisical.md).

## Commit policy
Solo Claude-coded repo (`m4zzi/family-dashboard-rpi`) — commit directly to `main` and push.

## Guardrails / gotchas
- **Do not remove `dns.setDefaultResultOrder('ipv4first')`** at the top of `server.js` and
  `meural-push.js` — the LAN has broken ULA-only IPv6 and Node fetch times out without it.
- **Meural cloud work is nightly-gated on purpose** (22:00 run / manual `resync` arg only).
  Plain runs must only do the local postcard push — any cloud item add/delete kicks the frames
  out of the postcard preview. Do not reintroduce per-run cloud uploads or gallery syncs.
- The baby-cam overlay is kiosk-only by design: it exists only in `index.html`, and
  `meural-push.js` screenshots `/portrait.html`. Don't add camera elements to portrait.
  It is the all-night monitor described in [`CLAUDE.md`](CLAUDE.md).
- Chromium kiosk flags matter: keep `--ozone-platform=wayland` and `--touch-events=enabled`
  in the autostart (title-bar clipping / dead touch without them).
- Scrolling uses the custom `attachDragScroll` pointer-events handler in `app.js` — native CSS
  overflow scroll is unreliable on the Wayland kiosk; don't "simplify" it away.
- For an authorized deployment: verify the current target, rsync → verify on the Pi →
  commit/push under the repository policy. Documentation-only work does not deploy.
