// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MemberRegistry} from "./MemberRegistry.sol";

/// @title MarketEscrow
/// @notice Holds every Job's TestUSDC from funding until it leaves the Escrow.
///
/// A Customer key funds a Job with a Service's terms. The Provider's acting
/// address is read from `MemberRegistry` at that moment and copied into the
/// Job, so a later rebinding of the name applies to new Jobs only.
///
///   Funded   --accept (Provider, within acceptWindow)-->      Accepted
///   Funded   --decline (Provider, within acceptWindow)-->     Declined  (full refund)
///   Funded   --reclaim (Customer, after acceptWindow)-->      Refunded  (full refund)
///   Accepted --reclaim (Customer, after the delivery deadline)--> Refunded (full refund)
///
/// A window is open up to and including its last second: the Provider can
/// accept at `fundedAt + acceptWindow`, and the Customer can reclaim from one
/// second later. Refunds carry no fee.
contract MarketEscrow {
  using SafeERC20 for IERC20;

  enum Status {
    None,
    Funded,
    Accepted,
    Declined,
    Refunded
  }

  struct Job {
    address customer;
    uint64 fundedAt;
    Status status;
    address provider;
    /// @dev Set when the Provider accepts; zero before.
    uint64 deliverBy;
    /// @dev Seconds the Provider has to deliver, counted from acceptance.
    uint64 deliveryTime;
    uint256 price;
    bytes32 providerName;
    bytes32 briefHash;
  }

  MemberRegistry public immutable registry;
  IERC20 public immutable token;
  /// @notice Seconds the Provider has to accept or decline a funded Job.
  uint64 public immutable acceptWindow;

  /// @notice Number of Jobs funded. Job ids run from 1 to `jobCount`.
  uint256 public jobCount;

  mapping(uint256 => Job) private _jobs;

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

  error ZeroAddress();
  error ZeroWindow();
  error ProviderUnbound(bytes32 providerName);
  error ZeroPrice();
  error ZeroDeliveryTime();
  error NotProvider();
  error NotCustomer();
  error WrongStatus(Status status);
  error AcceptWindowClosed();
  error NotReclaimable();

  constructor(MemberRegistry registry_, IERC20 token_, uint64 acceptWindow_) {
    if (address(registry_) == address(0) || address(token_) == address(0)) revert ZeroAddress();
    if (acceptWindow_ == 0) revert ZeroWindow();
    registry = registry_;
    token = token_;
    acceptWindow = acceptWindow_;
  }

  /// @notice Fund a Job: pull `price` from the caller, the Customer key, and
  /// copy the Service's terms. The caller approves this contract first.
  /// @param providerName The Provider's Member name (ENS namehash).
  /// @param deliveryTime Seconds the Provider has to deliver once they accept.
  /// @param briefHash Hash of the sealed brief stored off chain.
  function fund(bytes32 providerName, uint256 price, uint64 deliveryTime, bytes32 briefHash)
    external
    returns (uint256 jobId)
  {
    address provider = registry.addressOf(providerName);
    if (provider == address(0)) revert ProviderUnbound(providerName);
    if (price == 0) revert ZeroPrice();
    if (deliveryTime == 0) revert ZeroDeliveryTime();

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
      briefHash: briefHash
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
    emit JobDeclined(jobId);
    _refund(jobId, job);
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
    _refund(jobId, job);
  }

  /// @notice A Job's terms and state.
  function getJob(uint256 jobId) external view returns (Job memory) {
    return _jobs[jobId];
  }

  /// @notice Last second the Provider can accept or decline `jobId`.
  function acceptBy(uint256 jobId) public view returns (uint256) {
    return uint256(_jobs[jobId].fundedAt) + acceptWindow;
  }

  function _openForProvider(uint256 jobId) private view returns (Job storage job) {
    job = _jobs[jobId];
    if (job.status != Status.Funded) revert WrongStatus(job.status);
    if (msg.sender != job.provider) revert NotProvider();
    if (block.timestamp > acceptBy(jobId)) revert AcceptWindowClosed();
  }

  function _refund(uint256 jobId, Job storage job) private {
    emit JobRefunded(jobId, job.customer, job.price);
    token.safeTransfer(job.customer, job.price);
  }
}
