#!/bin/bash
# Paketlenmiş uygulamayı sanal ekranda dener. Kullanım: run.sh <app klasörü>
APP=$(ls "$PWD/$1"/*.AppImage); TAR=$(ls "$PWD/$1"/*.tar.gz); chmod +x "$APP"
mkdir -p shots; export DISPLAY=:77
Xvfb :77 -screen 0 1400x900x24 +extension GLX >/dev/null 2>&1 & XV=$!; sleep 2
acik() { # ad, komut
  "$2" > "log-$1.txt" 2>&1 & sleep 15
  import -window root "shots/$1.png" 2>/dev/null
  echo "[$1] surec: $(pgrep -xc parrotmodl-bin)  bayrak: $(tr '\0' ' ' < /proc/$(pgrep -xo parrotmodl-bin)/cmdline 2>/dev/null | grep -o -- --no-sandbox || echo korumali)"
  pkill -x parrotmodl-bin; sleep 3; grep -viE "dbus|gpu|vaapi|viz|gles|angle" "log-$1.txt" | tail -4
}
echo "userns: apparmor=$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null) libfuse2: $(ldconfig -p | grep -c libfuse.so.2) fusermount: $(command -v fusermount3 fusermount | tr '\n' ' ')"
acik AppImage "$APP"
mkdir -p t && tar -xzf "$TAR" -C t --strip-components=1
echo "eksik kitaplik: $(ldd t/parrotmodl-bin | grep 'not found' | tr -s ' \n\t' ' ' || true)"
acik targz "$PWD/t/parrotmodl"
export LIBGL_ALWAYS_SOFTWARE=1 PARROTMODL_PROBE="$PWD/test/linux/app-check.js" PARROTMODL_PROBE_SHOTS="$PWD/shots"
timeout 1500 "$APP" > probe.log 2>&1
R=$(grep -a '^PROBE_RESULT' probe.log | sed 's/^PROBE_RESULT //')
[ -n "$R" ] && echo "$R" | python3 -m json.tool --no-ensure-ascii || { grep -a PROBE_ probe.log; tail -30 probe.log; }
kill $XV
[ -n "$R" ] && ! echo "$R" | grep -qE '"HATA|"BOS|"ok": false'
