// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {VantyxVault} from "../src/VantyxVault.sol";
import {MockUSDG} from "./mocks/MockUSDG.sol";

/// Every proof here is produced by the Rust signer the desktop app uses (via ffi), never by Solidity helpers.
contract VantyxVaultTest is Test {
    string constant SIGNER = "../core/target/release/vantyx-dev";
    string constant SEED = "0x00000000000000000000000000000000000000000000000000000000000000a1"; // test-only
    uint8 constant HEIGHT = 4;
    uint32 constant LEN = 64;

    MockUSDG usdg;
    address alice = address(0xA11CE);
    address agent = address(0xA9E7);
    address guardianEOA = address(0x6A7D);
    address cold = address(0xC01D);

    function setUp() public {
        vm.chainId(4663);
        usdg = new MockUSDG();
    }

    // ---------------------------------------------------------------- helpers

    function _ffi(string[] memory cmd) internal returns (string memory) {
        return string(vm.ffi(cmd));
    }

    function _deploy(uint8 mode) internal returns (VantyxVault v) {
        string[] memory c = new string[](6);
        (c[0], c[1], c[2], c[3], c[4], c[5]) = (SIGNER, "genesis", SEED, vm.toString(mode), vm.toString(HEIGHT), vm.toString(LEN));
        string memory g = _ffi(c);
        v = new VantyxVault(
            vm.parseJsonBytes32(g, ".identity"),
            mode,
            vm.parseJsonBytes32(g, ".chain_head"),
            LEN,
            vm.parseJsonBytes32(g, ".wots_root"),
            HEIGHT,
            address(this),
            address(0),
            address(0)
        );
        usdg.mint(address(v), 1_000e6);
    }

    function _sign(VantyxVault v, string memory actionJson) internal returns (string memory) {
        string[] memory c = new string[](12);
        c[0] = SIGNER;
        c[1] = "sign";
        c[2] = SEED;
        c[3] = vm.toString(v.mode());
        c[4] = vm.toString(HEIGHT);
        c[5] = vm.toString(LEN);
        c[6] = vm.toString(address(v));
        c[7] = vm.toString(v.nonce());
        c[8] = vm.toString(v.chainUsed());
        c[9] = vm.toString(v.nextLeaf());
        c[10] = vm.toString(v.epoch());
        c[11] = actionJson;
        return _ffi(c);
    }

    function _transferJson(address to, uint256 amount) internal view returns (string memory) {
        return string.concat('{"kind":"transfer","token":"', vm.toString(address(usdg)), '","to":"', vm.toString(to), '","amount":', vm.toString(amount), "}");
    }

    function _fast(VantyxVault v, string memory s) internal returns (bool ok) {
        v.commit(vm.parseJsonBytes32(s, ".commitment"));
        vm.roll(block.number + 1);
        ok = v.reveal(uint8(vm.parseJsonUint(s, ".kind")), vm.parseJsonBytes(s, ".data"), vm.parseJsonBytes32(s, ".preimage"));
    }

    function _strict(VantyxVault v, string memory s) internal returns (bool ok) {
        bytes32[] memory sigArr = vm.parseJsonBytes32Array(s, ".sig");
        bytes32[67] memory sig;
        for (uint256 i; i < 67; ++i) sig[i] = sigArr[i];
        ok = v.execute(uint8(vm.parseJsonUint(s, ".kind")), vm.parseJsonBytes(s, ".data"), uint32(vm.parseJsonUint(s, ".leaf")), sig, vm.parseJsonBytes32Array(s, ".path"));
    }

    function _run(VantyxVault v, string memory actionJson) internal returns (bool) {
        string memory s = _sign(v, actionJson);
        return v.mode() == 0 ? _fast(v, s) : _strict(v, s);
    }

    // ---------------------------------------------------------------- fast mode

    function test_fast_transfer() public {
        VantyxVault v = _deploy(0);
        string memory s = _sign(v, _transferJson(alice, 500e6));
        assertEq(vm.parseJsonBytes32(s, ".action_hash"), v.actionHash(1, vm.parseJsonBytes(s, ".data")), "Rust and Solidity hash the action the same way");
        assertTrue(_fast(v, s));
        assertEq(usdg.balanceOf(alice), 500e6);
        assertEq(v.nonce(), 1);
        assertEq(v.chainUsed(), 1);
        // a second action uses the next link
        assertTrue(_run(v, _transferJson(alice, 1e6)));
        assertEq(usdg.balanceOf(alice), 501e6);
    }

    function test_fast_reveal_needs_an_earlier_block() public {
        VantyxVault v = _deploy(0);
        string memory s = _sign(v, _transferJson(alice, 1e6));
        v.commit(vm.parseJsonBytes32(s, ".commitment"));
        vm.expectRevert(VantyxVault.NotCommitted.selector);
        v.reveal(1, vm.parseJsonBytes(s, ".data"), vm.parseJsonBytes32(s, ".preimage"));
    }

    function test_fast_preimage_cannot_be_moved_to_another_action() public {
        VantyxVault v = _deploy(0);
        string memory s = _sign(v, _transferJson(alice, 1e6));
        v.commit(vm.parseJsonBytes32(s, ".commitment"));
        vm.roll(block.number + 1);
        bytes memory evil = abi.encode(address(usdg), address(0xBAD), uint256(999e6));
        vm.expectRevert(VantyxVault.NotCommitted.selector);
        v.reveal(1, evil, vm.parseJsonBytes32(s, ".preimage"));
    }

    function test_fast_only_relayers_commit_and_links_do_not_replay() public {
        VantyxVault v = _deploy(0);
        vm.prank(address(0xBAD));
        vm.expectRevert(VantyxVault.NotRelayer.selector);
        v.commit(bytes32(uint256(1)));
        string memory s = _sign(v, _transferJson(alice, 1e6));
        _fast(v, s);
        vm.expectRevert(VantyxVault.BadProof.selector);
        v.reveal(1, vm.parseJsonBytes(s, ".data"), vm.parseJsonBytes32(s, ".preimage"));
    }

    function test_failed_action_still_spends_the_proof() public {
        VantyxVault v = _deploy(0);
        assertFalse(_run(v, _transferJson(alice, 5_000e6)), "more than the balance");
        assertEq(v.nonce(), 1);
        assertEq(usdg.balanceOf(alice), 0);
    }

    // ---------------------------------------------------------------- strict mode

    function test_strict_transfer_and_gas() public {
        VantyxVault v = _deploy(1);
        string memory s = _sign(v, _transferJson(alice, 250e6));
        uint256 g = gasleft();
        assertTrue(_strict(v, s));
        emit log_named_uint("strict execute gas (incl. test overhead)", g - gasleft());
        assertEq(usdg.balanceOf(alice), 250e6);
        assertEq(v.nextLeaf(), 1);
        assertTrue(v.leafUsed(0));
    }

    function test_strict_rejects_tampered_data_and_reused_leaf() public {
        VantyxVault v = _deploy(1);
        string memory s = _sign(v, _transferJson(alice, 1e6));
        bytes32[] memory sigArr = vm.parseJsonBytes32Array(s, ".sig");
        bytes32[67] memory sig;
        for (uint256 i; i < 67; ++i) sig[i] = sigArr[i];
        bytes32[] memory path = vm.parseJsonBytes32Array(s, ".path");
        vm.expectRevert(VantyxVault.BadProof.selector);
        v.execute(1, abi.encode(address(usdg), address(0xBAD), uint256(1e6)), 0, sig, path);
        assertTrue(v.execute(1, vm.parseJsonBytes(s, ".data"), 0, sig, path));
        vm.expectRevert(VantyxVault.LeafUsed.selector);
        v.execute(1, vm.parseJsonBytes(s, ".data"), 0, sig, path);
    }

    // ---------------------------------------------------------------- agents, guardian, mode, rotate

    function _allowanceJson(uint256 daily, uint256 total, uint256 expiry, address recipient) internal view returns (string memory) {
        return string.concat(
            '{"kind":"set_allowance","agent":"', vm.toString(agent), '","token":"', vm.toString(address(usdg)),
            '","daily_cap":', vm.toString(daily), ',"total_cap":', vm.toString(total), ',"expiry":', vm.toString(expiry),
            ',"recipient":"', vm.toString(recipient), '"}'
        );
    }

    function test_agent_spends_within_caps() public {
        VantyxVault v = _deploy(1);
        assertTrue(_run(v, _allowanceJson(100e6, 150e6, block.timestamp + 30 days, address(0))));
        vm.startPrank(agent);
        v.agentPay(alice, 60e6, "inv-1");
        vm.expectRevert(VantyxVault.OverLimit.selector);
        v.agentPay(alice, 41e6, "inv-2");
        vm.warp(block.timestamp + 1 days);
        v.agentPay(alice, 90e6, "inv-3");
        vm.expectRevert(VantyxVault.OverLimit.selector);
        v.agentPay(alice, 1e6, "inv-4"); // total cap 150 reached
        vm.stopPrank();
        assertEq(usdg.balanceOf(alice), 150e6);
        vm.prank(address(0xBAD));
        vm.expectRevert(VantyxVault.NotAgent.selector);
        v.agentPay(alice, 1, "");
    }

    function test_agent_recipient_lock_and_expiry() public {
        VantyxVault v = _deploy(0);
        _run(v, _allowanceJson(100e6, 100e6, block.timestamp + 1 days, alice));
        vm.prank(agent);
        vm.expectRevert(VantyxVault.NotAgent.selector);
        v.agentPay(address(0xBAD), 1e6, "");
        vm.warp(block.timestamp + 2 days);
        vm.prank(agent);
        vm.expectRevert(VantyxVault.NotAgent.selector);
        v.agentPay(alice, 1e6, "");
    }

    function test_guardian_evacuates_to_fixed_address_and_cancels_agents() public {
        VantyxVault v = _deploy(0);
        _run(v, _allowanceJson(100e6, 100e6, block.timestamp + 30 days, address(0)));
        _run(v, string.concat('{"kind":"set_guardian","guardian":"', vm.toString(guardianEOA), '","evacuate_to":"', vm.toString(cold), '"}'));
        address[] memory toks = new address[](1);
        toks[0] = address(usdg);
        vm.prank(address(0xBAD));
        vm.expectRevert(VantyxVault.NotGuardian.selector);
        v.evacuate(toks);
        vm.prank(guardianEOA);
        v.evacuate(toks);
        assertEq(usdg.balanceOf(cold), 1_000e6);
        vm.prank(agent);
        vm.expectRevert(VantyxVault.NotAgent.selector);
        v.agentPay(alice, 1, "");
    }

    function test_switch_mode_and_rotate() public {
        VantyxVault v = _deploy(0);
        assertTrue(_run(v, '{"kind":"set_mode","mode":1}'));
        assertEq(v.mode(), 1);
        assertTrue(_run(v, _transferJson(alice, 1e6)), "strict right after the switch");
        // rotate to fresh keys
        string[] memory c = new string[](11);
        c[0] = SIGNER; c[1] = "rotate"; c[2] = SEED; c[3] = "1"; c[4] = vm.toString(HEIGHT); c[5] = vm.toString(LEN);
        c[6] = vm.toString(address(v)); c[7] = vm.toString(v.nonce()); c[8] = vm.toString(v.chainUsed()); c[9] = vm.toString(v.nextLeaf()); c[10] = vm.toString(v.epoch());
        assertTrue(_strict(v, _ffi(c)));
        assertEq(v.epoch(), 1);
        assertEq(v.nextLeaf(), 0);
        assertTrue(_run(v, _transferJson(alice, 2e6)), "new epoch keys work");
        assertEq(usdg.balanceOf(alice), 3e6);
    }

    function test_run_is_only_internal() public {
        VantyxVault v = _deploy(0);
        vm.expectRevert(VantyxVault.OnlySelf.selector);
        v.run(1, _encodeTransfer(alice, 1));
    }

    function _encodeTransfer(address to, uint256 a) internal view returns (bytes memory) {
        return abi.encode(address(usdg), to, a);
    }
}
