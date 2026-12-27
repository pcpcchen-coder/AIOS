#!/usr/bin/env bash
# Exercises the Pi terminal kit on any Linux box: every external command except ssh-keygen is a fake
# that records its argv, so nothing touches apt, systemd, the network or a real Mac.
# shellcheck disable=SC2016  # fake command bodies are single-quoted on purpose; they expand when the fake runs
set -euo pipefail

KIT="$(cd "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/.." && pwd)"

if ! command -v ssh-keygen >/dev/null 2>&1; then
  echo "skip - ssh-keygen not installed (apt-get install openssh-client); dry run not executed"
  exit 0
fi

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
FAKEBIN="$WORK/fakebin"
mkdir -p "$FAKEBIN"
export CALLS="$WORK/calls.log"
export FAKE_HOSTKEY_PUB="$WORK/hostkey.pub"
ssh-keygen -q -t ed25519 -N "" -C fake-mac -f "$WORK/hostkey"
HOSTKEY_FP="$(ssh-keygen -lf "$FAKE_HOSTKEY_PUB" -E sha256 | awk '{print $2}')"

fake() {
  local name="$1" body="${2:-exit 0}"
  {
    printf '#!/usr/bin/env bash\n'
    printf 'printf "%%s\\n" "%s $*" >>"$CALLS"\n' "$name"
    printf '%s\n' "$body"
  } >"$FAKEBIN/$name"
  chmod +x "$FAKEBIN/$name"
}

fake sudo 'exec "$@"'
fake apt-get
fake apt-cache
fake id 'case "${1:-}" in -u) echo 1000 ;; -un) echo pi ;; -nG) echo "pi adm video ${FAKE_GROUPS:-gpio}" ;; *) echo "uid=1000(pi) gid=1000(pi)" ;; esac'
fake hostname 'echo raspberrypi'
fake systemctl '
if [[ -n "${FAKE_SYSTEMCTL_FAIL:-}" && "$*" == *"restart aios-kiosk.service"* ]]; then exit 1; fi
if [[ "${1:-} ${2:-}" == "--user is-active" ]]; then
  case "${3:-}" in
    aios-tunnel.service) if [[ -n "${FAKE_TUNNEL_INACTIVE:-}" ]]; then echo inactive; exit 3; fi ;;
    aios-kiosk.service) if [[ -n "${FAKE_KIOSK_INACTIVE:-}" ]]; then echo inactive; exit 3; fi ;;
  esac
  echo active
fi
exit 0'
fake loginctl 'if [[ "${1:-}" == show-user ]]; then echo Linger=no; fi
exit 0'
fake ssh-keyscan '
port=22 host=""
while (($#)); do
  case "$1" in
    -p) port="$2"; shift 2 ;;
    -T | -t) shift 2 ;;
    *) host="$1"; shift ;;
  esac
done
key="$(awk "{print \$1\" \"\$2}" "$FAKE_HOSTKEY_PUB")"
echo "# $host:$port SSH-2.0-OpenSSH_9.8"
if [[ "$port" == 22 ]]; then echo "$host $key"; else echo "[$host]:$port $key"; fi'
fake ssh-copy-id
fake ssh
fake autossh
fake chromium
fake curl '
out="" wfmt="" url=""
while (($#)); do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w) wfmt="$2"; shift 2 ;;
    --max-time) shift 2 ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
if [[ -n "${FAKE_CURL_FAIL:-}" ]]; then
  if [[ -n "$wfmt" ]]; then printf 000; fi
  exit 7
fi
case "$url" in
  */api/settings) body="{\"provider\":\"mock\"}" ;;
  */api/terminal/display*) body="{\"screen\":\"${FAKE_SCREEN:-on}\",\"fresh\":true,\"window\":${FAKE_WINDOW:-null},\"fan\":\"${FAKE_FAN:-auto}\"}" ;;
  */api/terminal/fan) body="{\"ok\":true}" ;;
  *) body="<!doctype html><script></script>" ;;
esac
if [[ -z "$out" || "$out" == - ]]; then printf "%s" "$body"; else printf "%s" "$body" >"$out"; fi
if [[ -n "$wfmt" ]]; then printf 200; fi
exit 0'
fake ss 'if [[ -z "${FAKE_SS_EMPTY:-}" ]]; then echo "LISTEN 0 128 127.0.0.1:8787 0.0.0.0:*"; fi'
fake arecord 'echo "card 2: Device [USB PnP Sound Device], device 0: USB Audio [USB Audio]"'
fake aplay 'echo "card 0: vc4hdmi0 [vc4-hdmi-0], device 0: MAI PCM i2s-hifi-0 [MAI PCM i2s-hifi-0]"
echo "card 2: Device [USB PnP Sound Device], device 0: USB Audio [USB Audio]"'
fake v4l2-ctl 'printf "bcm2835-codec-decode (platform:bcm2835-codec):\n\t/dev/video10\n\t/dev/video11\n\t/dev/video12\n\n"
printf "bcm2835-isp (platform:bcm2835-isp):\n\t/dev/video13\n\t/dev/video14\n\n"
printf "rpivid (platform:rpivid):\n\t/dev/video19\n\t/dev/media0\n\n"
if [[ -z "${FAKE_NO_CAMERA:-}" ]]; then printf "USB Camera (usb-0000:01:00.0-1.2):\n\t/dev/video0\n\t/dev/video1\n"; fi'
fake vcgencmd 'case "${1:-}" in
  measure_temp) echo "temp=${FAKE_TEMP:-48.3}'"'"'C" ;;
  get_throttled) echo "throttled=${FAKE_THROTTLED:-0x0}" ;;
