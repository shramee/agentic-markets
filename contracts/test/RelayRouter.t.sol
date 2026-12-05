// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {PoolManager} from "v4-core/src/PoolManager.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {PoolModifyLiquidityTest} from "v4-core/src/test/PoolModifyLiquidityTest.sol";
import {ModifyLiquidityParams} from "v4-core/src/types/PoolOperation.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {TestUSDC} from "../src/TestUSDC.sol";
import {RelayRouter, IChamber} from "../src/RelayRouter.sol";

/// Stands in for MIST's Chamber: pays the proof's withdrawal out of its
/// balance, as the reserve would, and refuses a replayed spend.
contract ChamberStandIn {
  mapping(uint256 => bool) public spent;

  function handleZkp(uint256[8] calldata, uint256[14] calldata input, uint256[] calldata) external {
    require(!spent[input[0]], "double spend");
    spent[input[0]] = true;
    if (input[6] > 0) TestUSDC(address(uint160(input[7]))).transfer(address(uint160(input[9])), input[6]);
  }
}

contract RelayRouterTest is Test {
  TestUSDC usdc;
  PoolManager manager;
  ChamberStandIn chamber;
  RelayRouter router;
  address relayer = makeAddr("relayer");
  address agent = makeAddr("agent");
  uint256 nullifier;

  function setUp() public {
    usdc = new TestUSDC();
    manager = new PoolManager(address(this));
    chamber = new ChamberStandIn();
    router = new RelayRouter(IChamber(address(chamber)), IPoolManager(address(manager)), address(usdc), 3000, 60);
    usdc.faucet(address(chamber), 1_000e6);

    // 1 native = 0.2 USDC, both 18/6 decimals: price = 0.2e6 / 1e18.
    PoolKey memory key = router.poolKey();
    manager.initialize(key, TickMath.getSqrtPriceAtTick(-292440)); // 1.0001^tick ~ 0.2e6 / 1e18
    PoolModifyLiquidityTest lp = new PoolModifyLiquidityTest(manager);
    usdc.faucet(address(this), 1_000e6);
    usdc.approve(address(lp), type(uint256).max);
    vm.deal(address(this), 1_000 ether);
    lp.modifyLiquidity{value: 500 ether}(
      key, ModifyLiquidityParams({tickLower: -887220, tickUpper: 887220, liquidityDelta: 1e13, salt: 0}), ""
    );
  }

  function order(address recipient, uint256 fee, uint256 gas, uint256 maxIn) internal view returns (RelayRouter.Order memory) {
    return RelayRouter.Order({recipient: recipient, relayer: relayer, fee: fee, gas: gas, maxIn: maxIn, deadline: block.timestamp + 60});
  }

  function spend(uint256 amount, address to, RelayRouter.Order memory o) internal view returns (uint256[14] memory input) {
    input[0] = nullifier + 1;
    input[6] = amount;
    input[7] = uint256(uint160(address(usdc)));
    input[9] = uint256(uint160(to));
    input[10] = router.payload(o);
  }

  function relay(uint256 amount, RelayRouter.Order memory o) internal {
    uint256[8] memory proof;
    router.relay(proof, spend(amount, address(router), o), new uint256[](0), o);
  }

  function test_fundsAgentPaysRelayerAndGas() public {
    RelayRouter.Order memory o = order(agent, 0.5 ether, 2 ether, 1e6);
    relay(10e6, o);
    assertEq(relayer.balance, 0.5 ether);
    assertEq(agent.balance, 2 ether);
    uint256 swapped = 10e6 - usdc.balanceOf(agent);
    assertGt(swapped, 0.5e6); // 2.5 native at ~0.2 plus the pool fee
    assertLe(swapped, 1e6);
    assertEq(usdc.balanceOf(address(router)), 0);
    assertEq(address(router).balance, 0);
  }

  function test_feeOnlySpendLeavesRestToRelayer() public {
    RelayRouter.Order memory o = order(address(0), 0.5 ether, 0, 0.2e6);
    relay(0.2e6, o);
    assertEq(relayer.balance, 0.5 ether);
    assertGt(usdc.balanceOf(relayer), 0); // the unswapped part of maxIn
    assertEq(usdc.balanceOf(address(router)), 0);
  }

  function test_rejectsChangedOrder() public {
    RelayRouter.Order memory o = order(agent, 0.5 ether, 2 ether, 1e6);
    uint256[8] memory proof;
    uint256[14] memory input = spend(10e6, address(router), o);
    o.fee = 5 ether;
    vm.expectRevert(RelayRouter.WrongPayload.selector);
    router.relay(proof, input, new uint256[](0), o);
  }

  function test_rejectsWithdrawalElsewhere() public {
    RelayRouter.Order memory o = order(agent, 0.5 ether, 0, 1e6);
    uint256[8] memory proof;
    uint256[14] memory input = spend(10e6, agent, o);
    vm.expectRevert(RelayRouter.WrongWithdrawal.selector);
    router.relay(proof, input, new uint256[](0), o);
  }

  function test_rejectsExpired() public {
    RelayRouter.Order memory o = order(agent, 0.5 ether, 0, 1e6);
    uint256[8] memory proof;
    uint256[14] memory input = spend(10e6, address(router), o);
    vm.warp(o.deadline + 1);
    vm.expectRevert(RelayRouter.Expired.selector);
    router.relay(proof, input, new uint256[](0), o);
  }

  function test_rejectsSwapAboveMaxIn() public {
    RelayRouter.Order memory o = order(agent, 0.5 ether, 2 ether, 0.1e6);
    uint256[8] memory proof;
    uint256[14] memory input = spend(10e6, address(router), o);
    vm.expectPartialRevert(RelayRouter.Slippage.selector);
    router.relay(proof, input, new uint256[](0), o);
  }

  receive() external payable {}
}
