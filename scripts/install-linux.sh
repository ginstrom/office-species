#!/usr/bin/env bash
# Installs the latest release of Office Species on x64 Linux. Debian and Ubuntu
# get the .deb; everything else gets the AppImage, in ~/.local/bin. Run it again
# to update.
set -euo pipefail

releases=https://github.com/ginstrom/office-species/releases

fail() {
  echo "office-species: $*" >&2
  exit 1
}

# All in one function, so a download that's cut off runs nothing.
main() {
  [ "$(uname -s)" = Linux ] || fail "this script is for Linux. See $releases/latest"
  [ "$(uname -m)" = x86_64 ] || fail "there's only an x64 package, and this machine is $(uname -m)"

  local latest version package
  latest=$(curl -fsSL -o /dev/null -w '%{url_effective}' "$releases/latest")
  version=${latest##*/v}
  [ "$version" != "$latest" ] || fail "couldn't find the latest release"

  if command -v apt-get > /dev/null && command -v dpkg > /dev/null; then
    package=Office-Species-$version-linux-amd64.deb
  else
    package=Office-Species-$version-linux-x86_64.AppImage
  fi

  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT
  chmod 755 "$work" # apt reads the .deb as its own user

  echo "Downloading $package"
  curl -fL --progress-bar -o "$work/$package" "$releases/download/v$version/$package"
  curl -fsSL -o "$work/SHA256SUMS.txt" "$releases/download/v$version/SHA256SUMS.txt"
  (cd "$work" && grep -F "  $package" SHA256SUMS.txt | sha256sum -c -) || fail "the download doesn't match its checksum"

  if [ "${package##*.}" = deb ]; then
    local sudo=
    [ "$(id -u)" = 0 ] || sudo=sudo
    $sudo apt-get update
    $sudo apt-get install -y "$work/$package"
    echo "Installed Office Species $version. Run: office-species"
  else
    local bin=$HOME/.local/bin apps=${XDG_DATA_HOME:-$HOME/.local/share}/applications
    mkdir -p "$bin" "$apps"
    install -m 755 "$work/$package" "$bin/office-species"
    cat > "$apps/office-species.desktop" << EOF
[Desktop Entry]
Type=Application
Name=Office Species
Exec="$bin/office-species" %U
Terminal=false
Categories=Development;
MimeType=x-scheme-handler/officespecies;
EOF
    echo "Installed Office Species $version in $bin/office-species"
    case ":$PATH:" in
      *":$bin:"*) ;;
      *) echo "$bin isn't on your PATH, so run it by its full name." ;;
    esac
    echo "If it asks for libfuse.so.2, install your system's fuse2 package."
  fi
}

main
