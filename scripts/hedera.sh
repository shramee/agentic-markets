#!/usr/bin/env bash
#
# Hedera testnet (296): TestUSDC listed on the MIST reserve, Uniswap v4 with a
# native HBAR / TestUSDC pool, the RelayRouter, a funded relayer, and
# web/.env.local for the app.
#
#   scripts/hedera.sh up                   Deploy what is missing, seed the pool, write env
#   scripts/hedera.sh add-liquidity HBAR   Add HBAR and TestUSDC to the pool at its price
#   scripts/hedera.sh status               Print the deployment and balances
#
# Keys: HEDERA_DEPLOYER_KEY (default: PRIVATE_KEY in $MIST_DIR/core-deploy/.env)
# owns the MIST deployment and pays for deploys. The relayer key is generated
# once into .dev/hedera-relayer.key and topped up from the deployer.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIST_DIR="${MIST_DIR:-$HOME/www/mist}"
DEV="$ROOT/.dev"
BOOK="$DEV/hedera.json"
RPC_URL="${HEDERA_RPC_URL:-https://testnet.hashio.io/api}"
MIRROR="https://testnet.mirrornode.hedera.com/api/v1"
CHAIN_ID=296
V4="$ROOT/contracts/lib/v4-periphery"

# Pool seed: HBAR and the USDC price of one HBAR it opens at.
SEED_HBAR="${SEED_HBAR:-40}"
HBAR_PRICE="${HBAR_PRICE:-0.20}"
RELAYER_HBAR="${RELAYER_HBAR:-20}"
# Uniswap v4 pool: 0.3% fee, tick spacing 60, no hooks.
POOL_FEE=3000
TICK_SPACING=60
NATIVE=0x0000000000000000000000000000000000000000

mkdir -p "$DEV"
die() { echo "error: $*" >&2; exit 1; }
book() { jq -r ".$1 // empty" "$BOOK" 2>/dev/null || true; }
put() { local tmp; tmp=$(mktemp); jq --arg v "$2" ".$1 = \$v" "$BOOK" >"$tmp" && mv "$tmp" "$BOOK"; }
has_code() { [[ -n "${1:-}" && "$(cast code "$1" --rpc-url "$RPC_URL" 2>/dev/null)" != "0x" ]]; }
send() { cast send "$@" --private-key "$DEPLOYER_KEY" --rpc-url "$RPC_URL" >/dev/null; }

keys() {
  if [[ -z "${HEDERA_DEPLOYER_KEY:-}" ]]; then
    [[ -f "$MIST_DIR/core-deploy/.env" ]] || die "set HEDERA_DEPLOYER_KEY or MIST_DIR"
    HEDERA_DEPLOYER_KEY=$(set -a; . "$MIST_DIR/core-deploy/.env"; echo "$PRIVATE_KEY")
  fi
  DEPLOYER_KEY=$HEDERA_DEPLOYER_KEY
  DEPLOYER=$(cast wallet address --private-key "$DEPLOYER_KEY")
  if [[ ! -f "$DEV/hedera-relayer.key" ]]; then
    (umask 077; cast wallet new --json | jq -r '(.data // .) | (if type == "array" then .[0] else . end) | .private_key' >"$DEV/hedera-relayer.key")
  fi
  RELAYER_KEY=$(cat "$DEV/hedera-relayer.key")
  RELAYER=$(cast wallet address --private-key "$RELAYER_KEY")
}

# create <dir> <path:Contract> [constructor args...] -> address
create() {
  local dir=$1 id=$2; shift 2
  (cd "$dir" && forge create "$id" --broadcast --rpc-url "$RPC_URL" --private-key "$DEPLOYER_KEY" --json \
    ${1:+--constructor-args "$@"} 2>/dev/null) | jq -r '.deployedTo // .data.deployedTo // empty'
}

mist() {
  local mist_book="$MIST_DIR/core/deployments/$CHAIN_ID.json"
  [[ -f "$mist_book" ]] || die "no MIST deployment for $CHAIN_ID at $mist_book"
  [[ -f "$BOOK" ]] || echo '{}' >"$BOOK"
  local tmp; tmp=$(mktemp)
  jq --slurpfile m "$mist_book" '. + ($m[0] | {chamber, registrar, reserve, verifier})' "$BOOK" >"$tmp" && mv "$tmp" "$BOOK"
  if [[ -z "$(book startBlock)" ]]; then
    # The Chamber's creation block: MIST events start there.
    local ts; ts=$(curl -sf "$MIRROR/contracts/$(book chamber)" | jq -r .created_timestamp)
    put startBlock "$(curl -sf "$MIRROR/blocks?timestamp=lte:$ts&order=desc&limit=1" | jq -r '.blocks[0].number')"
  fi
}

