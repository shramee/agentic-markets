#!/usr/bin/env bash
#
# Sepolia ENSv2: mistcash.eth, the `agent` UserRegistry that issues
# <name>.agent.mistcash.eth, and one PermissionedResolver for their records,
# all on the stock ENSv2 contracts (docs.ens.domains/learn/deployments).
#
#   scripts/sepolia-ens.sh up       Register and deploy what is missing, grant the operator, turn ENS on in web/.env.local
#   scripts/sepolia-ens.sh status   Check every step on chain and resolve operator.agent.mistcash.eth
#
# Keys: SEPOLIA_DEPLOYER_KEY (default: PRIVATE_KEY in $MIST_DIR/core-deploy/.env)
# owns mistcash.eth, both registries and the resolver, and pays for setup. The
# operator key is generated once into .dev/sepolia-ens-operator.key and topped
# up to OPERATOR_ETH. It holds the `agent` registry's registrar role and the
# resolver's address and text setter roles.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIST_DIR="${MIST_DIR:-$HOME/www/mist}"
DEV="$ROOT/.dev"
BOOK="$DEV/sepolia-ens.json"
ENV_FILE="$ROOT/web/.env.local"
RPC_URL="${SEPOLIA_RPC_URL:-https://sepolia.gateway.tenderly.co}"
CHAIN_ID=11155111

LABEL="${ENS_LABEL:-mistcash}"
SUB=agent
CHECK=operator
NAME="$LABEL.eth"
PARENT="$SUB.$NAME"
YEARS="${ENS_YEARS:-10}"
OPERATOR_ETH="${OPERATOR_ETH:-0.5}"

# ENSv2 on Sepolia: docs.ens.domains/learn/deployments, sources at
# ensdomains/contracts-v2@5026725d2a927f84de3a3a34b5bfe6cb92ae7cbb.
ROOT_REGISTRY=0xb458d6a3a77919449d03e7a6903c26827c1ec43f
ETH_REGISTRY=0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4
ETH_REGISTRAR=0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3
VERIFIABLE_FACTORY=0xda70306c98e97ece36f997a21368e53298572991
USER_REGISTRY_IMPL=0x0822d199699f0a9d378617817a1439663234a126
PERMISSIONED_RESOLVER_IMPL=0x115eb53f0c60696633855f90b138178fb40b2b2c
UNIVERSAL_RESOLVER_V2=0x24e1d8e068620b647ca097f961a61055f4f42d72
UNIVERSAL_RESOLVER_PROXY=0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe
MOCK_USDC=0x240b0316df57887dbbe58b586508b19e633a14aa

# EnhancedAccessControl roles (RegistryRolesLib, PermissionedResolverLib).
ROLES_ALL=0x1111111111111111111111111111111111111111111111111111111111111111
ROLE_REGISTRAR=0x1                # 1 << 0
ROLE_SET_ADDRESS=0x1              # 1 << 0
ROLE_SET_TEXT=0x10                # 1 << 4
MAX_EXPIRY=18446744073709551615   # 2^64 - 1
COIN_ETH=60

mkdir -p "$DEV"
die() { echo "error: $*" >&2; exit 1; }
book() { jq -r ".$1 // empty" "$BOOK" 2>/dev/null || true; }
put() { local tmp; tmp=$(mktemp); jq --arg v "$2" ".$1 = \$v" "$BOOK" >"$tmp" && mv "$tmp" "$BOOK"; }
# Public RPCs drop connections now and then: retry reads.
retry() { local i; for i in 1 2 3 4; do "$@" 2>/dev/null && return; sleep 3; done; "$@"; }
has_code() { [[ -n "${1:-}" && "$(retry cast code "$1" --rpc-url "$RPC_URL")" != "0x" ]]; }
call() { retry cast call "$@" --rpc-url "$RPC_URL"; }
now() { retry cast block latest --field timestamp --rpc-url "$RPC_URL"; }
# settled <check...>: re-reads a few times before a check counts as false, so a
# lagging or failed read never sends a duplicate transaction.
settled() { local i; for i in 1 2 3 4; do "$@" && return; sleep 5; done; return 1; }
lower() { tr '[:upper:]' '[:lower:]'; }
same() { [[ "$(echo "$1" | lower)" == "$(echo "$2" | lower)" ]]; }
# DNS wire format of a dotted name, as ENSv2 resolvers and the Universal Resolver take it.
dns() { python3 -c "import sys; print('0x' + b''.join(bytes([len(l)]) + l.encode() for l in sys.argv[1].split('.')).hex() + '00')" "$1"; }

