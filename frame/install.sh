#!/usr/bin/env bash
# Set up this Raspberry Pi as a frame: the display server runs as a systemd
# user service and Chromium shows it full screen on the TV after every boot.
# Run it as the desktop user, from the app folder copied to the Pi:
#   bash frame/install.sh [--disable <substring>]... [--landscape]
# Safe to run again. It does not reboot. See frame/README.md.
set -u

usage() {
  cat <<'EOF'
Usage: bash frame/install.sh [--disable <substring>]... [--landscape]

  --disable <substring>  Comment out every line of the labwc autostart file and
                         of the user crontab that contains <substring> (for an
                         older kiosk). Repeat for several substrings.
  --landscape            Set every "transform <x>" in the kanshi config to
                         "transform normal".
EOF
}

# ── Names shared with uninstall.sh ───────────────────────────────────────────
APP_DIR=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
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

# ── Arguments ────────────────────────────────────────────────────────────────
disable=()
landscape=0
while [ $# -gt 0 ]; do
  case "$1" in
    --disable)
      if [ $# -lt 2 ] || [ -z "$2" ]; then echo "--disable needs a non-empty substring" >&2; exit 2; fi
      disable+=("$2"); shift 2 ;;
    --landscape) landscape=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 2 ;;
  esac
done

# systemctl --user over SSH needs the user's runtime dir.
if [ -z "${XDG_RUNTIME_DIR:-}" ] && [ -d "/run/user/$(id -u)" ]; then
  export XDG_RUNTIME_DIR="/run/user/$(id -u)"
fi

node_major() {
  command -v node >/dev/null 2>&1 || { echo 0; return; }
  node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0
}

# Prints the port from config.js, or nothing if config.js does not load.
config_port() {
  node -e '
    const c = require(process.argv[1]);
    if (Number.isInteger(c.port) && c.port > 0) console.log(c.port);
  ' "$APP_DIR/config.js" 2>/dev/null
}

# Fails if the port is taken by something other than our service.
port_check() {
  if [ -n "$(ss -Hltn "sport = :$1" 2>/dev/null)" ] && ! systemctl --user is-active --quiet "$UNIT"; then
    echo "Port $1 is already in use by another program. Stop it or set another port in config.js." >&2
    return 1
  fi
}