esac'
fake ip 'echo "default via 192.168.1.1 dev wlan0 proto dhcp src 192.168.1.50 metric 600"'
fake timeout 'exec true'
fake udevadm
fake xset
fake wlr-randr 'if (($# == 0)); then printf "HDMI-A-1 \"Fake Monitor\"\n  Enabled: yes\nDSI-1 \"Fake Touch\"\n  Enabled: yes\n"; fi'

export PATH="$FAKEBIN:$PATH"
export USER=pi AIOS_LANG=en LANG=C.UTF-8
unset DISPLAY WAYLAND_DISPLAY AIOS_CHROMIUM AIOS_MAC_USER AIOS_MAC_HOST AIOS_PORT AIOS_SSH_PORT AIOS_MAC_HOSTKEY_SHA256

export AIOS_UDEV_RULE="$WORK/udev/90-aios-backlight.rules"
mkdir -p "$WORK/udev"
export AIOS_BACKLIGHT_DIR="$WORK/no-backlight"
export AIOS_FAN_UDEV_RULE="$WORK/udev/90-aios-fan.rules"
export AIOS_THERMAL_DIR="$WORK/no-thermal"
export AIOS_FAN_MARKER="$WORK/run/aios-fan-forced"
export AIOS_MEMINFO="$WORK/meminfo"
printf 'MemTotal:        3884812 kB\nMemFree:          912345 kB\nMemAvailable:    2734567 kB\n' >"$AIOS_MEMINFO"

checks=0
ok() {
  checks=$((checks + 1))
  printf 'ok - %s\n' "$1"
}
fail() {
  printf 'not ok - %s\n' "$1" >&2
  if [[ -f "$WORK/out" ]]; then sed 's/^/    | /' "$WORK/out" >&2; fi
  exit 1
}
check() {
  local desc="$1"
  shift
  if "$@"; then ok "$desc"; else fail "$desc"; fi
}
called() { grep -qxF -- "$1" "$CALLS"; }
called_matching() { grep -qE -- "$1" "$CALLS"; }
lacks() { ! grep -qE -- "$1" "$2"; }
quiet() { "$@" >"$WORK/out" 2>&1; }
lacks_recursive() {
  local pattern="$1"
  shift
  ! grep -rEl --exclude-dir=tests --exclude='*.md' -- "$pattern" "$@"
}
reset_calls() { : >"$CALLS"; }

use_home() {
  export HOME="$WORK/$1"
  mkdir -p "$HOME"
  CONF="$HOME/.config/aios-terminal"
  SHARE="$HOME/.local/share/aios-terminal"
  UNITS="$HOME/.config/systemd/user"
  AUTOSTART="$HOME/.config/autostart/aios-kiosk.desktop"
  LBIN="$HOME/.local/bin"
}

run_install() {
  AIOS_MAC_USER=alice AIOS_MAC_HOST=mac-mini.local AIOS_MAC_HOSTKEY_SHA256="$1" \
    bash "$KIT/install.sh" --non-interactive >"$WORK/out" 2>&1
}

use_home home
reset_calls
check "install --non-interactive succeeds with the correct host key fingerprint" run_install "$HOSTKEY_FP"
check "config file is mode 600" test "$(stat -c %a "$CONF/terminal.conf" 2>/dev/null || stat -f %Lp "$CONF/terminal.conf")" = 600
for line in AIOS_MAC_USER=alice AIOS_MAC_HOST=mac-mini.local AIOS_PORT=8787 AIOS_SSH_PORT=22; do
  check "config holds $line" grep -qx "$line" "$CONF/terminal.conf"
done
check "ed25519 key pair generated" test -f "$CONF/id_ed25519" -a -f "$CONF/id_ed25519.pub"
check "key comment names this Pi" grep -q ' aios-terminal@raspberrypi$' "$CONF/id_ed25519.pub"
check "dedicated known_hosts holds exactly the scanned host key" \
  test "$(cat "$CONF/known_hosts")" = "mac-mini.local $(awk '{print $1" "$2}' "$FAKE_HOSTKEY_PUB")"
for unit in aios-tunnel.service aios-kiosk.service aios-display.service aios-fan.service; do
  check "unit $unit installed" test -f "$UNITS/$unit"
done
check "autostart desktop entry installed" test -f "$AUTOSTART"
for name in aios-doctor aios-tunnel aios-kiosk aios-session-start aios-display aios-fan; do
  check "symlink ~/.local/bin/$name points at an executable" test -L "$LBIN/$name" -a -x "$LBIN/$name"
done
check "apt-get installs autossh, v4l-utils and chromium" called "apt-get install -y autossh openssh-client v4l-utils alsa-utils curl chromium"
check "ssh-copy-id uses the dedicated known_hosts with strict checking" \
  called "ssh-copy-id -i $CONF/id_ed25519.pub -p 22 -o UserKnownHostsFile=$CONF/known_hosts -o StrictHostKeyChecking=yes alice@mac-mini.local"