usdc() {
  has_code "$(book usdc)" && return
  echo "== deploying TestUSDC"
  local usdc; usdc=$(create "$ROOT/contracts" src/TestUSDC.sol:TestUSDC)
  has_code "$usdc" || die "TestUSDC deploy failed"
  put usdc "$usdc"
  # Nothing is depositable until the reserve's admin lists the token.
  send "$(book reserve)" 'setAssetMinDeposit(address,uint256)' "$usdc" 1
}

uniswap() {
  if ! has_code "$(book poolManager)"; then
    echo "== deploying Uniswap v4 PoolManager"
    (cd "$V4/lib/v4-core" && forge build src/PoolManager.sol >/dev/null 2>&1)
    put poolManager "$(create "$V4/lib/v4-core" src/PoolManager.sol:PoolManager "$DEPLOYER")"
  fi
  if ! has_code "$(book permit2)"; then
    echo "== deploying Permit2"
    (cd "$V4/lib/permit2" && forge build src/Permit2.sol >/dev/null 2>&1)
    put permit2 "$(create "$V4/lib/permit2" src/Permit2.sol:Permit2)"
  fi
  (cd "$V4" && forge build src/PositionManager.sol src/lens/V4Quoter.sol src/lens/StateView.sol >/dev/null 2>&1)
  if ! has_code "$(book positionManager)"; then
    echo "== deploying PositionManager"
    # No token descriptor or wrapped native: positions here are the relay pool's liquidity only.
    put positionManager "$(create "$V4" src/PositionManager.sol:PositionManager \
      "$(book poolManager)" "$(book permit2)" 300000 "$NATIVE" "$NATIVE")"
  fi
  if ! has_code "$(book quoter)"; then
    echo "== deploying V4Quoter"
    put quoter "$(create "$V4" src/lens/V4Quoter.sol:V4Quoter "$(book poolManager)")"
  fi
  if ! has_code "$(book stateView)"; then
    echo "== deploying StateView"
    put stateView "$(create "$V4" src/lens/StateView.sol:StateView "$(book poolManager)")"
  fi
}

pool_key() { echo "($NATIVE,$(book usdc),$POOL_FEE,$TICK_SPACING,$NATIVE)"; }

pool_id() { cast keccak "$(cast abi-encode 'f(address,address,uint24,int24,address)' $NATIVE "$(book usdc)" $POOL_FEE $TICK_SPACING $NATIVE)"; }
sqrt_price() { cast call "$(book stateView)" 'getSlot0(bytes32)(uint160,int24,uint24,uint24)' "$(book poolId)" --rpc-url "$RPC_URL" | head -1 | awk '{print $1}'; }

pool() {
  put poolId "$(pool_id)"
  if [[ "$(sqrt_price)" != "0" ]]; then
    echo "== pool already initialized"
    return
  fi
  # Inside the EVM, HBAR counts in tinybars (8 decimals); TestUSDC has 6:
  # the price is USDC units per tinybar (token1 / token0).
  local sqrt
  sqrt=$(python3 -c "from decimal import Decimal as D, getcontext; getcontext().prec = 80; print(int((D('$HBAR_PRICE') * 10**6 / 10**8).sqrt() * D(2)**96))")
  echo "== opening the pool at $HBAR_PRICE USDC/HBAR"
  send "$(book positionManager)" 'initializePool((address,address,uint24,int24,address),uint160)' "$(pool_key)" "$sqrt"
  add_liquidity "$SEED_HBAR"
}

