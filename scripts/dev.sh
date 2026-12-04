#!/usr/bin/env bash
#
# Local dev chain: anvil (31337) with MIST core, test USDC and the agent
# resolver deployed, and web/.env.local written for the app.
#
#   scripts/dev.sh up      Start anvil if needed, deploy what is missing, write env
#   scripts/dev.sh down    Stop anvil (its state is kept in .dev/anvil-state.json)
#   scripts/dev.sh reset   Stop anvil and delete chain state and the app database
#   scripts/dev.sh status  Print the deployment
#
# MIST_DIR points at the MIST workbench (default ~/www/mist). ENS=1 also
# deploys the agent resolver and turns ENS on (parent ENS_PARENT_NAME).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIST_DIR="${MIST_DIR:-$HOME/www/mist}"
DEV="$ROOT/.dev"
RPC_URL="http://127.0.0.1:8545"
CHAIN_ID=31337
ENS_PARENT_NAME="${ENS_PARENT_NAME:-agent.mistcash.eth}"
ENS="${ENS:-}"

# anvil dev accounts (public, test-only keys)
DEPLOYER_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80 # 0: MIST deployer, reserve admin
RELAYER_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d  # 1: gas relayer
OPERATOR_KEY=0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6 # 3: ENS operator
MERCHANT=0xa0Ee7A142d267C1f36714E4a8F75612F20a79720                              # 9: x402 demo payee

mkdir -p "$DEV"
die() { echo "error: $*" >&2; exit 1; }
live() { cast chain-id --rpc-url "$RPC_URL" >/dev/null 2>&1; }
has_code() { [[ -n "${1:-}" && "$(cast code "$1" --rpc-url "$RPC_URL" 2>/dev/null)" != "0x" ]]; }
book() { jq -r ".$1 // empty" "$DEV/book.json" 2>/dev/null || true; }

start_anvil() {
  live && return
  echo "== starting anvil on :8545 (log: .dev/anvil.log)"
  nohup anvil --chain-id "$CHAIN_ID" --state "$DEV/anvil-state.json" --state-interval 5 \
    >"$DEV/anvil.log" 2>&1 &
  echo $! >"$DEV/anvil.pid"
  until live; do sleep 0.2; done
}

deploy_mist() {
  local mist_book="$MIST_DIR/core/contracts/deployments/$CHAIN_ID.json"
  if [[ -f "$mist_book" ]] && has_code "$(jq -r .chamber "$mist_book")"; then
    echo "== MIST core already deployed"
  else
    [[ -d "$MIST_DIR/core/contracts" ]] || die "MIST core not found at $MIST_DIR (set MIST_DIR)"
    echo "== deploying MIST core from $MIST_DIR"
    ENV_FILE=/dev/null RPC_URL="$RPC_URL" "$MIST_DIR/core-deploy/scripts/deploy.sh" deploy --force >"$DEV/mist-deploy.log" 2>&1 ||
      { tail -30 "$DEV/mist-deploy.log"; die "MIST deploy failed (see .dev/mist-deploy.log)"; }
  fi
  jq '{chamber, registrar, reserve, verifier}' "$mist_book" >"$DEV/mist.json"
}

create() { # create <Contract> <key> -> address
  (cd "$ROOT/contracts" && forge create "src/$1.sol:$1" --broadcast --rpc-url "$RPC_URL" \
    --private-key "$2" --json 2>/dev/null) | jq -r .deployedTo
}

deploy_ours() {
  local usdc resolver reserve parent
  usdc=$(book usdc); resolver=$(book resolver)
  reserve=$(jq -r .reserve "$DEV/mist.json")
  if ! has_code "$usdc"; then
    echo "== deploying TestUSDC"
    usdc=$(create TestUSDC "$DEPLOYER_KEY")
    # The reserve's admin lists the token: nothing is depositable until listed.
    cast send "$reserve" 'setAssetMinDeposit(address,uint256)' "$usdc" 1 \
      --private-key "$DEPLOYER_KEY" --rpc-url "$RPC_URL" >/dev/null
  fi
  if [[ -n "$ENS" ]] && ! has_code "$resolver"; then
    echo "== deploying AgentResolver ($ENS_PARENT_NAME)"
    resolver=$(create AgentResolver "$DEPLOYER_KEY")
    parent=$(cast namehash "$ENS_PARENT_NAME")
    cast send "$resolver" 'setOperator(bytes32,address,bool)' "$parent" \
      "$(cast wallet address --private-key "$OPERATOR_KEY")" true \
      --private-key "$DEPLOYER_KEY" --rpc-url "$RPC_URL" >/dev/null
  fi
  jq -n --slurpfile m "$DEV/mist.json" --arg usdc "$usdc" --arg resolver "$resolver" \
    '$m[0] + {usdc: $usdc, resolver: $resolver}' >"$DEV/book.json"
}

write_env() {
  [[ -f "$DEV/secret" ]] || openssl rand -hex 32 >"$DEV/secret"
  cat >"$ROOT/web/.env.local" <<EOF
# Written by scripts/dev.sh: local anvil deployment.
HEDERA_RPC_URL=$RPC_URL
MIST_CHAIN_ID=$CHAIN_ID
MIST_CHAMBER_ADDRESS=$(book chamber)
MIST_REGISTRAR_ADDRESS=$(book registrar)
MIST_RESERVE_ADDRESS=$(book reserve)
MIST_VERIFIER_ADDRESS=$(book verifier)
USDC_ADDRESS=$(book usdc)
GAS_RELAYER_KEY=$RELAYER_KEY
RESERVE_ADMIN_KEY=$DEPLOYER_KEY
KEY_ENCRYPTION_SECRET=$(cat "$DEV/secret")
X402_PAY_TO=$MERCHANT
DATABASE_PATH=$DEV/agents.db
DEV_WALLET=true
EOF
  if [[ -n "$ENS" ]]; then
    cat >>"$ROOT/web/.env.local" <<EOF
SEPOLIA_RPC_URL=$RPC_URL
ENS_CHAIN_ID=$CHAIN_ID
ENS_PARENT_NAME=$ENS_PARENT_NAME
ENS_RESOLVER_ADDRESS=$(book resolver)
ENS_OPERATOR_KEY=$OPERATOR_KEY
EOF
  fi
  echo "== wrote web/.env.local${ENS:+ (ENS on: $ENS_PARENT_NAME)}"
}

case "${1:-up}" in
  up)
    command -v anvil >/dev/null || die "install Foundry (anvil, forge, cast)"
    command -v jq >/dev/null || die "install jq"
    start_anvil
    deploy_mist
    deploy_ours
    write_env
    "$0" status
    ;;
  down)
    if [[ -f "$DEV/anvil.pid" ]] && kill "$(cat "$DEV/anvil.pid")" 2>/dev/null; then
      echo "== anvil stopped"
    else
      echo "== anvil not running from this repo"
    fi
    rm -f "$DEV/anvil.pid"
    ;;
  reset)
    "$0" down
    sleep 1
    rm -f "$DEV/anvil-state.json" "$DEV/book.json" "$DEV/mist.json" "$DEV"/agents.db*
    echo "== chain state and database deleted; clear the app's site data in your browser"
    ;;
  status)
    [[ -f "$DEV/book.json" ]] || die "no deployment yet: scripts/dev.sh up"
    jq . "$DEV/book.json"
    echo "rpc:       $RPC_URL (chain $CHAIN_ID)"
    ;;
  *) sed -n 3,11p "$0"; exit 1 ;;
esac
