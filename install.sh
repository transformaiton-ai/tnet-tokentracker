#!/usr/bin/env bash
# Installer for TNet tools: free desktop apps from Transformaiton.net (macOS and Linux).
# Every TNet tool ships this same script; only REPO below changes.
#
# What it does, and nothing else:
#   1. Downloads the app runtime (Electron, from Electron's official GitHub releases) the first
#      time, into ~/.transformaiton/runtime, and checks its SHA-256 checksum. Every TNet tool
#      shares it, so later tools install in seconds.
#   2. Copies this tool into ~/.transformaiton/apps/<tool>.
#   3. macOS: adds the app to ~/Applications with a link on the Desktop. Linux: adds a menu entry
#      and a Desktop launcher. Then opens the tool.
# No admin rights needed. No tracking: nothing about you or your computer is sent anywhere.
#
#   Install or update:  bash install.sh
#   Remove:             bash install.sh --uninstall
#   Without git:        curl -fsSL https://raw.githubusercontent.com/transformaiton-ai/<tool>/main/install.sh | bash
set -euo pipefail

REPO="transformaiton-ai/tnet-tokentracker"

UNINSTALL=0
NOLAUNCH=0
for a in "$@"; do
  case "$a" in
    --uninstall) UNINSTALL=1 ;;
    --no-launch) NOLAUNCH=1 ;;
  esac
done

BASE="$HOME/.transformaiton"
TMP="$BASE/tmp"
mkdir -p "$TMP"
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }
fetch() { curl -fL --retry 3 --silent --show-error -o "$2" "$1"; }

# --- 1. the tool's files: this folder, or a fresh download when piped from curl ---------------
SRC=""
HERE="${BASH_SOURCE[0]:-}"
if [ -n "$HERE" ] && [ -f "$(dirname "$HERE")/tnet.json" ]; then
  SRC="$(cd "$(dirname "$HERE")" && pwd)"
else
  NAME_ONLY="${REPO#*/}"
  rm -rf "$TMP/$NAME_ONLY-src"
  mkdir -p "$TMP/$NAME_ONLY-src"
  echo "Downloading $REPO ..."
  curl -fsSL --retry 3 "https://codeload.github.com/$REPO/tar.gz/refs/heads/main" | tar -xz -C "$TMP/$NAME_ONLY-src"
  SRC="$(find "$TMP/$NAME_ONLY-src" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
fi

# tnet.json has one "key": "value" per line, so plain sed reads it (no jq or python needed)
jget() { sed -n "s/^ *\"$1\": *\"\([^\"]*\)\".*/\1/p" "$SRC/tnet.json" | head -n 1; }
ID="$(jget id)"
NAME="$(jget name)"
VERSION="$(jget version)"
EV="$(jget electron)"
APPSUB="$(jget app)"
ICONPNG="$(jget iconPng)"
HELP="$(jget help)"
[ -n "$ID" ] && [ -n "$NAME" ] && [ -n "$EV" ] || die "tnet.json is missing id, name or electron."

case "$(uname -s)" in
  Darwin) PLAT=darwin ;;
  Linux) PLAT=linux ;;
  *) die "This installer is for macOS and Linux. On Windows, run install.ps1." ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) EARCH=arm64 ;;
  x86_64 | amd64) EARCH=x64 ;;
  armv7l) EARCH=armv7l ;;
  *) die "Unsupported processor: $(uname -m)" ;;
esac
RTNAME="electron-v$EV-$PLAT-$EARCH"
RT="$BASE/runtime/$RTNAME"
if [ "$PLAT" = darwin ]; then EXE="$RT/Electron.app/Contents/MacOS/Electron"; else EXE="$RT/electron"; fi
APPDIR="$BASE/apps/$ID"
MAC_APP="$HOME/Applications/$NAME.app"
MAC_AGENT="$HOME/Library/LaunchAgents/net.transformaiton.$ID.plist"
LINUX_MENU="${XDG_DATA_HOME:-$HOME/.local/share}/applications/$ID.desktop"
LINUX_AUTO="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/$ID.desktop"
DESKTOP_DIR="$HOME/Desktop"
if command -v xdg-user-dir >/dev/null 2>&1; then DESKTOP_DIR="$(xdg-user-dir DESKTOP 2>/dev/null || echo "$HOME/Desktop")"; fi

