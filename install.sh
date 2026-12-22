#!/bin/sh
# Open Synapse installer.
#
#   curl -fsSL https://raw.githubusercontent.com/bowenville/open-synapse/main/install.sh | sh
#
# Installs into ~/.open-synapse (no sudo): its own Node if yours is missing or too old, the app,
# and a `synapse` command in ~/.local/bin. Then runs setup and offers to start it on boot.
# Run it again any time to update; your config and data are kept.
#
# Options (env vars):  OPEN_SYNAPSE_NO_SETUP=1   skip the setup questions
#                      OPEN_SYNAPSE_NO_SERVICE=1 don't offer to start on boot
#                      OPEN_SYNAPSE_TARBALL=URL  install from another archive (forks, testing)
set -eu

REPO="bowenville/open-synapse"
TARBALL="${OPEN_SYNAPSE_TARBALL:-https://codeload.github.com/$REPO/tar.gz/refs/heads/main}"
HOME_DIR="${SYNAPSE_HOME:-$HOME/.open-synapse}"
APP="$HOME_DIR/app"
NODE_DIR="$HOME_DIR/node"
BIN_DIR="$HOME/.local/bin"
NODE_MIN_MAJOR=22; NODE_MIN_MINOR=13

if [ -t 1 ]; then C='\033[0;36m' G='\033[0;32m' R='\033[0;31m' B='\033[1m' N='\033[0m'; else C='' G='' R='' B='' N=''; fi
say()  { printf "${C}==>${N} %s\n" "$*"; }
ok()   { printf "  ${G}✔${N} %s\n" "$*"; }
die()  { printf "  ${R}✘${N} %s\n" "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

for t in curl tar; do have "$t" || die "$t is required. On Ubuntu/Debian: sudo apt-get update && sudo apt-get install -y curl tar"; done

# ── Node ──────────────────────────────────────────────────────────────────────
node_ok() {   # $1 = node binary
  v=$("$1" -v 2>/dev/null | sed 's/^v//') || return 1
  maj=${v%%.*}; rest=${v#*.}; min=${rest%%.*}
  [ "$maj" -gt "$NODE_MIN_MAJOR" ] || { [ "$maj" -eq "$NODE_MIN_MAJOR" ] && [ "$min" -ge "$NODE_MIN_MINOR" ]; }
}

NODE=""
if [ -x "$NODE_DIR/bin/node" ] && node_ok "$NODE_DIR/bin/node"; then NODE="$NODE_DIR/bin/node"
elif have node && node_ok "$(command -v node)"; then NODE="$(command -v node)"; fi

if [ -z "$NODE" ]; then
  say "Installing Node 22 into $NODE_DIR (your system Node is missing or older than 22.13; it is left alone)"
  case "$(uname -s)" in Linux) os=linux ;; Darwin) os=darwin ;; *) die "unsupported OS $(uname -s); install Node 22 yourself and rerun" ;; esac
  case "$(uname -m)" in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; armv7l) arch=armv7l ;; *) die "unsupported CPU $(uname -m)" ;; esac
  base="https://nodejs.org/dist/latest-v22.x"
  sums=$(curl -fsSL "$base/SHASUMS256.txt") || die "could not reach nodejs.org"
  file=$(printf '%s\n' "$sums" | awk '{print $2}' | grep -E "^node-v22\.[0-9.]+-$os-$arch\.tar\.gz$" | head -1)
  [ -n "$file" ] || die "no Node build for $os-$arch"
  want=$(printf '%s\n' "$sums" | awk -v f="$file" '$2==f {print $1}')
  tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
  curl -fsSL "$base/$file" -o "$tmp/node.tgz"
  if have sha256sum; then got=$(sha256sum "$tmp/node.tgz" | awk '{print $1}'); else got=$(shasum -a 256 "$tmp/node.tgz" | awk '{print $1}'); fi
  [ "$got" = "$want" ] || die "Node download checksum mismatch"
  rm -rf "$NODE_DIR"; mkdir -p "$NODE_DIR"
  tar -xzf "$tmp/node.tgz" -C "$NODE_DIR" --strip-components=1
  NODE="$NODE_DIR/bin/node"
  ok "Node $("$NODE" -v)"