# tx <step> <key> <to> <sig> [args...]: send, retrying nonce races with other
# users of the key, and record the hash under .txs.<step>.
tx() {
  local step=$1 key=$2 out i; shift 2
  for i in 1 2 3 4 5; do
    if out=$(cast send "$@" --private-key "$key" --rpc-url "$RPC_URL" --json 2>&1); then
      [[ "$(jq -r .status <<<"$out")" == "0x1" ]] || die "$step reverted: $(jq -r .transactionHash <<<"$out")"
      put "txs.$step" "$(jq -r .transactionHash <<<"$out")"
      echo "   $step: https://sepolia.etherscan.io/tx/$(book "txs.$step")"
      return
    fi
    grep -qiE 'nonce too low|replacement transaction underpriced|already known' <<<"$out" || die "$step: $out"
    echo "   $step: nonce race, retrying"; sleep 3
  done
  die "$step: $out"
}

keys() {
  if [[ -z "${SEPOLIA_DEPLOYER_KEY:-}" ]]; then
    [[ -f "$MIST_DIR/core-deploy/.env" ]] || die "set SEPOLIA_DEPLOYER_KEY or MIST_DIR"
    SEPOLIA_DEPLOYER_KEY=$(set -a; . "$MIST_DIR/core-deploy/.env"; echo "$PRIVATE_KEY")
  fi
  DEPLOYER_KEY=$SEPOLIA_DEPLOYER_KEY
  DEPLOYER=$(cast wallet address --private-key "$DEPLOYER_KEY")
  if [[ ! -f "$DEV/sepolia-ens-operator.key" ]]; then
    (umask 077; cast wallet new --json | jq -r '(.data // .) | (if type == "array" then .[0] else . end) | .private_key' >"$DEV/sepolia-ens-operator.key")
  fi
  OPERATOR_KEY=$(cat "$DEV/sepolia-ens-operator.key")
  OPERATOR=$(cast wallet address --private-key "$OPERATOR_KEY")
  [[ -f "$BOOK" ]] || echo '{}' >"$BOOK"
  local tmp; tmp=$(mktemp)
  jq --arg name "$NAME" --arg parent "$PARENT" --arg owner "$DEPLOYER" --arg operator "$OPERATOR" \
    --arg rootRegistry $ROOT_REGISTRY --arg ethRegistry $ETH_REGISTRY --arg ethRegistrar $ETH_REGISTRAR \
    --arg factory $VERIFIABLE_FACTORY --arg userRegistryImpl $USER_REGISTRY_IMPL \
    --arg resolverImpl $PERMISSIONED_RESOLVER_IMPL --arg ur $UNIVERSAL_RESOLVER_V2 \
    --arg urProxy $UNIVERSAL_RESOLVER_PROXY --arg usdc $MOCK_USDC \
    '. + {chainId: 11155111, name: $name, parent: $parent, owner: $owner, operator: $operator,
          ens: {rootRegistry: $rootRegistry, ethRegistry: $ethRegistry, ethRegistrar: $ethRegistrar,
                verifiableFactory: $factory, userRegistryImpl: $userRegistryImpl,
                permissionedResolverImpl: $resolverImpl, universalResolverV2: $ur,
                universalResolverProxy: $urProxy, mockUsdc: $usdc}}' "$BOOK" >"$tmp" && mv "$tmp" "$BOOK"
}