# Full-range liquidity: $1 HBAR and the TestUSDC it takes at the pool's current price.
add_liquidity() {
  local hbar=$1 liquidity hbar_tiny usdc_units
  read -r liquidity hbar_tiny usdc_units < <(python3 - "$hbar" "$(sqrt_price)" <<'PY'
import sys
from decimal import Decimal, getcontext
getcontext().prec = 80
hbar, sqrt_x96 = Decimal(sys.argv[1]), Decimal(sys.argv[2])
tiny = int(hbar * 10**8)
sp = sqrt_x96 / Decimal(2) ** 96
# Full range, tick spacing 60: ticks +-887220.
sa = Decimal(1.0001) ** (Decimal(-887220) / 2)
sb = Decimal(1.0001) ** (Decimal(887220) / 2)
L = int(Decimal(tiny) * sp * sb / (sb - sp))   # liquidity from amount0
usdc = int(Decimal(L) * (sp - sa)) + 1
print(L, tiny, usdc)
PY
)
  echo "== adding $hbar HBAR + $(python3 -c "print($usdc_units/1e6)") TestUSDC to the pool"
  local usdc posm permit2 key; usdc=$(book usdc); posm=$(book positionManager); permit2=$(book permit2); key=$(pool_key)
  local need=$((usdc_units + usdc_units / 50))
  while (( need > 0 )); do
    send "$usdc" 'faucet(address,uint256)' "$DEPLOYER" $(( need > 1000000000 ? 1000000000 : need ))
    need=$(( need - 1000000000 ))
  done
  send "$usdc" 'approve(address,uint256)' "$permit2" "$(cast max-uint)"
  send "$permit2" 'approve(address,address,uint160,uint48)' "$usdc" "$posm" "$(cast max-uint uint160)" 281474976710655
  # MINT_POSITION, SETTLE_PAIR, SWEEP(native) back to the deployer.
  local mint settle sweep data
  mint=$(cast abi-encode 'f((address,address,uint24,int24,address),int24,int24,uint256,uint128,uint128,address,bytes)' \
    "$key" -887220 887220 "$liquidity" "$((hbar_tiny + hbar_tiny / 50))" "$((usdc_units + usdc_units / 50))" "$DEPLOYER" 0x)
  settle=$(cast abi-encode 'f(address,address)' $NATIVE "$usdc")
  sweep=$(cast abi-encode 'f(address,address)' $NATIVE "$DEPLOYER")
  data=$(cast abi-encode 'f(bytes,bytes[])' 0x020d14 "[$mint,$settle,$sweep]")
  # msg.value goes over JSON-RPC in weibars (18 decimals): the 2% slippage cap, in HBAR.
  send "$posm" 'modifyLiquidities(bytes,uint256)' "$data" "$(($(date +%s) + 600))" \
    --value "$(python3 -c "print(int($hbar * 1.02 * 10**18))")"
}

router() {
  has_code "$(book relayRouter)" && return
  echo "== deploying RelayRouter"
  put relayRouter "$(create "$ROOT/contracts" src/RelayRouter.sol:RelayRouter \
    "$(book chamber)" "$(book poolManager)" "$(book usdc)" $POOL_FEE $TICK_SPACING)"
  has_code "$(book relayRouter)" || die "RelayRouter deploy failed"
}

relayer() {
  local bal; bal=$(cast balance "$RELAYER" --rpc-url "$RPC_URL" --ether)
  if python3 -c "import sys; sys.exit(0 if $bal < $RELAYER_HBAR / 2 else 1)"; then
    echo "== funding relayer $RELAYER with $RELAYER_HBAR HBAR"
    send "$RELAYER" --value "${RELAYER_HBAR}ether"
  fi
}

write_env() {
  [[ -f "$DEV/secret" ]] || openssl rand -hex 32 >"$DEV/secret"
  [[ -f "$ROOT/web/.env.local" ]] && ! grep -q 'scripts/hedera.sh' "$ROOT/web/.env.local" &&
    cp "$ROOT/web/.env.local" "$DEV/env.local.bak"
  cat >"$ROOT/web/.env.local" <<EOF
# Written by scripts/hedera.sh: Hedera testnet deployment.
HEDERA_RPC_URL=$RPC_URL
MIST_CHAIN_ID=$CHAIN_ID
MIST_START_BLOCK=$(book startBlock)
MIST_CHAMBER_ADDRESS=$(book chamber)
MIST_REGISTRAR_ADDRESS=$(book registrar)
MIST_RESERVE_ADDRESS=$(book reserve)
MIST_VERIFIER_ADDRESS=$(book verifier)
USDC_ADDRESS=$(book usdc)
RELAY_ROUTER_ADDRESS=$(book relayRouter)
UNISWAP_QUOTER_ADDRESS=$(book quoter)
GAS_RELAYER_KEY=$RELAYER_KEY
RESERVE_ADMIN_KEY=$DEPLOYER_KEY
KEY_ENCRYPTION_SECRET=$(cat "$DEV/secret")
X402_PAY_TO=$DEPLOYER
DATABASE_PATH=$DEV/hedera-agents.db
EOF
  echo "== wrote web/.env.local"
}

case "${1:-up}" in
  up)
    command -v forge >/dev/null || die "install Foundry (forge, cast)"
    command -v jq >/dev/null || die "install jq"
    keys
    mist
    usdc
    uniswap
    pool
    router
    relayer
    write_env
    "$0" status
    ;;
  add-liquidity)
    [[ -n "${2:-}" ]] || die "usage: scripts/hedera.sh add-liquidity HBAR"
    keys
    add_liquidity "$2"
    ;;
  status)
    [[ -f "$BOOK" ]] || die "no deployment yet: scripts/hedera.sh up"
    keys
    jq . "$BOOK"
    echo "deployer:  $DEPLOYER $(cast balance "$DEPLOYER" --rpc-url "$RPC_URL" --ether) HBAR"
    echo "relayer:   $RELAYER $(cast balance "$RELAYER" --rpc-url "$RPC_URL" --ether) HBAR"
    ;;
  *) sed -n 3,13p "$0"; exit 1 ;;
esac
