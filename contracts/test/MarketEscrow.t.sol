// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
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
  event JobDelivered(uint256 indexed jobId, bytes32 deliveryHash);
  event DeliveryAccepted(uint256 indexed jobId);
  event RevisionRequested(uint256 indexed jobId, bytes32 revisionHash, uint64 deliverBy);
  event JobReleased(uint256 indexed jobId, address indexed provider, uint256 amount, uint256 fee);
  event JobDisputed(uint256 indexed jobId, bytes32 disputeHash, uint64 respondBy);
  event DisputeResponded(uint256 indexed jobId, bytes32 responseHash);
  event JobRuled(uint256 indexed jobId, uint16 customerBps, string reason);
  event FeeAddressSet(address indexed feeAddress);
  event CommitteeSet(address indexed committee);

  uint64 constant ACCEPT_WINDOW = 24 hours;
  uint64 constant INSPECTION_WINDOW = 72 hours;
  uint64 constant RESPONSE_WINDOW = 72 hours;
  uint64 constant DELIVERY_TIME = 3 days;
  uint256 constant PRICE = 40e6;
  bytes32 constant BRIEF = keccak256("sealed brief");
  bytes32 constant DELIVERY = keccak256("sealed delivery");
  bytes32 constant REDELIVERY = keccak256("sealed second delivery");
  bytes32 constant NOTE = keccak256("sealed revision note");
  bytes32 constant STATEMENT = keccak256("sealed dispute statement");
  bytes32 constant RESPONSE = keccak256("sealed dispute response");
  string constant REASON = "Delivery misses two of the brief's three requirements.";

  MemberRegistry registry;
  TestUSDC usdc;
  MarketEscrow escrow;

  address operator = makeAddr("operator");
  address provider = makeAddr("provider");
  address customer = makeAddr("customer");
  address stranger = makeAddr("stranger");
  address platform = makeAddr("platform");
  address committee = makeAddr("committee");
  bytes32 providerName = keccak256("provider.agent.mistcash.eth");
  bytes32 unboundName = keccak256("nobody.agent.mistcash.eth");

  function setUp() public {
    vm.warp(1_700_000_000);
    registry = new MemberRegistry();
    registry.setOperator(operator);
    vm.prank(operator);
    registry.bind(providerName, provider);

    usdc = new TestUSDC();
    escrow = new MarketEscrow(
      registry, IERC20(address(usdc)), ACCEPT_WINDOW, INSPECTION_WINDOW, RESPONSE_WINDOW, committee
    );
    escrow.setFeeAddress(platform);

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

  function _fundAcceptAndDeliver() internal returns (uint256 jobId) {
    jobId = _fundAndAccept();
    vm.prank(provider);
    escrow.deliver(jobId, DELIVERY);
  }

  /// A Job revised once and back with the Provider for its second Delivery.
  function _revised() internal returns (uint256 jobId) {
    jobId = _fundAcceptAndDeliver();
    vm.prank(customer);
    escrow.requestRevision(jobId, NOTE);
  }

  function _disputedAtPrice(uint256 price) internal returns (uint256 jobId) {
    vm.prank(customer);
    jobId = escrow.fund(providerName, price, DELIVERY_TIME, BRIEF);
    vm.startPrank(provider);
    escrow.accept(jobId);
    escrow.deliver(jobId, DELIVERY);
    vm.stopPrank();
    vm.prank(customer);
    escrow.dispute(jobId, STATEMENT);
  }

  function _disputed() internal returns (uint256) {
    return _disputedAtPrice(PRICE);
  }

  /// A Disputed Job the Provider has answered, ready for a Ruling.
  function _responded() internal returns (uint256 jobId) {
    jobId = _disputed();
    vm.prank(provider);
    escrow.respond(jobId, RESPONSE);
  }

  function _assertNoLog(bytes32 topic) internal {
    Vm.Log[] memory logs = vm.getRecordedLogs();
    for (uint256 i; i < logs.length; i++) {
      assertTrue(logs[i].topics[0] != topic, "unexpected event");
    }
  }

  function _status(uint256 jobId) internal view returns (MarketEscrow.Status) {
    return escrow.getJob(jobId).status;
  }

  // ---------------------------------------------------------------- constructor

  function test_constructorSetsTerms() public view {
    assertEq(address(escrow.registry()), address(registry));
    assertEq(address(escrow.token()), address(usdc));
    assertEq(escrow.acceptWindow(), ACCEPT_WINDOW);
    assertEq(escrow.inspectionWindow(), INSPECTION_WINDOW);
    assertEq(escrow.responseWindow(), RESPONSE_WINDOW);
    assertEq(escrow.owner(), address(this));
    assertEq(escrow.feeAddress(), platform);
    assertEq(escrow.committee(), committee);
    assertEq(escrow.FEE_BPS(), 2_500);
    assertEq(escrow.MAX_BPS(), 10_000);
    assertEq(escrow.jobCount(), 0);
  }

  function test_deployerOwnsAndReceivesTheFeeByDefault() public {
    address deployer = makeAddr("deployer");
    vm.expectEmit(true, false, false, false);
    emit FeeAddressSet(deployer);
    vm.prank(deployer);
    MarketEscrow fresh = new MarketEscrow(
      registry, IERC20(address(usdc)), ACCEPT_WINDOW, INSPECTION_WINDOW, RESPONSE_WINDOW, committee
    );
    assertEq(fresh.owner(), deployer);
    assertEq(fresh.feeAddress(), deployer);
  }

  function test_constructorRevertsOnZeroInspectionWindow() public {
    vm.expectRevert(MarketEscrow.ZeroWindow.selector);
    new MarketEscrow(registry, IERC20(address(usdc)), ACCEPT_WINDOW, 0, RESPONSE_WINDOW, committee);
  }

  function test_constructorRevertsOnZeroRegistry() public {
    vm.expectRevert(MarketEscrow.ZeroAddress.selector);
    new MarketEscrow(
      MemberRegistry(address(0)), IERC20(address(usdc)), ACCEPT_WINDOW, INSPECTION_WINDOW, RESPONSE_WINDOW, committee
    );
  }

  function test_constructorRevertsOnZeroToken() public {
    vm.expectRevert(MarketEscrow.ZeroAddress.selector);
    new MarketEscrow(
      registry, IERC20(address(0)), ACCEPT_WINDOW, INSPECTION_WINDOW, RESPONSE_WINDOW, committee
    );
  }

  function test_constructorRevertsOnZeroAcceptWindow() public {
    vm.expectRevert(MarketEscrow.ZeroWindow.selector);
    new MarketEscrow(registry, IERC20(address(usdc)), 0, INSPECTION_WINDOW, RESPONSE_WINDOW, committee);
  }

  function test_constructorRevertsOnZeroResponseWindow() public {
    vm.expectRevert(MarketEscrow.ZeroWindow.selector);
    new MarketEscrow(registry, IERC20(address(usdc)), ACCEPT_WINDOW, INSPECTION_WINDOW, 0, committee);
  }

  function test_constructorRevertsOnZeroCommittee() public {
    vm.expectRevert(MarketEscrow.ZeroAddress.selector);
    new MarketEscrow(
      registry, IERC20(address(usdc)), ACCEPT_WINDOW, INSPECTION_WINDOW, RESPONSE_WINDOW, address(0)
    );
  }

  function test_constructorSetsTheCommittee() public {
    address account = makeAddr("committeeAccount");
    vm.expectEmit(true, false, false, false);
    emit CommitteeSet(account);
    MarketEscrow fresh = new MarketEscrow(
      registry, IERC20(address(usdc)), ACCEPT_WINDOW, INSPECTION_WINDOW, RESPONSE_WINDOW, account
    );
    assertEq(fresh.committee(), account);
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

  function test_fundAcceptsTheLongestDeliveryTime() public {
    uint64 longest = escrow.MAX_DELIVERY_TIME();
    assertEq(longest, 365 days);
    vm.prank(customer);
    uint256 jobId = escrow.fund(providerName, PRICE, longest, BRIEF);
    vm.prank(provider);
    escrow.accept(jobId);
    assertEq(escrow.getJob(jobId).deliverBy, block.timestamp + longest);
  }

  function test_fundRevertsOneSecondPastTheLongestDeliveryTime() public {
    uint64 tooLong = escrow.MAX_DELIVERY_TIME() + 1;
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.DeliveryTimeTooLong.selector);
    escrow.fund(providerName, PRICE, tooLong, BRIEF);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.DeliveryTimeTooLong.selector);
    escrow.fund(providerName, PRICE, type(uint64).max, BRIEF);
    assertEq(escrow.jobCount(), 0);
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

    MarketEscrow custom = new MarketEscrow(
      registry, IERC20(address(usdc)), window, INSPECTION_WINDOW, RESPONSE_WINDOW, committee
    );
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

  // ---------------------------------------------------------------- fee address

  function test_ownerSetsFeeAddress() public {
    address next = makeAddr("nextPlatform");
    vm.expectEmit(true, false, false, false);
    emit FeeAddressSet(next);
    escrow.setFeeAddress(next);
    assertEq(escrow.feeAddress(), next);
  }

  function test_setFeeAddressRevertsForNonOwner() public {
    address[3] memory others = [customer, provider, platform];
    for (uint256 i; i < others.length; i++) {
      vm.prank(others[i]);
      vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, others[i]));
      escrow.setFeeAddress(others[i]);
    }
    assertEq(escrow.feeAddress(), platform);
  }

  function test_setFeeAddressRevertsOnZero() public {
    vm.expectRevert(MarketEscrow.ZeroAddress.selector);
    escrow.setFeeAddress(address(0));
  }

  function test_setFeeAddressRevertsOnTheEscrowItself() public {
    vm.expectRevert(MarketEscrow.FeeAddressIsEscrow.selector);
    escrow.setFeeAddress(address(escrow));
    assertEq(escrow.feeAddress(), platform);
  }

  function test_newOwnerSetsFeeAddressAndOldOwnerCannot() public {
    address newOwner = makeAddr("newOwner");
    escrow.transferOwnership(newOwner);
    vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(this)));
    escrow.setFeeAddress(stranger);
    vm.prank(newOwner);
    escrow.setFeeAddress(stranger);
    assertEq(escrow.feeAddress(), stranger);
  }

  function test_releasePaysTheFeeAddressSetAtRelease() public {
    uint256 jobId = _fundAcceptAndDeliver();
    address next = makeAddr("nextPlatform");
    escrow.setFeeAddress(next);
    vm.prank(customer);
    escrow.acceptDelivery(jobId);
    assertEq(usdc.balanceOf(next), 10e6);
    assertEq(usdc.balanceOf(platform), 0);
  }

  // -------------------------------------------------------------------- deliver

  function test_deliverRecordsDeliveryAndOpensInspection() public {
    uint256 jobId = _fundAndAccept();
    skip(1 days);

    vm.expectEmit(true, false, false, true);
    emit JobDelivered(jobId, DELIVERY);
    vm.prank(provider);
    escrow.deliver(jobId, DELIVERY);

    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(uint8(job.status), uint8(MarketEscrow.Status.Delivered));
    assertEq(job.deliveryHash, DELIVERY);
    assertEq(job.deliveredAt, block.timestamp);
    assertFalse(job.revised);
    assertEq(job.revisionHash, bytes32(0));
    assertEq(escrow.inspectBy(jobId), block.timestamp + INSPECTION_WINDOW);
    assertEq(usdc.balanceOf(address(escrow)), PRICE);
    assertEq(usdc.balanceOf(provider), 0);
  }

  function test_deliverAtDeliveryDeadline() public {
    uint256 jobId = _fundAndAccept();
    vm.warp(escrow.getJob(jobId).deliverBy);
    vm.prank(provider);
    escrow.deliver(jobId, DELIVERY);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Delivered));
  }

  function test_deliverRevertsOneSecondPastDeliveryDeadline() public {
    uint256 jobId = _fundAndAccept();
    vm.warp(escrow.getJob(jobId).deliverBy + 1);
    vm.prank(provider);
    vm.expectRevert(MarketEscrow.DeliveryDeadlinePassed.selector);
    escrow.deliver(jobId, DELIVERY);
  }

  function test_deliverRevertsForNonProvider() public {
    uint256 jobId = _fundAndAccept();
    address[3] memory others = [customer, stranger, address(this)];
    for (uint256 i; i < others.length; i++) {
      vm.prank(others[i]);
      vm.expectRevert(MarketEscrow.NotProvider.selector);
      escrow.deliver(jobId, DELIVERY);
    }
  }

  function test_deliverRevertsOnZeroHash() public {
    uint256 jobId = _fundAndAccept();
    vm.prank(provider);
    vm.expectRevert(MarketEscrow.ZeroDeliveryHash.selector);
    escrow.deliver(jobId, bytes32(0));
  }

  function test_deliverRevertsOutsideAccepted() public {
    vm.startPrank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.None));
    escrow.deliver(99, DELIVERY);
    vm.stopPrank();

    uint256 funded = _fund();
    vm.prank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Funded));
    escrow.deliver(funded, DELIVERY);

    uint256 declined = _fund();
    vm.startPrank(provider);
    escrow.decline(declined);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Declined));
    escrow.deliver(declined, DELIVERY);
    vm.stopPrank();

    uint256 delivered = _fundAcceptAndDeliver();
    vm.prank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Delivered));
    escrow.deliver(delivered, REDELIVERY);

    vm.prank(customer);
    escrow.acceptDelivery(delivered);
    vm.prank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Released));
    escrow.deliver(delivered, REDELIVERY);
  }

  function test_deliverRevertsAfterReclaim() public {
    uint256 jobId = _fundAndAccept();
    vm.warp(escrow.getJob(jobId).deliverBy + 1);
    vm.prank(customer);
    escrow.reclaim(jobId);
    vm.prank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Refunded));
    escrow.deliver(jobId, DELIVERY);
  }

  function test_reclaimRevertsOnceDeliveredEvenPastDeadline() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.warp(escrow.getJob(jobId).deliverBy + 1);
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Delivered));
    escrow.reclaim(jobId);
  }

  // ------------------------------------------------------------- acceptDelivery

  function test_acceptDeliveryReleasesWithPlatformFee() public {
    uint256 jobId = _fundAcceptAndDeliver();
    uint256 customerBefore = usdc.balanceOf(customer);

    vm.expectEmit(true, false, false, false);
    emit DeliveryAccepted(jobId);
    vm.expectEmit(true, true, false, true);
    emit JobReleased(jobId, provider, 30e6, 10e6);
    vm.prank(customer);
    escrow.acceptDelivery(jobId);

    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Released));
    assertEq(usdc.balanceOf(provider), 30e6);
    assertEq(usdc.balanceOf(platform), 10e6);
    assertEq(usdc.balanceOf(address(escrow)), 0);
    assertEq(usdc.balanceOf(customer), customerBefore);
  }

  function test_acceptDeliveryAtInspectionWindowEdge() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.warp(escrow.inspectBy(jobId));
    vm.prank(customer);
    escrow.acceptDelivery(jobId);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Released));
  }

  function test_acceptDeliveryRevertsOneSecondPastInspectionWindow() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.warp(escrow.inspectBy(jobId) + 1);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.InspectionWindowClosed.selector);
    escrow.acceptDelivery(jobId);
  }

  function test_acceptDeliveryRevertsForNonCustomer() public {
    uint256 jobId = _fundAcceptAndDeliver();
    address[4] memory others = [provider, stranger, platform, address(this)];
    for (uint256 i; i < others.length; i++) {
      vm.prank(others[i]);
      vm.expectRevert(MarketEscrow.NotCustomer.selector);
      escrow.acceptDelivery(jobId);
    }
  }

  function test_acceptDeliveryRevertsOutsideDelivered() public {
    vm.startPrank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.None));
    escrow.acceptDelivery(99);
    vm.stopPrank();

    uint256 funded = _fund();
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Funded));
    escrow.acceptDelivery(funded);

    uint256 accepted = _fundAndAccept();
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Accepted));
    escrow.acceptDelivery(accepted);

    uint256 released = _fundAcceptAndDeliver();
    vm.startPrank(customer);
    escrow.acceptDelivery(released);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Released));
    escrow.acceptDelivery(released);
    vm.stopPrank();
    assertEq(usdc.balanceOf(provider), 30e6);
  }

  // ------------------------------------------------------------ requestRevision

  function test_requestRevisionReopensDeliveryDeadline() public {
    uint256 jobId = _fundAcceptAndDeliver();
    skip(2 days);
    uint64 deliverBy = uint64(block.timestamp) + DELIVERY_TIME;

    vm.expectEmit(true, false, false, true);
    emit RevisionRequested(jobId, NOTE, deliverBy);
    vm.prank(customer);
    escrow.requestRevision(jobId, NOTE);

    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(uint8(job.status), uint8(MarketEscrow.Status.Accepted));
    assertTrue(job.revised);
    assertEq(job.revisionHash, NOTE);
    assertEq(job.deliverBy, deliverBy);
    assertEq(job.deliveryHash, DELIVERY);
    assertEq(usdc.balanceOf(address(escrow)), PRICE);
    assertEq(usdc.balanceOf(provider), 0);
  }

  function test_revisedDeadlineCountsFromTheRequestNotTheFirstDeadline() public {
    uint256 jobId = _fundAndAccept();
    uint64 firstDeadline = escrow.getJob(jobId).deliverBy;
    vm.warp(firstDeadline);
    vm.prank(provider);
    escrow.deliver(jobId, DELIVERY);
    vm.warp(escrow.inspectBy(jobId));
    vm.prank(customer);
    escrow.requestRevision(jobId, NOTE);

    assertEq(escrow.getJob(jobId).deliverBy, uint256(firstDeadline) + INSPECTION_WINDOW + DELIVERY_TIME);
  }

  function test_requestRevisionAtInspectionWindowEdge() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.warp(escrow.inspectBy(jobId));
    vm.prank(customer);
    escrow.requestRevision(jobId, NOTE);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Accepted));
  }

  function test_requestRevisionRevertsOneSecondPastInspectionWindow() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.warp(escrow.inspectBy(jobId) + 1);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.InspectionWindowClosed.selector);
    escrow.requestRevision(jobId, NOTE);
  }

  function test_requestRevisionRevertsForNonCustomer() public {
    uint256 jobId = _fundAcceptAndDeliver();
    address[4] memory others = [provider, stranger, platform, address(this)];
    for (uint256 i; i < others.length; i++) {
      vm.prank(others[i]);
      vm.expectRevert(MarketEscrow.NotCustomer.selector);
      escrow.requestRevision(jobId, NOTE);
    }
  }

  function test_requestRevisionRevertsOutsideDelivered() public {
    vm.startPrank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.None));
    escrow.requestRevision(99, NOTE);
    vm.stopPrank();

    uint256 funded = _fund();
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Funded));
    escrow.requestRevision(funded, NOTE);

    uint256 accepted = _fundAndAccept();
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Accepted));
    escrow.requestRevision(accepted, NOTE);

    // A revised Job awaiting its second Delivery is Accepted again.
    uint256 revised = _revised();
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Accepted));
    escrow.requestRevision(revised, NOTE);

    uint256 released = _fundAcceptAndDeliver();
    vm.startPrank(customer);
    escrow.acceptDelivery(released);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Released));
    escrow.requestRevision(released, NOTE);
    vm.stopPrank();
  }

  function test_requestRevisionRevertsOnZeroHash() public {
    uint256 jobId = _fundAcceptAndDeliver();
    uint64 deliverBy = escrow.getJob(jobId).deliverBy;
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.ZeroRevisionHash.selector);
    escrow.requestRevision(jobId, bytes32(0));

    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(uint8(job.status), uint8(MarketEscrow.Status.Delivered));
    assertFalse(job.revised);
    assertEq(job.revisionHash, bytes32(0));
    assertEq(job.deliverBy, deliverBy);
  }

  function test_requestRevisionRevertsAfterTheOneRevision() public {
    uint256 jobId = _revised();
    vm.prank(provider);
    escrow.deliver(jobId, REDELIVERY);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.RevisionUsed.selector);
    escrow.requestRevision(jobId, NOTE);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Delivered));
  }

  // ------------------------------------------------------------ revised deadline

  function test_deliverAtRevisedDeadline() public {
    uint256 jobId = _revised();
    vm.warp(escrow.getJob(jobId).deliverBy);
    vm.prank(provider);
    escrow.deliver(jobId, REDELIVERY);

    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(uint8(job.status), uint8(MarketEscrow.Status.Delivered));
    assertEq(job.deliveryHash, REDELIVERY);
    assertEq(job.deliveredAt, block.timestamp);
    assertEq(escrow.inspectBy(jobId), block.timestamp + INSPECTION_WINDOW);
  }

  function test_deliverRevertsOneSecondPastRevisedDeadline() public {
    uint256 jobId = _revised();
    vm.warp(escrow.getJob(jobId).deliverBy + 1);
    vm.prank(provider);
    vm.expectRevert(MarketEscrow.DeliveryDeadlinePassed.selector);
    escrow.deliver(jobId, REDELIVERY);
  }

  function test_reclaimRevertsAtRevisedDeadline() public {
    uint256 jobId = _revised();
    vm.warp(escrow.getJob(jobId).deliverBy);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NotReclaimable.selector);
    escrow.reclaim(jobId);
  }

  function test_reclaimOneSecondPastRevisedDeadlineRefundsInFullWithoutFee() public {
    uint256 jobId = _revised();
    vm.warp(escrow.getJob(jobId).deliverBy + 1);

    vm.expectEmit(true, true, false, true);
    emit JobRefunded(jobId, customer, PRICE);
    vm.prank(customer);
    escrow.reclaim(jobId);

    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Refunded));
    assertEq(usdc.balanceOf(customer), 1_000e6);
    assertEq(usdc.balanceOf(provider), 0);
    assertEq(usdc.balanceOf(platform), 0);
    assertEq(usdc.balanceOf(address(escrow)), 0);
  }

  function test_secondDeliveryOpensItsOwnInspectionWindow() public {
    uint256 jobId = _revised();
    skip(1 days);
    vm.prank(provider);
    escrow.deliver(jobId, REDELIVERY);
    uint256 secondInspectBy = escrow.inspectBy(jobId);
    assertEq(secondInspectBy, block.timestamp + INSPECTION_WINDOW);

    vm.warp(secondInspectBy);
    vm.prank(stranger);
    vm.expectRevert(MarketEscrow.InspectionWindowOpen.selector);
    escrow.release(jobId);
    vm.prank(customer);
    escrow.acceptDelivery(jobId);
    assertEq(usdc.balanceOf(provider), 30e6);
    assertEq(usdc.balanceOf(platform), 10e6);
  }

  function test_secondDeliveryReleasesOnSilence() public {
    uint256 jobId = _revised();
    vm.prank(provider);
    escrow.deliver(jobId, REDELIVERY);
    vm.warp(escrow.inspectBy(jobId) + 1);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.InspectionWindowClosed.selector);
    escrow.acceptDelivery(jobId);
    vm.prank(provider);
    escrow.release(jobId);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Released));
    assertEq(usdc.balanceOf(provider), 30e6);
    assertEq(usdc.balanceOf(platform), 10e6);
  }

  function test_releaseOfFirstDeliveryRevertsAfterRevision() public {
    uint256 jobId = _fundAcceptAndDeliver();
    uint256 firstInspectBy = escrow.inspectBy(jobId);
    vm.prank(customer);
    escrow.requestRevision(jobId, NOTE);
    vm.warp(firstInspectBy + 1);
    vm.prank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Accepted));
    escrow.release(jobId);
  }

  // -------------------------------------------------------- release on silence

  function test_releaseRevertsAtInspectionWindowEdge() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.warp(escrow.inspectBy(jobId));
    vm.prank(provider);
    vm.expectRevert(MarketEscrow.InspectionWindowOpen.selector);
    escrow.release(jobId);
  }

  function test_releaseOneSecondPastInspectionWindowPaysWithFee() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.warp(escrow.inspectBy(jobId) + 1);

    vm.recordLogs();
    vm.prank(stranger);
    escrow.release(jobId);

    Vm.Log[] memory logs = vm.getRecordedLogs();
    bool released;
    for (uint256 i; i < logs.length; i++) {
      assertTrue(logs[i].topics[0] != DeliveryAccepted.selector, "silence is not an accept");
      if (logs[i].topics[0] == JobReleased.selector) {
        released = true;
        assertEq(logs[i].topics[1], bytes32(jobId));
        assertEq(logs[i].topics[2], bytes32(uint256(uint160(provider))));
        (uint256 amount, uint256 fee) = abi.decode(logs[i].data, (uint256, uint256));
        assertEq(amount, 30e6);
        assertEq(fee, 10e6);
      }
    }
    assertTrue(released);

    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Released));
    assertEq(usdc.balanceOf(provider), 30e6);
    assertEq(usdc.balanceOf(platform), 10e6);
    assertEq(usdc.balanceOf(stranger), 0);
    assertEq(usdc.balanceOf(address(escrow)), 0);
  }

  function test_releaseByAnyone() public {
    address[4] memory callers = [customer, provider, platform, stranger];
    for (uint256 i; i < callers.length; i++) {
      uint256 jobId = _fundAcceptAndDeliver();
      vm.warp(escrow.inspectBy(jobId) + 1);
      vm.prank(callers[i]);
      escrow.release(jobId);
      assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Released));
    }
    assertEq(usdc.balanceOf(provider), 4 * 30e6);
    assertEq(usdc.balanceOf(platform), 4 * 10e6);
  }

  function test_releaseRevertsOutsideDelivered() public {
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.None));
    escrow.release(99);

    uint256 funded = _fund();
    uint256 accepted = _fundAndAccept();
    uint256 declined = _fund();
    vm.prank(provider);
    escrow.decline(declined);
    vm.warp(block.timestamp + 365 days);

    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Funded));
    escrow.release(funded);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Accepted));
    escrow.release(accepted);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Declined));
    escrow.release(declined);

    vm.prank(customer);
    escrow.reclaim(accepted);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Refunded));
    escrow.release(accepted);
  }

  function test_releaseRevertsTwiceAndAfterAccept() public {
    uint256 silent = _fundAcceptAndDeliver();
    uint256 accepted = _fundAcceptAndDeliver();
    vm.prank(customer);
    escrow.acceptDelivery(accepted);
    vm.warp(escrow.inspectBy(silent) + 1);
    escrow.release(silent);

    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Released));
    escrow.release(silent);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Released));
    escrow.release(accepted);
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Released));
    escrow.acceptDelivery(silent);

    assertEq(usdc.balanceOf(provider), 2 * 30e6);
    assertEq(usdc.balanceOf(platform), 2 * 10e6);
    assertEq(usdc.balanceOf(address(escrow)), 0);
  }

  function test_releasePaysTheJobsOwnProviderAfterRebinding() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.prank(operator);
    registry.bind(providerName, makeAddr("newProvider"));
    vm.prank(customer);
    escrow.acceptDelivery(jobId);
    assertEq(usdc.balanceOf(provider), 30e6);
  }

  // ---------------------------------------------------------- fee arithmetic

  function test_feeSplitRounding() public view {
    uint256[9] memory amounts = [uint256(0), 1, 2, 3, 4, 5, 7, 40e6, 1e6 + 3];
    uint256[9] memory fees = [uint256(0), 0, 0, 0, 1, 1, 1, 10e6, 250_000];
    for (uint256 i; i < amounts.length; i++) {
      (uint256 toProvider, uint256 fee) = escrow.feeSplit(amounts[i]);
      assertEq(fee, fees[i]);
      assertEq(toProvider, amounts[i] - fees[i]);
    }
  }

  function testFuzz_feeSplitIsAQuarterRoundedDown(uint256 amount) public view {
    amount = bound(amount, 0, type(uint256).max / escrow.FEE_BPS());
    (uint256 toProvider, uint256 fee) = escrow.feeSplit(amount);
    assertEq(fee, amount / 4);
    assertEq(toProvider + fee, amount);
    assertGe(toProvider, fee * 3);
  }

  function test_releaseOfTinyPriceSkipsZeroFee() public {
    vm.prank(customer);
    uint256 jobId = escrow.fund(providerName, 3, DELIVERY_TIME, BRIEF);
    vm.startPrank(provider);
    escrow.accept(jobId);
    escrow.deliver(jobId, DELIVERY);
    vm.stopPrank();

    vm.expectEmit(true, true, false, true);
    emit JobReleased(jobId, provider, 3, 0);
    vm.prank(customer);
    escrow.acceptDelivery(jobId);
    assertEq(usdc.balanceOf(provider), 3);
    assertEq(usdc.balanceOf(platform), 0);
  }

  function test_releaseOfOddPriceRoundsFeeDown() public {
    vm.prank(customer);
    uint256 jobId = escrow.fund(providerName, 7, DELIVERY_TIME, BRIEF);
    vm.startPrank(provider);
    escrow.accept(jobId);
    escrow.deliver(jobId, DELIVERY);
    vm.stopPrank();
    vm.warp(escrow.inspectBy(jobId) + 1);
    escrow.release(jobId);
    assertEq(usdc.balanceOf(provider), 6);
    assertEq(usdc.balanceOf(platform), 1);
    assertEq(usdc.balanceOf(address(escrow)), 0);
  }

  function test_refundsCarryNoFee() public {
    uint256 declined = _fund();
    uint256 silent = _fund();
    uint256 missed = _fundAndAccept();
    vm.prank(provider);
    escrow.decline(declined);
    vm.warp(escrow.getJob(missed).deliverBy + 1);
    vm.startPrank(customer);
    escrow.reclaim(silent);
    escrow.reclaim(missed);
    vm.stopPrank();
    assertEq(usdc.balanceOf(customer), 1_000e6);
    assertEq(usdc.balanceOf(platform), 0);
    assertEq(usdc.balanceOf(provider), 0);
  }

  function test_releasingOneJobLeavesOthersHeld() public {
    uint256 held = _fundAndAccept();
    uint256 inInspection = _fundAcceptAndDeliver();
    uint256 done = _fundAcceptAndDeliver();
    vm.prank(customer);
    escrow.acceptDelivery(done);
    assertEq(usdc.balanceOf(address(escrow)), 2 * PRICE);
    assertEq(uint8(_status(held)), uint8(MarketEscrow.Status.Accepted));
    assertEq(uint8(_status(inInspection)), uint8(MarketEscrow.Status.Delivered));
  }

  // -------------------------------------------------------------- committee

  function test_ownerSetsCommittee() public {
    uint256 jobId = _disputed();
    vm.warp(escrow.respondBy(jobId) + 1);
    address next = makeAddr("nextCommittee");
    vm.expectEmit(true, false, false, false);
    emit CommitteeSet(next);
    escrow.setCommittee(next);
    assertEq(escrow.committee(), next);

    vm.prank(committee);
    vm.expectRevert(MarketEscrow.NotCommittee.selector);
    escrow.rule(jobId, 0, REASON);
    vm.prank(next);
    escrow.rule(jobId, 0, REASON);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Ruled));
  }

  function test_setCommitteeRevertsForNonOwner() public {
    address[4] memory others = [customer, provider, platform, committee];
    for (uint256 i; i < others.length; i++) {
      vm.prank(others[i]);
      vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, others[i]));
      escrow.setCommittee(others[i]);
    }
    assertEq(escrow.committee(), committee);
  }

  function test_setCommitteeRevertsOnZero() public {
    vm.expectRevert(MarketEscrow.ZeroAddress.selector);
    escrow.setCommittee(address(0));
    assertEq(escrow.committee(), committee);
  }

  // ---------------------------------------------------------------- dispute

  function test_disputeFreezesTheJob() public {
    uint256 jobId = _fundAcceptAndDeliver();
    skip(1 days);

    vm.expectEmit(true, false, false, true);
    emit JobDisputed(jobId, STATEMENT, uint64(block.timestamp + RESPONSE_WINDOW));
    vm.prank(customer);
    escrow.dispute(jobId, STATEMENT);

    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(uint8(job.status), uint8(MarketEscrow.Status.Disputed));
    assertEq(job.disputedAt, block.timestamp);
    assertEq(job.disputeHash, STATEMENT);
    assertEq(job.responseHash, bytes32(0));
    assertEq(job.customerBps, 0);
    assertEq(job.deliveryHash, DELIVERY);
    assertEq(escrow.respondBy(jobId), block.timestamp + RESPONSE_WINDOW);
    assertEq(usdc.balanceOf(address(escrow)), PRICE);
    assertEq(usdc.balanceOf(provider), 0);
    assertEq(usdc.balanceOf(customer), 1_000e6 - PRICE);
  }

  function test_disputeAtInspectionWindowEdge() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.warp(escrow.inspectBy(jobId));
    vm.prank(customer);
    escrow.dispute(jobId, STATEMENT);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Disputed));
    assertEq(escrow.respondBy(jobId), escrow.inspectBy(jobId) + RESPONSE_WINDOW);
  }

  function test_disputeRevertsOneSecondPastInspectionWindow() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.warp(escrow.inspectBy(jobId) + 1);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.InspectionWindowClosed.selector);
    escrow.dispute(jobId, STATEMENT);
    escrow.release(jobId);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Released));
  }

  function test_disputeRevertsForNonCustomer() public {
    uint256 jobId = _fundAcceptAndDeliver();
    address[4] memory others = [provider, stranger, committee, address(this)];
    for (uint256 i; i < others.length; i++) {
      vm.prank(others[i]);
      vm.expectRevert(MarketEscrow.NotCustomer.selector);
      escrow.dispute(jobId, STATEMENT);
    }
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Delivered));
  }

  function test_disputeRevertsOnZeroHash() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.ZeroDisputeHash.selector);
    escrow.dispute(jobId, bytes32(0));
  }

  function test_disputeRevertsOutsideDelivered() public {
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.None));
    escrow.dispute(99, STATEMENT);

    uint256 funded = _fund();
    uint256 accepted = _fundAndAccept();
    uint256 declined = _fund();
    uint256 released = _fundAcceptAndDeliver();
    uint256 disputed = _disputed();
    uint256 ruled = _disputed();
    vm.startPrank(provider);
    escrow.decline(declined);
    escrow.respond(ruled, RESPONSE);
    vm.stopPrank();
    vm.prank(customer);
    escrow.acceptDelivery(released);
    vm.prank(committee);
    escrow.rule(ruled, 5_000, REASON);
    uint256 refunded = _fundAndAccept();
    vm.warp(escrow.getJob(refunded).deliverBy + 1);

    vm.startPrank(customer);
    escrow.reclaim(refunded);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Funded));
    escrow.dispute(funded, STATEMENT);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Accepted));
    escrow.dispute(accepted, STATEMENT);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Declined));
    escrow.dispute(declined, STATEMENT);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Refunded));
    escrow.dispute(refunded, STATEMENT);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Released));
    escrow.dispute(released, STATEMENT);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Disputed));
    escrow.dispute(disputed, STATEMENT);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Ruled));
    escrow.dispute(ruled, STATEMENT);
    vm.stopPrank();
  }

  function test_disputeOfTheSecondDelivery() public {
    uint256 jobId = _revised();
    vm.prank(customer);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Accepted));
    escrow.dispute(jobId, STATEMENT);

    skip(1 days);
    vm.prank(provider);
    escrow.deliver(jobId, REDELIVERY);
    vm.warp(escrow.inspectBy(jobId));
    vm.prank(customer);
    escrow.dispute(jobId, STATEMENT);

    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(uint8(job.status), uint8(MarketEscrow.Status.Disputed));
    assertEq(job.deliveryHash, REDELIVERY);
    assertEq(job.revisionHash, NOTE);
    assertTrue(job.revised);
  }

  function test_disputedJobNeverReleasesOrRefundsByItself() public {
    uint256 jobId = _disputed();
    vm.warp(block.timestamp + 10 * 365 days);
    bytes memory disputed = abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Disputed);

    vm.expectRevert(disputed);
    escrow.release(jobId);
    vm.startPrank(customer);
    vm.expectRevert(disputed);
    escrow.reclaim(jobId);
    vm.expectRevert(disputed);
    escrow.acceptDelivery(jobId);
    vm.expectRevert(disputed);
    escrow.requestRevision(jobId, NOTE);
    vm.stopPrank();
    vm.startPrank(provider);
    vm.expectRevert(disputed);
    escrow.deliver(jobId, REDELIVERY);
    vm.expectRevert(disputed);
    escrow.accept(jobId);
    vm.expectRevert(disputed);
    escrow.decline(jobId);
    vm.stopPrank();

    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Disputed));
    assertEq(usdc.balanceOf(address(escrow)), PRICE);
    assertEq(usdc.balanceOf(provider), 0);
    assertEq(usdc.balanceOf(platform), 0);
  }

  // ---------------------------------------------------------------- respond

  function test_respondRecordsTheResponseHash() public {
    uint256 jobId = _disputed();
    skip(1 days);
    vm.expectEmit(true, false, false, true);
    emit DisputeResponded(jobId, RESPONSE);
    vm.prank(provider);
    escrow.respond(jobId, RESPONSE);

    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(uint8(job.status), uint8(MarketEscrow.Status.Disputed));
    assertEq(job.responseHash, RESPONSE);
    assertEq(job.disputeHash, STATEMENT);
    assertEq(usdc.balanceOf(address(escrow)), PRICE);
    assertEq(usdc.balanceOf(provider), 0);
  }

  function test_respondAtResponseWindowEdge() public {
    uint256 jobId = _disputed();
    vm.warp(escrow.respondBy(jobId));
    vm.prank(provider);
    escrow.respond(jobId, RESPONSE);
    assertEq(escrow.getJob(jobId).responseHash, RESPONSE);
  }

  function test_respondRevertsOneSecondPastResponseWindow() public {
    uint256 jobId = _disputed();
    vm.warp(escrow.respondBy(jobId) + 1);
    vm.prank(provider);
    vm.expectRevert(MarketEscrow.ResponseWindowClosed.selector);
    escrow.respond(jobId, RESPONSE);
    assertEq(escrow.getJob(jobId).responseHash, bytes32(0));
  }

  function test_responseWindowCountsFromTheDispute() public {
    uint256 jobId = _fundAcceptAndDeliver();
    vm.warp(escrow.inspectBy(jobId));
    vm.prank(customer);
    escrow.dispute(jobId, STATEMENT);
    uint256 respondBy = escrow.respondBy(jobId);
    assertEq(respondBy, block.timestamp + RESPONSE_WINDOW);
    assertGt(respondBy, escrow.getJob(jobId).deliveredAt + RESPONSE_WINDOW);
    vm.warp(respondBy);
    vm.prank(provider);
    escrow.respond(jobId, RESPONSE);
  }

  function test_respondRevertsForNonProvider() public {
    uint256 jobId = _disputed();
    address[4] memory others = [customer, stranger, committee, address(this)];
    for (uint256 i; i < others.length; i++) {
      vm.prank(others[i]);
      vm.expectRevert(MarketEscrow.NotProvider.selector);
      escrow.respond(jobId, RESPONSE);
    }
  }

  function test_respondRevertsOnZeroHash() public {
    uint256 jobId = _disputed();
    vm.prank(provider);
    vm.expectRevert(MarketEscrow.ZeroResponseHash.selector);
    escrow.respond(jobId, bytes32(0));
  }

  function test_respondRevertsTwice() public {
    uint256 jobId = _disputed();
    vm.startPrank(provider);
    escrow.respond(jobId, RESPONSE);
    vm.expectRevert(MarketEscrow.AlreadyResponded.selector);
    escrow.respond(jobId, keccak256("another response"));
    vm.stopPrank();
    assertEq(escrow.getJob(jobId).responseHash, RESPONSE);
  }

  function test_respondRevertsOutsideDisputed() public {
    vm.prank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.None));
    escrow.respond(99, RESPONSE);

    uint256 funded = _fund();
    uint256 accepted = _fundAndAccept();
    uint256 delivered = _fundAcceptAndDeliver();
    uint256 ruled = _disputed();
    vm.warp(escrow.respondBy(ruled) + 1);
    vm.prank(committee);
    escrow.rule(ruled, 10_000, REASON);

    vm.startPrank(provider);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Funded));
    escrow.respond(funded, RESPONSE);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Accepted));
    escrow.respond(accepted, RESPONSE);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Delivered));
    escrow.respond(delivered, RESPONSE);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Ruled));
    escrow.respond(ruled, RESPONSE);
    vm.stopPrank();
  }

  function test_respondIsTheJobsOwnProviderAfterRebinding() public {
    uint256 jobId = _disputed();
    address rebound = makeAddr("newProvider");
    vm.prank(operator);
    registry.bind(providerName, rebound);
    vm.prank(rebound);
    vm.expectRevert(MarketEscrow.NotProvider.selector);
    escrow.respond(jobId, RESPONSE);
    vm.prank(provider);
    escrow.respond(jobId, RESPONSE);
  }

  // ------------------------------------------------------------------- rule

  function test_ruleWaitsForTheResponseWindowWithoutAResponse() public {
    uint256 jobId = _disputed();
    vm.warp(escrow.respondBy(jobId));
    vm.prank(committee);
    vm.expectRevert(MarketEscrow.ResponseWindowOpen.selector);
    escrow.rule(jobId, 10_000, REASON);

    vm.warp(escrow.respondBy(jobId) + 1);
    vm.prank(committee);
    escrow.rule(jobId, 10_000, REASON);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Ruled));
  }

  function test_ruleRightAfterTheResponse() public {
    uint256 jobId = _disputed();
    vm.prank(provider);
    escrow.respond(jobId, RESPONSE);
    vm.prank(committee);
    escrow.rule(jobId, 0, REASON);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Ruled));
  }

  function test_ruleHasNoTimeLimit() public {
    uint256 jobId = _responded();
    vm.warp(block.timestamp + 10 * 365 days);
    vm.prank(committee);
    escrow.rule(jobId, 2_500, REASON);
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Ruled));
  }

  function test_ruleFullyForTheCustomerRefundsWithoutFee() public {
    uint256 jobId = _responded();

    vm.expectEmit(true, false, false, true);
    emit JobRuled(jobId, 10_000, REASON);
    vm.expectEmit(true, true, false, true);
    emit JobRefunded(jobId, customer, PRICE);
    vm.recordLogs();
    vm.prank(committee);
    escrow.rule(jobId, 10_000, REASON);
    _assertNoLog(JobReleased.selector);

    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(uint8(job.status), uint8(MarketEscrow.Status.Ruled));
    assertEq(job.customerBps, 10_000);
    assertEq(usdc.balanceOf(customer), 1_000e6);
    assertEq(usdc.balanceOf(provider), 0);
    assertEq(usdc.balanceOf(platform), 0);
    assertEq(usdc.balanceOf(address(escrow)), 0);
  }

  function test_ruleFullyForTheProviderReleasesWithFee() public {
    uint256 jobId = _responded();

    vm.expectEmit(true, false, false, true);
    emit JobRuled(jobId, 0, REASON);
    vm.expectEmit(true, true, false, true);
    emit JobReleased(jobId, provider, 30e6, 10e6);
    vm.recordLogs();
    vm.prank(committee);
    escrow.rule(jobId, 0, REASON);
    _assertNoLog(JobRefunded.selector);

    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(uint8(job.status), uint8(MarketEscrow.Status.Ruled));
    assertEq(job.customerBps, 0);
    assertEq(usdc.balanceOf(customer), 1_000e6 - PRICE);
    assertEq(usdc.balanceOf(provider), 30e6);
    assertEq(usdc.balanceOf(platform), 10e6);
    assertEq(usdc.balanceOf(address(escrow)), 0);
  }

  function test_ruleSplitChargesTheFeeOnTheProviderShareOnly() public {
    uint256 jobId = _responded();

    // 40% of 40 USDC back to the Customer; the Provider's 24 pays a 6 fee.
    vm.expectEmit(true, false, false, true);
    emit JobRuled(jobId, 4_000, REASON);
    vm.expectEmit(true, true, false, true);
    emit JobRefunded(jobId, customer, 16e6);
    vm.expectEmit(true, true, false, true);
    emit JobReleased(jobId, provider, 18e6, 6e6);
    vm.prank(committee);
    escrow.rule(jobId, 4_000, REASON);

    assertEq(escrow.getJob(jobId).customerBps, 4_000);
    assertEq(usdc.balanceOf(customer), 1_000e6 - PRICE + 16e6);
    assertEq(usdc.balanceOf(provider), 18e6);
    assertEq(usdc.balanceOf(platform), 6e6);
    assertEq(usdc.balanceOf(address(escrow)), 0);
  }

  function test_ruleOddSplitRoundsTheCustomerShareDown() public {
    // 7 at 50%: the Customer gets 3, the Provider's 4 pays a fee of 1.
    uint256 jobId = _disputedAtPrice(7);
    vm.warp(escrow.respondBy(jobId) + 1);
    vm.expectEmit(true, true, false, true);
    emit JobRefunded(jobId, customer, 3);
    vm.expectEmit(true, true, false, true);
    emit JobReleased(jobId, provider, 3, 1);
    vm.prank(committee);
    escrow.rule(jobId, 5_000, REASON);
    assertEq(usdc.balanceOf(customer), 1_000e6 - 7 + 3);
    assertEq(usdc.balanceOf(provider), 3);
    assertEq(usdc.balanceOf(platform), 1);
    assertEq(usdc.balanceOf(address(escrow)), 0);
  }

  function test_ruleShareThatRoundsToZeroPaysOnlyTheProvider() public {
    // 1 at 99.99%: the Customer's share rounds to 0 and the fee on 1 is 0.
    uint256 jobId = _disputedAtPrice(1);
    vm.warp(escrow.respondBy(jobId) + 1);
    vm.expectEmit(true, true, false, true);
    emit JobReleased(jobId, provider, 1, 0);
    vm.recordLogs();
    vm.prank(committee);
    escrow.rule(jobId, 9_999, REASON);
    _assertNoLog(JobRefunded.selector);
    assertEq(escrow.getJob(jobId).customerBps, 9_999);
    assertEq(usdc.balanceOf(provider), 1);
    assertEq(usdc.balanceOf(platform), 0);
    assertEq(usdc.balanceOf(address(escrow)), 0);
  }

  function test_rulingSplitArithmetic() public view {
    uint256[8] memory prices = [uint256(40e6), 40e6, 40e6, 7, 1, 10_001, 3, 40e6 + 1];
    uint16[8] memory shares = [uint16(0), 10_000, 4_000, 5_000, 9_999, 3_333, 1, 1];
    uint256[8] memory toCustomer = [uint256(0), 40e6, 16e6, 3, 0, 3_333, 0, 4_000];
    for (uint256 i; i < prices.length; i++) {
      (uint256 c, uint256 p) = escrow.rulingSplit(prices[i], shares[i]);
      assertEq(c, toCustomer[i]);
      assertEq(p, prices[i] - toCustomer[i]);
    }
  }

  function test_rulingSplitRevertsAboveAWholeJob() public {
    vm.expectRevert(MarketEscrow.ShareTooLarge.selector);
    escrow.rulingSplit(PRICE, 10_001);
  }

  function test_ruleRevertsForNonCommittee() public {
    uint256 jobId = _responded();
    address[5] memory others = [customer, provider, platform, stranger, address(this)];
    for (uint256 i; i < others.length; i++) {
      vm.prank(others[i]);
      vm.expectRevert(MarketEscrow.NotCommittee.selector);
      escrow.rule(jobId, 5_000, REASON);
    }
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Disputed));
  }

  function test_ruleRevertsAboveAWholeJob() public {
    uint256 jobId = _responded();
    vm.startPrank(committee);
    vm.expectRevert(MarketEscrow.ShareTooLarge.selector);
    escrow.rule(jobId, 10_001, REASON);
    vm.expectRevert(MarketEscrow.ShareTooLarge.selector);
    escrow.rule(jobId, type(uint16).max, REASON);
    vm.stopPrank();
    assertEq(uint8(_status(jobId)), uint8(MarketEscrow.Status.Disputed));
  }

  function test_ruleRevertsOnEmptyReason() public {
    uint256 jobId = _responded();
    vm.prank(committee);
    vm.expectRevert(MarketEscrow.EmptyReason.selector);
    escrow.rule(jobId, 5_000, "");
  }

  function test_ruleRevertsOutsideDisputed() public {
    vm.startPrank(committee);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.None));
    escrow.rule(99, 5_000, REASON);
    vm.stopPrank();

    uint256 funded = _fund();
    uint256 accepted = _fundAndAccept();
    uint256 delivered = _fundAcceptAndDeliver();
    uint256 released = _fundAcceptAndDeliver();
    vm.prank(customer);
    escrow.acceptDelivery(released);
    uint256 ruled = _responded();

    vm.startPrank(committee);
    escrow.rule(ruled, 5_000, REASON);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Funded));
    escrow.rule(funded, 5_000, REASON);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Accepted));
    escrow.rule(accepted, 5_000, REASON);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Delivered));
    escrow.rule(delivered, 5_000, REASON);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Released));
    escrow.rule(released, 5_000, REASON);
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Ruled));
    escrow.rule(ruled, 5_000, REASON);
    vm.stopPrank();
  }

  function test_ruledJobIsClosed() public {
    uint256 jobId = _responded();
    vm.prank(committee);
    escrow.rule(jobId, 5_000, REASON);
    bytes memory ruled = abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, MarketEscrow.Status.Ruled);

    vm.expectRevert(ruled);
    escrow.release(jobId);
    vm.startPrank(customer);
    vm.expectRevert(ruled);
    escrow.reclaim(jobId);
    vm.expectRevert(ruled);
    escrow.dispute(jobId, STATEMENT);
    vm.expectRevert(ruled);
    escrow.acceptDelivery(jobId);
    vm.stopPrank();
    vm.prank(provider);
    vm.expectRevert(ruled);
    escrow.deliver(jobId, REDELIVERY);
    assertEq(usdc.balanceOf(address(escrow)), 0);
  }

  function test_rulePaysTheJobsOwnPartiesAndTheCurrentFeeAddress() public {
    uint256 jobId = _responded();
    vm.prank(operator);
    registry.bind(providerName, makeAddr("newProvider"));
    address next = makeAddr("nextPlatform");
    escrow.setFeeAddress(next);
    vm.prank(committee);
    escrow.rule(jobId, 5_000, REASON);
    assertEq(usdc.balanceOf(customer), 1_000e6 - PRICE + 20e6);
    assertEq(usdc.balanceOf(provider), 15e6);
    assertEq(usdc.balanceOf(next), 5e6);
    assertEq(usdc.balanceOf(platform), 0);
  }

  function test_rulingOneJobLeavesOthersHeld() public {
    uint256 inInspection = _fundAcceptAndDeliver();
    uint256 open = _disputed();
    uint256 ruled = _responded();
    vm.prank(committee);
    escrow.rule(ruled, 10_000, REASON);
    assertEq(usdc.balanceOf(address(escrow)), 2 * PRICE);
    assertEq(uint8(_status(inInspection)), uint8(MarketEscrow.Status.Delivered));
    assertEq(uint8(_status(open)), uint8(MarketEscrow.Status.Disputed));
  }

  function testFuzz_rulingPaysOutTheWholePrice(uint128 price, uint16 customerBps) public {
    price = uint128(bound(price, 1, 1_000e6));
    customerBps = uint16(bound(customerBps, 0, 10_000));
    uint256 jobId = _disputedAtPrice(price);
    uint256 customerBefore = usdc.balanceOf(customer);
    vm.warp(escrow.respondBy(jobId) + 1);
    vm.prank(committee);
    escrow.rule(jobId, customerBps, REASON);

    uint256 toCustomer = uint256(price) * customerBps / 10_000;
    uint256 fee = (uint256(price) - toCustomer) / 4;
    assertEq(usdc.balanceOf(customer) - customerBefore, toCustomer);
    assertEq(usdc.balanceOf(platform), fee);
    assertEq(usdc.balanceOf(provider), price - toCustomer - fee);
    assertEq(usdc.balanceOf(address(escrow)), 0);
    assertEq(escrow.getJob(jobId).customerBps, customerBps);
  }

  function testFuzz_disputeAndResponseWindowEdges(uint64 inspectionWindow, uint64 responseWindow) public {
    inspectionWindow = uint64(bound(inspectionWindow, 1, 365 days));
    responseWindow = uint64(bound(responseWindow, 1, 365 days));
    MarketEscrow custom =
      new MarketEscrow(registry, IERC20(address(usdc)), ACCEPT_WINDOW, inspectionWindow, responseWindow, committee);
    vm.startPrank(customer);
    usdc.approve(address(custom), type(uint256).max);
    uint256 late = custom.fund(providerName, PRICE, DELIVERY_TIME, BRIEF);
    uint256 jobId = custom.fund(providerName, PRICE, DELIVERY_TIME, BRIEF);
    vm.stopPrank();
    vm.startPrank(provider);
    custom.accept(late);
    custom.accept(jobId);
    custom.deliver(late, DELIVERY);
    custom.deliver(jobId, DELIVERY);
    vm.stopPrank();

    vm.warp(custom.inspectBy(jobId) + 1);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.InspectionWindowClosed.selector);
    custom.dispute(late, STATEMENT);

    vm.warp(custom.inspectBy(jobId));
    vm.prank(customer);
    custom.dispute(jobId, STATEMENT);
    assertEq(custom.respondBy(jobId), block.timestamp + responseWindow);

    vm.warp(custom.respondBy(jobId));
    vm.prank(committee);
    vm.expectRevert(MarketEscrow.ResponseWindowOpen.selector);
    custom.rule(jobId, 0, REASON);

    vm.warp(custom.respondBy(jobId) + 1);
    vm.prank(provider);
    vm.expectRevert(MarketEscrow.ResponseWindowClosed.selector);
    custom.respond(jobId, RESPONSE);
    vm.prank(committee);
    custom.rule(jobId, 0, REASON);
    assertEq(uint8(custom.getJob(jobId).status), uint8(MarketEscrow.Status.Ruled));
  }

  // ------------------------------------------------------- lifecycle (fuzzed)

  function testFuzz_deliveryAndInspectionWindowEdges(uint64 inspectionWindow, uint64 deliveryTime, uint128 price)
    public
  {
    inspectionWindow = uint64(bound(inspectionWindow, 1, 365 days));
    deliveryTime = uint64(bound(deliveryTime, 1, 365 days));
    price = uint128(bound(price, 1, 500e6));

    MarketEscrow custom = new MarketEscrow(
      registry, IERC20(address(usdc)), ACCEPT_WINDOW, inspectionWindow, RESPONSE_WINDOW, committee
    );
    custom.setFeeAddress(platform);
    vm.startPrank(customer);
    usdc.approve(address(custom), type(uint256).max);
    uint256 jobId = custom.fund(providerName, price, deliveryTime, BRIEF);
    vm.stopPrank();
    vm.prank(provider);
    custom.accept(jobId);

    // First Delivery at the deadline; the one second past is covered above.
    vm.warp(custom.getJob(jobId).deliverBy);
    vm.prank(provider);
    custom.deliver(jobId, DELIVERY);
    assertEq(custom.inspectBy(jobId), block.timestamp + inspectionWindow);

    // Revision on the last second of inspection.
    vm.warp(custom.inspectBy(jobId));
    vm.prank(customer);
    custom.requestRevision(jobId, NOTE);
    uint256 revisedBy = custom.getJob(jobId).deliverBy;
    assertEq(revisedBy, block.timestamp + deliveryTime);

    vm.warp(revisedBy);
    vm.prank(provider);
    custom.deliver(jobId, REDELIVERY);

    uint256 edge = custom.inspectBy(jobId);
    vm.warp(edge);
    vm.expectRevert(MarketEscrow.InspectionWindowOpen.selector);
    custom.release(jobId);
    vm.warp(edge + 1);
    custom.release(jobId);

    (uint256 toProvider, uint256 fee) = custom.feeSplit(price);
    assertEq(usdc.balanceOf(provider), toProvider);
    assertEq(usdc.balanceOf(platform), fee);
    assertEq(toProvider + fee, price);
    assertEq(fee, uint256(price) / 4);
    assertEq(usdc.balanceOf(address(custom)), 0);
  }
}
