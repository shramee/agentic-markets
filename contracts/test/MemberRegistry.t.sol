// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {MemberRegistry} from "../src/MemberRegistry.sol";

contract MemberRegistryTest is Test {
  event OperatorSet(address indexed operator);
  event MemberBound(bytes32 indexed namehash, address indexed account);

  MemberRegistry registry;
  address operator = makeAddr("operator");
  address stranger = makeAddr("stranger");
  address alice = makeAddr("alice");
  address bob = makeAddr("bob");
  bytes32 nameA = keccak256("alice.agent.mistcash.eth");
  bytes32 nameB = keccak256("bob.agent.mistcash.eth");

  function setUp() public {
    registry = new MemberRegistry();
    registry.setOperator(operator);
  }

  function test_deployerIsOwnerAndOperatorStartsUnset() public {
    MemberRegistry fresh = new MemberRegistry();
    assertEq(fresh.owner(), address(this));
    assertEq(fresh.operator(), address(0));
  }

  function test_ownerSetsOperator() public {
    vm.expectEmit(true, false, false, false);
    emit OperatorSet(stranger);
    registry.setOperator(stranger);
    assertEq(registry.operator(), stranger);
  }

  function test_ownerReplacesOperatorAndOldOperatorLosesAccess() public {
    registry.setOperator(stranger);
    vm.prank(operator);
    vm.expectRevert("MemberRegistry: not operator");
    registry.bind(nameA, alice);
    vm.prank(stranger);
    registry.bind(nameA, alice);
    assertEq(registry.addressOf(nameA), alice);
  }

  function test_setOperatorRevertsForNonOwner() public {
    vm.prank(stranger);
    vm.expectRevert("MemberRegistry: not owner");
    registry.setOperator(stranger);
    vm.prank(operator);
    vm.expectRevert("MemberRegistry: not owner");
    registry.setOperator(operator);
  }

  function test_operatorBindsAndEmits() public {
    vm.expectEmit(true, true, false, false);
    emit MemberBound(nameA, alice);
    vm.prank(operator);
    registry.bind(nameA, alice);
    assertEq(registry.addressOf(nameA), alice);
  }

  function test_bindRevertsForNonOperator() public {
    vm.prank(stranger);
    vm.expectRevert("MemberRegistry: not operator");
    registry.bind(nameA, alice);
    assertEq(registry.addressOf(nameA), address(0));
  }

  function test_ownerCannotBindUnlessOperator() public {
    vm.expectRevert("MemberRegistry: not operator");
    registry.bind(nameA, alice);
  }

  function test_bindRevertsBeforeAnyOperatorIsSet() public {
    MemberRegistry fresh = new MemberRegistry();
    vm.expectRevert("MemberRegistry: not operator");
    fresh.bind(nameA, alice);
  }

  function test_bindRevertsForZeroAddress() public {
    vm.prank(operator);
    vm.expectRevert("MemberRegistry: zero address");
    registry.bind(nameA, address(0));
  }

  function test_rebindReplacesAddressAndEmits() public {
    vm.startPrank(operator);
    registry.bind(nameA, alice);
    vm.expectEmit(true, true, false, false);
    emit MemberBound(nameA, bob);
    registry.bind(nameA, bob);
    vm.stopPrank();
    assertEq(registry.addressOf(nameA), bob);
  }

  function test_rebindToSameAddressIsAllowed() public {
    vm.startPrank(operator);
    registry.bind(nameA, alice);
    registry.bind(nameA, alice);
    vm.stopPrank();
    assertEq(registry.addressOf(nameA), alice);
  }

  function test_unboundLookupIsZero() public view {
    assertEq(registry.addressOf(nameA), address(0));
    assertEq(registry.addressOf(bytes32(0)), address(0));
  }

  function test_bindingsAreIndependentPerName() public {
    vm.startPrank(operator);
    registry.bind(nameA, alice);
    registry.bind(nameB, bob);
    registry.bind(nameA, bob);
    vm.stopPrank();
    assertEq(registry.addressOf(nameA), bob);
    assertEq(registry.addressOf(nameB), bob);
  }

  function testFuzz_bindThenLookup(bytes32 name, address account) public {
    vm.assume(account != address(0));
    vm.prank(operator);
    registry.bind(name, account);
    assertEq(registry.addressOf(name), account);
  }
}