# proxy <bookKey> <impl> <kind> <initCalldata>: a VerifiableFactory proxy of
# <impl> at the address its salt fixes, so reruns find it instead of redeploying.
proxy() {
  local key=$1 impl=$2 kind=$3 init=$4 salt addr
  salt=$(cast keccak "$(cast abi-encode 'f(bytes32,bytes32,uint256)' "$(cast keccak "$kind")" "$(cast namehash "$NAME")" 0)")
  addr=$(call $VERIFIABLE_FACTORY 'predictProxyAddress(address,uint256)(address)' "$DEPLOYER" "$salt")
  if ! has_code "$addr"; then
    echo "== deploying $key ($kind proxy)"
    tx "$key" "$DEPLOYER_KEY" $VERIFIABLE_FACTORY 'deployProxy(address,uint256,bytes)' "$impl" "$salt" "$init"
    # Load-balanced RPCs can serve a block behind the receipt.
    local i; for i in 1 2 3 4 5 6; do has_code "$addr" && break; sleep 5; done
    has_code "$addr" || die "$key deploy failed"
  fi
  put "$key" "$addr"
}

contracts() {
  proxy resolver $PERMISSIONED_RESOLVER_IMPL PermissionedResolver \
    "$(cast calldata 'initialize((address,uint256)[],bytes[])' "[($DEPLOYER,$ROLES_ALL)]" '[]')"
  # Two registries: mistcash.eth's children (holds `agent`) and agent.mistcash.eth's (Member names).
  proxy nameRegistry $USER_REGISTRY_IMPL "UserRegistry:$NAME" \
    "$(cast calldata 'initialize((address,uint256)[])' "[($DEPLOYER,$ROLES_ALL)]")"
  proxy agentRegistry $USER_REGISTRY_IMPL "UserRegistry:$PARENT" \
    "$(cast calldata 'initialize((address,uint256)[])' "[($DEPLOYER,$ROLES_ALL)]")"
}

