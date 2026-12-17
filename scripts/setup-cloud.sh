#!/bin/sh
# Run on the Ubuntu host as administrator. Supply ONE public key as argument.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run as administrator' >&2; exit 1; }
[ "$#" = 1 ] && printf '%s\n' "$1" | grep -Eq '^ssh-ed25519 [A-Za-z0-9+/]+=*( [a-zA-Z0-9._-]+)?$' || exit 2
[ "$(printf '%s' "$1" | wc -l)" -eq 0 ] || exit 2
key=$(printf '%s\n' "$1" | cut -d ' ' -f1-2)
printf '%s\n' "$key" | ssh-keygen -lf - >/dev/null
user=dsh-xixi
if id "$user" >/dev/null 2>&1; then
  echo 'Existing account. Review it manually before making changes.' >&2
  exit 3
fi
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l
apt-get update
apt-get install -y --no-remove --no-install-recommends xvfb xauth xdotool xterm openbox wmctrl pcmanfm dbus-x11 x11-xserver-utils python3-pil fonts-dejavu-core fonts-noto-cjk
useradd -m -U -s /bin/bash "$user"
install -d -m 700 -o "$user" -g "$user" "/home/$user/.ssh"
printf 'restrict %s dsh-xixi-bot\n' "$key" | install -m 600 -o "$user" -g "$user" /dev/stdin "/home/$user/.ssh/authorized_keys"
if ! command -v google-chrome-stable >/dev/null && ! command -v chromium >/dev/null; then
  echo 'Install Google Chrome or Chromium to enable the browser and desktop viewer.'
fi
echo 'Ready. Use the cloud computer panel to start the private desktop.'