# ── Preconditions: nothing is changed unless all of them hold ────────────────
problems=()
[ "$(id -u)" -ne 0 ] || problems+=("Run as the desktop user, not root (the script uses sudo where it needs to).")
{ [ -f /etc/debian_version ] && command -v apt-get >/dev/null 2>&1; } || problems+=("This is not Debian with apt.")
[ -f "$AUTOSTART" ] || problems+=("No labwc autostart file at $AUTOSTART.")
[ -f "$APP_DIR/server.js" ] || problems+=("No server.js in $APP_DIR: run the script from the app folder copied to the Pi.")
[ -f "$APP_DIR/package-lock.json" ] || problems+=("No package-lock.json in $APP_DIR.")
if [ ! -f "$APP_DIR/config.js" ]; then
  problems+=("No config.js in $APP_DIR. Make one from the template, fill it in, then run this again:
      cp '$APP_DIR/frame/config.frame.example.js' '$APP_DIR/config.js'")
fi
[ "$landscape" -eq 0 ] || [ -f "$KANSHI" ] || problems+=("--landscape: no kanshi config at $KANSHI.")
CHROMIUM=$(command -v chromium || command -v chromium-browser || true)
[ -n "$CHROMIUM" ] || problems+=("Chromium is not installed (no chromium or chromium-browser).")
PKILL=$(command -v pkill || true)
for tool in curl crontab systemctl loginctl ss awk diff; do
  command -v "$tool" >/dev/null 2>&1 || problems+=("Missing tool: $tool.")
done
[ -n "$PKILL" ] || problems+=("Missing tool: pkill.")
if command -v systemctl >/dev/null 2>&1 && ! systemctl --user show-environment >/dev/null 2>&1; then
  problems+=("Cannot reach the systemd user manager (systemctl --user). Log in as the desktop user over SSH.")
fi

need_node=0
[ "$(node_major)" -ge 20 ] && command -v npm >/dev/null 2>&1 || need_node=1
need_linger=0
[ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" = yes ] || need_linger=1
if [ $((need_node + need_linger)) -gt 0 ] && ! sudo -n true 2>/dev/null; then
  problems+=("Needs passwordless sudo (to install Node with apt or to enable lingering).")
fi

PORT=
if [ "$need_node" -eq 0 ] && [ -f "$APP_DIR/config.js" ]; then
  PORT=$(config_port)
  if [ -z "$PORT" ]; then
    problems+=("config.js does not load, or has no numeric port. Check it with: node -e \"require('$APP_DIR/config.js')\"")
  elif ! port_check "$PORT" 2>/dev/null; then
    problems+=("Port $PORT is already in use by another program. Stop it or set another port in config.js.")
  fi
fi

if [ ${#problems[@]} -gt 0 ]; then
  echo "Nothing was changed:" >&2
  for p in "${problems[@]}"; do echo "  - $p" >&2; done
  exit 1
fi

mkdir -p "$STATE_DIR" "$(dirname "$UNIT_FILE")" || exit 1
echo "Frame install from $APP_DIR"

# ── Node ─────────────────────────────────────────────────────────────────────
if [ "$need_node" -eq 1 ]; then
  echo "Installing nodejs and npm with apt"
  sudo -n apt-get update -q && sudo -n env DEBIAN_FRONTEND=noninteractive apt-get install -y -q nodejs npm || {
    echo "apt failed. Nothing else was changed." >&2; exit 1; }
  if [ "$(node_major)" -lt 20 ]; then
    echo "apt installed Node $(node --version 2>/dev/null), but the app needs Node 20 or later. Nothing else was changed." >&2
    exit 1
  fi
  PORT=$(config_port)
  if [ -z "$PORT" ]; then
    echo "config.js does not load, or has no numeric port. Only Node was installed." >&2; exit 1
  fi
  port_check "$PORT" || { echo "Only Node was installed." >&2; exit 1; }
else
  echo "Node $(node --version) is already installed"
fi
NODE=$(command -v node)

# ── Runtime dependencies (no dev dependencies: no puppeteer download) ───────
cd "$APP_DIR" || exit 1
if npm ls --omit=dev --depth=0 >/dev/null 2>&1; then
  echo "Runtime dependencies are already installed"
else
  echo "Installing runtime dependencies (npm ci --omit=dev)"
  PUPPETEER_SKIP_DOWNLOAD=1 npm ci --omit=dev --no-audit --no-fund || {
    echo "npm ci failed. The autostart, crontab and screen were not changed." >&2; exit 1; }
fi

# ── Service ──────────────────────────────────────────────────────────────────
unit_tmp=$(mktemp) || exit 1
cat > "$unit_tmp" <<EOF
# Written by family-display frame/install.sh; removed by frame/uninstall.sh.
[Unit]
Description=Family display server (frame)
StartLimitIntervalSec=0

[Service]
WorkingDirectory=$APP_DIR
ExecStart="$NODE" "$APP_DIR/server.js"
Environment=NODE_ENV=production
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
EOF
if cmp -s "$unit_tmp" "$UNIT_FILE"; then
  rm -f "$unit_tmp"; echo "Service file unchanged: $UNIT_FILE"
else
  mv "$unit_tmp" "$UNIT_FILE" && chmod 644 "$UNIT_FILE" && echo "Wrote service file: $UNIT_FILE"
fi
systemctl --user daemon-reload && systemctl --user enable --quiet "$UNIT" && systemctl --user restart "$UNIT" || {
  echo "Could not start $UNIT. The autostart, crontab and screen were not changed." >&2; exit 1; }
echo "Enabled and (re)started $UNIT"
if [ "$need_linger" -eq 1 ]; then
  sudo -n loginctl enable-linger "$(id -un)" && echo "Enabled lingering for $(id -un) (the service starts at boot)"
else
  echo "Lingering is already enabled for $(id -un)"
fi

url="http://localhost:$PORT"
up=0
for _ in $(seq 1 30); do
  if curl -fsS -o /dev/null --max-time 2 "$url"; then up=1; break; fi
  sleep 1
done
if [ "$up" -eq 0 ]; then
  echo "The server does not answer at $url. See: journalctl --user -u $UNIT -n 50" >&2
  echo "The autostart, crontab and screen were not changed; the old kiosk still starts at boot." >&2
  exit 1
fi
echo "The server answers at $url"

# ── Kiosk launcher ───────────────────────────────────────────────────────────
launcher_tmp=$(mktemp) || exit 1
cat > "$launcher_tmp" <<EOF
#!/usr/bin/env bash
# Written by family-display frame/install.sh; removed by frame/uninstall.sh.
# Waits for the display server, then shows it full screen in Chromium and
# starts Chromium again whenever it exits (the 04:00 restart, a crash).
set -u
url='$url'
while true; do
  until curl -fsS -o /dev/null --max-time 3 "\$url"; do sleep 2; done
  '$CHROMIUM' --ozone-platform=wayland --kiosk --incognito --noerrdialogs \\
    --disable-infobars --no-first-run --disable-session-crashed-bubble \\
    --password-store=basic --touch-events=enabled --app="\$url"
  sleep 3
done
EOF
if cmp -s "$launcher_tmp" "$LAUNCHER"; then
  rm -f "$launcher_tmp"; echo "Kiosk launcher unchanged: $LAUNCHER"
else
  mv "$launcher_tmp" "$LAUNCHER" && echo "Wrote kiosk launcher: $LAUNCHER"
fi
chmod 755 "$LAUNCHER" || exit 1

# Comments out lines (not comments already, not ours) that contain a --disable substring.
disable_lines() {
  FRAME_DISABLE=$(printf '%s\n' "${disable[@]+"${disable[@]}"}") awk -v mark="$MARK" '
    BEGIN { n = split(ENVIRON["FRAME_DISABLE"], subs, "\n") }
    /^[ \t]*#/ || index($0, mark) { print; next }
    {
      for (i = 1; i <= n; i++)
        if (subs[i] != "" && index($0, subs[i])) { print "# disabled by " mark ": " $0; next }
      print
    }'
}

# show_change <old file> <new file>: prints the lines that differ.
show_change() {
  diff "$1" "$2" | sed -n 's/^< /    - /p; s/^> /    + /p'
}

# ── labwc autostart ──────────────────────────────────────────────────────────
if [ -e "$AUTOSTART_BAK" ]; then
  echo "labwc autostart backup kept from the first run: $AUTOSTART_BAK"
else
  cp -p "$AUTOSTART" "$AUTOSTART_BAK" && echo "Backed up labwc autostart to $AUTOSTART_BAK" || exit 1
fi
auto_tmp=$(mktemp) || exit 1
disable_lines < "$AUTOSTART" > "$auto_tmp" || exit 1
if ! grep -qF "$LAUNCHER" "$auto_tmp"; then
  printf '# %s: photo frame kiosk\n"%s" &\n' "$MARK" "$LAUNCHER" >> "$auto_tmp"
fi
if cmp -s "$auto_tmp" "$AUTOSTART"; then
  echo "labwc autostart unchanged: $AUTOSTART"
else
  echo "Changed labwc autostart $AUTOSTART:"
  show_change "$AUTOSTART" "$auto_tmp"
  cat "$auto_tmp" > "$AUTOSTART" || exit 1
fi
rm -f "$auto_tmp"

# ── User crontab ─────────────────────────────────────────────────────────────
cron_cur=$(mktemp) && cron_new=$(mktemp) || exit 1
crontab -l > "$cron_cur" 2>/dev/null || : > "$cron_cur"
if [ -e "$CRONTAB_BAK" ]; then
  echo "Crontab backup kept from the first run: $CRONTAB_BAK"
else
  cp "$cron_cur" "$CRONTAB_BAK" && echo "Backed up the user crontab to $CRONTAB_BAK" || exit 1
fi
disable_lines < "$cron_cur" > "$cron_new" || exit 1
if ! grep -qF "$MARK: daily Chromium restart" "$cron_new"; then
  printf '0 4 * * * %s -x chromium # %s: daily Chromium restart\n' "$PKILL" "$MARK" >> "$cron_new"
fi
if cmp -s "$cron_new" "$cron_cur"; then
  echo "User crontab unchanged"
else
  echo "Changed the user crontab:"
  show_change "$cron_cur" "$cron_new"
  crontab "$cron_new" || exit 1
fi
rm -f "$cron_cur" "$cron_new"

# ── Screen orientation (kanshi) ──────────────────────────────────────────────
if [ "$landscape" -eq 1 ]; then
  if [ -e "$KANSHI_BAK" ]; then
    echo "kanshi config backup kept from the first run: $KANSHI_BAK"
  else
    cp -p "$KANSHI" "$KANSHI_BAK" && echo "Backed up kanshi config to $KANSHI_BAK" || exit 1
  fi
  kanshi_tmp=$(mktemp) || exit 1
  sed -E 's/(^|[[:space:]])transform[[:space:]]+[^[:space:]{}]+/\1transform normal/g' "$KANSHI" > "$kanshi_tmp" || exit 1
  if cmp -s "$kanshi_tmp" "$KANSHI"; then
    echo "kanshi config unchanged: $KANSHI"
  else
    echo "Changed kanshi config $KANSHI:"
    show_change "$KANSHI" "$kanshi_tmp"
    cat "$kanshi_tmp" > "$KANSHI" || exit 1
  fi
  rm -f "$kanshi_tmp"
fi

echo
echo "Done. Backups are in $STATE_DIR."
echo "The kiosk switches over at the next boot: sudo reboot"
echo "Undo with: bash $APP_DIR/frame/uninstall.sh"
