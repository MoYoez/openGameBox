#!/bin/sh
set -eu

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) echo "This installer requires macOS or Linux." >&2; exit 1 ;;
esac
case "$(uname -m)" in
  x86_64) arch=amd64 ;;
  arm64|aarch64) arch=arm64 ;;
  *) echo "The runner requires x64 or ARM64." >&2; exit 1 ;;
esac

bin="$HOME/.opengamebox/bin"
target="$os-$arch"
package="opengamebox-runner-$target.tar.gz"
(
  tmp=$(mktemp -d)
  trap 'rm -f "$tmp/runner.zip" "$tmp/$package" "$tmp/opengamebox-runner"; rmdir "$tmp"' EXIT
  case "$1" in
    --release)
      url="https://github.com/MoYoez/openGameBox/releases/download/$2/$package"
      archive="$tmp/$package" ;;
    --run)
      url="https://nightly.link/MoYoez/openGameBox/actions/runs/$2/runner-$target.zip"
      archive="$tmp/runner.zip" ;;
    *) echo "Expected --release or --run." >&2; exit 1 ;;
  esac
  if ! curl -fsSL "$url" -o "$archive"; then
    echo "Runner download failed: $url. Registration has not started." >&2
    exit 1
  fi
  if [ "$1" = --run ]; then
    unzip -q "$archive" "$package" -d "$tmp"
  fi
  tar -xzf "$tmp/$package" -C "$tmp" opengamebox-runner
  mkdir -p "$bin"
  mv "$tmp/opengamebox-runner" "$bin/"
)

shift 2
"$bin/opengamebox-runner" register "$@"
exec "$bin/opengamebox-runner" run
