# Frame install

A frame is a Raspberry Pi behind a TV that runs this dashboard as a photo frame: photos
from one iCloud shared album, the clock and date, the weather and birthdays. There is no
touch and no keyboard, and the Pi is managed over SSH. With `calendars: []` in `config.js`
the kiosk hides the events panel and the month view. Add a feed later and restart the
service, and the panel comes back. No code change is needed.

The installer expects Raspberry Pi OS / Debian with apt, a labwc (Wayland) desktop with
autologin, and a desktop user with passwordless sudo.

## Install

From the Mac, copy the app to the Pi (`config.js` is never copied):

```bash
rsync -av --exclude=config.js --exclude='config.js.bak*' --exclude=node_modules \
  --exclude=.git --exclude=.worktrees \
  /Users/thomazdesouza/Documents/Projects/coffee-display/ \
  <user>@<frame-host>:~/family-display/
```

On the Pi, as the desktop user:

```bash
cd ~/family-display
cp frame/config.frame.example.js config.js   # then fill in album, weather, birthdays
bash frame/install.sh --disable <old-kiosk-script> --landscape
sudo reboot
```

- `--disable <substring>` comments out every line of the labwc autostart file and of the
  user crontab that contains the substring. Use it for an older kiosk's launcher, its
  screen scripts and its cron jobs. Repeat it for each substring.
- `--landscape` sets every `transform <x>` in `~/.config/kanshi/config` to
  `transform normal`.

The clock uses the Pi's time zone: `sudo timedatectl set-timezone <Area/City>`.

The installer checks everything first and changes nothing if a check fails. It starts the
server and checks that it answers before it touches the autostart file, the crontab or
kanshi, so a failed run leaves the old kiosk in place. Running it again is safe.

## Update

Run the same rsync, then on the Pi:

```bash
systemctl --user restart family-display   # after a server.js change
bash ~/family-display/frame/install.sh     # after a package.json change (also restarts)
```

A CSS or JS change shows up at the next 04:00 Chromium restart, or now with `pkill -x chromium`.

## Check

```bash
systemctl --user status family-display
journalctl --user -u family-display -n 50
curl -s localhost:3000/api/calendar   # {"events":[],"failed":[],"unconfigured":true}
crontab -l; cat ~/.config/labwc/autostart
```

## Uninstall

```bash
bash ~/family-display/frame/uninstall.sh
sudo reboot
```

It restores the three backups, removes the launcher and its lines, and stops and disables
the service. It leaves Node, lingering and the app folder in place.

## What the installer changes on the Pi

| What | Where | Undo |
|------|-------|------|
| `nodejs` and `npm` from apt, only if Node 20+ is missing | system | not undone |
| Runtime dependencies (`npm ci --omit=dev`, no puppeteer) | `~/family-display/node_modules` | not undone |
| Systemd user service for `server.js`, restarts on failure | `~/.config/systemd/user/family-display.service` | removed |
| Lingering, so the service starts at boot | `loginctl enable-linger` | not undone |
| Kiosk launcher: waits for the server, starts Chromium, restarts it when it exits | `~/.local/share/family-display-frame/family-display-frame.sh` | removed |
| Launcher line added, `--disable` lines commented out | `~/.config/labwc/autostart` | restored from backup |
| Daily Chromium restart at 04:00, `--disable` lines commented out | user crontab | restored from backup |
| `--landscape`: every `transform` set to `normal` | `~/.config/kanshi/config` | restored from backup |

The backups are made once, on the first run, in `~/.local/share/family-display-frame/`
(`labwc-autostart.bak`, `crontab.bak`, `kanshi-config.bak`).
