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
  function transfer(address, uint256) external returns (bool);
}

/// @title RelayRouter
/// @notice A MIST middleware that pays a relayer out of the withdrawal it
/// relays. The sender proves a spend that withdraws to this contract and
/// binds its terms as `txPayload`:
///
///   txPayload = keccak256(abi.encode(swapToFeeAmount, relayerFee, finalRecipient)) >> 8
///
/// `relay` checks the payload against the terms it is given, submits the
/// spend to the Chamber, swaps `swapToFeeAmount` of the withdrawn token for
/// native gas on a Uniswap v4 pool, pays `relayerFee` of it to the caller, and
/// sends the rest of both to `finalRecipient`.
contract RelayRouter is IUnlockCallback {
  IChamber public immutable chamber;
  IPoolManager public immutable poolManager;
  /// @notice The token spends withdraw: currency1 of the pool, against native currency0.
  address public immutable token;
  uint24 public immutable poolFee;
  int24 public immutable tickSpacing;

  event Relayed(
    address indexed finalRecipient,
    address indexed relayer,
    uint256 withdrawn,
    uint256 swapped,
    uint256 nativeOut,
    uint256 relayerFee
  );

  error WrongPayload();
  error WrongWithdrawal();
  error FeeNotCovered(uint256 nativeOut, uint256 relayerFee);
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

  /// @notice The `txPayload` a spend proves for these terms: 248 bits, so it
  /// is a BN254 field element.
  function payload(uint256 swapToFeeAmount, uint256 relayerFee, address finalRecipient)
    public
    pure
    returns (uint256)
  {
    return uint256(keccak256(abi.encode(swapToFeeAmount, relayerFee, finalRecipient))) >> 8;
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

  /// @notice Submit a spend that withdraws to this contract under the terms
  /// its proof binds, and pay out. The caller is the relayer.
  function relay(
    uint256[8] calldata proof,
    uint256[14] calldata input,
    uint256[] calldata auditorCommitments,
    uint256 swapToFeeAmount,
    uint256 relayerFee,
    address finalRecipient
  ) external {
    if (input[10] != payload(swapToFeeAmount, relayerFee, finalRecipient)) revert WrongPayload();
    uint256 withdrawn = input[6];
    if (
      address(uint160(input[9])) != address(this) || address(uint160(input[7])) != token
        || swapToFeeAmount > withdrawn || finalRecipient == address(0)
    ) revert WrongWithdrawal();

    chamber.handleZkp(proof, input, auditorCommitments);

    (uint256 swapped, uint256 nativeOut) = swapToFeeAmount == 0
      ? (0, 0)
      : abi.decode(poolManager.unlock(abi.encode(swapToFeeAmount)), (uint256, uint256));
    if (nativeOut < relayerFee) revert FeeNotCovered(nativeOut, relayerFee);

    _sendNative(msg.sender, relayerFee);
    _sendNative(finalRecipient, nativeOut - relayerFee);
    if (withdrawn > swapped) IERC20Min(token).transfer(finalRecipient, withdrawn - swapped);
    emit Relayed(finalRecipient, msg.sender, withdrawn, swapped, nativeOut, relayerFee);
  }

  /// @dev Sell exactly `amountIn` token for native. Returns what the pool
  /// took (less than `amountIn` only if the pool ran out of native) and gave.
  function unlockCallback(bytes calldata data) external returns (bytes memory) {
    if (msg.sender != address(poolManager)) revert OnlyPoolManager();
    uint256 amountIn = abi.decode(data, (uint256));
    BalanceDelta delta = poolManager.swap(
      poolKey(),
      SwapParams({
        zeroForOne: false,
        amountSpecified: -int256(amountIn),
        sqrtPriceLimitX96: TickMath.MAX_SQRT_PRICE - 1
      }),
      ""
    );
    // The pool owes native (amount0 > 0) and is owed token (amount1 < 0).
    uint256 nativeOut = uint256(int256(delta.amount0()));
    uint256 owed = uint256(-int256(delta.amount1()));
    poolManager.sync(Currency.wrap(token));
    IERC20Min(token).transfer(address(poolManager), owed);
    poolManager.settle();
    poolManager.take(Currency.wrap(address(0)), address(this), nativeOut);
    return abi.encode(owed, nativeOut);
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
