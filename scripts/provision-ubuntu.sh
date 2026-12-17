#!/bin/sh
# Sent over SSH as /bin/sh -s -- '<Ed25519 public key>' '<target user>'.
# Passwords and private keys never enter this script. Only the last step
# changes the account. A repeated run accepts the old setup-cloud.sh key.
set -eu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=l
unset APT_CONFIG GPG_AGENT_INFO GNUPGHOME
cd /

fail() {
  printf 'XIXI_ERROR:%s\n' "$1" >&2
  exit "$1"
}

validate() {
  [ "$#" -eq 2 ] || fail 2
  case "$1" in *'
'*) fail 2 ;; esac
  printf '%s\n' "$1" | grep -Eq '^ssh-ed25519 [A-Za-z0-9+/]{68}( [ -~]*)?$' || fail 2
  key=$(printf '%s\n' "$1" | cut -d ' ' -f1-2)
  printf '%s\n' "$key" | ssh-keygen -lf - >/dev/null 2>&1 || fail 2
  user=$2
  printf '%s\n' "$user" | grep -Eq '^[a-z_][a-z0-9_-]{0,31}$' || fail 2
  case "$user" in root|*'
'*) fail 2 ;; esac
  [ "$(id -u)" = 0 ] || fail 9
  case "${SUDO_USER:-root}" in
    root) [ "$user" = dsh-xixi ] || fail 3 ;;
    *) [ "$user" = "$SUDO_USER" ] && [ "$(id -u "$user")" = "${SUDO_UID:-}" ] || fail 3 ;;
  esac
}

# Both phases check the same invariants. No root process follows a path
# below the target's home. All changes there run as its unprivileged owner.
account() {
  python3 -I - "$1" "$user" "$key" <<'PY'
import fcntl
import hashlib
import os
import pwd
import grp
import stat
import subprocess
import sys

phase, user, key = sys.argv[1:]
dedicated = os.getenv('SUDO_USER', 'root') == 'root'
entry = ('restrict ' + key + ' dsh-xixi-bot').encode()
marker = 'DSH Xixi Bot ' + hashlib.sha256(key.encode()).hexdigest()
home = '/home/' + user


def check(ok):
    if not ok:
        raise SystemExit(3)


def secure(info, uid, directory=False):
    check(info.st_uid == uid and not info.st_mode & 0o022)
    if directory:
        check(stat.S_ISDIR(info.st_mode))
    else:
        check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 4 * 1024 * 1024)


def authorize(folder, reusable):
    try:
        secure(os.stat('authorized_keys', dir_fd=folder, follow_symlinks=False), os.getuid())
    except FileNotFoundError:
        check(reusable)
        if phase == 'check':
            return
    flags = os.O_NOFOLLOW | os.O_NONBLOCK
    flags |= os.O_RDONLY if phase == 'check' else os.O_RDWR | os.O_CREAT | os.O_APPEND
    fd = os.open('authorized_keys', flags, 0o600, dir_fd=folder)
    with os.fdopen(fd, 'rb') as file:
        fcntl.flock(file, fcntl.LOCK_EX | fcntl.LOCK_NB)
        secure(os.fstat(fd), os.getuid())
        data = file.read()
        if entry in data.splitlines():
            return
        # Never add a second, less restricted copy of an existing key.
        check(reusable and key.encode().split()[1] not in data)
        if phase == 'grant':
            line = (b'\n' if data and not data.endswith(b'\n') else b'') + entry + b'\n'
            if os.write(fd, line) != len(line):
                raise SystemExit(7)
            os.fsync(fd)


def configure():
    try:
        record = pwd.getpwnam(user)
    except KeyError:
        check(dedicated and not os.path.lexists(home))
        secure(os.lstat('/home'), 0, True)
        if phase == 'check':
            return
        subprocess.run(['useradd', '-m', '-U', '-d', home, '-s', '/bin/bash',
                        '-c', marker, user], check=True)
        record = pwd.getpwnam(user)
    uid, gid = record.pw_uid, record.pw_gid
    check(1000 <= uid < 65534 and gid != 0 and pwd.getpwuid(uid).pw_name == user)
    check(record.pw_dir == home and record.pw_shell not in ('', '/bin/false', '/usr/sbin/nologin'))
    if dedicated:
        check(grp.getgrgid(gid).gr_name == user and set(os.getgrouplist(user, gid)) == {gid})
    else:
        check(str(uid) == os.environ['SUDO_UID'])
    reusable = not dedicated or record.pw_gecos == marker
    os.setgroups([])
    os.setgid(gid)
    os.setuid(uid)
    os.umask(0o077)
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    base = os.open('/home', flags)
    secure(os.fstat(base), 0, True)
    directory = os.open(user, flags, dir_fd=base)
    secure(os.fstat(directory), uid, True)
    try:
        folder = os.open('.ssh', flags, dir_fd=directory)
    except FileNotFoundError:
        check(reusable)
        if phase == 'check':
            return
        os.mkdir('.ssh', 0o700, dir_fd=directory)
        folder = os.open('.ssh', flags, dir_fd=directory)
    secure(os.fstat(folder), uid, True)
    authorize(folder, reusable)


