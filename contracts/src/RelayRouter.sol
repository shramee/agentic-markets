// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {SwapParams} from "v4-core/src/types/PoolOperation.sol";
import {BalanceDelta} from "v4-core/src/types/BalanceDelta.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";

interface IChamber {
  function handleZkp(
    uint256[8] calldata proof,
    uint256[14] calldata input,
    uint256[] calldata auditorCommitments
  ) external;
}

interface IERC20Min {
  function balanceOf(address) external view returns (uint256);
  function transfer(address, uint256) external returns (bool);
}

/// @title RelayRouter
/// @notice Submits MIST spends that withdraw to this contract, and pays for
/// them out of the withdrawal. A Uniswap v4 swap turns part of the withdrawn
/// token into native gas: `fee` for the relayer, `gas` for the recipient. The
/// rest of the token goes to the recipient. The proof binds the order through
/// its `txPayload` public input, so a relayer can't change any term.
contract RelayRouter is IUnlockCallback {
  /// @notice Terms of one relayed spend. Native amounts count in the chain's
  /// EVM unit (tinybars on Hedera).
  struct Order {
    /// Gets the token left after the swap, and `gas`. Zero for a spend whose
    /// withdrawal only pays the relay (a private send): the rest goes to `relayer`.
    address recipient;
    /// Gets `fee` in native gas.
    address relayer;
    /// Native gas for the relayer: its max gas cost plus its cut.
    uint256 fee;
    /// Native gas bought for the recipient.
    uint256 gas;
    /// Most of the withdrawn token the swap may spend.
    uint256 maxIn;
    /// Last timestamp the order can be relayed at.
    uint256 deadline;
  }

  IChamber public immutable chamber;
  IPoolManager public immutable poolManager;
  /// @notice The token spends withdraw: currency1 of the pool, against native currency0.
  address public immutable token;
  uint24 public immutable poolFee;
  int24 public immutable tickSpacing;

  event Relayed(
    address indexed recipient,
    address indexed relayer,
    uint256 withdrawn,
    uint256 swapped,
    uint256 fee,
    uint256 gas
  );

  error WrongPayload();
  error WrongWithdrawal();
  error Expired();
  error Slippage(uint256 needed, uint256 maxIn);
  error NativeTransferFailed(address to);
  error OnlyPoolManager();

  constructor(
    IChamber chamber_,
    IPoolManager poolManager_,
    address token_,
    uint24 poolFee_,
    int24 tickSpacing_
  ) {
    chamber = chamber_;
    poolManager = poolManager_;
    token = token_;
    poolFee = poolFee_;
    tickSpacing = tickSpacing_;
  }

  /// @notice The `txPayload` a spend must prove to be relayed under `order`.
  /// 248 bits, so it is a field element.
  function payload(Order calldata order) public view returns (uint256) {
    return uint256(keccak256(abi.encode(block.chainid, address(this), order))) >> 8;
  }

  /// @notice The native / token pool the swaps go through.
  function poolKey() public view returns (PoolKey memory) {
    return PoolKey({
      currency0: Currency.wrap(address(0)),
      currency1: Currency.wrap(token),
      fee: poolFee,
      tickSpacing: tickSpacing,
      hooks: IHooks(address(0))
    });
  }

  /// @notice Submit a spend that withdraws to this contract, swap for the
  /// order's gas, and pay out. Anyone may submit; the fee goes to `order.relayer`.
  function relay(
    uint256[8] calldata proof,
    uint256[14] calldata input,
    uint256[] calldata auditorCommitments,
    Order calldata order
  ) external {
    if (block.timestamp > order.deadline) revert Expired();
    if (input[10] != payload(order)) revert WrongPayload();
    uint256 withdrawn = input[6];
    if (
      address(uint160(input[9])) != address(this)
        || address(uint160(input[7])) != token || withdrawn < order.maxIn
    ) revert WrongWithdrawal();
    if (order.recipient == address(0) && order.gas != 0) revert WrongWithdrawal();

    chamber.handleZkp(proof, input, auditorCommitments);

    uint256 swapped;
    uint256 out = order.fee + order.gas;
    if (out > 0) {
      swapped = abi.decode(poolManager.unlock(abi.encode(out, order.maxIn)), (uint256));
    }
    _sendNative(order.relayer, order.fee);
    address rest = order.recipient == address(0) ? order.relayer : order.recipient;
    _sendNative(order.recipient, order.gas);
    if (withdrawn > swapped) IERC20Min(token).transfer(rest, withdrawn - swapped);
    emit Relayed(order.recipient, order.relayer, withdrawn, swapped, order.fee, order.gas);
  }

  /// @dev Buy exactly `out` native with at most `maxIn` token.
  function unlockCallback(bytes calldata data) external returns (bytes memory) {
    if (msg.sender != address(poolManager)) revert OnlyPoolManager();
    (uint256 out, uint256 maxIn) = abi.decode(data, (uint256, uint256));
    BalanceDelta delta = poolManager.swap(
      poolKey(),
      SwapParams({
        zeroForOne: false,
        amountSpecified: int256(out),
        sqrtPriceLimitX96: TickMath.MAX_SQRT_PRICE - 1
      }),
      ""
    );
    // Exact output: the pool owes `out` native (amount0 > 0) and is owed token (amount1 < 0).
    uint256 got = uint256(int256(delta.amount0()));
    uint256 owed = uint256(-int256(delta.amount1()));
    if (got != out || owed > maxIn) revert Slippage(owed, maxIn);
    poolManager.sync(Currency.wrap(token));
    IERC20Min(token).transfer(address(poolManager), owed);
    poolManager.settle();
    poolManager.take(Currency.wrap(address(0)), address(this), out);
    return abi.encode(owed);
  }

  function _sendNative(address to, uint256 amount) private {
    if (amount == 0) return;
    (bool ok,) = to.call{value: amount}("");
    if (!ok) revert NativeTransferFailed(to);
  }

  /// @notice Native comes in only from the pool manager's `take`.
  receive() external payable {
    if (msg.sender != address(poolManager)) revert OnlyPoolManager();
  }
}
