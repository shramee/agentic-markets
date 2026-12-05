// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title MemberRegistry
/// @notice Binds a Member name (its ENS namehash) to the Member's acting
/// address. The owner names the app's operator; only the operator binds or
/// rebinds. An unbound name reads as the zero address.
contract MemberRegistry {
  address public owner;
  address public operator;

  mapping(bytes32 => address) private _addressOf;

  event OperatorSet(address indexed operator);
  event MemberBound(bytes32 indexed namehash, address indexed account);

  constructor() {
    owner = msg.sender;
  }

  /// @notice Set the app's operator.
  function setOperator(address newOperator) external {
    require(msg.sender == owner, "MemberRegistry: not owner");
    operator = newOperator;
    emit OperatorSet(newOperator);
  }

  /// @notice Bind `namehash` to `account`, replacing any earlier binding.
  function bind(bytes32 namehash, address account) external {
    require(msg.sender == operator, "MemberRegistry: not operator");
    require(account != address(0), "MemberRegistry: zero address");
    _addressOf[namehash] = account;
    emit MemberBound(namehash, account);
  }

  /// @notice The acting address bound to `namehash`, or zero when unbound.
  function addressOf(bytes32 namehash) external view returns (address) {
    return _addressOf[namehash];
  }
}
