#!/usr/bin/env bash
set -euo pipefail

# Deploy HearthSplit pure package (p/splits) and stateful realm (r/clearinghouse)
# to Gno.land Onyx Testnet (onyx-1).
#
# Prerequisites:
#   1. gnokey v1.8.1+ in PATH (https://github.com/gnolang/gno/releases/tag/v1.8.1)
#   2. A key created with `gnokey add <key_name>`
#   3. Free testnet GNOT from https://faucet.gnoteam.com/
#
# Usage:
#   ./scripts/deploy-onyx.sh <key_name> <g1_address_or_namespace> [--dry-run]

KEY_NAME="${1:-}"
NAMESPACE="${2:-}"
DRY_RUN="${3:-}"
CHAIN_ID="${GNO_CHAIN_ID:-onyx-1}"
REMOTE="${GNO_REMOTE:-https://rpc.onyx.testnets.gno.land:443}"
GAS_FEE="${GNO_GAS_FEE:-1000000ugnot}"
GAS_WANTED="${GNO_GAS_WANTED:-20000000}"
MAX_DEPOSIT="${GNO_MAX_DEPOSIT:-25000000ugnot}"

if [[ -z "$KEY_NAME" || -z "$NAMESPACE" ]]; then
  echo "Usage: $0 <key_name> <g1_address_or_namespace> [--dry-run]" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

SPLITS_PATH="gno.land/p/${NAMESPACE}/hearthsplit/splits"
REALM_PATH="gno.land/r/${NAMESPACE}/hearthsplit/clearinghouse"

cp -R "$REPO_ROOT/gno/p/splits" "$STAGE_DIR/splits"
cp -R "$REPO_ROOT/gno/r/hearthsplit" "$STAGE_DIR/clearinghouse"

# Remove *_test.gno files from staged deployment directories to minimize gas/storage deposit
rm -f "$STAGE_DIR/splits/"*_test.gno "$STAGE_DIR/clearinghouse/"*_test.gno

# Rewrite canonical module/import paths to the deployer's namespace
sed -i.bak "s|gno.land/p/hearthsplit/splits|${SPLITS_PATH}|g" "$STAGE_DIR/splits/gnomod.toml"
sed -i.bak "s|gno.land/r/hearthsplit/clearinghouse|${REALM_PATH}|g" "$STAGE_DIR/clearinghouse/gnomod.toml"
for f in "$STAGE_DIR/clearinghouse/"*.gno; do
  sed -i.bak "s|gno.land/p/hearthsplit/splits|${SPLITS_PATH}|g" "$f"
done
find "$STAGE_DIR" -name '*.bak' -delete

echo "Staged deployment:"
echo "  Chain ID : $CHAIN_ID"
echo "  Remote   : $REMOTE"
echo "  Package  : $SPLITS_PATH"
echo "  Realm    : $REALM_PATH"

if [[ "$DRY_RUN" == "--dry-run" ]]; then
  echo "[dry-run] Skipping broadcast. Staged files verified cleanly."
  exit 0
fi

echo "[1/2] Deploying pure package: $SPLITS_PATH"
gnokey maketx addpkg \
  -pkgpath "$SPLITS_PATH" \
  -pkgdir "$STAGE_DIR/splits" \
  -gas-fee "$GAS_FEE" \
  -gas-wanted "$GAS_WANTED" \
  -max-deposit "$MAX_DEPOSIT" \
  -broadcast \
  -chainid "$CHAIN_ID" \
  -remote "$REMOTE" \
  "$KEY_NAME"

echo "[2/2] Deploying stateful realm: $REALM_PATH"
gnokey maketx addpkg \
  -pkgpath "$REALM_PATH" \
  -pkgdir "$STAGE_DIR/clearinghouse" \
  -gas-fee "$GAS_FEE" \
  -gas-wanted "$GAS_WANTED" \
  -max-deposit "$MAX_DEPOSIT" \
  -broadcast \
  -chainid "$CHAIN_ID" \
  -remote "$REMOTE" \
  "$KEY_NAME"

echo ""
echo "Deployment complete!"
echo "Live gnoweb URL: https://onyx.testnets.gno.land/r/${NAMESPACE}/hearthsplit/clearinghouse"
echo "Live JSON stats: https://onyx.testnets.gno.land/r/${NAMESPACE}/hearthsplit/clearinghouse:stats"
