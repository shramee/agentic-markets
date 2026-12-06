#!/usr/bin/env bash
#
# Hedera testnet (296): TestUSDC listed on the MIST reserve, Uniswap v4 with a
# native HBAR / TestUSDC pool, the RelayRouter, a funded relayer, the
# marketplace contracts (MemberRegistry, MarketEscrow) with their Committee
# account, and web/.env.local for the app.
#
#   scripts/hedera.sh up                   Deploy what is missing, seed the pool, write env
#   scripts/hedera.sh market               Deploy only the marketplace contracts and Committee
#   scripts/hedera.sh market-proof         Rule a throwaway Job with the Committee's threshold key
#   scripts/hedera.sh add-liquidity HBAR   Add HBAR and TestUSDC to the pool at its price
#   scripts/hedera.sh status               Print the deployment, the marketplace wiring and balances
#
# Keys: HEDERA_DEPLOYER_KEY (default: PRIVATE_KEY in $MIST_DIR/core-deploy/.env)
# owns the MIST deployment and pays for deploys. The relayer key is generated
# once into .dev/hedera-relayer.key and topped up from the deployer. The
# marketplace operator is the app's ENS operator key,
# .dev/sepolia-ens-operator.key (generated here when sepolia-ens.sh has not
# yet). The Committee's member keys live in .dev/committee-keys.json.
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
ENV_FILE="${ENV_FILE:-$ROOT/web/.env.local}"

# Marketplace: Job windows in seconds, the Committee's threshold key list and
# the HBAR the Committee account and the operator start with.
ACCEPT_WINDOW="${ACCEPT_WINDOW:-86400}"
INSPECTION_WINDOW="${INSPECTION_WINDOW:-259200}"
RESPONSE_WINDOW="${RESPONSE_WINDOW:-259200}"
COMMITTEE_THRESHOLD="${COMMITTEE_THRESHOLD:-2}"
COMMITTEE_MEMBERS="${COMMITTEE_MEMBERS:-3}"
COMMITTEE_HBAR="${COMMITTEE_HBAR:-10}"
OPERATOR_HBAR="${OPERATOR_HBAR:-10}"
HASHSCAN="https://hashscan.io/testnet"
# Uniswap v4 pool: 0.3% fee, tick spacing 60, no hooks.
POOL_FEE=3000
TICK_SPACING=60
NATIVE=0x0000000000000000000000000000000000000000

mkdir -p "$DEV"
die() { echo "error: $*" >&2; exit 1; }
book() { jq -r ".$1 // empty" "$BOOK" 2>/dev/null || true; }
put() { local tmp; tmp=$(mktemp); jq --arg v "$2" ".$1 = \$v" "$BOOK" >"$tmp" && mv "$tmp" "$BOOK"; }
has_code() { [[ -n "${1:-}" && "$(cast code "$1" --rpc-url "$RPC_URL" 2>/dev/null)" != "0x" ]]; }
# A fresh deploy can take a few seconds to show on the RPC.
deployed() { local i; for i in 1 2 3 4 5; do has_code "$1" && return 0; sleep 3; done; return 1; }
# Other sessions share the deployer key, so a send can lose a nonce race: retry.
retry() {
  local i err; err=$(mktemp)
  for i in 1 2 3 4 5; do
    "$@" >/dev/null 2>"$err" && { rm -f "$err"; return 0; }
    sleep 3
  done
  cat "$err" >&2; rm -f "$err"; return 1
}
send_as() { local key=$1; shift; retry cast send "$@" --private-key "$key" --rpc-url "$RPC_URL"; }
send() { send_as "$DEPLOYER_KEY" "$@"; }
call() { cast call "$@" --rpc-url "$RPC_URL"; }
same() { [[ "$(echo "$1" | tr A-F a-f)" == "$(echo "$2" | tr A-F a-f)" ]]; }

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
  # The marketplace operator is the app's ENS operator: one key binds Member names.
  if [[ ! -f "$DEV/sepolia-ens-operator.key" ]]; then
    (umask 077; cast wallet new --json | jq -r '(.data // .) | (if type == "array" then .[0] else . end) | .private_key' >"$DEV/sepolia-ens-operator.key")
  fi
  OPERATOR=$(cast wallet address --private-key "$(cat "$DEV/sepolia-ens-operator.key")")
}

