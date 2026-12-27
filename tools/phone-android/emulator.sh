#!/bin/sh
# Our own Android emulator, made by writing its two files: this Mac has no Java,
# so avdmanager doesn't run. Other people's devices are never touched.
#
#   tools/phone-android/emulator.sh make | start | stop
#
# `start` stays in the foreground until the emulator closes.
set -eu

NAME=office-species-android
PORT=5590
SDK=${ANDROID_HOME:-$HOME/Library/Android/sdk}
AVD=$HOME/.android/avd
IMAGE=system-images/android-35/google_apis_playstore/arm64-v8a/

make_device() {
  [ -f "$AVD/$NAME.ini" ] && return 0
  mkdir -p "$AVD/$NAME.avd"
  cat > "$AVD/$NAME.ini" <<EOF
avd.ini.encoding=UTF-8
path=$AVD/$NAME.avd
path.rel=avd/$NAME.avd
target=android-35
EOF
  cat > "$AVD/$NAME.avd/config.ini" <<EOF
avd.ini.encoding=UTF-8
PlayStore.enabled=yes
abi.type=arm64-v8a
hw.cpu.arch=arm64
hw.cpu.ncore=4
hw.ramSize=2048
hw.lcd.width=1080
hw.lcd.height=2400
hw.lcd.density=420
hw.keyboard=yes
hw.gpu.enabled=yes
hw.gpu.mode=host
hw.camera.back=virtualscene
disk.dataPartition.size=6G
image.sysdir.1=$IMAGE
tag.id=google_apis_playstore
tag.display=Google Play
target=android-35
EOF
}

case ${1:-} in
  make) make_device ;;
  start) make_device; exec "$SDK/emulator/emulator" -avd "$NAME" -port "$PORT" -no-boot-anim -no-window -no-audio -no-snapshot-save ;;
  stop) adb -s "emulator-$PORT" emu kill ;;
  *) echo "Usage: $0 make | start | stop" >&2; exit 2 ;;
esac
