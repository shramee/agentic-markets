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

  struct Terms {
    uint256 swapToFeeAmount;
    uint256 relayerFee;
    address finalRecipient;
  }

  function spend(uint256 amount, address to, Terms memory t) internal view returns (uint256[14] memory input) {
    input[0] = 1;
    input[6] = amount;
    input[7] = uint256(uint160(address(usdc)));
    input[9] = uint256(uint160(to));
    input[10] = router.payload(t.swapToFeeAmount, t.relayerFee, t.finalRecipient);
  }

  function relay(uint256[14] memory input, Terms memory t) internal {
    uint256[8] memory proof;
    vm.prank(relayer);
    router.relay(proof, input, new uint256[](0), t.swapToFeeAmount, t.relayerFee, t.finalRecipient);
  }

  function test_withdrawalPaysRelayerAndRecipient() public {
    Terms memory t = Terms(1e6, 3 ether, agent);
    relay(spend(10e6, address(router), t), t);
    assertEq(relayer.balance, 3 ether);
    // 1 USDC buys ~4 native in this shallow pool: what is left after the fee is the agent's gas.
    assertGt(agent.balance, 0.5 ether);
    assertLt(agent.balance, 2 ether);
    assertEq(usdc.balanceOf(agent), 9e6);
    assertEq(usdc.balanceOf(address(router)), 0);
    assertEq(address(router).balance, 0);
  }

  function test_noSwapSendsAllToRecipient() public {
    Terms memory t = Terms(0, 0, agent);
    relay(spend(10e6, address(router), t), t);
    assertEq(usdc.balanceOf(agent), 10e6);
    assertEq(agent.balance, 0);
  }

  function test_rejectsChangedTerms() public {
    Terms memory t = Terms(1e6, 3 ether, agent);
    uint256[14] memory input = spend(10e6, address(router), t);
    t.relayerFee = 4 ether;
    uint256[8] memory proof;
    vm.expectRevert(RelayRouter.WrongPayload.selector);
    router.relay(proof, input, new uint256[](0), t.swapToFeeAmount, t.relayerFee, t.finalRecipient);
  }

  function test_rejectsWithdrawalElsewhere() public {
    Terms memory t = Terms(1e6, 3 ether, agent);
    uint256[14] memory input = spend(10e6, agent, t);
    uint256[8] memory proof;
    vm.expectRevert(RelayRouter.WrongWithdrawal.selector);
    router.relay(proof, input, new uint256[](0), t.swapToFeeAmount, t.relayerFee, t.finalRecipient);
  }

  function test_rejectsSwapAboveWithdrawal() public {
    Terms memory t = Terms(11e6, 3 ether, agent);
    uint256[14] memory input = spend(10e6, address(router), t);
    uint256[8] memory proof;
    vm.expectRevert(RelayRouter.WrongWithdrawal.selector);
    router.relay(proof, input, new uint256[](0), t.swapToFeeAmount, t.relayerFee, t.finalRecipient);
  }

  function test_rejectsNoRecipient() public {
    Terms memory t = Terms(1e6, 3 ether, address(0));
    uint256[14] memory input = spend(10e6, address(router), t);
    uint256[8] memory proof;
    vm.expectRevert(RelayRouter.WrongWithdrawal.selector);
    router.relay(proof, input, new uint256[](0), t.swapToFeeAmount, t.relayerFee, t.finalRecipient);
  }

  function test_rejectsFeeTheSwapDoesNotCover() public {
    Terms memory t = Terms(0.1e6, 3 ether, agent);
    uint256[14] memory input = spend(10e6, address(router), t);
    uint256[8] memory proof;
    vm.expectPartialRevert(RelayRouter.FeeNotCovered.selector);
    router.relay(proof, input, new uint256[](0), t.swapToFeeAmount, t.relayerFee, t.finalRecipient);
  }

  receive() external payable {}
}