tool_pids() { pgrep -f -- "$APPDIR" 2>/dev/null || true; }
stop_tool() {
  local p
  p="$(tool_pids)"
  if [ -n "$p" ]; then
    kill $p 2>/dev/null || true
    sleep 1.5
    p="$(tool_pids)"
    [ -z "$p" ] || kill -9 $p 2>/dev/null || true
  fi
}

remove_unused_runtimes() {
  local used="" j r
  for j in "$BASE"/apps/*/tnet.json; do
    [ -f "$j" ] || continue
    used="$used electron-v$(sed -n 's/^ *"electron": *"\([^"]*\)".*/\1/p' "$j" | head -n 1)-$PLAT-$EARCH "
  done
  for r in "$BASE"/runtime/*; do
    [ -d "$r" ] || continue
    case "$used" in *" $(basename "$r") "*) ;; *) rm -rf "$r" ;; esac
  done
}

# --- uninstall ----------------------------------------------------------------------------------
if [ "$UNINSTALL" = 1 ]; then
  stop_tool
  if [ "$PLAT" = darwin ]; then
    launchctl unload "$MAC_AGENT" 2>/dev/null || true
    rm -rf "$MAC_APP" "$MAC_AGENT" "$DESKTOP_DIR/$NAME.app"
    DATA="$HOME/Library/Application Support/$NAME"
  else
    rm -f "$LINUX_MENU" "$LINUX_AUTO" "$DESKTOP_DIR/$ID.desktop"
    DATA="${XDG_CONFIG_HOME:-$HOME/.config}/$NAME"
  fi
  rm -rf "$APPDIR"
  remove_unused_runtimes
  if [ -z "$(ls -A "$BASE/apps" 2>/dev/null)" ]; then rm -rf "$BASE"; fi
  echo "$NAME is uninstalled."
  echo "Its settings are still in $DATA. Delete that folder to remove them too."
  exit 0
fi

# --- 2. the runtime (once, shared by every TNet tool) --------------------------------------------
if [ ! -x "$EXE" ]; then
  ZIP="$RTNAME.zip"
  REL="https://github.com/electron/electron/releases/download/v$EV"
  echo "Downloading the app runtime (Electron $EV, about 110 MB, only the first time) ..."
  fetch "$REL/$ZIP" "$TMP/$ZIP"
  fetch "$REL/SHASUMS256.txt" "$TMP/SHASUMS256.txt"
  WANT="$(grep -E "[ *]$ZIP\$" "$TMP/SHASUMS256.txt" | head -n 1 | cut -d ' ' -f 1)"
  if command -v shasum >/dev/null 2>&1; then GOT="$(shasum -a 256 "$TMP/$ZIP" | cut -d ' ' -f 1)"; else GOT="$(sha256sum "$TMP/$ZIP" | cut -d ' ' -f 1)"; fi
  if [ -z "$WANT" ] || [ "$WANT" != "$GOT" ]; then rm -f "$TMP/$ZIP"; die "The runtime download is damaged (checksum mismatch). Run setup again."; fi
  rm -rf "$RT.part"
  mkdir -p "$RT.part"
  if [ "$PLAT" = darwin ]; then
    ditto -x -k "$TMP/$ZIP" "$RT.part"
  elif command -v unzip >/dev/null 2>&1; then
    unzip -q "$TMP/$ZIP" -d "$RT.part"
  else
    python3 -m zipfile -e "$TMP/$ZIP" "$RT.part"
    chmod +x "$RT.part/electron" "$RT.part/chrome_crashpad_handler" 2>/dev/null || true
  fi
  rm -rf "$RT"
  mv "$RT.part" "$RT"
  rm -f "$TMP/$ZIP" "$TMP/SHASUMS256.txt"
fi

# --- 3. the app ------------------------------------------------------------------------------------
WAS_RUNNING=0
[ -z "$(tool_pids)" ] || WAS_RUNNING=1
stop_tool
rm -rf "$APPDIR"
mkdir -p "$APPDIR"
cp -R "$SRC/$APPSUB/." "$APPDIR/"
cp "$SRC/tnet.json" "$SRC/install.sh" "$APPDIR/"
remove_unused_runtimes

# --- 4. launcher, then open it ----------------------------------------------------------------------
if [ "$PLAT" = darwin ]; then
  rm -rf "$MAC_APP"
  mkdir -p "$MAC_APP/Contents/MacOS" "$MAC_APP/Contents/Resources"
  cat >"$MAC_APP/Contents/MacOS/launch" <<EOF
#!/bin/bash
# Opens $NAME with the shared TNet runtime (a new copy of it, so several TNet tools can run at once).
exec /usr/bin/open -n -a "$RT/Electron.app" --args "$APPDIR"
EOF
  chmod +x "$MAC_APP/Contents/MacOS/launch"
  cat >"$MAC_APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>$NAME</string>
<key>CFBundleDisplayName</key><string>$NAME</string>
<key>CFBundleIdentifier</key><string>net.transformaiton.$ID.launcher</string>
<key>CFBundleExecutable</key><string>launch</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>$VERSION</string>
<key>LSUIElement</key><true/>
</dict></plist>
EOF
  PNG="$APPDIR/$ICONPNG"
  if [ -f "$PNG" ] && command -v iconutil >/dev/null 2>&1; then
    SET="$TMP/$ID.iconset"
    rm -rf "$SET"
    mkdir -p "$SET"
    for s in 16 32 128 256 512; do
      sips -z "$s" "$s" "$PNG" --out "$SET/icon_${s}x${s}.png" >/dev/null 2>&1 || true
      sips -z "$((s * 2))" "$((s * 2))" "$PNG" --out "$SET/icon_${s}x${s}@2x.png" >/dev/null 2>&1 || true
    done
    iconutil -c icns "$SET" -o "$MAC_APP/Contents/Resources/icon.icns" 2>/dev/null || true
    rm -rf "$SET"
  fi
  touch "$MAC_APP"
  if [ -d "$DESKTOP_DIR" ]; then ln -sfn "$MAC_APP" "$DESKTOP_DIR/$NAME.app"; fi
  SHORTCUT="$MAC_APP (and on the Desktop)"
  [ "$NOLAUNCH" = 1 ] || open "$MAC_APP"
else
  mkdir -p "$(dirname "$LINUX_MENU")"
  cat >"$LINUX_MENU" <<EOF
[Desktop Entry]
Type=Application
Name=$NAME
Comment=A free tool from Transformaiton.net
Exec="$EXE" "$APPDIR"
Icon=$APPDIR/$ICONPNG
Terminal=false
Categories=Utility;
EOF
  SHORTCUT="$LINUX_MENU"
  if [ -d "$DESKTOP_DIR" ]; then
    cp "$LINUX_MENU" "$DESKTOP_DIR/$ID.desktop"
    chmod +x "$DESKTOP_DIR/$ID.desktop"
    command -v gio >/dev/null 2>&1 && gio set "$DESKTOP_DIR/$ID.desktop" metadata::trusted true 2>/dev/null || true
    SHORTCUT="$DESKTOP_DIR/$ID.desktop"
  fi
  [ "$NOLAUNCH" = 1 ] || (nohup "$EXE" "$APPDIR" >/dev/null 2>&1 &)
fi

RUNNING=0
if [ "$NOLAUNCH" != 1 ]; then
  for _ in $(seq 1 40); do
    sleep 0.5
    if [ -n "$(tool_pids)" ]; then RUNNING=1; break; fi
  done
fi
case "$SRC" in "$TMP"/*) rm -rf "$(dirname "$SRC")" ;; esac

echo ""
if [ "$WAS_RUNNING" = 1 ]; then VERB=updated; else VERB=installed; fi
echo "$NAME $VERSION is $VERB."
echo "  App:      $APPDIR"
echo "  Shortcut: $SHORTCUT"
echo "  Help:     $HELP"
if [ "$NOLAUNCH" = 1 ]; then echo "Not started (--no-launch)."
elif [ "$RUNNING" = 1 ]; then echo "$NAME is running."
else echo "$NAME did not start within 20 seconds. Open it from the Desktop or Applications."; fi
echo ""
echo "Tell the user:"
sed -n '/"afterInstall"/,/\]/p' "$APPDIR/tnet.json" 2>/dev/null | sed -n 's/^ *"\(.*\)",\{0,1\}$/  - \1/p' || true
