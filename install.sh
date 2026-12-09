#!/bin/sh
# Installs the cliproxyui binary from the rolling edge release:
#
#   curl -fsSL https://raw.githubusercontent.com/wynn-dev/cliproxyapi-console/main/install.sh | sh
#
# It downloads the build for this system, checks it against the release's SHA256SUMS and puts it in
# ~/.local/bin, or $CPA_CONSOLE_INSTALL_DIR. No sudo needed. Running it again updates the binary there;
# a console installed as a service updates itself from its UI. $CPA_CONSOLE_DOWNLOAD_URL replaces the
# release URL, for a mirror.
set -eu

repo="wynn-dev/cliproxyapi-console"
base="${CPA_CONSOLE_DOWNLOAD_URL:-https://github.com/$repo/releases/download/edge}"
dir="${CPA_CONSOLE_INSTALL_DIR:-$HOME/.local/bin}"

fail() {
  echo "cliproxyui install: $*" >&2
  exit 1
}

case "$(uname -s)" in
  Linux) os=linux ;;
  Darwin) os=darwin ;;
  *) fail "no build for $(uname -s); cliproxyui runs on Linux and macOS" ;;
esac
case "$(uname -m)" in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) fail "no build for $(uname -m); cliproxyui runs on x64 and arm64" ;;
esac
# Under Rosetta, take the native build.
if [ "$os" = darwin ] && [ "$arch" = x64 ] && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
  arch=arm64
fi
asset="cliproxyui-$os-$arch.gz"

if command -v curl >/dev/null 2>&1; then
  fetch() { curl -fsSL --retry 3 -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  fetch() { wget -q -O "$2" "$1"; }
else
  fail "needs curl or wget"
fi
if command -v sha256sum >/dev/null 2>&1; then
  sha256() { sha256sum "$1" | cut -d' ' -f1; }
elif command -v shasum >/dev/null 2>&1; then
  sha256() { shasum -a 256 "$1" | cut -d' ' -f1; }
else
  fail "needs sha256sum or shasum to check the download"
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT INT TERM

echo "Downloading cliproxyui for $os/$arch…"
fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || fail "could not download $base/SHA256SUMS"
fetch "$base/$asset" "$tmp/$asset" || fail "could not download $base/$asset"

expected="$(awk -v f="$asset" '$2 == f || $2 == "*" f { print $1 }' "$tmp/SHA256SUMS")"
[ -n "$expected" ] || fail "SHA256SUMS lists no $asset"
actual="$(sha256 "$tmp/$asset")"
# The release is replaced file by file on every build, so a download during a publish can mix two builds.
[ "$actual" = "$expected" ] || fail "$asset does not match SHA256SUMS (a new build may be publishing; try again in a minute)"

gunzip "$tmp/$asset"
chmod 755 "$tmp/cliproxyui-$os-$arch"
version="$("$tmp/cliproxyui-$os-$arch" --version)" || fail "the downloaded binary does not run on this system"

mkdir -p "$dir"
# Renamed into place, so a running cliproxyui keeps its file and the next start gets the new one.
cp "$tmp/cliproxyui-$os-$arch" "$dir/.cliproxyui.new"
mv -f "$dir/.cliproxyui.new" "$dir/cliproxyui"
echo "Installed cliproxyui $version to $dir/cliproxyui"

case ":$PATH:" in
  *":$dir:"*) bin=cliproxyui ;;
  *)
    bin="$dir/cliproxyui"
    echo
    echo "$dir is not on your PATH. Add it, e.g. in your shell's profile:"
    echo "  export PATH=\"$dir:\$PATH\""
    ;;
esac
echo
echo "Start the console:               $bin"
echo "Or keep it running as a service: $bin service install"