check "key login is verified in batch mode" called_matching '^ssh .*-o BatchMode=yes -o IdentitiesOnly=yes alice@mac-mini.local true$'
check "tunnel unit enabled" called "systemctl --user enable aios-tunnel.service"
check "tunnel unit restarted so a re-run applies new settings" called "systemctl --user restart aios-tunnel.service"
check "kiosk unit try-restarted so a re-run applies new settings" called "systemctl --user try-restart aios-kiosk.service"
check "display unit try-restarted so a re-run applies new settings" called "systemctl --user try-restart aios-display.service"
check "backlight udev rule written for the video group" grep -qF 'RUN+="/bin/chgrp video /sys%p/bl_power /sys%p/brightness"' "$AIOS_UDEV_RULE"
check "udev rule applied to existing backlights" called "sudo udevadm trigger --subsystem-match=backlight --action=add"
check "fan udev rule lets the gpio group write only the gpio-fan cur_state" grep -qF 'ATTR{type}=="gpio-fan", ACTION=="add", RUN+="/bin/chgrp gpio /sys%p/cur_state", RUN+="/bin/chmod g+w /sys%p/cur_state"' "$AIOS_FAN_UDEV_RULE"
check "fan udev rule lets the gpio group pick the thermal zone governor" grep -qF 'KERNEL=="thermal_zone*", ACTION=="add", RUN+="/bin/chgrp gpio /sys%p/policy", RUN+="/bin/chmod g+w /sys%p/policy"' "$AIOS_FAN_UDEV_RULE"
check "fan udev rule applied to existing thermal devices" called "sudo udevadm trigger --subsystem-match=thermal --action=add"
check "fan unit enabled (needs no desktop)" called "systemctl --user enable aios-fan.service"
check "fan unit restarted so a re-run hands back and applies new scripts" called "systemctl --user restart aios-fan.service"
check "fan unit hands the fan back whenever it stops" grep -qx 'ExecStopPost=%h/.local/share/aios-terminal/bin/aios-fan --restore' "$UNITS/aios-fan.service"
check "install does not warn about the gpio group when the user is in it" lacks "not in the gpio group" "$WORK/out"
check "display unit is not enabled (started from desktop autostart)" lacks "enable.*aios-display" "$CALLS"
check "user tunnel unit does not depend on the system network-online target" lacks "network-online" "$HOME/.config/systemd/user/aios-tunnel.service"
check "kiosk unit is not enabled (started from desktop autostart)" lacks "enable.*aios-kiosk" "$CALLS"
check "linger enabled through sudo" called "sudo loginctl enable-linger pi"
check "linger marker written" test -f "$CONF/linger-enabled-by-installer"

FAKE_GROUPS=users run_install "$HOSTKEY_FP" || fail "install without the gpio group"
check "install warns honestly when the user is not in the gpio group" grep -q "pi is not in the gpio group" "$WORK/out"
check "re-running install converges" run_install "$HOSTKEY_FP"
check "known_hosts still has a single line" test "$(wc -l <"$CONF/known_hosts")" = 1
check "existing key is kept on re-run" grep -q 'Keeping existing SSH key' "$WORK/out"
check "re-run with the host key already trusted needs no fingerprint" run_install ""

use_home wrongfp
reset_calls
if run_install "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"; then fail "wrong fingerprint was accepted"; fi
ok "wrong host key fingerprint makes install exit non-zero"
check "wrong fingerprint leaves known_hosts unwritten" test ! -e "$CONF/known_hosts"
check "wrong fingerprint never calls ssh-copy-id" lacks "^ssh-copy-id" "$CALLS"
check "fingerprint without SHA256: prefix is accepted" run_install "${HOSTKEY_FP#SHA256:}"

use_home home
forbidden='StrictHostKeyChecking=no|accept-new|use-fake-ui-for-media-stream|use-fake-device-for-media-stream|disable-web-security|unsafely-treat-insecure-origin-as-secure'
check "kit and installed files never weaken host key checking or fake media permissions" \
  lacks_recursive "$forbidden" "$KIT" "$SHARE" "$UNITS" "$AUTOSTART"

reset_calls
check "aios-tunnel runs" "$LBIN/aios-tunnel"
tunnel_call="$(grep '^autossh ' "$CALLS" || true)"
for expected in "-M 0" "-N" "-o ExitOnForwardFailure=yes" "-o ServerAliveInterval=15" "-o ServerAliveCountMax=3" \
  "-o BatchMode=yes" "-o StrictHostKeyChecking=yes" "-o UserKnownHostsFile=$CONF/known_hosts" "-o IdentitiesOnly=yes" \
  "-i $CONF/id_ed25519" "-p 22" "-L 127.0.0.1:8787:127.0.0.1:8787" "alice@mac-mini.local"; do
  check "autossh gets $expected" grep -qF -- " $expected" <<<"$tunnel_call"
done
set_port() { sed "s/^AIOS_PORT=.*/AIOS_PORT=$1/" "$CONF/terminal.conf" >"$WORK/conf.tmp" && cat "$WORK/conf.tmp" >"$CONF/terminal.conf"; }
set_port 8790
reset_calls
"$LBIN/aios-tunnel"
check "AIOS_PORT=8790 forwards the same port on both ends" called_matching '^autossh .* -L 127\.0\.0\.1:8790:127\.0\.0\.1:8790 '
set_port 8787
mv "$CONF/known_hosts" "$CONF/known_hosts.bak"
set +e
"$LBIN/aios-tunnel" >"$WORK/out" 2>&1
status=$?
set -e
mv "$CONF/known_hosts.bak" "$CONF/known_hosts"
check "aios-tunnel exits 2 without a verified host key" test "$status" = 2

reset_calls
check "aios-kiosk launches once the core answers" "$LBIN/aios-kiosk"
kiosk_call="$(grep '^chromium ' "$CALLS" || true)"
for expected in "--kiosk" "--app=http://localhost:8787/?terminal=rpi4" "--autoplay-policy=no-user-gesture-required" \
  "--disable-features=WebRtcPipeWireCamera" "--user-data-dir=$SHARE/chromium-profile" "--no-first-run" "--password-store=basic"; do
  check "chromium gets $expected" grep -qF -- " $expected" <<<"$kiosk_call"
