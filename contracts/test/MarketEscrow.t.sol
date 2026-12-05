// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MarketEscrow} from "../src/MarketEscrow.sol";
import {MemberRegistry} from "../src/MemberRegistry.sol";
import {TestUSDC} from "../src/TestUSDC.sol";

contract MarketEscrowTest is Test {
  event JobFunded(
    uint256 indexed jobId,
    bytes32 indexed providerName,
    address indexed provider,
    address customer,
    uint256 price,
    uint64 deliveryTime,
    bytes32 briefHash
  );
  event JobAccepted(uint256 indexed jobId, uint64 deliverBy);
  event JobDeclined(uint256 indexed jobId);
  event JobRefunded(uint256 indexed jobId, address indexed customer, uint256 amount);

  uint64 constant ACCEPT_WINDOW = 24 hours;
  uint64 constant DELIVERY_TIME = 3 days;
  uint256 constant PRICE = 40e6;
  bytes32 constant BRIEF = keccak256("sealed brief");

  MemberRegistry registry;
  TestUSDC usdc;
  MarketEscrow escrow;

  address operator = makeAddr("operator");
  address provider = makeAddr("provider");
  address customer = makeAddr("customer");
  address stranger = makeAddr("stranger");
  bytes32 providerName = keccak256("provider.agent.mistcash.eth");
  bytes32 unboundName = keccak256("nobody.agent.mistcash.eth");

  function setUp() public {
    vm.warp(1_700_000_000);
    registry = new MemberRegistry();
    registry.setOperator(operator);
    vm.prank(operator);
    registry.bind(providerName, provider);

    usdc = new TestUSDC();
    escrow = new MarketEscrow(registry, IERC20(address(usdc)), ACCEPT_WINDOW);

    usdc.faucet(customer, 1_000e6);
    vm.prank(customer);
    usdc.approve(address(escrow), type(uint256).max);
  }

  function _fund() internal returns (uint256) {
    vm.prank(customer);
    return escrow.fund(providerName, PRICE, DELIVERY_TIME, BRIEF);
  }

  function _fundAndAccept() internal returns (uint256 jobId) {
    jobId = _fund();
    vm.prank(provider);
    escrow.accept(jobId);
  }

  function _status(uint256 jobId) internal view returns (MarketEscrow.Status) {
    return escrow.getJob(jobId).status;
  }

  // ---------------------------------------------------------------- constructor

  function test_constructorSetsTerms() public view {
    assertEq(address(escrow.registry()), address(registry));
    assertEq(address(escrow.token()), address(usdc));
    assertEq(escrow.acceptWindow(), ACCEPT_WINDOW);
    assertEq(escrow.jobCount(), 0);
  }

  function test_constructorRevertsOnZeroRegistry() public {
    vm.expectRevert(MarketEscrow.ZeroAddress.selector);
    new MarketEscrow(MemberRegistry(address(0)), IERC20(address(usdc)), ACCEPT_WINDOW);
  }

  function test_constructorRevertsOnZeroToken() public {
    vm.expectRevert(MarketEscrow.ZeroAddress.selector);
    new MarketEscrow(registry, IERC20(address(0)), ACCEPT_WINDOW);
  }

  function test_constructorRevertsOnZeroAcceptWindow() public {
    vm.expectRevert(MarketEscrow.ZeroWindow.selector);
    new MarketEscrow(registry, IERC20(address(usdc)), 0);
  }

  // ----------------------------------------------------------------------- fund

  function test_fundPullsPriceAndCopiesTerms() public {
    vm.expectEmit(true, true, true, true);
    emit JobFunded(1, providerName, provider, customer, PRICE, DELIVERY_TIME, BRIEF);
    uint256 jobId = _fund();

    assertEq(jobId, 1);
    assertEq(escrow.jobCount(), 1);
    assertEq(usdc.balanceOf(address(escrow)), PRICE);
    assertEq(usdc.balanceOf(customer), 1_000e6 - PRICE);

    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(job.customer, customer);
    assertEq(job.provider, provider);
    assertEq(job.providerName, providerName);
    assertEq(job.price, PRICE);
    assertEq(job.deliveryTime, DELIVERY_TIME);
    assertEq(job.briefHash, BRIEF);
    assertEq(job.fundedAt, block.timestamp);
    assertEq(job.deliverBy, 0);
    assertEq(uint8(job.status), uint8(MarketEscrow.Status.Funded));
    assertEq(escrow.acceptBy(jobId), block.timestamp + ACCEPT_WINDOW);
  }

  function test_fundAssignsSequentialIdsAndHoldsEachPrice() public {
    uint256 a = _fund();
    vm.prank(customer);
    uint256 b = escrow.fund(providerName, 7e6, 1 hours, bytes32(0));
    assertEq(a, 1);
    assertEq(b, 2);
    assertEq(escrow.jobCount(), 2);
    assertEq(usdc.balanceOf(address(escrow)), PRICE + 7e6);
    assertEq(escrow.getJob(b).price, 7e6);
    assertEq(escrow.getJob(a).price, PRICE);
  }

  function test_fundRevertsWhenProviderNameUnbound() public {
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.ProviderUnbound.selector, unboundName));
    escrow.fund(unboundName, PRICE, DELIVERY_TIME, BRIEF);
    assertEq(escrow.jobCount(), 0);
  }

  function test_fundRevertsOnZeroPrice() public {
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.ZeroPrice.selector);
    escrow.fund(providerName, 0, DELIVERY_TIME, BRIEF);
  }

  function test_fundRevertsOnZeroDeliveryTime() public {
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.ZeroDeliveryTime.selector);
    escrow.fund(providerName, PRICE, 0, BRIEF);
  }

  function test_fundRevertsWithoutAllowance() public {
    usdc.faucet(stranger, PRICE);
    vm.prank(stranger);
    vm.expectRevert("TestUSDC: allowance");
    escrow.fund(providerName, PRICE, DELIVERY_TIME, BRIEF);
    assertEq(escrow.jobCount(), 0);
  }

  function test_fundRevertsWithoutBalance() public {
    vm.startPrank(stranger);
    usdc.approve(address(escrow), PRICE);
    vm.expectRevert("TestUSDC: balance");
    escrow.fund(providerName, PRICE, DELIVERY_TIME, BRIEF);
    vm.stopPrank();
  }

  function test_fundUsesCurrentBindingAndRebindAppliesToNewJobsOnly() public {
    address newProvider = makeAddr("newProvider");
    uint256 before = _fund();
    vm.prank(operator);
    registry.bind(providerName, newProvider);
    uint256 later = _fund();

    assertEq(escrow.getJob(before).provider, provider);
    assertEq(escrow.getJob(later).provider, newProvider);

    // The old Job still answers only to the address it was funded with.
    vm.prank(newProvider);
    vm.expectRevert(MarketEscrow.NotProvider.selector);
    escrow.accept(before);
    vm.prank(provider);
    escrow.accept(before);

    vm.prank(provider);
    vm.expectRevert(MarketEscrow.NotProvider.selector);
    escrow.accept(later);
    vm.prank(newProvider);
    escrow.accept(later);
  }

  // --------------------------------------------------------------------- accept

  function test_acceptStartsDeliveryDeadline() public {
    uint256 jobId = _fund();
    skip(5 hours);
    uint64 deliverBy = uint64(block.timestamp) + DELIVERY_TIME;

    vm.expectEmit(true, false, false, true);
    emit JobAccepted(jobId, deliverBy);
    vm.prank(provider);
    escrow.accept(jobId);

    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(uint8(job.status), uint8(MarketEscrow.Status.Accepted));
    assertEq(job.deliverBy, deliverBy);
    assertEq(usdc.balanceOf(address(escrow)), PRICE);
  }

  function test_acceptAtAcceptWindowEdge() public {
    uint256 jobId = _fund();
    vm.warp(escrow.acceptBy(jobId));
    vm.prank(provider);
    escrow.accept(jobId);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Accepted));
    assertEq(escrow.getJob(jobId).deliverBy, escrow.acceptBy(jobId) + DELIVERY_TIME);
  }

  function test_acceptRevertsOneSecondPastAcceptWindow() public {
    uint256 jobId = _fund();
    vm.warp(escrow.acceptBy(jobId) + 1);
    vm.prank(provider);
    vm.expectRevert(MarketEscrow.AcceptWindowClosed.selector);
    escrow.accept(jobId);
  }

  function test_acceptRevertsForNonProvider() public {
    uint256 jobId = _fund();
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NotProvider.selector);
    escrow.accept(jobId);
    vm.prank(stranger);
    vm.expectRevert(MarketEscrow.NotProvider.selector);
    escrow.accept(jobId);
    vm.prank(operator);
    vm.expectRevert(MarketEscrow.NotProvider.selector);
    escrow.accept(jobId);
  }

  function test_acceptRevertsOnUnknownJob() public {
    vm.prank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.None));
    escrow.accept(1);
  }

  function test_acceptRevertsWhenAlreadyAccepted() public {
    uint256 jobId = _fundAndAccept();
    vm.prank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Accepted));
    escrow.accept(jobId);
  }

  function test_acceptRevertsAfterDecline() public {
    uint256 jobId = _fund();
    vm.startPrank(provider);
    escrow.decline(jobId);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Declined));
    escrow.accept(jobId);
    vm.stopPrank();
  }

  function test_acceptRevertsAfterReclaim() public {
    uint256 jobId = _fund();
    vm.warp(escrow.acceptBy(jobId) + 1);
    vm.prank(customer);
    escrow.reclaim(jobId);
    vm.prank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Refunded));
    escrow.accept(jobId);
  }

  // -------------------------------------------------------------------- decline

  function test_declineRefundsInFull() public {
    uint256 jobId = _fund();
    uint256 customerBefore = usdc.balanceOf(customer);

    vm.expectEmit(true, false, false, false);
    emit JobDeclined(jobId);
    vm.expectEmit(true, true, false, true);
    emit JobRefunded(jobId, customer, PRICE);
    vm.prank(provider);
    escrow.decline(jobId);

    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Declined));
    assertEq(usdc.balanceOf(customer), customerBefore + PRICE);
    assertEq(usdc.balanceOf(address(escrow)), 0);
    assertEq(usdc.balanceOf(provider), 0);
  }

  function test_declineAtAcceptWindowEdge() public {
    uint256 jobId = _fund();
    vm.warp(escrow.acceptBy(jobId));
    vm.prank(provider);
    escrow.decline(jobId);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Declined));
    assertEq(usdc.balanceOf(customer), 1_000e6);
  }

  function test_declineRevertsOneSecondPastAcceptWindow() public {
    uint256 jobId = _fund();
    vm.warp(escrow.acceptBy(jobId) + 1);
    vm.prank(provider);
    vm.expectRevert(MarketEscrow.AcceptWindowClosed.selector);
    escrow.decline(jobId);
  }

  function test_declineRevertsForNonProvider() public {
    uint256 jobId = _fund();
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NotProvider.selector);
    escrow.decline(jobId);
    vm.prank(stranger);
    vm.expectRevert(MarketEscrow.NotProvider.selector);
    escrow.decline(jobId);
  }

  function test_declineRevertsOnUnknownJob() public {
    vm.prank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.None));
    escrow.decline(42);
  }

  function test_declineRevertsAfterAccept() public {
    uint256 jobId = _fundAndAccept();
    vm.prank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Accepted));
    escrow.decline(jobId);
  }

  function test_declineRevertsTwice() public {
    uint256 jobId = _fund();
    vm.startPrank(provider);
    escrow.decline(jobId);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Declined));
    escrow.decline(jobId);
    vm.stopPrank();
  }

  // --------------------------------------------- reclaim after Provider silence

  function test_reclaimRevertsAtAcceptWindowEdge() public {
    uint256 jobId = _fund();
    vm.warp(escrow.acceptBy(jobId));
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NotReclaimable.selector);
    escrow.reclaim(jobId);
  }

  function test_reclaimOneSecondPastAcceptWindowRefundsInFull() public {
    uint256 jobId = _fund();
    vm.warp(escrow.acceptBy(jobId) + 1);

    vm.expectEmit(true, true, false, true);
    emit JobRefunded(jobId, customer, PRICE);
    vm.prank(customer);
    escrow.reclaim(jobId);

    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Refunded));
    assertEq(usdc.balanceOf(customer), 1_000e6);
    assertEq(usdc.balanceOf(address(escrow)), 0);
  }

  function test_reclaimRevertsRightAfterFunding() public {
    uint256 jobId = _fund();
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NotReclaimable.selector);
    escrow.reclaim(jobId);
  }

  // ------------------------------------------- reclaim after a missed deadline

  function test_reclaimRevertsAtDeliveryDeadline() public {
    uint256 jobId = _fundAndAccept();
    vm.warp(escrow.getJob(jobId).deliverBy);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NotReclaimable.selector);
    escrow.reclaim(jobId);
  }

  function test_reclaimOneSecondPastDeliveryDeadlineRefundsInFull() public {
    uint256 jobId = _fundAndAccept();
    vm.warp(escrow.getJob(jobId).deliverBy + 1);

    vm.expectEmit(true, true, false, true);
    emit JobRefunded(jobId, customer, PRICE);
    vm.prank(customer);
    escrow.reclaim(jobId);

    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Refunded));
    assertEq(usdc.balanceOf(customer), 1_000e6);
    assertEq(usdc.balanceOf(address(escrow)), 0);
    assertEq(usdc.balanceOf(provider), 0);
  }

  function test_acceptedJobIsNotReclaimableAfterAcceptWindowAlone() public {
    uint256 jobId = _fundAndAccept();
    vm.warp(escrow.acceptBy(jobId) + 1);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NotReclaimable.selector);
    escrow.reclaim(jobId);
  }

  function test_deliveryDeadlineCountsFromAcceptanceNotFunding() public {
    uint256 jobId = _fund();
    vm.warp(escrow.acceptBy(jobId));
    vm.prank(provider);
    escrow.accept(jobId);

    // Past fundedAt + deliveryTime, but within acceptedAt + deliveryTime.
    vm.warp(uint256(escrow.getJob(jobId).fundedAt) + DELIVERY_TIME + 1);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NotReclaimable.selector);
    escrow.reclaim(jobId);

    vm.warp(escrow.acceptBy(jobId) + DELIVERY_TIME + 1);
    vm.prank(customer);
    escrow.reclaim(jobId);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Refunded));
  }

  // ------------------------------------------------------ reclaim access/state

  function test_reclaimRevertsForNonCustomer() public {
    uint256 funded = _fund();
    uint256 accepted = _fundAndAccept();
    vm.warp(escrow.getJob(accepted).deliverBy + 1);

    vm.prank(provider);
    vm.expectRevert(MarketEscrow.NotCustomer.selector);
    escrow.reclaim(funded);
    vm.prank(stranger);
    vm.expectRevert(MarketEscrow.NotCustomer.selector);
    escrow.reclaim(funded);
    vm.prank(provider);
    vm.expectRevert(MarketEscrow.NotCustomer.selector);
    escrow.reclaim(accepted);
    vm.prank(stranger);
    vm.expectRevert(MarketEscrow.NotCustomer.selector);
    escrow.reclaim(accepted);
  }

  function test_reclaimRevertsOnUnknownJob() public {
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NotCustomer.selector);
    escrow.reclaim(7);
  }

  function test_reclaimRevertsTwice() public {
    uint256 jobId = _fund();
    vm.warp(escrow.acceptBy(jobId) + 1);
    vm.startPrank(customer);
    escrow.reclaim(jobId);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Refunded));
    escrow.reclaim(jobId);
    vm.stopPrank();
    assertEq(usdc.balanceOf(customer), 1_000e6);
  }

  function test_reclaimRevertsAfterDecline() public {
    uint256 jobId = _fund();
    vm.prank(provider);
    escrow.decline(jobId);
    vm.warp(escrow.acceptBy(jobId) + 1);
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Declined));
    escrow.reclaim(jobId);
    assertEq(usdc.balanceOf(customer), 1_000e6);
  }

  // ------------------------------------------------------------------ accounting

  function test_refundingOneJobLeavesOthersHeld() public {
    uint256 silent = _fund();
    uint256 accepted = _fundAndAccept();
    uint256 declined = _fund();
    assertEq(usdc.balanceOf(address(escrow)), 3 * PRICE);

    vm.prank(provider);
    escrow.decline(declined);
    assertEq(usdc.balanceOf(address(escrow)), 2 * PRICE);

    vm.warp(escrow.acceptBy(silent) + 1);
    vm.prank(customer);
    escrow.reclaim(silent);
    assertEq(usdc.balanceOf(address(escrow)), PRICE);
    assertEq(uint8(_status(accepted)), uint8(MarketEscrow.Status.Accepted));

    vm.warp(escrow.getJob(accepted).deliverBy + 1);
    vm.prank(customer);
    escrow.reclaim(accepted);
    assertEq(usdc.balanceOf(address(escrow)), 0);
    assertEq(usdc.balanceOf(customer), 1_000e6);
  }

  function test_refundsGoToEachJobsOwnCustomer() public {
    address other = makeAddr("otherCustomer");
    usdc.faucet(other, PRICE);
    vm.startPrank(other);
    usdc.approve(address(escrow), PRICE);
    uint256 otherJob = escrow.fund(providerName, PRICE, DELIVERY_TIME, BRIEF);
    vm.stopPrank();
    uint256 mine = _fund();

    vm.prank(provider);
    escrow.decline(otherJob);
    assertEq(usdc.balanceOf(other), PRICE);
    assertEq(usdc.balanceOf(customer), 1_000e6 - PRICE);

    vm.prank(other);
    vm.expectRevert(MarketEscrow.NotCustomer.selector);
    escrow.reclaim(mine);
  }

  // ------------------------------------------------------- configurable windows

  function testFuzz_acceptWindowEdges(uint64 window, uint64 deliveryTime, uint128 price) public {
    window = uint64(bound(window, 1, 365 days));
    deliveryTime = uint64(bound(deliveryTime, 1, 365 days));
    price = uint128(bound(price, 1, 500e6));

    MarketEscrow custom = new MarketEscrow(registry, IERC20(address(usdc)), window);
    vm.startPrank(customer);
    usdc.approve(address(custom), type(uint256).max);
    uint256 silent = custom.fund(providerName, price, deliveryTime, BRIEF);
    uint256 taken = custom.fund(providerName, price, deliveryTime, BRIEF);
    vm.stopPrank();

    uint256 edge = custom.acceptBy(silent);
    assertEq(edge, block.timestamp + window);

    vm.warp(edge);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NotReclaimable.selector);
    custom.reclaim(silent);
    vm.prank(provider);
    custom.accept(taken);

    vm.warp(edge + 1);
    vm.prank(provider);
    vm.expectRevert(MarketEscrow.AcceptWindowClosed.selector);
    custom.accept(silent);
    vm.prank(customer);
    custom.reclaim(silent);

    uint256 deliverBy = custom.getJob(taken).deliverBy;
    assertEq(deliverBy, edge + deliveryTime);
    vm.warp(deliverBy);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NotReclaimable.selector);
    custom.reclaim(taken);
    vm.warp(deliverBy + 1);
    vm.prank(customer);
    custom.reclaim(taken);

    assertEq(usdc.balanceOf(customer), 1_000e6);
    assertEq(usdc.balanceOf(address(custom)), 0);
  }
}
