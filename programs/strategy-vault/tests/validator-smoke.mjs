// Actual SBF + real SPL Token CPIs in an isolated local validator. No secret keys,
// signed sends, public-cluster calls, or real funds. The local router is NOT Jupiter.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import assert from "node:assert/strict";
import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getAddressEncoder,
  getAddressDecoder,
  getProgramDerivedAddress,
  getTransactionEncoder,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import {
  buildInitializeInstruction,
  buildTradeInstruction,
  buildFreezeInstruction,
  buildRevokeInstruction,
  buildWithdrawInstruction,
  decodeVaultPolicy,
  deriveVaultAddress,
  deriveTokenAccountAddress,
  TOKEN_PROGRAM,
  JUPITER_PROGRAM,
  USDC_MINT,
} from "../../../src/server/vault-protocol.ts";

const base = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = JSON.parse(
  await readFile(resolve(base, "fixtures/abi-v1.json"), "utf8"),
);
const target = resolve(base, "target", `smoke-${process.pid}`);
await mkdir(target, { recursive: true });
const keyBytes = (key) => Buffer.from(getAddressEncoder().encode(address(key)));
const testAddress = (label) =>
  getAddressDecoder().decode(createHash("sha256").update(label).digest());
const SYSTEM = "11111111111111111111111111111111";
const WSOL = "So11111111111111111111111111111111111111112";
// Fixtures load before startup; assert the validator's current rent below.
const NATIVE_RESERVE = 2_039_280;
const [poolAuthority] = await getProgramDerivedAddress({
  programAddress: JUPITER_PROGRAM,
  seeds: [Buffer.from("pool")],
});
const accounts = new Map();
function addAccount(
  pubkey,
  owner,
  data = Buffer.alloc(0),
  lamports = 2_000_000,
) {
  accounts.set(pubkey, {
    pubkey,
    account: {
      lamports,
      data: [data.toString("base64"), "base64"],
      owner,
      executable: false,
      rentEpoch: 0,
      space: data.length,
    },
  });
}
function mintBytes(decimals = 6) {
  const bytes = Buffer.alloc(82);
  bytes[44] = decimals;
  bytes[45] = 1;
  return bytes;
}
function tokenBytes(
  owner,
  mint,
  amount,
  { delegated = false, close = false, nativeReserve = NATIVE_RESERVE } = {},
) {
  const bytes = Buffer.alloc(165);
  keyBytes(mint).copy(bytes, 0);
  keyBytes(owner).copy(bytes, 32);
  bytes.writeBigUInt64LE(BigInt(amount), 64);
  bytes[108] = 1;
  if (mint === WSOL) {
    bytes.writeUInt32LE(1, 109);
    bytes.writeBigUInt64LE(BigInt(nativeReserve), 113);
  }
  if (delegated) {
    bytes.writeUInt32LE(1, 72);
    keyBytes(fixture.delegate).copy(bytes, 76);
    bytes.writeBigUInt64LE(500n, 121);
  }
  if (close) {
    bytes.writeUInt32LE(1, 129);
    keyBytes(fixture.delegate).copy(bytes, 133);
  }
  return bytes;
}
function addToken(pubkey, owner, mint, amount, options) {
  addAccount(
    pubkey,
    TOKEN_PROGRAM,
    tokenBytes(owner, mint, amount, options),
    mint === WSOL
      ? (options?.nativeReserve ?? NATIVE_RESERVE) + amount
      : 2_000_000,
  );
}
addAccount(fixture.assetMint, TOKEN_PROGRAM, mintBytes());
addAccount(WSOL, TOKEN_PROGRAM, mintBytes(9));
addAccount(USDC_MINT, TOKEN_PROGRAM, mintBytes());
addAccount(fixture.delegate, SYSTEM, Buffer.alloc(0), 1_000_000_000);
addAccount(poolAuthority, SYSTEM);
let nextFixture = 0;
async function vaultFixture(options = {}) {
  const count = ++nextFixture;
  const owner = options.owner || fixture.owner;
  const assetMint = options.assetMint || fixture.assetMint;
  const id = Buffer.alloc(16, count);
  const { address: vault, bump } = await deriveVaultAddress({
    programAddress: fixture.programAddress,
    owner,
    id,
  });
  const baseTokenAccount = await deriveTokenAccountAddress({
    owner: vault,
    mint: USDC_MINT,
  });
  const assetTokenAccount = await deriveTokenAccountAddress({
    owner: vault,
    mint: assetMint,
  });
  const ownerBase = await deriveTokenAccountAddress({ owner, mint: USDC_MINT });
  const ownerAsset = await deriveTokenAccountAddress({
    owner,
    mint: assetMint,
  });
  const bytes = Buffer.from(fixture.stateHex, "hex");
  bytes[8] = bump;
  bytes[9] = options.permissions ?? 3;
  id.copy(bytes, 10);
  for (const [offset, key] of [
    [26, owner],
    [90, assetMint],
    [122, baseTokenAccount],
    [154, assetTokenAccount],
  ])
    keyBytes(key).copy(bytes, offset);
  for (const [offset, value] of [
    [226, options.buySpent ?? 0n],
    [266, options.expiresAt ?? 0n],
    [282, options.minBuyRate ?? 0n],
  ])
    bytes.writeBigUInt64LE(value, offset);
  addAccount(vault, fixture.programAddress, bytes);
  addToken(baseTokenAccount, vault, USDC_MINT, 1000, {
    delegated: options.sourceDelegate,
  });
  addToken(assetTokenAccount, vault, assetMint, 1000);
  // Recipients may already have legitimate delegate and close-authority settings.
  addToken(
    ownerBase,
    options.badDestinationOwner ? fixture.delegate : owner,
    options.badDestinationMint ? assetMint : USDC_MINT,
    0,
    { delegated: true, close: true },
  );
  addToken(ownerAsset, owner, assetMint, 0, { delegated: true, close: true });
  const poolBase = testAddress(`pool-base-${count}`),
    poolAsset = testAddress(`pool-asset-${count}`);
  addToken(poolBase, poolAuthority, USDC_MINT, 1_000_000);
  addToken(poolAsset, poolAuthority, assetMint, 1_000_000);
  if (owner !== fixture.owner)
    addAccount(owner, SYSTEM, Buffer.alloc(0), 1_000_000_000);
  return {
    ...fixture,
    owner,
    assetMint,
    id,
    vault,
    baseTokenAccount,
    assetTokenAccount,
    ownerBase,
    ownerAsset,
    poolBase,
    poolAsset,
  };
}
const normal = await vaultFixture();
const isolated = await vaultFixture();
const native = await vaultFixture({ assetMint: WSOL });
const overReservedNative = await vaultFixture({ assetMint: WSOL });
const excessNativeReserve = 5_000_000 - NATIVE_RESERVE;
addToken(
  overReservedNative.assetTokenAccount,
  overReservedNative.vault,
  WSOL,
  1000,
  {
    nativeReserve: 5_000_000,
  },
);
const expired = await vaultFixture({ expiresAt: 1n });
const spent = await vaultFixture({ buySpent: 99_999_995n });
const rate = await vaultFixture({ minBuyRate: 2_000_000_000n });
const sellOnly = await vaultFixture({ permissions: 2 });
const sourceDelegate = await vaultFixture({ sourceDelegate: true });
const badOwner = await vaultFixture({
  owner: testAddress("bad-owner-fixture"),
  badDestinationOwner: true,
});
const badMint = await vaultFixture({
  owner: testAddress("bad-mint-fixture"),
  badDestinationMint: true,
});
const unrelatedVaultToken = testAddress("unrelated-vault-token");
addToken(unrelatedVaultToken, normal.vault, USDC_MINT, 1000);
const init = {
  ...fixture,
  id: Buffer.alloc(16, 100),
  buyBudget: 100_000_000n,
  maxBuyInput: 1_000_000n,
  sellBudget: 1000n,
  maxSellInput: 100n,
  permissions: { buy: true, sell: true },
};
const initDust = { ...init, id: Buffer.alloc(16, 101) };
const initDustVault = (await deriveVaultAddress(initDust)).address;
addAccount(initDustVault, SYSTEM, Buffer.alloc(0), 1);
const accountArgs = [];
for (const [pubkey, account] of accounts) {
  const path = resolve(target, `${pubkey}.json`);
  await writeFile(path, JSON.stringify(account));
  accountArgs.push("--account", pubkey, path);
}
const port = Number(process.env.VAULT_TEST_RPC_PORT || 18989);
const rpcURL = `http://127.0.0.1:${port}`;
let logs = "";
const validator = spawn(
  "solana-test-validator",
  [
    "--reset",
    "--quiet",
    "--ledger",
    resolve(target, "ledger"),
    "--rpc-port",
    String(port),
    "--gossip-port",
    String(port + 2),
    "--faucet-port",
    String(port + 3),
    "--bind-address",
    "127.0.0.1",
    "--dynamic-port-range",
    `${port + 10}-${port + 40}`,
    "--mint",
    fixture.owner,
    ...accountArgs,
    "--bpf-program",
    fixture.programAddress,
    resolve(base, "target/deploy/oskren_strategy_vault.so"),
    "--bpf-program",
    JUPITER_PROGRAM,
    resolve(base, "target/test-router/oskren_vault_test_router.so"),
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);
validator.stdout.on("data", (chunk) => {
  logs = (logs + chunk).slice(-20_000);
});
validator.stderr.on("data", (chunk) => {
  logs = (logs + chunk).slice(-20_000);
});
const rpc = async (method, params) => {
  const response = await fetch(rpcURL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(5000),
  });
  const result = await response.json();
  if (result.error) throw new Error(JSON.stringify(result.error));
  return result.result;
};
let latest;
async function simulate(
  instructions,
  requested = [],
  payer = fixture.delegate,
) {
  const message = appendTransactionMessageInstructions(
    instructions,
    setTransactionMessageLifetimeUsingBlockhash(
      {
        blockhash: latest.value.blockhash,
        lastValidBlockHeight: BigInt(latest.value.lastValidBlockHeight),
      },
      setTransactionMessageFeePayer(
        address(payer),
        createTransactionMessage({ version: 0 }),
      ),
    ),
  );
  const transaction = Buffer.from(
    getTransactionEncoder().encode(compileTransaction(message)),
  ).toString("base64");
  return (
    await rpc("simulateTransaction", [
      transaction,
      {
        encoding: "base64",
        commitment: "processed",
        sigVerify: false,
        replaceRecentBlockhash: true,
        innerInstructions: true,
        accounts: { encoding: "base64", addresses: requested },
      },
    ])
  ).value;
}
function trade(
  f,
  direction = "buy",
  {
    amount = 10n,
    minOut = 20n,
    nonce = 0n,
    debit = amount,
    credit = minOut,
    validUntilSlot = 150n,
  } = {},
) {
  const route = Buffer.alloc(25);
  Buffer.from([229, 23, 203, 151, 122, 227, 173, 42]).copy(route);
  route[8] = direction === "buy" ? 0 : 1;
  route.writeBigUInt64LE(debit, 9);
  route.writeBigUInt64LE(credit, 17);
  return buildTradeInstruction({
    programAddress: f.programAddress,
    delegate: f.delegate,
    vault: f.vault,
    baseTokenAccount: f.baseTokenAccount,
    assetTokenAccount: f.assetTokenAccount,
    direction,
    amount,
    minOut,
    nonce,
    validUntilSlot,
    route: {
      programId: JUPITER_PROGRAM,
      data: route.toString("base64"),
      accounts: [
        { pubkey: f.vault, isSigner: true, isWritable: false },
        ...[
          f.baseTokenAccount,
          f.assetTokenAccount,
          f.poolBase,
          f.poolAsset,
        ].map((pubkey) => ({ pubkey, isSigner: false, isWritable: true })),
        ...[poolAuthority, TOKEN_PROGRAM].map((pubkey) => ({
          pubkey,
          isSigner: false,
          isWritable: false,
        })),
      ],
    },
  });
}
const control = (f) => ({
  programAddress: f.programAddress,
  owner: f.owner,
  vault: f.vault,
});
const amount = (account) =>
  Buffer.from(account.data[0], "base64").readBigUInt64LE(64);