try:
    configure()
except BlockingIOError:
    sys.exit(8)
except (OSError, KeyError, subprocess.CalledProcessError):
    sys.exit(3 if phase == 'check' else 7)
PY
}

# Use only native browsers that can see Xvfb and the private profile in
# ~/.local/state. Ubuntu's transitional chromium-browser can be a Snap stub.
browser_ready() {
  for browser in google-chrome-stable google-chrome chromium chromium-browser; do
    binary=$(command -v "$browser") || continue
    case "$(readlink -f "$binary")" in /snap/*|/usr/bin/snap) continue ;; esac
    if [ "$browser" = chromium-browser ] && grep -aq '/snap/bin/chromium' "$binary"; then
      continue
    fi
    if timeout 10 "$binary" --version 2>/dev/null | grep -Eq '^(Google Chrome|Chromium) [0-9]'; then
      return 0
    fi
  done
  return 1
}

apt() {
  apt-get -q -o DPkg::Lock::Timeout=120 -o Acquire::Retries=2 "$@"
}

install_packages() {
  missing=''
  for package do
    if [ "$(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null || :)" != installed ]; then
      missing="$missing $package"
    fi
  done
  if [ -n "$missing" ]; then
    apt update || fail 5
    # Only the literal package names supplied by main() are expanded here.
    apt install -y --no-install-recommends --no-remove $missing || fail 5
  fi
}

# Keep Google's bootstrap source and indexes private to this install.
# APT verifies the signed Release, index and .deb hashes before installation.
chrome_install() (
  set -eu
  work=$(mktemp -d /var/tmp/dsh-xixi.XXXXXXXXXX)
  trap 'rm -rf -- "$work"' EXIT
  cd "$work"
  mkdir -m 700 gnupg
  export GNUPGHOME=$work/gnupg
  curl -fsSL --proto '=https' --proto-redir '=https' --max-time 90 --retry 2 \
    https://dl.google.com/linux/linux_signing_key.pub -o signing.pub
  gpg --batch --no-autostart --import signing.pub
  # https://www.google.com/linuxrepositories/
  gpg --batch --export EB4C1BFD4F042F6DDDCCEC917721F63BD38B4796 > chrome.gpg
  test -s chrome.gpg
  printf 'deb [arch=amd64 signed-by=%s/chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main\n' "$work" > chrome.list
  chmod 755 "$work"
  chmod 644 chrome.gpg chrome.list
  mkdir lists
  chrome_apt() {
    apt -o Dir::Etc::sourcelist="$work/chrome.list" -o Dir::Etc::sourceparts=- \
      -o Dir::State::lists="$work/lists" -o Acquire::AllowInsecureRepositories=false \
      -o APT::Get::AllowUnauthenticated=false "$@"
  }
  chrome_apt update
  chrome_apt download google-chrome-stable
  set -- "$work"/google-chrome-stable_*_amd64.deb
  test "$#" = 1
  test -f "$1"
  apt install -y --no-remove --no-install-recommends "$1"
)

main() {
  validate "$@"
  grep -Eq '^ID="?ubuntu"?$' /etc/os-release || fail 4
  exec 9>/run/dsh-xixi-provision.lock
  flock -n 9 || fail 8
  command -v python3 >/dev/null || install_packages python3
  account check || fail "$?"
  need_browser=no
  if ! browser_ready; then
    [ "$(dpkg --print-architecture)" = amd64 ] || fail 4
    need_browser=yes
  fi
  echo XIXI_STAGE:packages
  install_packages xvfb xauth xdotool xclip xterm openbox wmctrl pcmanfm dbus-x11 dbus-daemon \
    x11-xserver-utils python3-pil fonts-dejavu-core fonts-noto-cjk
  echo XIXI_STAGE:browser
  if [ "$need_browser" = yes ]; then
    install_packages ca-certificates curl gpg gpgv
    # An explicit status check keeps errexit active within this subshell.
    set +e
    chrome_install
    status=$?
    set -e
    [ "$status" = 0 ] && browser_ready || fail 6
  fi
  echo XIXI_STAGE:key
  account grant || fail "$?"
}

# Keep apt, gpg and subprocesses from reading the SSH script stream.
main "$@" </dev/null
