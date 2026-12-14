// Isolated local SBF runtime check. No keys, signatures, network funds or deployment.
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { resolve, dirname } from "node:path";
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getTransactionEncoder,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import {
  buildInitializeInstruction,
  decodeVaultPolicy,
} from "../../../src/server/vault-protocol.ts";
const base = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const fixture = JSON.parse(
  await readFile(resolve(base, "fixtures/abi-v1.json"), "utf8"),
);
const target = resolve(base, "target", `smoke-${process.pid}`);
await mkdir(target, { recursive: true });
const mint = Buffer.alloc(82);
mint[44] = 6;
mint[45] = 1;
await writeFile(
  resolve(target, "mint.json"),
  JSON.stringify({
    pubkey: fixture.assetMint,
    account: {
      lamports: 2_000_000,
      data: [mint.toString("base64"), "base64"],
      owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
      executable: false,
      rentEpoch: 0,
      space: 82,
    },
  }),
);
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
    "--account",
    fixture.assetMint,
    resolve(target, "mint.json"),
    "--bpf-program",
    fixture.programAddress,
    resolve(base, "target/deploy/oskren_strategy_vault.so"),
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
    signal: AbortSignal.timeout(2000),
  });
  const result = await response.json();
  if (result.error) throw new Error(JSON.stringify(result.error));
  return result.result;
};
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
  const balance = await rpc("getBalance", [
    fixture.owner,
    { commitment: "processed" },
  ]);
  if (!balance.value)
    throw new Error(
      `Owner fixture was not funded: ${JSON.stringify(balance)}; validator=${logs}`,
    );
  const latest = await rpc("getLatestBlockhash", [{ commitment: "processed" }]);
  const init = await buildInitializeInstruction({
    ...fixture,
    buyBudget: 100_000_000n,
    maxBuyInput: 1_000_000n,
    sellBudget: 1000n,
    maxSellInput: 100n,
    permissions: { buy: true, sell: true },
  });
  const message = appendTransactionMessageInstructions(
    [init],
    setTransactionMessageLifetimeUsingBlockhash(
      {
        blockhash: latest.value.blockhash,
        lastValidBlockHeight: BigInt(latest.value.lastValidBlockHeight),
      },
      setTransactionMessageFeePayer(
        address(fixture.owner),
        createTransactionMessage({ version: 0 }),
      ),
    ),
  );
  const compiled = compileTransaction(message);
  const transaction = Buffer.from(
    getTransactionEncoder().encode(compiled),
  ).toString("base64");
  // Signature verification is disabled only in this local, side-effect-free RPC simulation.
  const result = await rpc("simulateTransaction", [
    transaction,
    {
      encoding: "base64",
      commitment: "processed",
      sigVerify: false,
      replaceRecentBlockhash: true,
      accounts: { encoding: "base64", addresses: [fixture.vault] },
    },
  ]);
  if (result.value.err)
    throw new Error(
      `SBF initialization failed: ${JSON.stringify(result.value)}`,
    );
  const account = result.value.accounts[0];
  if (account.owner !== fixture.programAddress)
    throw new Error("Wrong SBF account owner");
  const policy = decodeVaultPolicy(Buffer.from(account.data[0], "base64"));
  if (
    policy.owner !== fixture.owner ||
    policy.buyBudget !== 100_000_000n ||
    policy.nextNonce !== 0n ||
    policy.expiresAt !== 0n
  )
    throw new Error("SBF state did not match the TS policy");
  console.log(
    JSON.stringify({
      runtime: "local Solana validator",
      result: "passed",
      checks: [
        "SBF loading",
        "PDA creation through System CPI",
        "owner-authorised initialization",
        "TS/Rust ABI agreement",
        "no-expiry policy",
      ],
      unitsConsumed: result.value.unitsConsumed,
    }),
  );
} finally {
  validator.kill("SIGTERM");
  await Promise.race([
    new Promise((resolve) => validator.once("exit", resolve)),
    wait(4000),
  ]);
  if (validator.exitCode === null) validator.kill("SIGKILL");
}
