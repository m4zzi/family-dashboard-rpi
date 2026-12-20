#!/usr/bin/env bash
# Undo frame/install.sh: restore the labwc autostart, the user crontab and the
# kanshi config from the install's backups, remove the kiosk launcher, and stop
# and disable the display service. Leaves Node, lingering and the app folder.
# Run as the desktop user: bash frame/uninstall.sh. It does not reboot.
set -u

# ── Names shared with install.sh ─────────────────────────────────────────────
CONFIG_HOME=${XDG_CONFIG_HOME:-$HOME/.config}
STATE_DIR=${XDG_DATA_HOME:-$HOME/.local/share}/family-display-frame
MARK=family-display-frame
LAUNCHER=$STATE_DIR/$MARK.sh
AUTOSTART=$CONFIG_HOME/labwc/autostart
KANSHI=$CONFIG_HOME/kanshi/config
UNIT=family-display.service
UNIT_FILE=$CONFIG_HOME/systemd/user/$UNIT
AUTOSTART_BAK=$STATE_DIR/labwc-autostart.bak
CRONTAB_BAK=$STATE_DIR/crontab.bak
KANSHI_BAK=$STATE_DIR/kanshi-config.bak

if [ "$(id -u)" -eq 0 ]; then echo "Run as the desktop user, not root. Nothing was changed." >&2; exit 1; fi
if [ -z "${XDG_RUNTIME_DIR:-}" ] && [ -d "/run/user/$(id -u)" ]; then
  export XDG_RUNTIME_DIR="/run/user/$(id -u)"
fi
status=0

# Drops our own lines and un-comments the lines install.sh disabled.
strip_ours() {
  grep -vF "$MARK: photo frame kiosk" | grep -vF "$MARK: daily Chromium restart" | grep -vF "$LAUNCHER" |
    sed "s/^# disabled by $MARK: //"
}

# ── Service ──────────────────────────────────────────────────────────────────
if [ -e "$UNIT_FILE" ]; then
  systemctl --user disable --now --quiet "$UNIT" && echo "Stopped and disabled $UNIT" || status=1
  rm -f "$UNIT_FILE" && echo "Removed $UNIT_FILE"
  systemctl --user daemon-reload || status=1
else
  echo "No service file at $UNIT_FILE"
fi

# ── labwc autostart ──────────────────────────────────────────────────────────
if [ -e "$AUTOSTART_BAK" ]; then
  cat "$AUTOSTART_BAK" > "$AUTOSTART" && rm -f "$AUTOSTART_BAK" &&
    echo "Restored $AUTOSTART from the backup" || status=1
elif [ -f "$AUTOSTART" ] && grep -qF "$MARK" "$AUTOSTART"; then
  tmp=$(mktemp) && strip_ours < "$AUTOSTART" > "$tmp" && cat "$tmp" > "$AUTOSTART" &&
    echo "No backup: removed the frame lines from $AUTOSTART" || status=1
  rm -f "${tmp:-}"
else
  echo "labwc autostart has no frame lines"
fi

# ── User crontab ─────────────────────────────────────────────────────────────
if [ -e "$CRONTAB_BAK" ]; then
  # An empty backup means there was no crontab before the install.
  if [ -s "$CRONTAB_BAK" ]; then crontab "$CRONTAB_BAK"; else crontab -r 2>/dev/null || true; fi &&
    rm -f "$CRONTAB_BAK" && echo "Restored the user crontab from the backup" || status=1
else
  tmp=$(mktemp) || exit 1
  if crontab -l > "$tmp" 2>/dev/null && grep -qF "$MARK" "$tmp"; then
    strip_ours < "$tmp" | crontab - && echo "No backup: removed the frame lines from the user crontab" || status=1
  else
    echo "User crontab has no frame lines"
  fi
  rm -f "$tmp"
fi

# ── kanshi config ────────────────────────────────────────────────────────────
if [ -e "$KANSHI_BAK" ]; then
  cat "$KANSHI_BAK" > "$KANSHI" && rm -f "$KANSHI_BAK" &&
    echo "Restored $KANSHI from the backup" || status=1
else
  echo "kanshi config was not changed by the install"
fi

# ── Launcher ─────────────────────────────────────────────────────────────────
if [ -e "$LAUNCHER" ]; then rm -f "$LAUNCHER" && echo "Removed $LAUNCHER"; fi
rmdir "$STATE_DIR" 2>/dev/null || true

echo
if [ "$status" -eq 0 ]; then
  echo "Done. The previous setup comes back at the next boot: sudo reboot"
else
  echo "Some steps failed (see above). Backups that were not restored are still in $STATE_DIR." >&2
fi
echo "Node, lingering and $(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd) were left in place."
exit "$status"