# create <dir> <path:Contract> [constructor args...] -> address
create() {
  local dir=$1 id=$2 i addr=; shift 2
  for i in 1 2 3 4; do
    addr=$( (cd "$dir" && forge create "$id" --broadcast --rpc-url "$RPC_URL" --private-key "$DEPLOYER_KEY" --json \
      ${1:+--constructor-args "$@"} 2>/dev/null) | jq -r '.deployedTo // .data.deployedTo // empty')
    [[ -n "$addr" ]] && break
    sleep 3
  done
  echo "$addr"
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
    put startBlock "$(block_at "$ts")"
  fi
}

# The block a mirror-node timestamp falls in.
block_at() { curl -sf "$MIRROR/blocks?timestamp=lte:$1&order=desc&limit=1" | jq -r '.blocks[0].number'; }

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

# The Committee runs through the Hedera SDK: scripts/committee has its own dependencies.
committee_cli() {
  [[ -d "$ROOT/scripts/committee/node_modules" ]] ||
    (cd "$ROOT/scripts/committee" && { npm ci --prefer-offline || npm ci; } >/dev/null 2>&1) || die "npm ci failed in scripts/committee"
  node "$ROOT/scripts/committee/committee.mjs" "$@"
}

# The block a contract was created in.
contract_block() {
  local ts i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    ts=$(curl -sf "$MIRROR/contracts/$1" | jq -r '.created_timestamp // empty') && [[ -n "$ts" ]] && break
    sleep 3
  done
  [[ -n "$ts" ]] || die "mirror node has no contract $1"
  block_at "$ts"
}

# A native account whose key is a threshold key list: the platform multisig.
# Contracts see its long-zero EVM address as msg.sender.
committee() {
  local account; account=$(book committeeAccount)
  if [[ -n "$account" ]] && curl -sf "$MIRROR/accounts/$account" >/dev/null; then return; fi
  echo "== creating the Committee: $COMMITTEE_THRESHOLD-of-$COMMITTEE_MEMBERS threshold key list"
  local payer out
  payer=$(curl -sf "$MIRROR/accounts/$DEPLOYER" | jq -r '.account // empty')
  [[ -n "$payer" ]] || die "mirror node has no Hedera account for $DEPLOYER"
  out=$(HEDERA_DEPLOYER_KEY=$DEPLOYER_KEY HEDERA_DEPLOYER_ACCOUNT=$payer \
    committee_cli create "$DEV/committee-keys.json" "$COMMITTEE_THRESHOLD" "$COMMITTEE_MEMBERS" "$COMMITTEE_HBAR") ||
    die "Committee account creation failed"
  put committeeAccount "$(jq -r .account <<<"$out")"
  put committee "$(jq -r .evm <<<"$out")"
}

# MemberRegistry and MarketEscrow, wired to the operator, TestUSDC, the Committee
# and the fee address.
market() {
  [[ -n "$(book usdc)" ]] || die "no TestUSDC yet: run scripts/hedera.sh up"
  committee
  if ! has_code "$(book memberRegistry)"; then
    echo "== deploying MemberRegistry"
    put memberRegistry "$(create "$ROOT/contracts" src/MemberRegistry.sol:MemberRegistry)"
    deployed "$(book memberRegistry)" || die "MemberRegistry deploy failed"
  fi
  local registry; registry=$(book memberRegistry)
  same "$(call "$registry" 'operator()(address)')" "$OPERATOR" || {
    echo "== setting the registry operator to $OPERATOR"
    send "$registry" 'setOperator(address)' "$OPERATOR"
  }
  if ! has_code "$(book marketEscrow)"; then
    echo "== deploying MarketEscrow"
    put marketEscrow "$(create "$ROOT/contracts" src/MarketEscrow.sol:MarketEscrow \
      "$registry" "$(book usdc)" "$ACCEPT_WINDOW" "$INSPECTION_WINDOW" "$RESPONSE_WINDOW" "$(book committee)")"
    deployed "$(book marketEscrow)" || die "MarketEscrow deploy failed"
  fi
  local escrow; escrow=$(book marketEscrow)
  [[ -n "$(book marketStartBlock)" ]] || put marketStartBlock "$(contract_block "$registry")"
  # The Platform Fee goes to the deployer, the same treasury as X402_PAY_TO.
  local fee=${MARKET_FEE_ADDRESS:-$DEPLOYER}
  same "$(call "$escrow" 'feeAddress()(address)')" "$fee" || {
    echo "== setting the Platform Fee address to $fee"
    send "$escrow" 'setFeeAddress(address)' "$fee"
  }
  put marketOperator "$OPERATOR"
  local bal; bal=$(cast balance "$OPERATOR" --rpc-url "$RPC_URL" --ether)
  if python3 -c "import sys; sys.exit(0 if $bal < $OPERATOR_HBAR / 2 else 1)"; then
    echo "== funding the marketplace operator $OPERATOR with $OPERATOR_HBAR HBAR"
    send "$OPERATOR" --value "${OPERATOR_HBAR}ether"
  fi
}