done
check "kiosk probes /api/settings" called_matching '^curl .*http://localhost:8787/api/settings$'
reset_calls
if FAKE_CURL_FAIL=1 AIOS_KIOSK_WAIT_SECONDS=1 "$LBIN/aios-kiosk" >"$WORK/out" 2>&1; then fail "kiosk should give up when the core is down"; fi
ok "aios-kiosk exits non-zero when the core never answers"
check "aios-kiosk never launches chromium while the core is down" lacks "^chromium" "$CALLS"

# DN-3: aios-display (one pass each; AIOS_DISPLAY_ONCE skips the loop and the exit trap).
display_once() { AIOS_DISPLAY_ONCE=1 "$LBIN/aios-display" >"$WORK/out" 2>&1; }
reset_calls
check "aios-display turns HDMI and DSI outputs off with wlr-randr when the core says off" env WAYLAND_DISPLAY=wayland-1 FAKE_SCREEN=off bash -c "$(declare -f display_once); LBIN='$LBIN' WORK='$WORK' display_once"
check "wlr-randr --off for HDMI-A-1" called "wlr-randr --output HDMI-A-1 --off"
check "wlr-randr --off for DSI-1" called "wlr-randr --output DSI-1 --off"
check "aios-display polls the core through the tunnel" called_matching '^curl .*http://localhost:8787/api/terminal/display\?terminal=rpi4$'
reset_calls
check "aios-display keeps the screen on when the core is unreachable" env WAYLAND_DISPLAY=wayland-1 FAKE_CURL_FAIL=1 bash -c "$(declare -f display_once); LBIN='$LBIN' WORK='$WORK' display_once"
check "unreachable core means wlr-randr --on" called "wlr-randr --output HDMI-A-1 --on"
check "unreachable core never turns a screen off" lacks "output [^ ]+ [-][-]off" "$CALLS"
mkdir -p "$WORK/backlight/10-0045"
printf 0 >"$WORK/backlight/10-0045/bl_power"
reset_calls
check "aios-display prefers a writable DSI backlight" env AIOS_BACKLIGHT_DIR="$WORK/backlight" WAYLAND_DISPLAY=wayland-1 FAKE_SCREEN=off bash -c "$(declare -f display_once); LBIN='$LBIN' WORK='$WORK' display_once"
check "backlight bl_power set to 1 (off)" test "$(cat "$WORK/backlight/10-0045/bl_power")" = 1
check "backlight path does not call wlr-randr" lacks "^wlr-randr" "$CALLS"
reset_calls
check "aios-display falls back to xset on X11" env DISPLAY=:0 FAKE_SCREEN=off bash -c "$(declare -f display_once); LBIN='$LBIN' WORK='$WORK' display_once"
check "xset dpms force off" called "xset dpms force off"
check "no display method keeps running without touching the screen" env FAKE_SCREEN=off bash -c "$(declare -f display_once); LBIN='$LBIN' WORK='$WORK' display_once"
check "no display method says the screen stays on" grep -q "the screen stays on" "$WORK/out"
set +e
AIOS_DISPLAY_METHOD=bogus AIOS_DISPLAY_ONCE=1 "$LBIN/aios-display" >"$WORK/out" 2>&1
status=$?
set -e
check "invalid AIOS_DISPLAY_METHOD exits 2" test "$status" = 2

# WIN-1: the settings on this Pi ask for a window or full screen; aios-display saves it and restarts the kiosk once.
rm -f "$CONF/window-mode"
reset_calls
check "aios-display with no window request leaves the mode alone" bash -c "$(declare -f display_once); LBIN='$LBIN' WORK='$WORK' display_once"
check "no window request, no kiosk restart" lacks "restart aios-kiosk.service" "$CALLS"
check "no window request, no mode file" test ! -e "$CONF/window-mode"
reset_calls
check "aios-display applies a window request" env FAKE_WINDOW='"window"' bash -c "$(declare -f display_once); LBIN='$LBIN' WORK='$WORK' display_once"
check "window request saved" test "$(cat "$CONF/window-mode")" = window
check "window request restarts the kiosk unit" called "systemctl --user --no-block restart aios-kiosk.service"
reset_calls
check "the same request again does not restart the kiosk" env FAKE_WINDOW='"window"' bash -c "$(declare -f display_once); LBIN='$LBIN' WORK='$WORK' display_once"
check "no second restart" lacks "restart aios-kiosk.service" "$CALLS"
reset_calls
check "aios-kiosk in window mode" "$LBIN/aios-kiosk"
window_call="$(grep '^chromium ' "$CALLS" || true)"
check "window mode has no --kiosk" bash -c '! grep -qF -- " --kiosk" <<<"$1"' _ "$window_call"
check "window mode opens the page with display=window" grep -qF -- " --app=http://localhost:8787/?terminal=rpi4&display=window" <<<"$window_call"
check "window mode starts maximized" grep -qF -- " --start-maximized" <<<"$window_call"
reset_calls
check "aios-display applies a full-screen request" env FAKE_WINDOW='"kiosk"' bash -c "$(declare -f display_once); LBIN='$LBIN' WORK='$WORK' display_once"
check "full-screen request saved" test "$(cat "$CONF/window-mode")" = kiosk
check "full-screen request restarts the kiosk unit" called "systemctl --user --no-block restart aios-kiosk.service"
reset_calls
check "aios-kiosk back in full screen" "$LBIN/aios-kiosk"
check "full screen has --kiosk again" grep -qF -- " --kiosk" <<<"$(grep '^chromium ' "$CALLS" || true)"
reset_calls
check "a restart that cannot be queued still lets aios-display finish" env FAKE_WINDOW='"window"' FAKE_SYSTEMCTL_FAIL=1 bash -c "$(declare -f display_once); LBIN='$LBIN' WORK='$WORK' display_once"
check "a failed restart puts the saved mode back" test "$(cat "$CONF/window-mode")" = kiosk
rm -f "$CONF/window-mode"

