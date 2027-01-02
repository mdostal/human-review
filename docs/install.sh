#!/bin/sh
# Installs Human Review for this user, in your own folders, without administrator rights.
#
# Read it before you run it:
#   curl -fsSLo install.sh https://mdostal.github.io/human-review/install.sh
#   less install.sh
#   sh install.sh
#
# What it does:
#   1. Downloads Human Review HR_VERSION from its GitHub release and checks it against HR_SHA256 below.
#   2. If there is no Node 22.18 or later, downloads Node NODE_VERSION from nodejs.org and checks it against the
#      SHA-256 sum below, which is the one nodejs.org publishes.
#   3. Puts them in ~/.human-review/app and ~/.human-review/node, and a small command in ~/.local/bin/human-review.
#   4. Runs `human-review start`, which opens the setup page in your browser. HR_NO_START=1 skips that.
# It changes nothing else. To remove it: delete ~/.human-review and ~/.local/bin/human-review.
set -eu

HR_VERSION="0.4.0"
# Written by scripts/release.mjs. Empty means this version isn't released for the script yet.
HR_SHA256="73d81adee00cb6193c6b4e15e41245f6f1cae0e67de879ff98159fe1e0bf9b31"
NODE_VERSION="24.18.1"

HR_BASE_URL="${HR_BASE_URL:-https://github.com/mdostal/human-review/releases/download/v$HR_VERSION}"
NODE_BASE_URL="${NODE_BASE_URL:-https://nodejs.org/dist/v$NODE_VERSION}"
HR_PREFIX="${HR_PREFIX:-$HOME/.human-review}"
HR_BIN="${HR_BIN:-$HOME/.local/bin}"

say() { printf '%s\n' "$*"; }
fail() { printf 'human-review install: %s\n' "$*" >&2; exit 1; }

node_sum() {
  case "$1" in
    darwin-arm64) echo eb02f7fab96d3d67de40c5ec8566096fcb4c2026728787683ae5a97eb612b941 ;;
    darwin-x64) echo 6fb20fceacbb157c2f95825b80df4a454a0f6d81cdcd7bb81eeae9147e0e76ec ;;
    linux-arm64) echo df224555a083b918e46260cc969838501b9f9a87140c1195e5b9597b56d5dae2 ;;
    linux-x64) echo 9f5eb6ac21845a66c493c91a253b1da32fd684e89e9b7202d4936982336be4ca ;;
    *) echo "" ;;
  esac
}

sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | cut -d' ' -f1
  else fail "Neither sha256sum nor shasum is here, so the download can't be checked."
  fi
}

# Downloads $1 to $2 and stops unless its SHA-256 is $3.
fetch() {
  curl -fsSL --proto '=https,file' --retry 2 -o "$2" "$1" || fail "Couldn't download $1."
  got=$(sha256 "$2")
  [ "$got" = "$3" ] || fail "The download from $1 isn't the one this script expects (SHA-256 $got, not $3). Nothing was installed."
}

# A Node that can run TypeScript itself: 22.18 or later.
good_node() {
  command -v "$1" >/dev/null 2>&1 || return 1
  "$1" -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' 2>/dev/null
}

[ -n "$HR_SHA256" ] || fail "This script has no checksum for Human Review $HR_VERSION yet. Install it by hand: https://mdostal.github.io/human-review/setup.html"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

say "Downloading Human Review $HR_VERSION…"
fetch "$HR_BASE_URL/human-review-$HR_VERSION.tar.gz" "$work/hr.tar.gz" "$HR_SHA256"
mkdir -p "$HR_PREFIX/app"
rm -rf "$HR_PREFIX/app/$HR_VERSION"
mkdir -p "$work/hr"
tar -xzf "$work/hr.tar.gz" -C "$work/hr"
mv "$work/hr/human-review-$HR_VERSION" "$HR_PREFIX/app/$HR_VERSION"

if good_node node; then
  node=$(command -v node)
  say "Using your Node $(node -v)."
else
  case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) fail "This script knows macOS and Linux. On Windows, use install.ps1." ;; esac
  case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) fail "There is no Node build here for $(uname -m)." ;; esac
  sum=$(node_sum "$os-$arch")
  [ -n "$sum" ] || fail "There is no Node build here for $os-$arch."
  say "Downloading Node $NODE_VERSION for $os-$arch…"
  fetch "$NODE_BASE_URL/node-v$NODE_VERSION-$os-$arch.tar.gz" "$work/node.tar.gz" "$sum"
  mkdir -p "$HR_PREFIX/node" "$work/node"
  tar -xzf "$work/node.tar.gz" -C "$work/node"
  rm -rf "$HR_PREFIX/node/$NODE_VERSION"
  mv "$work/node/node-v$NODE_VERSION-$os-$arch" "$HR_PREFIX/node/$NODE_VERSION"
  node="$HR_PREFIX/node/$NODE_VERSION/bin/node"
fi

mkdir -p "$HR_BIN"
cat > "$HR_BIN/human-review" <<EOF
#!/bin/sh
exec "$node" "$HR_PREFIX/app/$HR_VERSION/src/cli.ts" "\$@"
EOF
chmod 755 "$HR_BIN/human-review"
say "Installed. The command is $HR_BIN/human-review."

case ":$PATH:" in
  *":$HR_BIN:"*) ;;
  *) say "Your PATH doesn't have $HR_BIN yet. Add this line to your ~/.zshrc or ~/.bashrc:"
     say "  export PATH=\"$HR_BIN:\$PATH\"" ;;
esac

if [ -n "${HR_NO_START:-}" ]; then
  say "Next: human-review start"
  exit 0
fi
"$HR_BIN/human-review" start
