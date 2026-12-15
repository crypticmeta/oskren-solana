import { readFile } from "node:fs/promises";
import {
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getTransactionEncoder,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Instruction,
  type AddressesByLookupTableAddress,
  type Transaction,
} from "@solana/kit";
import nacl from "tweetnacl";
import bs58 from "bs58";
import { solanaRpc } from "./wallet";
import { MAINNET_GENESIS } from "./live-policy";
import { AppError } from "./errors";

export async function assertAutomationNetwork() {
  if ((await solanaRpc("getGenesisHash", [])) !== MAINNET_GENESIS)
    throw new AppError(409, "Automation requires verified Solana mainnet.");
}
export function vaultProgramAddress() {
  try {
    return address(process.env.AUTOMATION_VAULT_PROGRAM_ID || "");
  } catch {
    throw new AppError(
      503,
      "The strategy vault program has not been configured. Live automation cannot be authorised yet.",
    );
  }
}
/** Web setup needs the public delegate only; the worker alone needs its key file. */
export async function executorAddress() {
  const configured = process.env.AUTOMATION_EXECUTOR_ADDRESS;
  if (configured) {
    try {
      return address(configured);
    } catch {
      throw new AppError(503, "The delegated executor address is invalid.");
    }
  }
  return (await executorKeypair()).address;
}
export async function executorKeypair() {
  const path = process.env.AUTOMATION_EXECUTOR_KEYPAIR_FILE;
  if (!path)
    throw new AppError(
      503,
      "The delegated executor has not been configured. Live automation is unavailable.",
    );
  try {
    const bytes: unknown = JSON.parse(await readFile(path, "utf8"));
    if (
      !Array.isArray(bytes) ||
      bytes.length !== 64 ||
      bytes.some((v) => !Number.isInteger(v) || v < 0 || v > 255)
    )
      throw new Error();
    const keypair = nacl.sign.keyPair.fromSecretKey(Uint8Array.from(bytes));
    const derived = nacl.sign.keyPair.fromSeed(keypair.secretKey.slice(0, 32));
    if (!Buffer.from(derived.publicKey).equals(Buffer.from(keypair.publicKey)))
      throw new Error();
    return { ...keypair, address: address(bs58.encode(keypair.publicKey)) };
  } catch {
    throw new AppError(
      503,
      "The delegated executor configuration is invalid. No trade was signed.",
    );
  }
}
export async function unsignedVaultTransaction(
  payer: string,
  instructions: Instruction[],
  lookup: Record<string, string[]> = {},
) {
  const latest = await solanaRpc("getLatestBlockhash", [
    { commitment: "confirmed" },
  ]);
  if (
    !latest?.value?.blockhash ||
    !Number.isSafeInteger(latest.value.lastValidBlockHeight)
  )
    throw new AppError(502, "Solana returned an invalid transaction lifetime.");
  let message = appendTransactionMessageInstructions(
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
  const tables = Object.fromEntries(
    Object.entries(lookup).map(([key, accounts]) => [
      address(key),
      accounts.map(address),
    ]),
  ) as AddressesByLookupTableAddress;
  if (Object.keys(tables).length)
    message = compressTransactionMessageUsingAddressLookupTables(
      message,
      tables,
    );
  const transaction = compileTransaction(message);
  const bytes = getTransactionEncoder().encode(transaction);
  if (bytes.length > 1232)
    throw new AppError(
      409,
      "This route exceeds Solana's transaction size limit. Try another route or token.",
    );
  return {
    transaction,
    transactionBase64: Buffer.from(bytes).toString("base64"),
    blockhash: latest.value.blockhash as string,
    lastValidBlockHeight: latest.value.lastValidBlockHeight as number,
  };
}
export function signExecutorTransaction(
  transaction: Transaction,
  keypair: Awaited<ReturnType<typeof executorKeypair>>,
) {
  const required = Object.keys(transaction.signatures);
  if (required.length !== 1 || required[0] !== keypair.address)
    throw new AppError(
      409,
      "The route requested an unsupported signing authority.",
    );
  const signature = nacl.sign.detached(
    new Uint8Array(transaction.messageBytes),
    keypair.secretKey,
  );
  const signed = {
    ...transaction,
    signatures: { [keypair.address]: signature },
  } as Transaction;
  return {
    signedTransaction: Buffer.from(
      getTransactionEncoder().encode(signed),
    ).toString("base64"),
    signature: bs58.encode(signature),
  };
}

/** Classic SPL Token only; the vault deliberately rejects Token-2022 routes in v1. */
export function createTokenAccount(
  payer: string,
  owner: string,
  mint: string,
  tokenAccount: string,
): Instruction {
  return {
    programAddress: address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"),
    accounts: [
      { address: address(payer), role: 3 },
      { address: address(tokenAccount), role: 1 },
      { address: address(owner), role: 0 },
      { address: address(mint), role: 0 },
      { address: address("11111111111111111111111111111111"), role: 0 },
      {
        address: address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
        role: 0,
      },
    ],
    data: new Uint8Array([1]),
  };
}
export function transferChecked(
  source: string,
  mint: string,
  destination: string,
  owner: string,
  amount: bigint,
  decimals: number,
): Instruction {
  const data = Buffer.alloc(10);
  data[0] = 12;
  data.writeBigUInt64LE(amount, 1);
  data[9] = decimals;
  return {
    programAddress: address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
    accounts: [
      { address: address(source), role: 1 },
      { address: address(mint), role: 0 },
      { address: address(destination), role: 1 },
      { address: address(owner), role: 2 },
    ],
    data,
  };
}

/** Read-only public delegate fee readiness; owner deposits never fund the executor. */
export async function requireAutomationExecutorReady() {
  if (process.env.AUTOMATION_ENABLED !== "true")
    throw new AppError(503, "Live automation is disabled by the operator.");
  await assertAutomationNetwork();
  const delegate = await executorAddress();
  const balance = await solanaRpc("getBalance", [
    delegate,
    { commitment: "confirmed" },
  ]);
  const minimum = 10000000; // 0.01 SOL operating reserve, independent of owner funding.
  if (!Number.isSafeInteger(balance?.value) || balance.value < minimum)
    throw new AppError(
      503,
      "The service executor needs at least 0.01 SOL for trade fees. Ask the operator to restore its fee reserve before funding this strategy.",
    );
}