# FAN-1: aios-fan against a fake /sys/class/thermal (one pass each; AIOS_FAN_ONCE skips the loop and the exit trap).
# The fake kernel never reacts, so each check reads the files aios-fan wrote.
make_thermal() { # make_thermal DIR TEMP_MC POLICIES
  local dir="$1"
  rm -rf "$dir"
  mkdir -p "$dir/cooling_device0" "$dir/cooling_device1" "$dir/thermal_zone0"
  printf 'cpufreq-cpu0\n' >"$dir/cooling_device0/type"
  printf '1\n' >"$dir/cooling_device0/cur_state"
  printf 'gpio-fan\n' >"$dir/cooling_device1/type"
  printf '1\n' >"$dir/cooling_device1/max_state"
  printf '1\n' >"$dir/cooling_device1/cur_state"
  printf '%s\n' "$2" >"$dir/thermal_zone0/temp"
  printf 'step_wise\n' >"$dir/thermal_zone0/policy"
  printf '%s\n' "$3" >"$dir/thermal_zone0/available_policies"
  ln -s ../cooling_device0 "$dir/thermal_zone0/cdev0"
  printf '0\n' >"$dir/thermal_zone0/cdev0_trip_point"
  ln -s ../cooling_device1 "$dir/thermal_zone0/cdev1"
  printf '1\n' >"$dir/thermal_zone0/cdev1_trip_point"
  printf '85000\n' >"$dir/thermal_zone0/trip_point_0_temp"
  printf '60000\n' >"$dir/thermal_zone0/trip_point_1_temp"
  printf '10000\n' >"$dir/thermal_zone0/trip_point_1_hyst"
}
TH="$WORK/thermal"
fan_once() { AIOS_THERMAL_DIR="$TH" AIOS_FAN_ONCE=1 "$LBIN/aios-fan" >"$WORK/out" 2>&1; }
fan_state() { tr -d '[:space:]' <"$TH/cooling_device1/cur_state"; }
fan_policy() { tr -d '[:space:]' <"$TH/thermal_zone0/policy"; }
reported() { called_matching "^curl .*--data \{\"terminal\":\"rpi4\",\"state\":\"$1\",\"temp_c\":$2\} http://localhost:8787/api/terminal/fan$"; }

# Decision logic alone (pure function in lib/common.sh).
decide() { bash -c 'source "$1/lib/common.sh"; fan_decide "$2" "$3" "$4"' _ "$KIT" "$@"; }
check "decide: day means auto" test "$(decide auto 52000 "")" = auto
check "decide: night below 75 C means forced_off" test "$(decide off 74999 auto)" = forced_off
check "decide: night at 75 C means thermal" test "$(decide off 75000 forced_off)" = thermal
check "decide: thermal stays on at 65 C (hysteresis)" test "$(decide off 65000 thermal)" = thermal
check "decide: thermal stays on between the thresholds" test "$(decide off 70000 thermal)" = thermal
check "decide: thermal turns off again below 65 C" test "$(decide off 64999 thermal)" = forced_off
check "decide: forced_off between the thresholds stays off" test "$(decide off 70000 forced_off)" = forced_off
check "decide: a fresh start at 70 C keeps the hysteresis (thermal)" test "$(decide off 70000 "")" = thermal
check "decide: a fresh start below 65 C means forced_off" test "$(decide off 64999 "")" = forced_off
check "decide: unknown temperature at night means auto" test "$(decide off "" forced_off)" = auto
check "decide: garbage temperature means auto" test "$(decide off 52.0 forced_off)" = auto
check "decide: option off at 80 C is auto (the kernel decides)" test "$(decide auto 80000 thermal)" = auto

rm -f "$AIOS_FAN_MARKER"
make_thermal "$TH" 52000 "step_wise user_space"
reset_calls
check "aios-fan in the daytime runs" env FAKE_FAN=auto bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "daytime leaves the fan state untouched" test "$(fan_state)" = 1
check "daytime leaves the governor untouched" test "$(fan_policy)" = step_wise
check "daytime writes no marker" test ! -e "$AIOS_FAN_MARKER"
check "daytime never touches the CPU cooling device" test "$(tr -d '[:space:]' <"$TH/cooling_device0/cur_state")" = 1
check "daytime reports auto with the temperature" reported auto 52.0
check "aios-fan polls the core through the tunnel" called_matching '^curl .*http://localhost:8787/api/terminal/display\?terminal=rpi4$'

reset_calls
check "aios-fan at night runs" env FAKE_FAN=off bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "night holds the gpio-fan off" test "$(fan_state)" = 0
check "night switches the fan's zone to the user_space governor" test "$(fan_policy)" = user_space
check "night remembers the governor it replaced" test "$(tr -d '[:space:]' <"$AIOS_FAN_MARKER")" = step_wise
check "night never touches the CPU cooling device" test "$(tr -d '[:space:]' <"$TH/cooling_device0/cur_state")" = 1
check "night reports forced_off with the temperature" reported forced_off 52.0
check "night logs the change" grep -q "Fan: off for the night (52.0 °C)" "$WORK/out"