# mistcash.eth through the ETHRegistrar: commit, wait out MIN_COMMITMENT_AGE,
# pay in the registrar's MockUSDC and register with our registry and resolver.
register_name() {
  local owner; owner=$(call $ETH_REGISTRY 'findOwner(string)(address)' "$LABEL")
  if same "$owner" "$DEPLOYER"; then
    local token; token=$(call $ETH_REGISTRY 'findTokenId(string)(uint256)' "$LABEL" | awk '{print $1}')
    same "$(call $ETH_REGISTRY 'getSubregistry(string)(address)' "$LABEL")" "$(book nameRegistry)" ||
      tx setNameSubregistry "$DEPLOYER_KEY" $ETH_REGISTRY 'setSubregistry(uint256,address)' "$token" "$(book nameRegistry)"
    same "$(call $ETH_REGISTRY 'getResolver(string)(address)' "$LABEL")" "$(book resolver)" ||
      tx setNameResolver "$DEPLOYER_KEY" $ETH_REGISTRY 'setResolver(uint256,address)' "$token" "$(book resolver)"
    return
  fi
  [[ "$(call $ETH_REGISTRAR 'isAvailable(string)(bool)' "$LABEL")" == "true" ]] ||
    die "$NAME is held by $owner"
  local duration=$((YEARS * 31536000)) secret commitment at min max now
  secret=$(book commitSecret)
  if [[ -z "$secret" ]]; then secret=$(cast keccak "$(openssl rand -hex 32)"); put commitSecret "$secret"; fi
  commitment=$(call $ETH_REGISTRAR 'makeCommitment(string,address,bytes32,address,address,uint64,bytes32)(bytes32)' \
    "$LABEL" "$DEPLOYER" "$secret" "$(book nameRegistry)" "$(book resolver)" $duration 0x0000000000000000000000000000000000000000000000000000000000000000)
  min=$(call $ETH_REGISTRAR 'MIN_COMMITMENT_AGE()(uint64)' | awk '{print $1}')
  max=$(call $ETH_REGISTRAR 'MAX_COMMITMENT_AGE()(uint64)' | awk '{print $1}')
  at=$(call $ETH_REGISTRAR 'commitmentAt(bytes32)(uint64)' "$commitment" | awk '{print $1}')
  now=$(now)
  if (( at == 0 || now >= at + max )); then
    echo "== committing to $NAME"
    tx commit "$DEPLOYER_KEY" $ETH_REGISTRAR 'commit(bytes32)' "$commitment"
    at=$(call $ETH_REGISTRAR 'commitmentAt(bytes32)(uint64)' "$commitment" | awk '{print $1}')
  fi
  echo "== waiting out the ${min}s commitment age"
  while now=$(now); (( now < at + min )); do sleep 6; done
  local base premium price
  read -r base premium < <(call $ETH_REGISTRAR 'getRegisterPrice(string,uint64,address)(uint256,uint256)' "$LABEL" $duration $MOCK_USDC | awk '{print $1}' | xargs)
  price=$((base + premium))
  echo "== registering $NAME for $YEARS years ($(python3 -c "print($price/1e6)") MockUSDC)"
  (( $(call $MOCK_USDC 'balanceOf(address)(uint256)' "$DEPLOYER" | awk '{print $1}') >= price )) ||
    tx mintUsdc "$DEPLOYER_KEY" $MOCK_USDC 'mint(address,uint256)' "$DEPLOYER" $price
  (( $(call $MOCK_USDC 'allowance(address,address)(uint256)' "$DEPLOYER" $ETH_REGISTRAR | awk '{print $1}') >= price )) ||
    tx approveUsdc "$DEPLOYER_KEY" $MOCK_USDC 'approve(address,uint256)' $ETH_REGISTRAR $price
  tx register "$DEPLOYER_KEY" $ETH_REGISTRAR 'register(string,address,bytes32,address,address,uint64,address,bytes32)' \
    "$LABEL" "$DEPLOYER" "$secret" "$(book nameRegistry)" "$(book resolver)" $duration $MOCK_USDC 0x0000000000000000000000000000000000000000000000000000000000000000
  same "$(call $ETH_REGISTRY 'findOwner(string)(address)' "$LABEL")" "$DEPLOYER" || die "$NAME did not register"
}

# `agent` in mistcash.eth's registry, with the agent registry as its subregistry.
attach_agent() {
  local reg; reg=$(book nameRegistry)
  if same "$(call "$reg" 'findOwner(string)(address)' $SUB)" "$DEPLOYER"; then
    local token; token=$(call "$reg" 'findTokenId(string)(uint256)' $SUB | awk '{print $1}')
    same "$(call "$reg" 'getSubregistry(string)(address)' $SUB)" "$(book agentRegistry)" ||
      tx setAgentSubregistry "$DEPLOYER_KEY" "$reg" 'setSubregistry(uint256,address)' "$token" "$(book agentRegistry)"
    same "$(call "$reg" 'getResolver(string)(address)' $SUB)" "$(book resolver)" ||
      tx setAgentResolver "$DEPLOYER_KEY" "$reg" 'setResolver(uint256,address)' "$token" "$(book resolver)"
    return
  fi
  echo "== attaching the $PARENT registry"
  tx registerAgent "$DEPLOYER_KEY" "$reg" 'register(string,address,address,address,uint256,uint64)' \
    $SUB "$DEPLOYER" "$(book agentRegistry)" "$(book resolver)" $ROLES_ALL $MAX_EXPIRY
}

