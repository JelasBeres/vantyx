/* tslint:disable */
/* eslint-disable */

/**
 * What the contract would compute for this action (to compare with the live contract's actionHash()).
 */
export function action_hash(chain_id: bigint, vault: string, nonce: bigint, action_json: string): string;

/**
 * Keys and genesis data for a seed: identity, ML-DSA-65 public key size, hash-chain head and Winternitz root.
 */
export function genesis(words: string, mode: number, height: number, len: number): string;

/**
 * A fresh 24-word seed (demo only: it lives in this browser tab).
 */
export function new_seed(): string;

/**
 * Signs an action exactly as the desktop app does, then verifies it again with independent checks.
 */
export function sign(words: string, mode: number, height: number, len: number, chain_id: bigint, vault: string, nonce: bigint, used: number, leaf: number, action_json: string): string;

/**
 * Tamper test: flips one bit of the action and checks that the Winternitz signature no longer verifies.
 */
export function tamper_check(words: string, height: number, len: number, signed_json: string): boolean;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly action_hash: (a: bigint, b: number, c: number, d: bigint, e: number, f: number) => [number, number, number, number];
    readonly genesis: (a: number, b: number, c: number, d: number, e: number) => [number, number, number, number];
    readonly new_seed: () => [number, number];
    readonly sign: (a: number, b: number, c: number, d: number, e: number, f: bigint, g: number, h: number, i: bigint, j: number, k: number, l: number, m: number) => [number, number, number, number];
    readonly tamper_check: (a: number, b: number, c: number, d: number, e: number, f: number) => [number, number, number];
    readonly __wbindgen_exn_store: (a: number) => void;
    readonly __externref_table_alloc: () => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __externref_table_dealloc: (a: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