const policy = (account) =>
  decodeVaultPolicy(Buffer.from(account.data[0], "base64"));
const passed = [];
let runtimeFailuresExposeAccounts = false;
let postCpiRollbackCases = 0;
async function success(name, instructions, addresses, check, payer) {
  const result = await simulate(instructions, addresses, payer);
  assert.equal(result.err, null, `${name}: ${JSON.stringify(result)}`);
  await check(result);
  passed.push(name);
}
async function fails(name, instructions, custom, payer) {
  const result = await simulate(
    instructions,
    [normal.vault, normal.baseTokenAccount, normal.assetTokenAccount],
    payer,
  );
  assert.ok(result.err, `${name}: unexpectedly succeeded`);
  assert.equal(
    result.err.InstructionError?.[1]?.Custom,
    custom,
    `${name}: ${JSON.stringify(result.err)}`,
  );
  if (result.accounts?.every(Boolean)) {
    runtimeFailuresExposeAccounts = true;
    assert.equal(
      amount(result.accounts[1]),
      1000n,
      `${name}: failed transaction input rollback`,
    );
    assert.equal(
      amount(result.accounts[2]),
      1000n,
      `${name}: failed transaction output rollback`,
    );
    assert.equal(
      policy(result.accounts[0]).nextNonce,
      0n,
      `${name}: failed transaction nonce rollback`,
    );
  }
  passed.push(name);
  return result;
}
try {
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    if (validator.exitCode !== null)
      throw new Error(`Local validator exited: ${logs}`);
    try {
      await rpc("getHealth", []);
      ready = true;
      break;
    } catch {
      await wait(250);
    }
  }
  if (!ready) throw new Error(`Local validator did not become ready: ${logs}`);
  for (let attempt = 0; attempt < 80; attempt++) {
    if ((await rpc("getSlot", [{ commitment: "processed" }])) >= 2) break;
    await wait(250);
  }
  latest = await rpc("getLatestBlockhash", [{ commitment: "processed" }]);
  assert.equal(
    await rpc("getMinimumBalanceForRentExemption", [165]),
    NATIVE_RESERVE,
    "native-token fixture reserve must match the validator's current rent",
  );
  await success(
    "System CPI initialization and ABI",
    [await buildInitializeInstruction(init)],
    [(await deriveVaultAddress(init)).address],
    (r) => {
      assert.equal(policy(r.accounts[0]).owner, fixture.owner);
      assert.equal(policy(r.accounts[0]).expiresAt, 0n);
    },
    fixture.owner,
  );
  await success(
    "dust-funded PDA initialization",
    [await buildInitializeInstruction(initDust)],
    [initDustVault],
    (r) => assert.equal(policy(r.accounts[0]).buyBudget, 100_000_000n),
    fixture.owner,
  );
  // Simulations do not persist state: place both initializations in one
  // transaction to exercise the existing-account branch in the real runtime.
  await fails(
    "existing vault rejects reinitialization",
    [
      await buildInitializeInstruction(init),
      await buildInitializeInstruction(init),
    ],
    1,
    fixture.owner,
  );
  await success(
    "same-owner vaults isolate nonces and cumulative budgets",
    [
      trade(normal),
      trade(isolated, "sell", { amount: 4n }),
      trade(normal, "buy", { amount: 7n, nonce: 1n }),
    ],
    [normal.vault, isolated.vault, spent.vault],
    (r) => {
      const first = policy(r.accounts[0]),
        second = policy(r.accounts[1]);
      assert.equal(first.owner, second.owner);
      assert.equal(first.nextNonce, 2n);
      assert.equal(first.buySpent, 17n);
      assert.equal(first.sellSpent, 0n);
      assert.equal(second.nextNonce, 1n);
      assert.equal(second.buySpent, 0n);
      assert.equal(second.sellSpent, 4n);
      assert.equal(policy(r.accounts[2]).buySpent, 99_999_995n);
      assert.equal(policy(r.accounts[2]).nextNonce, 0n);
    },
  );
  await success(
    "freeze changes only status bit preserving nonzero counters",
    [buildFreezeInstruction({ ...control(spent), frozen: true })],
    [spent.vault],
    (r) => {
      const expected = Buffer.from(
        accounts.get(spent.vault).account.data[0],
        "base64",
      );
      expected[9] |= 4;
      assert.equal(r.accounts[0].data[0], expected.toString("base64"));
    },
    spent.owner,
  );
  await success(
    "freeze unfreeze and withdrawal preserve full policy state",
    [
      buildFreezeInstruction({ ...control(spent), frozen: true }),
      await buildWithdrawInstruction({
        ...control(spent),
        assetMint: spent.assetMint,
        direction: "buy",
        amount: 50n,
      }),
      buildFreezeInstruction({ ...control(spent), frozen: false }),
    ],
    [spent.vault, spent.ownerBase],
    (r) => {
      assert.equal(
        r.accounts[0].data[0],
        accounts.get(spent.vault).account.data[0],
      );
      assert.equal(amount(r.accounts[1]), 50n);
    },
    spent.owner,
  );
  const donation = Buffer.alloc(12);
  donation.writeUInt32LE(2); // SystemInstruction::Transfer
  donation.writeBigUInt64LE(25n, 4);
  await success(
    "WSOL donation permissionless sync and owner recovery",
    [
      {
        programAddress: address(SYSTEM),
        accounts: [
          {
            address: address(fixture.delegate),
            role: AccountRole.WRITABLE_SIGNER,
          },
          {
            address: address(native.assetTokenAccount),
            role: AccountRole.WRITABLE,
          },
        ],
        data: donation,
      },
      {
        programAddress: address(TOKEN_PROGRAM),
        accounts: [
          {
            address: address(native.assetTokenAccount),
            role: AccountRole.WRITABLE,
          },
        ],
        data: Uint8Array.of(17),
      }, // TokenInstruction::SyncNative has no signer.
      await buildWithdrawInstruction({
        ...control(native),
        assetMint: WSOL,
        direction: "sell",
        amount: 1025n,
      }),
    ],
    [native.vault, native.assetTokenAccount, native.ownerAsset],
    (r) => {
      assert.equal(
        r.accounts[0].data[0],
        accounts.get(native.vault).account.data[0],
      );
      assert.equal(amount(r.accounts[1]), 0n);
      assert.equal(r.accounts[1].lamports, NATIVE_RESERVE);
      assert.equal(amount(r.accounts[2]), 1025n);
      assert.equal(r.accounts[2].lamports, NATIVE_RESERVE + 1025);
    },
    native.owner,
  );
  await success(
    "over-reserved WSOL sync exposes excess reserve for owner recovery",
    [
      {
        programAddress: address(TOKEN_PROGRAM),
        accounts: [
          {
            address: address(overReservedNative.assetTokenAccount),
            role: AccountRole.WRITABLE,
          },
        ],
        data: Uint8Array.of(17),
      },
      await buildWithdrawInstruction({
        ...control(overReservedNative),
        assetMint: WSOL,
        direction: "sell",
        amount: BigInt(1000 + excessNativeReserve),
      }),
    ],
    [
      overReservedNative.vault,
      overReservedNative.assetTokenAccount,
      overReservedNative.ownerAsset,
    ],
    (r) => {
      assert.equal(
        r.accounts[0].data[0],
        accounts.get(overReservedNative.vault).account.data[0],
      );
      const sourceBytes = Buffer.from(r.accounts[1].data[0], "base64");
      assert.equal(sourceBytes.readBigUInt64LE(113), BigInt(NATIVE_RESERVE));
      assert.equal(amount(r.accounts[1]), 0n);
      assert.equal(r.accounts[1].lamports, NATIVE_RESERVE);
      assert.equal(amount(r.accounts[2]), BigInt(1000 + excessNativeReserve));
      assert.equal(
        r.accounts[2].lamports,
        NATIVE_RESERVE + 1000 + excessNativeReserve,
      );
    },
    overReservedNative.owner,
  );
  await success(
    "buy uses actual Token CPI and increments nonce",
    [trade(normal)],
    [normal.vault, normal.baseTokenAccount, normal.assetTokenAccount],
    (r) => {
      assert.equal(amount(r.accounts[1]), 990n);
      assert.equal(amount(r.accounts[2]), 1020n);
      assert.equal(policy(r.accounts[0]).nextNonce, 1n);
      assert.equal(policy(r.accounts[0]).buySpent, 10n);
    },
  );
  await success(
    "sell uses actual Token CPI",
    [trade(normal, "sell")],
    [normal.vault, normal.baseTokenAccount, normal.assetTokenAccount],
    (r) => {
      assert.equal(amount(r.accounts[1]), 1020n);
      assert.equal(amount(r.accounts[2]), 990n);
      assert.equal(policy(r.accounts[0]).sellSpent, 10n);
      assert.equal(policy(r.accounts[0]).buySpent, 0n);
    },
  );
  await success(
    "sequential buy/sell nonce and cumulative accounting",
    [trade(normal), trade(normal, "sell", { nonce: 1n })],
    [normal.vault],
    (r) => {
      const p = policy(r.accounts[0]);
      assert.equal(p.nextNonce, 2n);
      assert.equal(p.buySpent, 10n);
      assert.equal(p.sellSpent, 10n);
    },
  );
  for (const direction of ["buy", "sell"]) {
    const destination =
      direction === "buy" ? normal.ownerBase : normal.ownerAsset;
    await success(
      `owner ${direction === "buy" ? "USDC" : "token"} withdrawal preserves recipient authorities`,
      [
        await buildWithdrawInstruction({
          ...control(normal),
          assetMint: normal.assetMint,
          direction,
          amount: 50n,
        }),
      ],
      [destination],
      (r) => {
        const bytes = Buffer.from(r.accounts[0].data[0], "base64");
        assert.equal(amount(r.accounts[0]), 50n);
        assert.equal(bytes.readUInt32LE(72), 1);
        assert.equal(bytes.readUInt32LE(129), 1);
        assert.equal(
          bytes.subarray(76, 108).toString("hex"),
          keyBytes(fixture.delegate).toString("hex"),
        );
      },
      normal.owner,
    );
  }
  await success(
    "revoke still permits owner withdrawal",
    [
      buildRevokeInstruction(control(normal)),
      await buildWithdrawInstruction({
        ...control(normal),
        assetMint: normal.assetMint,
        direction: "buy",
        amount: 50n,
      }),
    ],
    [normal.vault, normal.ownerBase],
    (r) => {
      assert.equal(policy(r.accounts[0]).revoked, true);
      assert.equal(amount(r.accounts[1]), 50n);
    },
    normal.owner,
  );
  await success(
    "freeze can be undone by owner",
    [
      buildFreezeInstruction({ ...control(normal), frozen: true }),
      buildFreezeInstruction({ ...control(normal), frozen: false }),
      trade(normal),
    ],
    [normal.vault],
    (r) => assert.equal(policy(r.accounts[0]).nextNonce, 1n),
    normal.owner,
  );
  await success(
    "fixed rate floor accepts sufficient output",
    [trade(rate)],
    [rate.vault],
    (r) => assert.equal(policy(r.accounts[0]).nextNonce, 1n),
  );
  await success(
    "wrapped SOL conservation uses real Token transfers",
    [trade(native)],
    [native.assetTokenAccount],
    (r) => {
      assert.equal(amount(r.accounts[0]), 1020n);
      assert.equal(r.accounts[0].lamports, NATIVE_RESERVE + 1020);
    },
  );
  await fails(
    "freeze blocks delegated swap",
    [
      buildFreezeInstruction({ ...control(normal), frozen: true }),
      trade(normal),
    ],
    5,
    normal.owner,
  );
  await fails(
    "revoke blocks delegated swap",
    [buildRevokeInstruction(control(normal)), trade(normal)],
    4,
    normal.owner,
  );
  await fails(
    "revocation cannot be undone",
    [
      buildRevokeInstruction(control(normal)),
      buildFreezeInstruction({ ...control(normal), frozen: false }),
    ],
    4,
    normal.owner,
  );
  await fails("expired permission blocks delegated swap", [trade(expired)], 6);
  await fails(
    "expired transaction slot blocks swap",
    [trade(normal, "buy", { validUntilSlot: 0n })],
    6,
  );
  await fails(
    "per-trade cap blocks oversized input",
    [trade(normal, "buy", { amount: 1_000_001n })],
    3,
  );
  await fails("cumulative buy budget enforced", [trade(spent)], 3);
  await fails("missing buy permission blocks swap", [trade(sellOnly)], 2);
  await fails(
    "fixed rate floor rejects insufficient requested output",
    [trade(rate, "buy", { minOut: 19n })],
    12,
  );
  await fails(
    "wrong nonce blocks swap",
    [trade(normal, "buy", { nonce: 1n })],
    7,
  );
  await fails(
    "replayed nonce fails after first successful inner trade",
    [trade(normal), trade(normal)],
    7,
  );
  for (const [name, debit, credit] of [
    ["excess input debit rejected after real Token CPI", 11n, 20n],
    ["insufficient output rejected after real Token CPI", 10n, 19n],
  ]) {
    const r = await fails(name, [trade(normal, "buy", { debit, credit })], 10);
    assert.ok(
      r.logs.filter((line) => line.includes(`Program ${TOKEN_PROGRAM} success`))
        .length >= 2,
      `${name}: Token CPIs did not execute`,
    );
    assert.ok(
      r.preTokenBalances?.length >= 4,
      `${name}: runtime token balance metadata absent`,
    );
    assert.deepEqual(
      r.postTokenBalances,
      r.preTokenBalances,
      `${name}: failed transaction did not restore pre-CPI token balances`,
    );
    postCpiRollbackCases++;
  }
  const unsignedDelegate = trade(normal);
  unsignedDelegate.accounts[0].role = AccountRole.READONLY;
  await fails(
    "missing delegate signer rejected",
    [unsignedDelegate],
    2,
    normal.owner,
  );
  const unsignedOwner = await buildWithdrawInstruction({
    ...control(normal),
    assetMint: normal.assetMint,
    direction: "buy",
    amount: 50n,
  });
  unsignedOwner.accounts[0].role = AccountRole.READONLY;
  await fails("missing owner signer rejected", [unsignedOwner], 2);
  await fails(
    "vault token account with delegate rejected",
    [trade(sourceDelegate)],
    8,
  );
  for (const [f, reason] of [
    [badOwner, "foreign recipient owner"],
    [badMint, "foreign recipient mint"],
  ])
    await fails(
      `${reason} rejected`,
      [
        await buildWithdrawInstruction({
          ...control(f),
          assetMint: f.assetMint,
          direction: "buy",
          amount: 50n,
        }),
      ],
      8,
      f.owner,
    );
  const foreignDestination = await buildWithdrawInstruction({
    ...control(normal),
    assetMint: normal.assetMint,
    direction: "buy",
    amount: 50n,
  });
  foreignDestination.accounts[3].address = normal.poolBase;
  await fails(
    "noncanonical recipient address rejected",
    [foreignDestination],
    8,
    normal.owner,
  );
  const extraVaultToken = trade(normal);
  extraVaultToken.accounts.push({
    address: unrelatedVaultToken,
    role: AccountRole.WRITABLE,
  });
  const oldBytes = Buffer.from(extraVaultToken.data),
    routeCount = oldBytes.readUInt16LE(34),
    countBytes = Buffer.alloc(2);
  countBytes.writeUInt16LE(routeCount + 1);
  extraVaultToken.data = Buffer.concat([
    oldBytes.subarray(0, 34),
    countBytes,
    oldBytes.subarray(36, 36 + routeCount),
    Buffer.from([1]),
    oldBytes.subarray(36 + routeCount),
  ]);
  await fails(
    "unrelated writable vault-owned token account rejected",
    [extraVaultToken],
    8,
  );
  const writableVault = trade(normal);
  const bytes = Uint8Array.from(writableVault.data);
  bytes[36] = 3;
  writableVault.data = bytes;
  await fails(
    "writable vault signer cannot pass through CPI",
    [writableVault],
    9,
  );
  const report = {
    runtime: "isolated local Solana validator",
    result: "passed",
    testedAt: new Date().toISOString(),
    vaultBinarySha256: createHash("sha256")
      .update(
        await readFile(resolve(base, "target/deploy/oskren_strategy_vault.so")),
      )
      .digest("hex"),
    checks: passed,
    checkCount: passed.length,
    actualSbfPrograms: ["strategy vault", "test-only mock router"],
    realTokenCpi: true,
    signatureVerification: false,
    sends: 0,
    realJupiterRouteTested: false,
    failedSimulationReturnedAccountSnapshots: runtimeFailuresExposeAccounts,
    postCpiRollbackCases,
    rollbackEvidence:
      "failed runtime simulations report identical pre/post token balances after actual Token CPIs; failed account snapshots may be null; no public-chain or committed transaction claim",
  };
  await writeFile(
    resolve(base, "target/runtime-audit-report.json"),
    JSON.stringify(report, null, 2) + "\n",
  );
  console.log(JSON.stringify(report));
} finally {
  validator.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => validator.once("exit", resolve)),
    wait(4000),
  ]);
  if (validator.exitCode === null) validator.kill("SIGKILL");
}
