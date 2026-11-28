#!/usr/bin/env bash
# Prepare an independent installation; activation is a separate, final step.
set -euo pipefail
[[ ${EUID} -eq 0 ]] || { echo 'Run as root'; exit 1; }
source_dir=$(realpath "${1:?Usage: bash prepare.sh /absolute/path/to/price-bot}")
dest=/opt/lemon-price-bot
[[ -f "$source_dir/package.json" && -f "$source_dir/src/main.mjs" ]] || exit 1
[[ ! -e "$dest" ]] || { echo '/opt/lemon-price-bot already exists; preserve it and deploy a new release manually'; exit 1; }
node=/opt/inventory-alert-runtime/bin/node
[[ -x "$node" ]] || { echo 'Existing Node runtime missing'; exit 1; }
"$node" -e 'if(Number(process.versions.node.split(".")[0])<24)process.exit(1)'
python3 -c 'import sys; assert (3,10) <= sys.version_info[:2] < (3,13), "Python 3.10-3.12 required"'
install -d -m 755 "$dest" /etc/lemon-price-bot
cp -a "$source_dir/." "$dest/"
cd "$dest"
python3 -m venv .venv
.venv/bin/python -m pip install --disable-pip-version-check -r requirements.txt
# Existing inventory-alert runtime installs only node, not npm. ws has no
# required transitive dependencies; install from the lockfile and verify it.
.venv/bin/python scripts/install-ws.py
if [[ -n "${MODEL_SEED:-}" ]]; then
  install -d -m 755 "$dest/models"
  cp -a "${MODEL_SEED:?}/." "$dest/models/"
else
  PRICE_BOT_MODELS="$dest/models" .venv/bin/python scripts/download-models.py
fi
PRICE_BOT_MODELS="$dest/models" .venv/bin/python scripts/verify-models.py
"$node" --test test/*.test.mjs
chmod -R a+rX "$dest"
install -m 644 deploy/lemon-price-bot.service /etc/systemd/system/lemon-price-bot.service
systemctl daemon-reload
echo 'Prepared. Install credentials, run a read-only sync, then stop the local bot before activation.'
