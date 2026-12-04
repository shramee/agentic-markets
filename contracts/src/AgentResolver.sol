// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title AgentResolver
/// @notice Dev stand-in for an ENSv2 Permissioned Resolver: the owner names
/// operators per parent node, and an operator registers subnames under that
/// parent and writes their `addr` and `text` records. Reads follow the ENS
/// resolver profiles (`addr(bytes32)`, `text(bytes32,string)`).
contract AgentResolver {
  address public owner;

  /// @notice parent node => operator => may write that parent's subnames.
  mapping(bytes32 => mapping(address => bool)) public isOperator;
  /// @notice subname node => its parent node (zero when unregistered).
  mapping(bytes32 => bytes32) public parentOf;

  mapping(bytes32 => address) private _addrs;
  mapping(bytes32 => mapping(string => string)) private _texts;

  event OperatorSet(bytes32 indexed parent, address indexed operator, bool allowed);
  event SubnameRegistered(bytes32 indexed parent, bytes32 indexed node, string label);
  event AddrChanged(bytes32 indexed node, address a);
  event TextChanged(bytes32 indexed node, string indexed indexedKey, string key, string value);

  constructor() {
    owner = msg.sender;
  }

  modifier onlyOperator(bytes32 node) {
    require(isOperator[parentOf[node]][msg.sender], "AgentResolver: not operator");
    _;
  }

  function setOperator(bytes32 parent, address operator, bool allowed) external {
    require(msg.sender == owner, "AgentResolver: not owner");
    isOperator[parent][operator] = allowed;
    emit OperatorSet(parent, operator, allowed);
  }

  /// @notice Register `label` under `parent` with its address and text records.
  function registerSubname(
    bytes32 parent,
    string calldata label,
    address a,
    string[] calldata keys,
    string[] calldata values
  ) external returns (bytes32 node) {
    require(isOperator[parent][msg.sender], "AgentResolver: not operator");
    require(keys.length == values.length, "AgentResolver: length");
    node = keccak256(abi.encodePacked(parent, keccak256(bytes(label))));
    require(parentOf[node] == bytes32(0), "AgentResolver: taken");
    parentOf[node] = parent;
    emit SubnameRegistered(parent, node, label);
    _setAddr(node, a);
    for (uint256 i; i < keys.length; i++) _setText(node, keys[i], values[i]);
  }

  function setAddr(bytes32 node, address a) external onlyOperator(node) {
    _setAddr(node, a);
  }

  function setText(bytes32 node, string calldata key, string calldata value)
    external
    onlyOperator(node)
  {
    _setText(node, key, value);
  }

  function addr(bytes32 node) external view returns (address) {
    return _addrs[node];
  }

  function text(bytes32 node, string calldata key) external view returns (string memory) {
    return _texts[node][key];
  }

  function supportsInterface(bytes4 id) external pure returns (bool) {
    return id == 0x01ffc9a7 // ERC-165
      || id == 0x3b3b57de // addr(bytes32)
      || id == 0x59d1d43c; // text(bytes32,string)
  }

  function _setAddr(bytes32 node, address a) internal {
    _addrs[node] = a;
    emit AddrChanged(node, a);
  }

  function _setText(bytes32 node, string calldata key, string calldata value) internal {
    _texts[node][key] = value;
    emit TextChanged(node, key, key, value);
  }
}
