#!/usr/bin/env bash
# Builds sos.mjs and installs the To-do and Habits bar widgets on the laptop.
# Usage: omarchy/install.sh [ssh-host]   (default: laptop)
set -euo pipefail
host="${1:-laptop}"
here="$(cd "$(dirname "$0")" && pwd)"
quiet-run node "$here/build.mjs"
for w in todo habits; do
  dest=".config/omarchy/plugins/samuelevans.$w"
  ssh "$host" "mkdir -p ~/$dest"
  scp -q "$here/$w/manifest.json" "$here/$w/Panel.qml" "$here/dist/sos.mjs" "$host:$dest/"
done
ssh "$host" 'command -v node >/dev/null || echo "WARNING: node is not installed on this machine"'
echo "Installed. Add To-do and Habits to the bar in Omarchy's bar settings if they are not showing."