# What the marketplace contracts hold on chain, with HashScan links.
market_status() {
  local registry escrow account; registry=$(book memberRegistry); escrow=$(book marketEscrow); account=$(book committeeAccount)
  [[ -n "$escrow" ]] || return 0
  echo "marketplace:"
  echo "  MemberRegistry  $registry  $HASHSCAN/contract/$registry"
  echo "    owner         $(call "$registry" 'owner()(address)')"
  echo "    operator      $(call "$registry" 'operator()(address)') $(cast balance "$OPERATOR" --rpc-url "$RPC_URL" --ether) HBAR"
  echo "  MarketEscrow    $escrow  $HASHSCAN/contract/$escrow"
  echo "    owner         $(call "$escrow" 'owner()(address)')"
  echo "    registry      $(call "$escrow" 'registry()(address)')"
  echo "    token         $(call "$escrow" 'token()(address)')"
  echo "    committee     $(call "$escrow" 'committee()(address)')"
  echo "    feeAddress    $(call "$escrow" 'feeAddress()(address)')"
  echo "    windows       accept $(call "$escrow" 'acceptWindow()(uint64)' | awk '{print $1}')s, inspection $(call "$escrow" 'inspectionWindow()(uint64)' | awk '{print $1}')s, response $(call "$escrow" 'responseWindow()(uint64)' | awk '{print $1}')s"
  if [[ -n "$account" ]]; then
    local acct; acct=$(curl -sf "$MIRROR/accounts/$account")
    echo "  Committee       $account  $HASHSCAN/account/$account"
    echo "    balance       $(jq -r '.balance.balance' <<<"$acct") tinybars"
    echo "    key           $(jq -r '"\(.threshold)-of-\(.members | length) threshold key list"' "$DEV/committee-keys.json" 2>/dev/null || echo threshold key list), members in .dev/committee-keys.json"
  fi
  [[ -z "$(book committeeProof)" ]] || echo "  threshold proof $HASHSCAN/transaction/$(book committeeProof)"
}

# A throwaway Escrow on the same Committee with short windows: a Job reaches a
# responded Dispute in a minute, and the Committee rules it. One member key
# cannot sign the Ruling; a threshold of them can.
market_proof() {
  [[ -n "$(book committee)" ]] || die "no Committee yet: run scripts/hedera.sh market"
  if [[ -n "$(book committeeProof)" ]]; then
    echo "== the Committee already ruled a throwaway Job: $HASHSCAN/transaction/$(book committeeProof)"
    return
  fi
  local usdc committee window=900 registry escrow name price=1000000 rule
  usdc=$(book usdc); committee=$(book committee)
  hash_of() { cast keccak "$1"; }
  registry=$(book committeeProofRegistry); escrow=$(book committeeProofEscrow)
  if ! has_code "$escrow"; then
    echo "== deploying a throwaway MemberRegistry and MarketEscrow (${window}s windows)"
    registry=$(create "$ROOT/contracts" src/MemberRegistry.sol:MemberRegistry)
    deployed "$registry" || die "throwaway MemberRegistry deploy failed"
    send "$registry" 'setOperator(address)' "$DEPLOYER"
    escrow=$(create "$ROOT/contracts" src/MarketEscrow.sol:MarketEscrow "$registry" "$usdc" $window $window $window "$committee")
    deployed "$escrow" || die "throwaway MarketEscrow deploy failed"
    put committeeProofRegistry "$registry"
    put committeeProofEscrow "$escrow"
  fi
  if [[ "$(call "$escrow" 'jobCount()(uint256)')" == 0 ]]; then
    name=$(hash_of "committee-proof-$(date +%s)")
    send "$registry" 'bind(bytes32,address)' "$name" "$RELAYER"
    send "$usdc" 'faucet(address,uint256)' "$DEPLOYER" $price
    send "$usdc" 'approve(address,uint256)' "$escrow" $price
    echo "== Job 1: fund, accept, deliver, dispute, respond"
    send "$escrow" 'fund(bytes32,uint256,uint64,bytes32)' "$name" $price 3600 "$(hash_of brief)"
    send_as "$RELAYER_KEY" "$escrow" 'accept(uint256)' 1
    send_as "$RELAYER_KEY" "$escrow" 'deliver(uint256,bytes32)' 1 "$(hash_of delivery)"
    send "$escrow" 'dispute(uint256,bytes32)' 1 "$(hash_of dispute)"
    send_as "$RELAYER_KEY" "$escrow" 'respond(uint256,bytes32)' 1 "$(hash_of response)"
  fi

  local calldata account out
  calldata=$(cast calldata 'rule(uint256,uint16,string)' 1 5000 "Committee threshold proof")
  account=$(book committeeAccount)
  echo "== one member key signs the Ruling: the network must refuse it"
  out=$(committee_cli execute "$DEV/committee-keys.json" "$account" "$escrow" "$calldata" 1 2>&1) &&
    die "a single member key ruled: the key list is not a threshold"
  grep -q INVALID_SIGNATURE <<<"$out" || die "expected INVALID_SIGNATURE for one member key, got: $out"
  echo "== $COMMITTEE_THRESHOLD member keys sign the Ruling"
  out=$(committee_cli execute "$DEV/committee-keys.json" "$account" "$escrow" "$calldata" "$COMMITTEE_THRESHOLD") ||
    die "the threshold-signed Ruling failed"
  rule=$(jq -r .hash <<<"$out")
  [[ "$(jq -r .status <<<"$out")" == SUCCESS ]] || die "Ruling status: $out"
  local ruled; ruled=$(cast receipt "$rule" --json --rpc-url "$RPC_URL" | jq -r --arg e "$(cast keccak 'JobRuled(uint256,uint16,string)')" '[.logs[] | select(.topics[0] == $e)] | length')
  [[ "$ruled" == 1 ]] || die "no JobRuled event in $rule"
  put committeeProof "$rule"
  echo "== the Committee ruled Job 1: $HASHSCAN/transaction/$rule"
}