# Canonical parents, so each registry knows the name it serves.
parents() {
  local p
  p=$(call "$(book nameRegistry)" 'getParent()(address,string)' | xargs)
  same "$p" "$ETH_REGISTRY $LABEL" || tx setNameParent "$DEPLOYER_KEY" "$(book nameRegistry)" 'setParent(address,string)' $ETH_REGISTRY "$LABEL"
  p=$(call "$(book agentRegistry)" 'getParent()(address,string)' | xargs)
  same "$p" "$(book nameRegistry) $SUB" || tx setAgentParent "$DEPLOYER_KEY" "$(book agentRegistry)" 'setParent(address,string)' "$(book nameRegistry)" $SUB
}

operator() {
  [[ "$(call "$(book agentRegistry)" 'hasRootRoles(uint256,address)(bool)' $ROLE_REGISTRAR "$OPERATOR")" == "true" ]] ||
    tx grantRegistrar "$DEPLOYER_KEY" "$(book agentRegistry)" 'grantRootRoles(uint256,address)' $ROLE_REGISTRAR "$OPERATOR"
  local setters=$((ROLE_SET_ADDRESS | ROLE_SET_TEXT))
  [[ "$(call "$(book resolver)" 'hasRootRoles(uint256,address)(bool)' $setters "$OPERATOR")" == "true" ]] ||
    tx grantSetters "$DEPLOYER_KEY" "$(book resolver)" 'grantRootRoles(uint256,address)' $setters "$OPERATOR"
  local bal; bal=$(retry cast balance "$OPERATOR" --rpc-url "$RPC_URL" --ether)
  if python3 -c "import sys; sys.exit(0 if $bal < $OPERATOR_ETH / 2 else 1)"; then
    echo "== funding operator $OPERATOR with $OPERATOR_ETH ETH"
    tx fundOperator "$DEPLOYER_KEY" "$OPERATOR" --value "${OPERATOR_ETH}ether"
  fi
}

# operator.agent.mistcash.eth: the operator registers its own name and address
# record with the roles it was granted, which `status` resolves end to end.
check_name() {
  local reg name; reg=$(book agentRegistry); name="$CHECK.$PARENT"
  owned() { same "$(call "$reg" 'findOwner(string)(address)' $CHECK)" "$OPERATOR"; }
  # A PermissionedResolver answers profile calls only through resolve(name, data).
  has_addr() {
    same "$(cast abi-decode 'f()(address)' "$(call "$(book resolver)" 'resolve(bytes,bytes)(bytes)' "$(dns "$name")" \
      "$(cast calldata 'addr(bytes32)' "$(cast namehash "$name")")")" 2>/dev/null)" "$OPERATOR"
  }
  if ! settled owned; then
    echo "== registering $name as the operator"
    tx registerCheck "$OPERATOR_KEY" "$reg" 'register(string,address,address,address,uint256,uint64)' \
      $CHECK "$OPERATOR" 0x0000000000000000000000000000000000000000 "$(book resolver)" 0 $MAX_EXPIRY
  fi
  settled has_addr ||
    tx setCheckAddr "$OPERATOR_KEY" "$(book resolver)" 'setAddress(bytes,uint256,bytes)' "$(dns "$name")" $COIN_ETH "$OPERATOR"
}

# Adds or replaces each KEY=value in web/.env.local, keeping every other line.
set_env() {
  touch "$ENV_FILE"
  local tmp; tmp=$(mktemp)
  grep -v "^$1=" "$ENV_FILE" >"$tmp" || true
  echo "$1=$2" >>"$tmp"
  mv "$tmp" "$ENV_FILE"
}

write_env() {
  set_env SEPOLIA_RPC_URL "$RPC_URL"
  set_env ENS_CHAIN_ID $CHAIN_ID
  set_env ENS_PARENT_NAME "$PARENT"
  set_env ENS_REGISTRY_ADDRESS "$(book agentRegistry)"
  set_env ENS_RESOLVER_ADDRESS "$(book resolver)"
  set_env ENS_OPERATOR_KEY "$OPERATOR_KEY"
  echo "== wrote ENS settings to web/.env.local (ENS on: $PARENT)"
}