reset_calls
check "aios-fan --restore after a night pass" quiet env AIOS_THERMAL_DIR="$TH" "$LBIN/aios-fan" --restore
check "restore puts the replaced governor back" test "$(fan_policy)" = step_wise
check "restore at 52 C turns the fan on" test "$(fan_state)" = 1
check "restore removes the marker" test ! -e "$AIOS_FAN_MARKER"
AIOS_THERMAL_DIR="$TH" AIOS_FAN_ONCE=1 FAKE_FAN=off "$LBIN/aios-fan" >/dev/null 2>&1
printf '45000\n' >"$TH/thermal_zone0/temp"
AIOS_THERMAL_DIR="$TH" "$LBIN/aios-fan" --restore >/dev/null 2>&1
check "restore below the kernel trip still turns the fan on (no stale step_wise target; the kernel turns it off)" test "$(fan_state)" = 1
printf '1\n' >"$TH/cooling_device1/cur_state"
AIOS_THERMAL_DIR="$TH" "$LBIN/aios-fan" --restore >/dev/null 2>&1
check "restore without a marker (never held) touches nothing" test "$(fan_state)" = 1

make_thermal "$TH" 52000 "step_wise user_space"
AIOS_THERMAL_DIR="$TH" AIOS_FAN_ONCE=1 FAKE_FAN=off "$LBIN/aios-fan" >/dev/null 2>&1
reset_calls
check "core unreachable after a night pass" env FAKE_CURL_FAIL=1 bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "unreachable core hands the governor back" test "$(fan_policy)" = step_wise
check "unreachable core turns the fan back on (fail safe)" test "$(fan_state)" = 1
check "unreachable core clears the marker" test ! -e "$AIOS_FAN_MARKER"

AIOS_THERMAL_DIR="$TH" AIOS_FAN_ONCE=1 FAKE_FAN=off "$LBIN/aios-fan" >/dev/null 2>&1
reset_calls
check "day after a night pass" env FAKE_FAN=auto bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "day hands the governor back" test "$(fan_policy)" = step_wise
check "day hand-back reports auto" reported auto 52.0

AIOS_THERMAL_DIR="$TH" AIOS_FAN_ONCE=1 FAKE_FAN=off "$LBIN/aios-fan" >/dev/null 2>&1
printf '76000\n' >"$TH/thermal_zone0/temp"
reset_calls
check "night at 76 C" env FAKE_FAN=off bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "76 C turns the fan on (thermal guard)" test "$(fan_state)" = 1
check "76 C keeps holding the zone on user_space (step_wise would stop the fan below its own trip)" test "$(fan_policy)" = user_space
check "76 C keeps the marker with the replaced governor" test "$(tr -d '[:space:]' <"$AIOS_FAN_MARKER")" = step_wise
check "76 C reports thermal" reported thermal 76.0
check "76 C logs the guard" grep -q "Fan: thermal guard, held on until below 65 °C (76.0 °C)" "$WORK/out"
printf '70000\n' >"$TH/thermal_zone0/temp"
reset_calls
check "a restart at 70 C during the guard" env FAKE_FAN=off bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "a restart inside the hysteresis band keeps the fan on" test "$(fan_state)" = 1
check "a restart inside the hysteresis band reports thermal" reported thermal 70.0
printf '60000\n' >"$TH/thermal_zone0/temp"
check "the guard ends below 65 C" env FAKE_FAN=off bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "below 65 C at night the fan is held off again" test "$(fan_state)" = 0
AIOS_THERMAL_DIR="$TH" "$LBIN/aios-fan" --restore >/dev/null 2>&1

make_thermal "$TH" 70000 "step_wise"
printf '0\n' >"$TH/cooling_device1/cur_state"
reset_calls
check "guard without user_space after step_wise stopped the fan" env FAKE_FAN=off bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "guard without user_space re-asserts the fan on" test "$(fan_state)" = 1
check "guard without user_space reports thermal" reported thermal 70.0
AIOS_THERMAL_DIR="$TH" "$LBIN/aios-fan" --restore >/dev/null 2>&1

# Marker before policy: a marker that cannot be written (its parent is a regular file) must not leave user_space set.
make_thermal "$TH" 52000 "step_wise user_space"
: >"$WORK/notadir"
reset_calls
check "night with an unwritable marker still exits 0" env FAKE_FAN=off AIOS_FAN_MARKER="$WORK/notadir/aios-fan-forced" bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "unwritable marker leaves the governor on step_wise" test "$(fan_policy)" = step_wise
check "unwritable marker never holds the fan off" test "$(fan_state)" = 1
check "unwritable marker logs one line" test "$(grep -c "Could not write the marker" "$WORK/out")" = 1
check "unwritable marker reports error" reported error 52.0
rm -f "$WORK/notadir"

# A zone left on user_space with no marker is given back to step_wise in the daytime.
make_thermal "$TH" 52000 "step_wise user_space"
printf 'user_space\n' >"$TH/thermal_zone0/policy"
printf '0\n' >"$TH/cooling_device1/cur_state"
check "day with an orphaned user_space zone" env FAKE_FAN=auto AIOS_KERNEL_CONFIG="$WORK/no-kernel-config" bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "orphaned user_space goes back to step_wise" test "$(fan_policy)" = step_wise
check "orphaned user_space turns the fan on" test "$(fan_state)" = 1
check "orphan recovery logs one line" test "$(grep -c "left on user_space with no marker" "$WORK/out")" = 1
printf 'user_space\n' >"$TH/thermal_zone0/policy"
printf 'CONFIG_THERMAL_DEFAULT_GOV_USER_SPACE=y\n' >"$WORK/kernel-config"
AIOS_THERMAL_DIR="$TH" AIOS_FAN_ONCE=1 FAKE_FAN=auto AIOS_KERNEL_CONFIG="$WORK/kernel-config" "$LBIN/aios-fan" >/dev/null 2>&1
check "user_space as the kernel default is left alone" test "$(fan_policy)" = user_space
printf 'user_space\n' >"$TH/thermal_zone0/available_policies"
AIOS_THERMAL_DIR="$TH" AIOS_FAN_ONCE=1 FAKE_FAN=auto AIOS_KERNEL_CONFIG="$WORK/no-kernel-config" "$LBIN/aios-fan" >/dev/null 2>&1
check "no step_wise on offer leaves user_space alone" test "$(fan_policy)" = user_space

