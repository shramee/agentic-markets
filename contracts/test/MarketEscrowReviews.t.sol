// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {MarketEscrow} from "../src/MarketEscrow.sol";
import {MemberRegistry} from "../src/MemberRegistry.sol";
import {TestUSDC} from "../src/TestUSDC.sol";

/// Reviews and Reputation counters of `MarketEscrow`.
contract MarketEscrowReviewsTest is Test {
  event JobReviewed(uint256 indexed jobId, bytes32 indexed providerName, uint8 score, string note);

  uint64 constant ACCEPT_WINDOW = 24 hours;
  uint64 constant INSPECTION_WINDOW = 72 hours;
  uint64 constant RESPONSE_WINDOW = 72 hours;
  uint64 constant DELIVERY_TIME = 3 days;
  uint64 constant REVIEW_WINDOW = 14 days;
  uint256 constant PRICE = 40e6;
  bytes32 constant BRIEF = keccak256("sealed brief");
  bytes32 constant DELIVERY = keccak256("sealed delivery");
  bytes32 constant STATEMENT = keccak256("sealed dispute statement");
  string constant REASON = "Delivery misses two of the brief's three requirements.";
  string constant NOTE = "Clear delivery, on time.";

  MemberRegistry registry;
  TestUSDC usdc;
  MarketEscrow escrow;

  address operator = makeAddr("operator");
  address provider = makeAddr("provider");
  address otherProvider = makeAddr("otherProvider");
  address customer = makeAddr("customer");
  address stranger = makeAddr("stranger");
  address platform = makeAddr("platform");
  address committee = makeAddr("committee");
  bytes32 providerName = keccak256("provider.agent.mistcash.eth");
  bytes32 otherName = keccak256("other.agent.mistcash.eth");

  /// Every way a Job can close after funding and acceptance or silence. The
  /// first `REVIEWABLE` paths take a Review; the Refunded paths do not.
  enum Close {
    Released,
    ReleasedOnSilence,
    RuledForProvider,
    RuledSplit,
    RuledForCustomer,
    RefundedOnSilence,
    RefundedMissedDeadline
  }

  uint256 constant CLOSES = 7;
  uint256 constant REVIEWABLE = 5;

  function setUp() public {
    vm.warp(1_700_000_000);
    registry = new MemberRegistry();
    registry.setOperator(operator);
    vm.startPrank(operator);
    registry.bind(providerName, provider);
    registry.bind(otherName, otherProvider);
    vm.stopPrank();

    usdc = new TestUSDC();
    escrow = new MarketEscrow(
      registry, IERC20(address(usdc)), ACCEPT_WINDOW, INSPECTION_WINDOW, RESPONSE_WINDOW, committee
    );
    escrow.setFeeAddress(platform);

    usdc.faucet(customer, 1_000e6);
    vm.prank(customer);
    usdc.approve(address(escrow), type(uint256).max);
  }

  // -------------------------------------------------------------------- helpers

  function _fundFor(bytes32 name) internal returns (uint256) {
    vm.prank(customer);
    return escrow.fund(name, PRICE, DELIVERY_TIME, BRIEF);
  }

  function _fundAndAccept(bytes32 name, address acting) internal returns (uint256 jobId) {
    jobId = _fundFor(name);
    vm.prank(acting);
    escrow.accept(jobId);
  }

  function _delivered(bytes32 name, address acting) internal returns (uint256 jobId) {
    jobId = _fundAndAccept(name, acting);
    vm.prank(acting);
    escrow.deliver(jobId, DELIVERY);
  }

  /// A Dispute the Provider let go unanswered, past its response window.
  function _disputed(bytes32 name, address acting) internal returns (uint256 jobId) {
    jobId = _delivered(name, acting);
    vm.prank(customer);
    escrow.dispute(jobId, STATEMENT);
    vm.warp(block.timestamp + RESPONSE_WINDOW + 1);
  }

  /// Closes a new Job of `name` by `how`; the block time is the close time.
  function _close(bytes32 name, address acting, Close how) internal returns (uint256 jobId) {
    if (how == Close.Released) {
      jobId = _delivered(name, acting);
      vm.prank(customer);
      escrow.acceptDelivery(jobId);
    } else if (how == Close.ReleasedOnSilence) {
      jobId = _delivered(name, acting);
      vm.warp(block.timestamp + INSPECTION_WINDOW + 1);
      escrow.release(jobId);
    } else if (how == Close.RefundedOnSilence) {
      jobId = _fundFor(name);
      vm.warp(block.timestamp + ACCEPT_WINDOW + 1);
      vm.prank(customer);
      escrow.reclaim(jobId);
    } else if (how == Close.RefundedMissedDeadline) {
      jobId = _fundAndAccept(name, acting);
      vm.warp(block.timestamp + DELIVERY_TIME + 1);
      vm.prank(customer);
      escrow.reclaim(jobId);
    } else {
      jobId = _disputed(name, acting);
      uint16 bps = how == Close.RuledForProvider ? 0 : how == Close.RuledSplit ? 3_000 : 10_000;
      vm.prank(committee);
      escrow.rule(jobId, bps, REASON);
    }
  }

  /// A fresh Provider name bound to a fresh acting address, one per path.
  function _freshProvider(string memory tag, uint256 i) internal returns (bytes32 name, address acting) {
    name = keccak256(abi.encode(tag, i));
    acting = address(uint160(uint256(keccak256(abi.encode(tag, "acting", i)))));
    vm.prank(operator);
    registry.bind(name, acting);
  }

  function _review(uint256 jobId, uint8 score, string memory note) internal {
    vm.prank(customer);
    escrow.review(jobId, score, note);
  }

  function _assertRep(bytes32 name, uint64 completed, uint64 reviews, uint64 sum, uint64 lost) internal view {
    MarketEscrow.Reputation memory r = escrow.reputationOf(name);
    assertEq(r.jobsCompleted, completed, "jobsCompleted");
    assertEq(r.reviewCount, reviews, "reviewCount");
    assertEq(r.scoreSum, sum, "scoreSum");
    assertEq(r.disputesLost, lost, "disputesLost");
  }

  /// Counters a closing path leaves before any Review: completed, lost.
  function _expected(uint256 i) internal pure returns (uint64 completed, uint64 lost) {
    Close how = Close(i);
    if (how == Close.Released || how == Close.ReleasedOnSilence || how == Close.RuledForProvider) {
      completed = 1;
    } else if (how == Close.RuledSplit || how == Close.RuledForCustomer) {
      lost = 1;
    }
  }

  function _contains(bytes memory haystack, bytes memory needle) internal pure returns (bool) {
    if (needle.length > haystack.length) return false;
    for (uint256 i; i + needle.length <= haystack.length; i++) {
      bool hit = true;
      for (uint256 j; j < needle.length; j++) {
        if (haystack[i + j] != needle[j]) {
          hit = false;
          break;
        }
      }
      if (hit) return true;
    }
    return false;
  }

  // ------------------------------------------------------------------ constants

  function test_reviewTerms() public view {
    assertEq(escrow.REVIEW_WINDOW(), 14 days);
    assertEq(escrow.MAX_SCORE(), 5);
    assertEq(escrow.MAX_NOTE_BYTES(), 280);
  }

  // ------------------------------------------------- close time and counters

  function test_jobsStartWithoutAReviewOrCloseTime() public {
    uint256 jobId = _fundFor(providerName);
    MarketEscrow.Job memory job = escrow.getJob(jobId);
    assertEq(job.closedAt, 0);
    assertEq(job.score, 0);
    assertEq(escrow.reviewBy(jobId), 0);
    _assertRep(providerName, 0, 0, 0, 0);
  }

  function test_everyClosingPathRecordsItsCloseTime() public {
    for (uint256 i; i < CLOSES; i++) {
      (bytes32 name, address acting) = _freshProvider("closeTime", i);
      uint256 jobId = _close(name, acting, Close(i));
      assertEq(escrow.getJob(jobId).closedAt, block.timestamp, "closedAt");
      assertEq(escrow.reviewBy(jobId), block.timestamp + REVIEW_WINDOW, "reviewBy");
    }
  }

  function test_declineRecordsItsCloseTimeButCountsNothing() public {
    uint256 jobId = _fundFor(providerName);
    vm.warp(block.timestamp + 5);
    vm.prank(provider);
    escrow.decline(jobId);
    assertEq(escrow.getJob(jobId).closedAt, block.timestamp);
    _assertRep(providerName, 0, 0, 0, 0);
  }

  function test_everyClosingPathCountsItsOwnCounters() public {
    for (uint256 i; i < CLOSES; i++) {
      (bytes32 name, address acting) = _freshProvider("counters", i);
      _close(name, acting, Close(i));
      (uint64 completed, uint64 lost) = _expected(i);
      _assertRep(name, completed, 0, 0, lost);
    }
  }

  function test_openJobsCountNothing() public {
    uint256 jobId = _fundFor(providerName);
    _assertRep(providerName, 0, 0, 0, 0);
    vm.prank(provider);
    escrow.accept(jobId);
    _assertRep(providerName, 0, 0, 0, 0);
    vm.prank(provider);
    escrow.deliver(jobId, DELIVERY);
    _assertRep(providerName, 0, 0, 0, 0);
    vm.prank(customer);
    escrow.dispute(jobId, STATEMENT);
    _assertRep(providerName, 0, 0, 0, 0);
    vm.prank(provider);
    escrow.respond(jobId, keccak256("response"));
    _assertRep(providerName, 0, 0, 0, 0);
  }

  function test_aRevisedJobCountsOnceWhenItReleases() public {
    uint256 jobId = _delivered(providerName, provider);
    vm.prank(customer);
    escrow.requestRevision(jobId, keccak256("note"));
    _assertRep(providerName, 0, 0, 0, 0);
    vm.prank(provider);
    escrow.deliver(jobId, keccak256("second"));
    vm.prank(customer);
    escrow.acceptDelivery(jobId);
    _assertRep(providerName, 1, 0, 0, 0);
  }

  function test_aRulingFullyForTheProviderIsNotADisputeLost() public {
    _close(providerName, provider, Close.RuledForProvider);
    _assertRep(providerName, 1, 0, 0, 0);
  }

  function test_aSplitRulingIsADisputeLostAndNotACompletedJob() public {
    _close(providerName, provider, Close.RuledSplit);
    _assertRep(providerName, 0, 0, 0, 1);
  }

  function test_aRulingOneBasisPointForTheCustomerIsADisputeLost() public {
    uint256 jobId = _disputed(providerName, provider);
    vm.prank(committee);
    escrow.rule(jobId, 1, REASON);
    _assertRep(providerName, 0, 0, 0, 1);
  }

  function test_aRulingFullyForTheCustomerIsADisputeLost() public {
    _close(providerName, provider, Close.RuledForCustomer);
    _assertRep(providerName, 0, 0, 0, 1);
  }

  function test_countersAccumulateAcrossJobs() public {
    for (uint256 i; i < CLOSES; i++) {
      _close(providerName, provider, Close(i));
    }
    // Released x2 and RuledForProvider complete; RuledSplit and RuledForCustomer
    // are lost; the two refunds count as neither.
    _assertRep(providerName, 3, 0, 0, 2);
  }

  function test_reputationIsKeptPerMemberName() public {
    uint256 a = _close(providerName, provider, Close.Released);
    uint256 b = _close(otherName, otherProvider, Close.RuledSplit);
    _review(a, 5, "");
    _review(b, 2, "");
    _assertRep(providerName, 1, 1, 5, 0);
    _assertRep(otherName, 0, 1, 2, 1);
  }

  function test_reputationFollowsTheNameAfterRebinding() public {
    uint256 firstJob = _close(providerName, provider, Close.Released);
    vm.prank(operator);
    registry.bind(providerName, otherProvider);
    uint256 secondJob = _close(providerName, otherProvider, Close.Released);
    _review(firstJob, 4, "");
    _review(secondJob, 3, "");
    _assertRep(providerName, 2, 2, 7, 0);
    _assertRep(otherName, 0, 0, 0, 0);
  }

  // ---------------------------------------------------------------------- review

  function test_reviewReleasedJob() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    _review(jobId, 5, NOTE);
    assertEq(escrow.getJob(jobId).score, 5);
    _assertRep(providerName, 1, 1, 5, 0);
  }

  function test_everyReviewablePathTakesAReview() public {
    for (uint256 i; i < REVIEWABLE; i++) {
      (bytes32 name, address acting) = _freshProvider("review", i);
      uint256 jobId = _close(name, acting, Close(i));
      uint8 score = uint8(1 + i % 5);
      _review(jobId, score, NOTE);
      (uint64 completed, uint64 lost) = _expected(i);
      _assertRep(name, completed, 1, score, lost);
      assertEq(escrow.getJob(jobId).score, score);
    }
  }

  function test_reviewEmitsTheJobIdProviderNameScoreAndNote() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    vm.expectEmit(true, true, false, true, address(escrow));
    emit JobReviewed(jobId, providerName, 4, NOTE);
    _review(jobId, 4, NOTE);
  }

  function test_reviewEventNeverCarriesTheCustomer() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    vm.recordLogs();
    _review(jobId, 4, NOTE);
    Vm.Log[] memory logs = vm.getRecordedLogs();
    assertEq(logs.length, 1);
    assertEq(logs[0].topics.length, 3);
    assertEq(logs[0].topics[0], JobReviewed.selector);
    assertEq(uint256(logs[0].topics[1]), jobId);
    assertEq(logs[0].topics[2], providerName);
    bytes memory haystack = abi.encode(logs[0].topics, logs[0].data);
    assertFalse(_contains(haystack, abi.encode(customer)), "customer in event");
  }

  function test_reviewMovesNoFundsAndNoStatus() public {
    uint256 jobId = _close(providerName, provider, Close.RuledSplit);
    uint256 escrowBalance = usdc.balanceOf(address(escrow));
    uint256 customerBalance = usdc.balanceOf(customer);
    uint256 providerBalance = usdc.balanceOf(provider);
    _review(jobId, 3, NOTE);
    assertEq(uint8(escrow.getJob(jobId).status), uint8(MarketEscrow.Status.Ruled));
    assertEq(usdc.balanceOf(address(escrow)), escrowBalance);
    assertEq(usdc.balanceOf(customer), customerBalance);
    assertEq(usdc.balanceOf(provider), providerBalance);
  }

  function test_reviewDoesNotChangeTheJobsOtherTerms() public {
    uint256 jobId = _close(providerName, provider, Close.RuledSplit);
    MarketEscrow.Job memory before = escrow.getJob(jobId);
    _review(jobId, 2, NOTE);
    MarketEscrow.Job memory afterJob = escrow.getJob(jobId);
    assertEq(afterJob.customer, before.customer);
    assertEq(afterJob.provider, before.provider);
    assertEq(afterJob.price, before.price);
    assertEq(afterJob.providerName, before.providerName);
    assertEq(afterJob.customerBps, before.customerBps);
    assertEq(afterJob.closedAt, before.closedAt);
    assertEq(uint8(afterJob.status), uint8(before.status));
  }

  function test_reviewTakesEachScoreFromOneToFive() public {
    uint64 sum;
    for (uint8 score = 1; score <= 5; score++) {
      uint256 jobId = _close(providerName, provider, Close.Released);
      _review(jobId, score, "");
      sum += score;
      _assertRep(providerName, score, score, sum, 0);
    }
  }

  function test_reviewTakesAnEmptyNote() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    vm.expectEmit(true, true, false, true, address(escrow));
    emit JobReviewed(jobId, providerName, 3, "");
    _review(jobId, 3, "");
  }

  function test_reviewTakesANoteOfExactlyTwoHundredEightyBytes() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    _review(jobId, 5, string(new bytes(280)));
    assertEq(escrow.getJob(jobId).score, 5);
  }

  function test_reviewRevertsOnANoteOfTwoHundredEightyOneBytes() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    string memory note = string(new bytes(281));
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NoteTooLong.selector);
    escrow.review(jobId, 5, note);
  }

  function test_noteLimitCountsBytesNotCharacters() public {
    uint256 first = _close(providerName, provider, Close.Released);
    uint256 second = _close(providerName, provider, Close.Released);
    // 140 two-byte characters fit, 141 do not.
    bytes memory fits = new bytes(280);
    bytes memory over = new bytes(282);
    for (uint256 i; i < 140; i++) {
      fits[2 * i] = 0xc3;
      fits[2 * i + 1] = 0xa9;
    }
    for (uint256 i; i < 141; i++) {
      over[2 * i] = 0xc3;
      over[2 * i + 1] = 0xa9;
    }
    _review(first, 5, string(fits));
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.NoteTooLong.selector);
    escrow.review(second, 5, string(over));
  }

  function test_reviewRevertsOnScoreZero() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.InvalidScore.selector);
    escrow.review(jobId, 0, NOTE);
  }

  function test_reviewRevertsOnScoreSix() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.InvalidScore.selector);
    escrow.review(jobId, 6, NOTE);
  }

  function test_reviewRevertsOnScore255() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.InvalidScore.selector);
    escrow.review(jobId, 255, NOTE);
  }

  function test_aRevertedReviewLeavesTheJobReviewable() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.InvalidScore.selector);
    escrow.review(jobId, 9, NOTE);
    _review(jobId, 2, NOTE);
    _assertRep(providerName, 1, 1, 2, 0);
  }

  function testFuzz_scoreBounds(uint8 score) public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    bool valid = score >= 1 && score <= 5;
    vm.prank(customer);
    if (!valid) vm.expectRevert(MarketEscrow.InvalidScore.selector);
    escrow.review(jobId, score, NOTE);
    _assertRep(providerName, 1, valid ? 1 : 0, valid ? score : 0, 0);
  }

  function testFuzz_noteBounds(uint16 length) public {
    length = uint16(bound(length, 0, 1_000));
    uint256 jobId = _close(providerName, provider, Close.Released);
    bool valid = length <= 280;
    vm.prank(customer);
    if (!valid) vm.expectRevert(MarketEscrow.NoteTooLong.selector);
    escrow.review(jobId, 3, string(new bytes(length)));
    _assertRep(providerName, 1, valid ? 1 : 0, valid ? 3 : 0, 0);
  }

  // ------------------------------------------------------------ one per Job

  function test_reviewRevertsTwiceOnEveryReviewablePath() public {
    for (uint256 i; i < REVIEWABLE; i++) {
      (bytes32 name, address acting) = _freshProvider("twice", i);
      uint256 jobId = _close(name, acting, Close(i));
      _review(jobId, 4, NOTE);
      vm.prank(customer);
      vm.expectRevert(MarketEscrow.AlreadyReviewed.selector);
      escrow.review(jobId, 1, "changed my mind");
      MarketEscrow.Reputation memory r = escrow.reputationOf(name);
      assertEq(r.reviewCount, 1);
      assertEq(r.scoreSum, 4);
    }
  }

  function test_aSecondReviewRevertsEvenWithTheSameScore() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    _review(jobId, 5, NOTE);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.AlreadyReviewed.selector);
    escrow.review(jobId, 5, NOTE);
  }

  function test_aSecondReviewRevertsAfterTheWindowToo() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    _review(jobId, 5, NOTE);
    vm.warp(escrow.reviewBy(jobId) + 1);
    vm.prank(customer);
    vm.expectRevert(MarketEscrow.AlreadyReviewed.selector);
    escrow.review(jobId, 5, NOTE);
  }

  function test_eachJobTakesItsOwnReview() public {
    uint256 a = _close(providerName, provider, Close.Released);
    uint256 b = _close(providerName, provider, Close.Released);
    _review(a, 5, NOTE);
    _review(b, 1, NOTE);
    _assertRep(providerName, 2, 2, 6, 0);
  }

  // ------------------------------------------------- 14 day window, every path

  function test_reviewAtTheWindowEdgeOnEveryReviewablePath() public {
    for (uint256 i; i < REVIEWABLE; i++) {
      (bytes32 name, address acting) = _freshProvider("edge", i);
      uint256 jobId = _close(name, acting, Close(i));
      vm.warp(block.timestamp + REVIEW_WINDOW);
      assertEq(block.timestamp, escrow.reviewBy(jobId));
      _review(jobId, 5, NOTE);
      assertEq(escrow.getJob(jobId).score, 5);
    }
  }

  function test_reviewRevertsOneSecondPastTheWindowOnEveryReviewablePath() public {
    for (uint256 i; i < REVIEWABLE; i++) {
      (bytes32 name, address acting) = _freshProvider("late", i);
      uint256 jobId = _close(name, acting, Close(i));
      vm.warp(block.timestamp + REVIEW_WINDOW + 1);
      vm.prank(customer);
      vm.expectRevert(MarketEscrow.ReviewWindowClosed.selector);
      escrow.review(jobId, 5, NOTE);
      MarketEscrow.Reputation memory r = escrow.reputationOf(name);
      assertEq(r.reviewCount, 0);
      assertEq(r.scoreSum, 0);
      assertEq(escrow.getJob(jobId).score, 0);
    }
  }

  function test_reviewIsOpenRightAfterTheJobCloses() public {
    uint256 jobId = _close(providerName, provider, Close.Released);
    _review(jobId, 1, NOTE);
  }

  function test_windowCountsFromCloseNotFromDelivery() public {
    uint256 jobId = _delivered(providerName, provider);
    vm.warp(block.timestamp + INSPECTION_WINDOW);
    vm.prank(customer);
    escrow.acceptDelivery(jobId);
    vm.warp(block.timestamp + REVIEW_WINDOW);
    _review(jobId, 4, NOTE);
  }

  function test_windowCountsFromWhenASilentJobIsReleasedNotItsDeadline() public {
    uint256 jobId = _delivered(providerName, provider);
    vm.warp(block.timestamp + 30 days);
    escrow.release(jobId);
    vm.warp(block.timestamp + REVIEW_WINDOW);
    _review(jobId, 4, NOTE);
  }


  function test_windowCountsFromTheRulingNotTheDispute() public {
    uint256 jobId = _disputed(providerName, provider);
    vm.warp(block.timestamp + 60 days);
    vm.prank(committee);
    escrow.rule(jobId, 5_000, REASON);
    vm.warp(block.timestamp + REVIEW_WINDOW);
    _review(jobId, 2, NOTE);
  }

  // ----------------------------------------------------------------- access

  function test_reviewRevertsForNonCustomersOnEveryReviewablePath() public {
    address[4] memory others = [provider, stranger, committee, platform];
    for (uint256 i; i < REVIEWABLE; i++) {
      (bytes32 name, address acting) = _freshProvider("access", i);
      uint256 jobId = _close(name, acting, Close(i));
      for (uint256 j; j < others.length; j++) {
        vm.prank(others[j]);
        vm.expectRevert(MarketEscrow.NotCustomer.selector);
        escrow.review(jobId, 5, NOTE);
      }
      vm.prank(acting);
      vm.expectRevert(MarketEscrow.NotCustomer.selector);
      escrow.review(jobId, 5, NOTE);
      assertEq(escrow.reputationOf(name).reviewCount, 0);
    }
  }

  function test_aJobReleasedBySomeoneElseIsStillReviewedByItsCustomerOnly() public {
    uint256 jobId = _delivered(providerName, provider);
    vm.warp(block.timestamp + INSPECTION_WINDOW + 1);
    vm.prank(stranger);
    escrow.release(jobId);
    vm.prank(stranger);
    vm.expectRevert(MarketEscrow.NotCustomer.selector);
    escrow.review(jobId, 1, "I did not hire them");
    _review(jobId, 4, NOTE);
  }

  // ------------------------------------------------------ states with no Review

  function _expectWrongStatus(MarketEscrow.Status status) internal {
    vm.expectRevert(abi.encodeWithSelector(MarketEscrow.WrongStatus.selector, status));
  }

  function test_reviewRevertsOnAnUnknownJob() public {
    vm.prank(customer);
    _expectWrongStatus(MarketEscrow.Status.None);
    escrow.review(99, 5, NOTE);
  }

  /// A Provider cannot farm Reviews by funding their own name from a second
  /// key and taking the full refund: Refunded Jobs take no Review.
  function test_reviewRevertsOnARefundedJobOnEveryRefundPath() public {
    for (uint256 i = REVIEWABLE; i < CLOSES; i++) {
      (bytes32 name, address acting) = _freshProvider("refunded", i);
      uint256 jobId = _close(name, acting, Close(i));
      assertEq(uint8(escrow.getJob(jobId).status), uint8(MarketEscrow.Status.Refunded));
      vm.prank(customer);
      _expectWrongStatus(MarketEscrow.Status.Refunded);
      escrow.review(jobId, 5, NOTE);
      _assertRep(name, 0, 0, 0, 0);
      assertEq(escrow.getJob(jobId).score, 0);
    }
  }

  function test_reviewRevertsOnARefundedJobAtTheWindowEdge() public {
    for (uint256 i = REVIEWABLE; i < CLOSES; i++) {
      (bytes32 name, address acting) = _freshProvider("refundedEdge", i);
      uint256 jobId = _close(name, acting, Close(i));
      vm.warp(block.timestamp + REVIEW_WINDOW);
      assertEq(block.timestamp, escrow.reviewBy(jobId));
      vm.prank(customer);
      _expectWrongStatus(MarketEscrow.Status.Refunded);
      escrow.review(jobId, 5, NOTE);
    }
  }

  function test_reviewRevertsOnARefundedJobOneSecondPastTheWindow() public {
    for (uint256 i = REVIEWABLE; i < CLOSES; i++) {
      (bytes32 name, address acting) = _freshProvider("refundedLate", i);
      uint256 jobId = _close(name, acting, Close(i));
      vm.warp(block.timestamp + REVIEW_WINDOW + 1);
      vm.prank(customer);
      _expectWrongStatus(MarketEscrow.Status.Refunded);
      escrow.review(jobId, 5, NOTE);
    }
  }

  function test_reviewRevertsOnADeclinedJob() public {
    uint256 jobId = _fundFor(providerName);
    vm.prank(provider);
    escrow.decline(jobId);
    vm.prank(customer);
    _expectWrongStatus(MarketEscrow.Status.Declined);
    escrow.review(jobId, 1, NOTE);
    _assertRep(providerName, 0, 0, 0, 0);
  }

  function test_reviewRevertsOnADeclinedJobAtTheWindowEdgeToo() public {
    uint256 jobId = _fundFor(providerName);
    vm.prank(provider);
    escrow.decline(jobId);
    vm.warp(block.timestamp + REVIEW_WINDOW);
    vm.prank(customer);
    _expectWrongStatus(MarketEscrow.Status.Declined);
    escrow.review(jobId, 1, NOTE);
  }

  function test_reviewRevertsOnAFundedJob() public {
    uint256 jobId = _fundFor(providerName);
    vm.prank(customer);
    _expectWrongStatus(MarketEscrow.Status.Funded);
    escrow.review(jobId, 5, NOTE);
  }

  function test_reviewRevertsOnAnAcceptedJob() public {
    uint256 jobId = _fundAndAccept(providerName, provider);
    vm.prank(customer);
    _expectWrongStatus(MarketEscrow.Status.Accepted);
    escrow.review(jobId, 5, NOTE);
  }

  function test_reviewRevertsOnADeliveredJob() public {
    uint256 jobId = _delivered(providerName, provider);
    vm.prank(customer);
    _expectWrongStatus(MarketEscrow.Status.Delivered);
    escrow.review(jobId, 5, NOTE);
  }

  function test_reviewRevertsOnARevisedJobBackWithTheProvider() public {
    uint256 jobId = _delivered(providerName, provider);
    vm.prank(customer);
    escrow.requestRevision(jobId, keccak256("note"));
    vm.prank(customer);
    _expectWrongStatus(MarketEscrow.Status.Accepted);
    escrow.review(jobId, 5, NOTE);
  }

  function test_reviewRevertsOnADisputedJob() public {
    uint256 jobId = _delivered(providerName, provider);
    vm.prank(customer);
    escrow.dispute(jobId, STATEMENT);
    vm.prank(customer);
    _expectWrongStatus(MarketEscrow.Status.Disputed);
    escrow.review(jobId, 1, NOTE);
  }

  function test_reviewRevertsOnARespondedDisputeAwaitingItsRuling() public {
    uint256 jobId = _delivered(providerName, provider);
    vm.prank(customer);
    escrow.dispute(jobId, STATEMENT);
    vm.prank(provider);
    escrow.respond(jobId, keccak256("response"));
    vm.prank(customer);
    _expectWrongStatus(MarketEscrow.Status.Disputed);
    escrow.review(jobId, 1, NOTE);
  }

  // ------------------------------------------------------------------ views

  function test_reputationOfAnUnknownNameIsZero() public view {
    _assertRep(keccak256("nobody"), 0, 0, 0, 0);
  }

  function test_reviewByIsZeroForUnknownAndOpenJobs() public {
    assertEq(escrow.reviewBy(123), 0);
    uint256 jobId = _fundAndAccept(providerName, provider);
    assertEq(escrow.reviewBy(jobId), 0);
  }
}