# resolve <universalResolver> <name> -> the name's ETH address
resolve() {
  local out
  out=$(call "$1" 'resolve(bytes,bytes)(bytes,address)' "$(dns "$2")" "$(cast calldata 'addr(bytes32)' "$(cast namehash "$2")")") || return 1
  cast abi-decode 'f()(address)' "$(head -1 <<<"$out")"
}

status() {
  local fail=0 name="$CHECK.$PARENT" got
  ok() { if eval "$2"; then echo "ok    $1"; else echo "FAIL  $1"; fail=1; fi; }
  jq 'del(.commitSecret)' "$BOOK"
  ok "$NAME owned by $DEPLOYER" 'same "$(call $ETH_REGISTRY "findOwner(string)(address)" "$LABEL")" "$DEPLOYER"'
  echo "      expires $(date -r "$(call $ETH_REGISTRY 'findExpiry(string)(uint64)' "$LABEL" | awk '{print $1}')" -u +%F 2>/dev/null || true)"
  ok "$NAME subregistry is nameRegistry" 'same "$(call $ETH_REGISTRY "getSubregistry(string)(address)" "$LABEL")" "$(book nameRegistry)"'
  ok "$NAME resolver is the PermissionedResolver" 'same "$(call $ETH_REGISTRY "getResolver(string)(address)" "$LABEL")" "$(book resolver)"'
  ok "$PARENT subregistry is agentRegistry" 'same "$(call "$(book nameRegistry)" "getSubregistry(string)(address)" $SUB)" "$(book agentRegistry)"'
  ok "$PARENT resolver is the PermissionedResolver" 'same "$(call "$(book nameRegistry)" "getResolver(string)(address)" $SUB)" "$(book resolver)"'
  ok "nameRegistry parent is $NAME" '[[ "$(call "$(book nameRegistry)" "getParent()(address,string)" | xargs | lower)" == "$(echo "$ETH_REGISTRY $LABEL" | lower)" ]]'
  ok "agentRegistry parent is $PARENT" '[[ "$(call "$(book agentRegistry)" "getParent()(address,string)" | xargs | lower)" == "$(echo "$(book nameRegistry) $SUB" | lower)" ]]'
  ok "operator $OPERATOR holds ROLE_REGISTRAR on agentRegistry" '[[ "$(call "$(book agentRegistry)" "hasRootRoles(uint256,address)(bool)" $ROLE_REGISTRAR "$OPERATOR")" == true ]]'
  ok "operator holds ROLE_SET_ADDRESS and ROLE_SET_TEXT on the resolver" '[[ "$(call "$(book resolver)" "hasRootRoles(uint256,address)(bool)" $((ROLE_SET_ADDRESS | ROLE_SET_TEXT)) "$OPERATOR")" == true ]]'
  for ur in $UNIVERSAL_RESOLVER_V2 $UNIVERSAL_RESOLVER_PROXY; do
    got=$(resolve $ur "$name" || echo none)
    ok "$name resolves to the operator through $ur ($got)" 'same "$got" "$OPERATOR"'
  done
  echo "operator:  $OPERATOR $(retry cast balance "$OPERATOR" --rpc-url "$RPC_URL" --ether) ETH"
  return $fail
}

case "${1:-up}" in
  up)
    command -v cast >/dev/null || die "install Foundry (cast)"
    command -v jq >/dev/null || die "install jq"
    keys
    contracts
    register_name
    attach_agent
    parents
    operator
    check_name
    write_env
    status
    ;;
  status)
    [[ -f "$BOOK" ]] || die "no setup yet: scripts/sepolia-ens.sh up"
    keys
    status
    ;;
  *) sed -n 3,15p "$0"; exit 1 ;;
esac