# A write that does not take effect is reported as error and handed back (a directory stands in for a stuck file).
make_thermal "$TH" 52000 "step_wise user_space"
rm -f "$TH/cooling_device1/cur_state"
mkdir "$TH/cooling_device1/cur_state"
reset_calls
check "night with a cur_state that ignores writes" env FAKE_FAN=off bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "an ineffective write reports error, not forced_off" reported error 52.0
check "an ineffective write hands the governor back" test "$(fan_policy)" = step_wise
check "an ineffective write clears the marker" test ! -e "$AIOS_FAN_MARKER"
check "an ineffective write says so" grep -q "did not take effect" "$WORK/out"

make_thermal "$TH" 52000 "step_wise user_space"
rm -f "$TH/thermal_zone0/temp"
printf '1\n' >"$TH/cooling_device1/cur_state"
reset_calls
check "night with an unreadable temperature" env FAKE_FAN=off bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "unknown temperature never holds the fan off" test "$(fan_state)" = 1
check "unknown temperature reports auto with no temperature" reported auto null

make_thermal "$TH" 52000 "step_wise"
reset_calls
check "night on a kernel without the user_space governor" env FAKE_FAN=off bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "without user_space the fan is still held off" test "$(fan_state)" = 0
check "without user_space the governor stays step_wise" test "$(fan_policy)" = step_wise
check "without user_space the marker still records that the fan is held" test -f "$AIOS_FAN_MARKER"
AIOS_THERMAL_DIR="$TH" "$LBIN/aios-fan" --restore >/dev/null 2>&1
check "without user_space restore turns the fan back on" test "$(fan_state)" = 1

rm -rf "$TH"
mkdir -p "$TH/thermal_zone0" "$TH/cooling_device0"
printf 'cpufreq-cpu0\n' >"$TH/cooling_device0/type"
printf '0\n' >"$TH/cooling_device0/cur_state"
printf '48000\n' >"$TH/thermal_zone0/temp"
reset_calls
check "no gpio-fan: aios-fan still runs" env FAKE_FAN=off bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
check "no gpio-fan says so in one honest line" test "$(grep -c "No gpio-fan cooling device found" "$WORK/out")" = 1
check "no gpio-fan touches nothing" test "$(tr -d '[:space:]' <"$TH/cooling_device0/cur_state")" = 0
check "no gpio-fan never asks the core for a decision" lacks "terminal/display" "$CALLS"
check "no gpio-fan reports unavailable with the temperature" reported unavailable 48.0
if ((EUID != 0)); then
  make_thermal "$TH" 52000 "step_wise user_space"
  chmod a-w "$TH/cooling_device1/cur_state"
  reset_calls
  check "read-only cur_state: aios-fan still runs" env FAKE_FAN=off bash -c "$(declare -f fan_once); LBIN='$LBIN' WORK='$WORK' TH='$TH' fan_once"
  check "read-only cur_state names the udev rule" grep -q "not writable (re-run install.sh" "$WORK/out"
  check "read-only cur_state reports error (fan found, not controllable)" reported error 52.0
  check "read-only cur_state leaves the governor alone" test "$(fan_policy)" = step_wise
  chmod u+w "$TH/cooling_device1/cur_state"
else
  echo "skip - running as root; read-only cur_state case not exercised"
fi
set +e
"$LBIN/aios-fan" --bogus >"$WORK/out" 2>&1
status=$?
set -e
check "unknown aios-fan option exits 2" test "$status" = 2
rm -f "$AIOS_FAN_MARKER"

doctor() {
  set +e
  "$LBIN/aios-doctor" >"$WORK/out" 2>&1
  status=$?
  set -e
}
doctor
check "doctor all-healthy exits 0" test "$status" = 0
check "doctor all-healthy prints no FAIL" lacks "^FAIL" "$WORK/out"
check "doctor reports English labels" grep -q '^PASS  SSH tunnel service: ' "$WORK/out"
check "doctor counts only camera nodes, not Pi codec nodes" grep -q '^PASS  cameras: 2 camera video node' "$WORK/out"
check "doctor reports memory total" grep -q '^PASS  memory: 3793 MiB total, 70% available' "$WORK/out"
check "doctor never prints the settings body" lacks provider "$WORK/out"
AIOS_LANG=zh-TW doctor
check "doctor in zh-TW exits 0" test "$status" = 0
check "doctor in zh-TW prints Chinese labels" grep -q '^PASS  SSH 通道服務: ' "$WORK/out"
check "doctor in zh-TW prints a Chinese summary" grep -q '^結果：' "$WORK/out"