else
  ok "Node $("$NODE" -v) ($NODE)"
fi
NPM="$(dirname "$NODE")/npm"; [ -x "$NPM" ] || NPM="npm"
export PATH="$(dirname "$NODE"):$PATH"

# ── App ───────────────────────────────────────────────────────────────────────
say "Downloading Open Synapse"
tmp2=$(mktemp -d)
if [ -n "${OPEN_SYNAPSE_AUTH_HEADER:-}" ]; then
  curl -fsSL -H "$OPEN_SYNAPSE_AUTH_HEADER" "$TARBALL" -o "$tmp2/app.tgz"
else
  curl -fsSL "$TARBALL" -o "$tmp2/app.tgz"
fi
mkdir -p "$tmp2/src"; tar -xzf "$tmp2/app.tgz" -C "$tmp2/src" --strip-components=1
[ -f "$tmp2/src/bin/synapse.js" ] || die "the download did not contain Open Synapse"
mkdir -p "$HOME_DIR"
rm -rf "$APP.new"; mv "$tmp2/src" "$APP.new"; rm -rf "$tmp2"
say "Installing dependencies (about a minute)"
( cd "$APP.new" && NPM_CONFIG_UPDATE_NOTIFIER=false "$NPM" ci --omit=dev --no-audit --no-fund --loglevel=error >/dev/null ) || die "npm install failed"
rm -rf "$APP"; mv "$APP.new" "$APP"
ok "installed in $APP"

# ── `synapse` command ─────────────────────────────────────────────────────────
mkdir -p "$BIN_DIR"
cat > "$BIN_DIR/synapse" <<EOF
#!/bin/sh
exec "$NODE" "$APP/bin/synapse.js" "\$@"
EOF
chmod +x "$BIN_DIR/synapse"
ok "command: $BIN_DIR/synapse"

case ":$PATH:" in *":$BIN_DIR:"*) ;; *)
  for rc in "$HOME/.bashrc" "$HOME/.zshrc" "$HOME/.profile"; do
    [ -f "$rc" ] || continue
    grep -q 'open-synapse: PATH' "$rc" 2>/dev/null || printf '\nexport PATH="$HOME/.local/bin:$PATH"  # open-synapse: PATH\n' >> "$rc"
  done
  [ -f "$HOME/.profile" ] || printf 'export PATH="$HOME/.local/bin:$PATH"  # open-synapse: PATH\n' > "$HOME/.profile"
  export PATH="$BIN_DIR:$PATH"
  NEED_PATH=1 ;;
esac

# ── Setup + service ───────────────────────────────────────────────────────────
TTY=""
if [ -t 0 ]; then TTY="/dev/stdin"; elif (exec </dev/tty) 2>/dev/null; then TTY="/dev/tty"; fi

if [ -f "$HOME_DIR/config.yaml" ]; then
  ok "kept your existing config ($HOME_DIR/config.yaml)"
elif [ -z "${OPEN_SYNAPSE_NO_SETUP:-}" ] && [ -n "$TTY" ]; then
  "$BIN_DIR/synapse" setup < "$TTY"
else
  printf "\n  Next: run ${B}synapse setup${N}\n"
fi

if [ -z "${OPEN_SYNAPSE_NO_SERVICE:-}" ] && [ -n "$TTY" ] && [ -f "$HOME_DIR/config.yaml" ]; then
  printf '\nRun Open Synapse in the background and start it on boot? [Y/n] '
  read -r ans < "$TTY" || ans=n
  case "$ans" in n*|N*) printf '  Start it yourself with: synapse serve\n' ;;
    *) "$BIN_DIR/synapse" service install ;; esac
fi

printf "\n${B}Done.${N}  Talk to it: ${B}synapse chat${N}   ·   check it: synapse doctor   ·   update: rerun this installer\n"
[ -n "${NEED_PATH:-}" ] && printf '  Open a new terminal (or run: export PATH="$HOME/.local/bin:$PATH") so the synapse command is found.\n'
exit 0
