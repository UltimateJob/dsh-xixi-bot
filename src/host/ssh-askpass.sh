#!/bin/sh
# OpenSSH reads this process's stdout directly. No shell variable stores the password.
case "$1" in
  *password:*|*Password:*) ;;
  *) exit 1 ;;
esac
exec /usr/bin/osascript - "$1" <<'APPLESCRIPT'
on run argv
  set titleText to "DSH Xixi Bot · SSH"
  set promptText to "Connect once and add the dedicated SSH public key?" & return & item 1 of argv
  set answer to display dialog promptText with title titleText default answer "" with hidden answer buttons {"Cancel", "Connect"} default button "Connect" cancel button "Cancel"
  return text returned of answer
end run
APPLESCRIPT
