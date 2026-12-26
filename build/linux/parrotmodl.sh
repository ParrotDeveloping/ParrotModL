#!/bin/sh
# ParrotModL (Linux) açılış betiği. Ayrıntı: build/linux/electron-builder.js
here="$(dirname "$(readlink -f "$0")")"
flags=""
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = "1" ] ||
   [ "$(cat /proc/sys/kernel/unprivileged_userns_clone 2>/dev/null)" = "0" ] ||
   [ "$(cat /proc/sys/user/max_user_namespaces 2>/dev/null)" = "0" ] ||
   ! unshare -U true 2>/dev/null; then
  flags="--no-sandbox"
fi
exec "$here/parrotmodl-bin" $flags "$@"
