// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {MemberRegistry} from "./MemberRegistry.sol";

/// @title MarketEscrow
/// @notice Holds every Job's TestUSDC from funding until it leaves the Escrow.
///
/// A Customer key funds a Job with a Service's terms. The Provider's acting
/// address is read from `MemberRegistry` at that moment and copied into the
/// Job, so a later rebinding of the name applies to new Jobs only.
///
///   Funded    --accept (Provider, within acceptWindow)-->                       Accepted
///   Funded    --decline (Provider, within acceptWindow)-->                      Declined (full refund)
///   Funded    --reclaim (Customer, after acceptWindow)-->                       Refunded (full refund)
///   Accepted  --deliver (Provider, by the delivery deadline)-->                 Delivered
///   Accepted  --reclaim (Customer, after the delivery deadline)-->              Refunded (full refund)
///   Delivered --acceptDelivery (Customer, within inspectionWindow)-->           Released
///   Delivered --requestRevision (Customer, within inspectionWindow, once)-->    Accepted
///   Delivered --release (anyone, after inspectionWindow)-->                     Released
///   Delivered --dispute (Customer, within inspectionWindow)-->                  Disputed
///   Disputed  --respond (Provider, within responseWindow, once)-->              Disputed
///   Disputed  --rule (Committee, after a response or the responseWindow)-->     Ruled (split)
///   Released or Ruled --review (Customer, within REVIEW_WINDOW, once)-->        unchanged
///
/// A Revision restarts the delivery deadline from the moment it is asked, with
/// the Job's own delivery time. A window is open up to and including its last
/// second: the Provider can accept at `fundedAt + acceptWindow`, and the
/// Customer can reclaim from one second later.
///
/// A Dispute freezes the Job's funds: nothing releases or refunds a Disputed
/// Job but a Ruling. The Committee rules once the Provider has responded or let
/// the response window pass, with no deadline of its own.
///
/// Release pays the Provider the price less the Platform Fee: 25% of what goes
/// to the Provider, rounded down, paid to `feeAddress`. Refunds carry no fee.
/// A Ruling gives the Customer `customerBps` of the price, rounded down and
/// with no fee, and pays the rest to the Provider less the Platform Fee.
///
/// A Job closes when it leaves the Escrow: Declined, Refunded, Released or
/// Ruled. The Customer key can review the Provider of a Released or Ruled Job
/// once, up to `REVIEW_WINDOW` after it closed. Declined and Refunded Jobs
/// cannot be reviewed: a refund carries no Platform Fee, so a Review of one
/// would cost nothing to farm. A Review's score and note are public in its
/// event, with the Job id and never a Customer name.
///
/// Reputation is kept per Member name, in counters:
///   - A Released Job, and a Ruled Job with `customerBps == 0`, count as a Job
///     completed: the Provider's work was paid in full.
///   - A Ruled Job with `customerBps > 0` counts as a Dispute lost.
///   - A Refunded or Declined Job counts as neither.
///   - Each Review adds one to the review count and its score to the score sum.
contract MarketEscrow is Ownable {
  using SafeERC20 for IERC20;

  enum Status {
    None,
    Funded,
    Accepted,
    Declined,
    Refunded,
    Delivered,
    Released,
    Disputed,
    Ruled
  }

  struct Job {
    address customer;
    uint64 fundedAt;
    Status status;
    address provider;
    /// @dev Set when the Provider accepts and again on a Revision; zero before.
    uint64 deliverBy;
    /// @dev Seconds the Provider has to deliver, counted from acceptance and
    /// again from a Revision request.
    uint64 deliveryTime;
    uint256 price;
    bytes32 providerName;
    bytes32 briefHash;
    /// @dev Time of the latest Delivery; zero before the first.
    uint64 deliveredAt;
    /// @dev Whether the Customer has used the Job's one Revision.
    bool revised;
    /// @dev Hash of the latest sealed Delivery.
    bytes32 deliveryHash;
    /// @dev Hash of the sealed Revision note; zero until a Revision is asked.
    bytes32 revisionHash;
    /// @dev Time the Customer opened the Dispute; zero without one.
    uint64 disputedAt;
    /// @dev The Ruling's share for the Customer in basis points. A Ruled Job
    /// with zero here went fully to the Provider.
    uint16 customerBps;
    /// @dev Hash of the Customer's sealed Dispute statement.
    bytes32 disputeHash;
    /// @dev Hash of the Provider's sealed Dispute response; zero until given.
    bytes32 responseHash;
    /// @dev Time the Job closed (Declined, Refunded, Released or Ruled); zero
    /// while open.
    uint64 closedAt;
    /// @dev The Customer's Review score, 1 to `MAX_SCORE`; zero until reviewed.
    uint8 score;
  }

  /// @notice A Provider's public record, kept under their Member name.
  struct Reputation {
    uint64 jobsCompleted;
    uint64 reviewCount;
    uint64 scoreSum;
    uint64 disputesLost;
  }

  /// @notice Platform Fee in basis points of whatever goes to the Provider.
  uint256 public constant FEE_BPS = 2_500;
  /// @notice A whole Job in basis points: the largest Ruling share.
  uint16 public constant MAX_BPS = 10_000;
  /// @notice Longest delivery time a Job can carry.
  uint64 public constant MAX_DELIVERY_TIME = 365 days;
  /// @notice Seconds after a Job closes during which its Customer can review it.
  uint64 public constant REVIEW_WINDOW = 14 days;
  /// @notice Highest Review score; the lowest is 1.
  uint8 public constant MAX_SCORE = 5;
  /// @notice Longest Review note in bytes.
  uint256 public constant MAX_NOTE_BYTES = 280;

  MemberRegistry public immutable registry;
  IERC20 public immutable token;
  /// @notice Seconds the Provider has to accept or decline a funded Job.
  uint64 public immutable acceptWindow;
  /// @notice Seconds the Customer has to accept, revise or dispute a Delivery.
  uint64 public immutable inspectionWindow;
  /// @notice Seconds the Provider has to respond to a Dispute.
  uint64 public immutable responseWindow;
  /// @notice The Committee's account, the only sender that can rule on a
  /// Dispute.
  address public immutable committee;

  /// @notice Receives the Platform Fee. Set by the owner.
  address public feeAddress;

  /// @notice Number of Jobs funded. Job ids run from 1 to `jobCount`.
  uint256 public jobCount;

  mapping(uint256 => Job) private _jobs;
  mapping(bytes32 => Reputation) private _reputation;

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
  event JobReviewed(uint256 indexed jobId, bytes32 indexed providerName, uint8 score, string note);

  error ZeroAddress();
  error ZeroWindow();
  error ProviderUnbound(bytes32 providerName);
  error ZeroPrice();
  error ZeroDeliveryTime();
  error DeliveryTimeTooLong();
  error NotProvider();
  error NotCustomer();
  error WrongStatus(Status status);
  error AcceptWindowClosed();
  error NotReclaimable();
  error ZeroDeliveryHash();
  error DeliveryDeadlinePassed();
  error InspectionWindowClosed();
  error InspectionWindowOpen();
  error RevisionUsed();
  error ZeroRevisionHash();
  error FeeAddressIsEscrow();
  error ZeroDisputeHash();
  error ZeroResponseHash();
  error ResponseWindowClosed();
  error ResponseWindowOpen();
  error AlreadyResponded();
  error NotCommittee();
  error ShareTooLarge();
  error EmptyReason();
  error InvalidScore();
  error NoteTooLong();
  error AlreadyReviewed();
  error ReviewWindowClosed();

  /// @dev The deployer owns the Escrow and receives the Platform Fee until the
  /// owner sets another fee address.
  constructor(
    MemberRegistry registry_,
    IERC20 token_,
    uint64 acceptWindow_,
    uint64 inspectionWindow_,
    uint64 responseWindow_,
    address committee_
  ) Ownable(msg.sender) {
    if (address(registry_) == address(0) || address(token_) == address(0)) revert ZeroAddress();
    if (committee_ == address(0)) revert ZeroAddress();
    if (acceptWindow_ == 0 || inspectionWindow_ == 0 || responseWindow_ == 0) revert ZeroWindow();
    registry = registry_;
    token = token_;
    acceptWindow = acceptWindow_;
    inspectionWindow = inspectionWindow_;
    responseWindow = responseWindow_;
    committee = committee_;
    feeAddress = msg.sender;
    emit FeeAddressSet(msg.sender);
  }

  /// @notice Set the address that receives the Platform Fee.
  function setFeeAddress(address newFeeAddress) external onlyOwner {
    if (newFeeAddress == address(0)) revert ZeroAddress();
    if (newFeeAddress == address(this)) revert FeeAddressIsEscrow();
    feeAddress = newFeeAddress;
    emit FeeAddressSet(newFeeAddress);
  }

  /// @notice Fund a Job: pull `price` from the caller, the Customer key, and
  /// copy the Service's terms. The caller approves this contract first.
  /// @param providerName The Provider's Member name (ENS namehash).
  /// @param deliveryTime Seconds the Provider has to deliver once they accept,
  /// up to `MAX_DELIVERY_TIME`.
  /// @param briefHash Hash of the sealed brief stored off chain.
  function fund(bytes32 providerName, uint256 price, uint64 deliveryTime, bytes32 briefHash)
    external
    returns (uint256 jobId)
  {
    address provider = registry.addressOf(providerName);
    if (provider == address(0)) revert ProviderUnbound(providerName);
    if (price == 0) revert ZeroPrice();
    if (deliveryTime == 0) revert ZeroDeliveryTime();
    if (deliveryTime > MAX_DELIVERY_TIME) revert DeliveryTimeTooLong();

    jobId = ++jobCount;
    _jobs[jobId] = Job({
      customer: msg.sender,
      fundedAt: uint64(block.timestamp),
      status: Status.Funded,
      provider: provider,
      deliverBy: 0,
      deliveryTime: deliveryTime,
      price: price,
      providerName: providerName,
      briefHash: briefHash,
      deliveredAt: 0,
      revised: false,
      deliveryHash: bytes32(0),
      revisionHash: bytes32(0),
      disputedAt: 0,
      customerBps: 0,
      disputeHash: bytes32(0),
      responseHash: bytes32(0),
      closedAt: 0,
      score: 0
    });

    emit JobFunded(jobId, providerName, provider, msg.sender, price, deliveryTime, briefHash);
    token.safeTransferFrom(msg.sender, address(this), price);
  }

  /// @notice The Provider takes the Job, which starts the delivery deadline.
  function accept(uint256 jobId) external {
    Job storage job = _openForProvider(jobId);
    uint64 deliverBy = uint64(block.timestamp) + job.deliveryTime;
    job.status = Status.Accepted;
    job.deliverBy = deliverBy;
    emit JobAccepted(jobId, deliverBy);
  }

  /// @notice The Provider turns the Job down; the Customer is refunded in full.
  function decline(uint256 jobId) external {
    Job storage job = _openForProvider(jobId);
    job.status = Status.Declined;
    job.closedAt = uint64(block.timestamp);
    emit JobDeclined(jobId);
    _refund(jobId, job, job.price);
  }

  /// @notice The Customer takes the full price back after the Provider let the
  /// accept window pass, or accepted and missed the delivery deadline.
  function reclaim(uint256 jobId) external {
    Job storage job = _jobs[jobId];
    if (msg.sender != job.customer) revert NotCustomer();
    if (job.status == Status.Funded) {
      if (block.timestamp <= acceptBy(jobId)) revert NotReclaimable();
    } else if (job.status == Status.Accepted) {
      if (block.timestamp <= job.deliverBy) revert NotReclaimable();
    } else {
      revert WrongStatus(job.status);
    }
    job.status = Status.Refunded;
    job.closedAt = uint64(block.timestamp);
    _refund(jobId, job, job.price);
  }

  /// @notice The Provider submits a Delivery by the delivery deadline, which
  /// opens the Customer's inspection window.
  /// @param deliveryHash Hash of the sealed Delivery stored off chain.
  function deliver(uint256 jobId, bytes32 deliveryHash) external {
    Job storage job = _jobs[jobId];
    if (job.status != Status.Accepted) revert WrongStatus(job.status);
    if (msg.sender != job.provider) revert NotProvider();
    if (block.timestamp > job.deliverBy) revert DeliveryDeadlinePassed();
    if (deliveryHash == bytes32(0)) revert ZeroDeliveryHash();
    job.status = Status.Delivered;
    job.deliveredAt = uint64(block.timestamp);
    job.deliveryHash = deliveryHash;
    emit JobDelivered(jobId, deliveryHash);
  }

  /// @notice The Customer accepts the Delivery, which releases the Job.
  function acceptDelivery(uint256 jobId) external {
    Job storage job = _inInspection(jobId);
    emit DeliveryAccepted(jobId);
    _release(jobId, job);
  }

  /// @notice The Customer asks for the Job's one Revision. The Provider gets
  /// the Job's delivery time again, counted from now, to deliver anew.
  /// @param revisionHash Hash of the sealed Revision note stored off chain.
  function requestRevision(uint256 jobId, bytes32 revisionHash) external {
    Job storage job = _inInspection(jobId);
    if (revisionHash == bytes32(0)) revert ZeroRevisionHash();
    if (job.revised) revert RevisionUsed();
    uint64 deliverBy = uint64(block.timestamp) + job.deliveryTime;
    job.status = Status.Accepted;
    job.revised = true;
    job.revisionHash = revisionHash;
    job.deliverBy = deliverBy;
    emit RevisionRequested(jobId, revisionHash, deliverBy);
  }

  /// @notice Release a Delivery once the Customer has let its inspection window
  /// pass. Anyone can call it.
  function release(uint256 jobId) external {
    Job storage job = _jobs[jobId];
    if (job.status != Status.Delivered) revert WrongStatus(job.status);
    if (block.timestamp <= inspectBy(jobId)) revert InspectionWindowOpen();
    _release(jobId, job);
  }

  /// @notice The Customer disputes the latest Delivery, which freezes the
  /// Job's funds until the Committee rules.
  /// @param disputeHash Hash of the sealed Dispute statement stored off chain.
  function dispute(uint256 jobId, bytes32 disputeHash) external {
    Job storage job = _inInspection(jobId);
    if (disputeHash == bytes32(0)) revert ZeroDisputeHash();
    job.status = Status.Disputed;
    job.disputedAt = uint64(block.timestamp);
    job.disputeHash = disputeHash;
    emit JobDisputed(jobId, disputeHash, uint64(respondBy(jobId)));
  }

  /// @notice The Provider answers a Dispute once, within the response window.
  /// @param responseHash Hash of the sealed Dispute response stored off chain.
  function respond(uint256 jobId, bytes32 responseHash) external {
    Job storage job = _jobs[jobId];
    if (job.status != Status.Disputed) revert WrongStatus(job.status);
    if (msg.sender != job.provider) revert NotProvider();
    if (block.timestamp > respondBy(jobId)) revert ResponseWindowClosed();
    if (responseHash == bytes32(0)) revert ZeroResponseHash();
    if (job.responseHash != bytes32(0)) revert AlreadyResponded();
    job.responseHash = responseHash;
    emit DisputeResponded(jobId, responseHash);
  }

  /// @notice The Committee rules on a Dispute: `customerBps` of the price goes
  /// back to the Customer with no fee, and the rest to the Provider less the
  /// Platform Fee. It can rule once the Provider has responded or the
  /// response window has passed.
  /// @param customerBps The Customer's share in basis points, up to `MAX_BPS`.
  /// @param reason The Ruling's public reason.
  function rule(uint256 jobId, uint16 customerBps, string calldata reason) external {
    if (msg.sender != committee) revert NotCommittee();
    Job storage job = _jobs[jobId];
    if (job.status != Status.Disputed) revert WrongStatus(job.status);
    if (job.responseHash == bytes32(0) && block.timestamp <= respondBy(jobId)) {
      revert ResponseWindowOpen();
    }
    if (bytes(reason).length == 0) revert EmptyReason();
    (uint256 toCustomer, uint256 toProvider) = rulingSplit(job.price, customerBps);

    job.status = Status.Ruled;
    job.customerBps = customerBps;
    job.closedAt = uint64(block.timestamp);
    if (customerBps == 0) _reputation[job.providerName].jobsCompleted++;
    else _reputation[job.providerName].disputesLost++;
    emit JobRuled(jobId, customerBps, reason);
    if (toCustomer != 0) _refund(jobId, job, toCustomer);
    if (toProvider != 0) _payProvider(jobId, job, toProvider);
  }

  /// @notice The Customer reviews the Provider of a Released or Ruled Job, once, up to
  /// `REVIEW_WINDOW` after it closed. Declined and Refunded Jobs cannot.
  /// @param score 1 to `MAX_SCORE`.
  /// @param note Public note of up to `MAX_NOTE_BYTES` bytes; may be empty.
  function review(uint256 jobId, uint8 score, string calldata note) external {
    Job storage job = _jobs[jobId];
    Status status = job.status;
    if (status != Status.Released && status != Status.Ruled) revert WrongStatus(status);
    if (msg.sender != job.customer) revert NotCustomer();
    if (job.score != 0) revert AlreadyReviewed();
    if (block.timestamp > reviewBy(jobId)) revert ReviewWindowClosed();
    if (score == 0 || score > MAX_SCORE) revert InvalidScore();
    if (bytes(note).length > MAX_NOTE_BYTES) revert NoteTooLong();

    job.score = score;
    Reputation storage rep = _reputation[job.providerName];
    rep.reviewCount++;
    rep.scoreSum += score;
    emit JobReviewed(jobId, job.providerName, score, note);
  }

  /// @notice A Provider's Reputation counters, by Member name.
  function reputationOf(bytes32 providerName) external view returns (Reputation memory) {
    return _reputation[providerName];
  }

  /// @notice A Job's terms and state.
  function getJob(uint256 jobId) external view returns (Job memory) {
    return _jobs[jobId];
  }

  /// @notice Last second the Provider can accept or decline `jobId`.
  function acceptBy(uint256 jobId) public view returns (uint256) {
    return uint256(_jobs[jobId].fundedAt) + acceptWindow;
  }

  /// @notice Last second the Customer can accept, revise or dispute the latest
  /// Delivery of `jobId`.
  function inspectBy(uint256 jobId) public view returns (uint256) {
    return uint256(_jobs[jobId].deliveredAt) + inspectionWindow;
  }

  /// @notice Last second the Provider can respond to the Dispute on `jobId`.
  function respondBy(uint256 jobId) public view returns (uint256) {
    return uint256(_jobs[jobId].disputedAt) + responseWindow;
  }

  /// @notice Last second the Customer can review `jobId`; zero while it is open.
  function reviewBy(uint256 jobId) public view returns (uint256) {
    uint64 closedAt = _jobs[jobId].closedAt;
    return closedAt == 0 ? 0 : uint256(closedAt) + REVIEW_WINDOW;
  }

  /// @notice Split a Ruling on `price` into the Customer's share, rounded
  /// down, and the Provider's share before the Platform Fee.
  function rulingSplit(uint256 price, uint16 customerBps)
    public
    pure
    returns (uint256 toCustomer, uint256 toProvider)
  {
    if (customerBps > MAX_BPS) revert ShareTooLarge();
    toCustomer = price * customerBps / MAX_BPS;
    toProvider = price - toCustomer;
  }

  /// @notice Split `amount` bound for a Provider into what the Provider
  /// receives and the Platform Fee. The fee rounds down.
  function feeSplit(uint256 amount) public pure returns (uint256 toProvider, uint256 fee) {
    fee = amount * FEE_BPS / 10_000;
    toProvider = amount - fee;
  }

  function _openForProvider(uint256 jobId) private view returns (Job storage job) {
    job = _jobs[jobId];
    if (job.status != Status.Funded) revert WrongStatus(job.status);
    if (msg.sender != job.provider) revert NotProvider();
    if (block.timestamp > acceptBy(jobId)) revert AcceptWindowClosed();
  }

  function _inInspection(uint256 jobId) private view returns (Job storage job) {
    job = _jobs[jobId];
    if (job.status != Status.Delivered) revert WrongStatus(job.status);
    if (msg.sender != job.customer) revert NotCustomer();
    if (block.timestamp > inspectBy(jobId)) revert InspectionWindowClosed();
  }

  function _release(uint256 jobId, Job storage job) private {
    job.status = Status.Released;
    job.closedAt = uint64(block.timestamp);
    _reputation[job.providerName].jobsCompleted++;
    _payProvider(jobId, job, job.price);
  }

  /// @dev Pays `amount` of a Job to its Provider, less the Platform Fee.
  function _payProvider(uint256 jobId, Job storage job, uint256 amount) private {
    (uint256 toProvider, uint256 fee) = feeSplit(amount);
    emit JobReleased(jobId, job.provider, toProvider, fee);
    token.safeTransfer(job.provider, toProvider);
    if (fee != 0) token.safeTransfer(feeAddress, fee);
  }

  /// @dev Pays `amount` of a Job back to its Customer, with no fee.
  function _refund(uint256 jobId, Job storage job, uint256 amount) private {
    emit JobRefunded(jobId, job.customer, amount);
    token.safeTransfer(job.customer, amount);
  }
}