FAKE_NO_CAMERA=1 doctor
check "Pi codec nodes alone give a camera WARN" grep -q '^WARN  cameras: ' "$WORK/out"
check "no camera keeps the doctor exit 0" test "$status" = 0
FAKE_THROTTLED=0x50005 doctor
check "throttled=0x50005 fails the doctor" test "$status" = 1
check "throttling FAIL names under-voltage now" grep -q '^FAIL  power and throttling: 0x50005 under-voltage now, throttled now, under-voltage occurred, throttling occurred' "$WORK/out"
FAKE_THROTTLED=0x50000 doctor
check "past-only throttling is a WARN" grep -q '^WARN  power and throttling: 0x50000 under-voltage occurred, throttling occurred$' "$WORK/out"
check "past-only throttling keeps exit 0" test "$status" = 0
FAKE_TUNNEL_INACTIVE=1 doctor
check "inactive tunnel fails the doctor" test "$status" = 1
check "inactive tunnel is a FAIL line" grep -q '^FAIL  SSH tunnel service: aios-tunnel.service inactive' "$WORK/out"
FAKE_TEMP=82.0 doctor
check "82.0C is a FAIL" grep -q '^FAIL  temperature: 82.0' "$WORK/out"
FAKE_TEMP=72.5 doctor
check "72.5C is a WARN" grep -q '^WARN  temperature: 72.5' "$WORK/out"
FAKE_CURL_FAIL=1 doctor
check "core down fails health and page checks" grep -q '^FAIL  Nous core health: GET /api/settings → 000' "$WORK/out"
FAKE_KIOSK_INACTIVE=1 doctor
check "inactive kiosk is only a WARN" grep -q '^WARN  kiosk service: ' "$WORK/out"
check "inactive kiosk keeps exit 0" test "$status" = 0
doctor
check "doctor warns when no screen-off method exists" grep -q '^WARN  night screen off: no DSI backlight, wlr-randr or xset found' "$WORK/out"
WAYLAND_DISPLAY=wayland-1 doctor
check "doctor reports wlr-randr as the screen-off method" grep -q '^PASS  night screen off: wlr-randr, aios-display.service active' "$WORK/out"
check "doctor warns when no gpio-fan exists" bash -c 'AIOS_THERMAL_DIR="$1/no-thermal" "$2/aios-doctor" | grep -q "^WARN  night fan off: no gpio-fan cooling device"' _ "$WORK" "$LBIN"
make_thermal "$TH" 52000 "step_wise user_space"
AIOS_THERMAL_DIR="$TH" doctor
check "doctor reports the gpio-fan and aios-fan.service" grep -q '^PASS  night fan off: gpio-fan, aios-fan.service active' "$WORK/out"
mv "$FAKEBIN/vcgencmd" "$WORK/vcgencmd.off"
if command -v vcgencmd >/dev/null 2>&1; then
  echo "skip - a real vcgencmd is on PATH; missing-vcgencmd case not exercised"
else
  doctor
  check "missing vcgencmd gives SKIP lines" grep -q '^SKIP  temperature: vcgencmd command not found' "$WORK/out"
  check "missing vcgencmd does not crash the doctor" test "$status" = 0
fi
mv "$WORK/vcgencmd.off" "$FAKEBIN/vcgencmd"
mv "$CONF/terminal.conf" "$CONF/terminal.conf.bak"
doctor
mv "$CONF/terminal.conf.bak" "$CONF/terminal.conf"
check "missing config fails the doctor" test "$status" = 1
check "missing config skips dependent checks" grep -q '^SKIP  Nous core health: config invalid' "$WORK/out"
printf 'AIOS_MAC_USER=alice\nAIOS_MAC_HOST=%s\n' "\$(touch $WORK/pwned)" >"$WORK/evil.conf"
cp "$CONF/terminal.conf" "$WORK/good.conf"
cp "$WORK/evil.conf" "$CONF/terminal.conf"
doctor
cp "$WORK/good.conf" "$CONF/terminal.conf"
check "config with shell syntax is rejected, not executed" test "$status" = 1 -a ! -e "$WORK/pwned"

reset_calls
check "uninstall succeeds" quiet bash "$KIT/uninstall.sh"
check "uninstall removes units" test ! -e "$UNITS/aios-tunnel.service" -a ! -e "$UNITS/aios-kiosk.service"
check "uninstall removes the autostart entry" test ! -e "$AUTOSTART"
check "uninstall removes the display unit" test ! -e "$UNITS/aios-display.service"
check "uninstall removes the backlight udev rule" test ! -e "$AIOS_UDEV_RULE"
check "uninstall removes the fan udev rule" test ! -e "$AIOS_FAN_UDEV_RULE"
check "uninstall removes the fan unit" test ! -e "$UNITS/aios-fan.service"
check "uninstall stops the fan unit (its ExecStopPost hands the fan back)" called_matching '^systemctl --user disable --now .*aios-fan\.service'
check "uninstall removes the command symlinks" test ! -e "$LBIN/aios-doctor" -a ! -L "$LBIN/aios-tunnel"
check "uninstall removes installed scripts" test ! -e "$SHARE/bin" -a ! -e "$SHARE/lib"
check "uninstall disables linger it enabled" called "sudo loginctl disable-linger pi"
check "uninstall removes the linger marker" test ! -e "$CONF/linger-enabled-by-installer"
check "uninstall keeps config and key without --purge" test -f "$CONF/terminal.conf" -a -f "$CONF/id_ed25519"
check "uninstall prints the Mac authorized_keys cleanup by key body" grep -qF "\\|$(awk '{print $2}' "$CONF/id_ed25519.pub")|d" "$WORK/out"
check "uninstall never runs apt" lacks "^apt-get" "$CALLS"
reset_calls
check "re-running uninstall succeeds" quiet bash "$KIT/uninstall.sh"
check "re-run does not touch linger again" lacks "disable-linger" "$CALLS"
check "uninstall --purge succeeds" quiet bash "$KIT/uninstall.sh" --purge
check "--purge removes the config directory" test ! -e "$CONF"
check "re-running uninstall --purge succeeds" quiet bash "$KIT/uninstall.sh" --purge

if command -v shellcheck >/dev/null 2>&1; then
  check "shellcheck -x is clean" shellcheck -x "$KIT"/bin/* "$KIT"/lib/*.sh "$KIT/install.sh" "$KIT/uninstall.sh" "$KIT/tests/dry-run.sh"
else
  echo "skip - shellcheck not installed"
fi

echo "PASS: $checks checks"