# Adds or replaces KEY=value in the env file, keeping every other line.
set_env() {
  touch "$ENV_FILE"
  local tmp; tmp=$(mktemp)
  grep -v "^$1=" "$ENV_FILE" >"$tmp" || true
  echo "$1=$2" >>"$tmp"
  cat "$tmp" >"$ENV_FILE" && rm -f "$tmp"
}

write_env() {
  [[ -f "$DEV/secret" ]] || openssl rand -hex 32 >"$DEV/secret"
  if ! grep -q 'scripts/hedera.sh' "$ENV_FILE" 2>/dev/null; then
    [[ -f "$ENV_FILE" ]] && cp "$ENV_FILE" "$DEV/env.local.bak"
    { echo '# Written by scripts/hedera.sh: Hedera testnet deployment.'; cat "$ENV_FILE" 2>/dev/null || true; } >"$DEV/env.local.new"
    cat "$DEV/env.local.new" >"$ENV_FILE" && rm -f "$DEV/env.local.new"
  fi
  set_env HEDERA_RPC_URL "$RPC_URL"
  set_env MIST_CHAIN_ID $CHAIN_ID
  set_env MIST_START_BLOCK "$(book startBlock)"
  set_env MIST_CHAMBER_ADDRESS "$(book chamber)"
  set_env MIST_REGISTRAR_ADDRESS "$(book registrar)"
  set_env MIST_RESERVE_ADDRESS "$(book reserve)"
  set_env MIST_VERIFIER_ADDRESS "$(book verifier)"
  set_env USDC_ADDRESS "$(book usdc)"
  set_env RELAY_ROUTER_ADDRESS "$(book relayRouter)"
  set_env UNISWAP_QUOTER_ADDRESS "$(book quoter)"
  set_env GAS_RELAYER_KEY "$RELAYER_KEY"
  set_env RESERVE_ADMIN_KEY "$DEPLOYER_KEY"
  set_env KEY_ENCRYPTION_SECRET "$(cat "$DEV/secret")"
  set_env X402_PAY_TO "$DEPLOYER"
  set_env DATABASE_PATH "$DEV/hedera-agents.db"
  set_env MARKET_START_BLOCK "$(book marketStartBlock)"
  set_env MARKET_REGISTRY_ADDRESS "$(book memberRegistry)"
  set_env MARKET_ESCROW_ADDRESS "$(book marketEscrow)"
  set_env MARKET_OPERATOR_ADDRESS "$(book marketOperator)"
  set_env MARKET_COMMITTEE_ACCOUNT "$(book committeeAccount)"
  set_env MARKET_COMMITTEE_ADDRESS "$(book committee)"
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
    market
    write_env
    "$0" status
    ;;
  market)
    command -v forge >/dev/null || die "install Foundry (forge, cast)"
    command -v jq >/dev/null || die "install jq"
    keys
    market
    write_env
    market_status
    ;;
  market-proof)
    keys
    market_proof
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
    market_status
    ;;
  *) sed -n 3,16p "$0"; exit 1 ;;
esac
