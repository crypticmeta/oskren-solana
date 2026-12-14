import {
  AccountRole,
  address,
  getAddressDecoder,
  getAddressEncoder,
  getProgramDerivedAddress,
  type Address,
  type Instruction,
} from "@solana/kit";

export const VAULT_POLICY_SIZE = 306;
export const USDC_MINT = address(
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
);
export const TOKEN_PROGRAM = address(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
);
export const ASSOCIATED_TOKEN_PROGRAM = address(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
);
export const JUPITER_PROGRAM = address(
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
);
export const SYSTEM_PROGRAM = address("11111111111111111111111111111111");
export const MAX_U64 = 18_446_744_073_709_551_615n;
const MAGIC = Buffer.from("OSKRVLT1");
const write = AccountRole.WRITABLE,
  read = AccountRole.READONLY;
const signer = AccountRole.READONLY_SIGNER;
export type VaultDirection = "buy" | "sell";
export interface InitializeVaultInput {
  programAddress: string;
  owner: string;
  delegate: string;
  id: string | Uint8Array;
  assetMint: string;
  policyHash: string | Uint8Array;
  buyBudget: bigint;
  maxBuyInput: bigint;
  sellBudget: bigint;
  maxSellInput: bigint;
  permissions: { buy: boolean; sell: boolean };
  /** Unix timestamp in seconds. Zero means no expiry. */
  expiresAt?: bigint;
  /** Fixed atomic output/input floors scaled by 1e9; zero disables a floor. */
  minBuyRateE9?: bigint;
  minSellRateE9?: bigint;
}
export interface VaultPolicy {
  bump: number;
  id: string;
  owner: Address;
  delegate: Address;
  assetMint: Address;
  baseTokenAccount: Address;
  assetTokenAccount: Address;
  policyHash: string;
  permissions: { buy: boolean; sell: boolean };
  frozen: boolean;
  revoked: boolean;
  buyBudget: bigint;
  buySpent: bigint;
  maxBuyInput: bigint;
  sellBudget: bigint;
  sellSpent: bigint;
  maxSellInput: bigint;
  expiresAt: bigint;
  nextNonce: bigint;
  minBuyRateE9: bigint;
  minSellRateE9: bigint;
  lastSlot: bigint;
}
export interface JupiterRouteInstruction {
  programId: string;
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[];
  data: string;
}
export interface TradeVaultInput {
  programAddress: string;
  delegate: string;
  vault: string;
  baseTokenAccount: string;
  assetTokenAccount: string;
  direction: VaultDirection;
  amount: bigint;
  minOut: bigint;
  nonce: bigint;
  validUntilSlot: bigint;
  route: JupiterRouteInstruction;
}
function uint(value: bigint) {
  if (typeof value !== "bigint" || value < 0n || value > MAX_U64)
    throw new Error("Vault amount is outside u64.");
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(value);
  return bytes;
}
function fixed(value: string | Uint8Array, size: number, label: string) {
  const bytes =
    typeof value === "string"
      ? Buffer.from(value.replaceAll("-", ""), "hex")
      : Buffer.from(value);
  if (
    bytes.length !== size ||
    (typeof value === "string" &&
      !new RegExp(`^[0-9a-fA-F]{${size * 2}}$`).test(value.replaceAll("-", "")))
  )
    throw new Error(`Invalid ${label}.`);
  return bytes;
}
function pubkey(value: string) {
  return new Uint8Array(getAddressEncoder().encode(address(value)));
}
function meta(value: string, role: AccountRole) {
  return { address: address(value), role };
}
export function vaultIdBytes(value: string | Uint8Array): Uint8Array {
  return fixed(value, 16, "strategy UUID");
}
export async function deriveVaultAddress(input: {
  programAddress: string;
  owner: string;
  id: string | Uint8Array;
}) {
  const [vaultAddress, bump] = await getProgramDerivedAddress({
    programAddress: address(input.programAddress),
    seeds: [
      Buffer.from("strategy"),
      pubkey(input.owner),
      vaultIdBytes(input.id),
    ],
  });
  return { address: vaultAddress, bump };
}
export async function deriveTokenAccountAddress(input: {
  owner: string;
  mint: string;
}): Promise<Address> {
  const [tokenAddress] = await getProgramDerivedAddress({
    programAddress: ASSOCIATED_TOKEN_PROGRAM,
    seeds: [pubkey(input.owner), pubkey(TOKEN_PROGRAM), pubkey(input.mint)],
  });
  return tokenAddress;
}
export function encodeInitialize(input: InitializeVaultInput): Uint8Array {
  if (
    input.assetMint === USDC_MINT ||
    (!input.permissions.buy && !input.permissions.sell)
  )
    throw new Error(
      "Vault needs one distinct trade asset and a trade permission.",
    );
  if (
    input.permissions.buy &&
    (input.buyBudget <= 0n ||
      input.maxBuyInput <= 0n ||
      input.maxBuyInput > input.buyBudget)
  )
    throw new Error("Invalid buy budget or installment cap.");
  if (
    input.permissions.sell &&
    (input.sellBudget <= 0n ||
      input.maxSellInput <= 0n ||
      input.maxSellInput > input.sellBudget)
  )
    throw new Error("Invalid sell budget or installment cap.");
  return Buffer.concat([
    Buffer.from([0]),
    vaultIdBytes(input.id),
    pubkey(input.delegate),
    pubkey(input.assetMint),
    fixed(input.policyHash, 32, "policy hash"),
    Buffer.from([
      (input.permissions.buy ? 1 : 0) | (input.permissions.sell ? 2 : 0),
    ]),
    ...[
      input.buyBudget,
      input.maxBuyInput,
      input.sellBudget,
      input.maxSellInput,
      input.expiresAt ?? 0n,
      input.minBuyRateE9 ?? 0n,
      input.minSellRateE9 ?? 0n,
    ].map(uint),
  ]);
}
export async function buildInitializeInstruction(
  input: InitializeVaultInput,
): Promise<Instruction> {
  const vault = await deriveVaultAddress(input);
  return {
    programAddress: address(input.programAddress),
    accounts: [
      meta(input.owner, AccountRole.WRITABLE_SIGNER),
      meta(vault.address, write),
      meta(input.assetMint, read),
      meta(SYSTEM_PROGRAM, read),
    ],
    data: encodeInitialize(input),
  };
}
export function encodeTrade(
  input: Pick<
    TradeVaultInput,
    "direction" | "amount" | "minOut" | "nonce" | "validUntilSlot" | "route"
  >,
): Uint8Array {
  if (input.direction !== "buy" && input.direction !== "sell")
    throw new Error("Invalid vault trade direction.");
  if (input.amount <= 0n || input.minOut <= 0n)
    throw new Error("Vault trade amounts must be positive.");
  if (
    input.route.programId !== JUPITER_PROGRAM ||
    input.route.accounts.length > 96
  )
    throw new Error("Unsupported vault swap route.");
  if (
    !/^[A-Za-z0-9+/]+={0,2}$/.test(input.route.data) ||
    input.route.data.length % 4 !== 0
  )
    throw new Error("Invalid route instruction encoding.");
  const route = Buffer.from(input.route.data, "base64");
  if (route.length < 8 || route.length > 4096)
    throw new Error("Invalid route instruction length.");
  if (
    ![
      "e517cb977ae3ad2a",
      "c1209b3341d69c81",
      "bb64facc31c4af14",
      "d19853937cfed8e9",
    ].includes(route.subarray(0, 8).toString("hex"))
  )
    throw new Error("Unsupported Jupiter route instruction.");
  const count = Buffer.alloc(2),
    length = Buffer.alloc(2);
  count.writeUInt16LE(input.route.accounts.length);
  length.writeUInt16LE(route.length);
  return Buffer.concat([
    Buffer.from([1, input.direction === "buy" ? 0 : 1]),
    ...[input.amount, input.minOut, input.nonce, input.validUntilSlot].map(
      uint,
    ),
    count,
    Buffer.from(
      input.route.accounts.map(
        (account) => (account.isWritable ? 1 : 0) | (account.isSigner ? 2 : 0),
      ),
    ),
    length,
    route,
  ]);
}
export function buildTradeInstruction(input: TradeVaultInput): Instruction {
  const routeAccounts = input.route.accounts.map((account) => {
    if (account.isSigner && account.pubkey !== input.vault)
      throw new Error("Only the strategy vault can sign the swap route.");
    if (account.pubkey === input.vault && account.isWritable)
      throw new Error("The route must not write the vault policy account.");
    return meta(account.pubkey, account.isWritable ? write : read);
  });
  return {
    programAddress: address(input.programAddress),
    accounts: [
      meta(input.delegate, signer),
      meta(input.vault, write),
      meta(input.baseTokenAccount, write),
      meta(input.assetTokenAccount, write),
      meta(JUPITER_PROGRAM, read),
      ...routeAccounts,
    ],
    data: encodeTrade(input),
  };
}
export function buildFreezeInstruction(input: {
  programAddress: string;
  owner: string;
  vault: string;
  frozen: boolean;
}): Instruction {
  return {
    programAddress: address(input.programAddress),
    accounts: [meta(input.owner, signer), meta(input.vault, write)],
    data: Buffer.from([2, input.frozen ? 1 : 0]),
  };
}
export function encodeRevoke(): Uint8Array {
  return Buffer.from([3]);
}
export function buildRevokeInstruction(input: {
  programAddress: string;
  owner: string;
  vault: string;
}): Instruction {
  return {
    programAddress: address(input.programAddress),
    accounts: [meta(input.owner, signer), meta(input.vault, write)],
    data: encodeRevoke(),
  };
}
export function encodeWithdraw(input: {
  direction: VaultDirection;
  amount: bigint;
}): Uint8Array {
  if (input.direction !== "buy" && input.direction !== "sell")
    throw new Error("Invalid withdrawal asset.");
  if (input.amount <= 0n)
    throw new Error("Withdrawal amount must be positive.");
  return Buffer.concat([
    Buffer.from([4, input.direction === "buy" ? 0 : 1]),
    uint(input.amount),
  ]);
}
/** direction buy withdraws base USDC; sell withdraws the traded asset. */
export async function buildWithdrawInstruction(input: {
  programAddress: string;
  owner: string;
  vault: string;
  assetMint: string;
  direction: VaultDirection;
  amount: bigint;
}): Promise<Instruction> {
  const mint = input.direction === "buy" ? USDC_MINT : input.assetMint;
  const source = await deriveTokenAccountAddress({ owner: input.vault, mint });
  const destination = await deriveTokenAccountAddress({
    owner: input.owner,
    mint,
  });
  return {
    programAddress: address(input.programAddress),
    accounts: [
      meta(input.owner, signer),
      meta(input.vault, read),
      meta(source, write),
      meta(destination, write),
      meta(TOKEN_PROGRAM, read),
    ],
    data: encodeWithdraw(input),
  };
}
export function decodeVaultPolicy(bytes: Uint8Array): VaultPolicy {
  const buffer = Buffer.from(bytes);
  if (
    buffer.length !== VAULT_POLICY_SIZE ||
    !buffer.subarray(0, 8).equals(MAGIC)
  )
    throw new Error("Unrecognised vault policy account.");
  const flags = buffer[9];
  if (flags & ~15) throw new Error("Unrecognised vault flags.");
  const key = (offset: number) =>
    getAddressDecoder().decode(buffer.subarray(offset, offset + 32));
  const id = buffer.subarray(10, 26).toString("hex");
  return {
    bump: buffer[8],
    id: `${id.slice(0, 8)}-${id.slice(8, 12)}-${id.slice(12, 16)}-${id.slice(16, 20)}-${id.slice(20)}`,
    owner: key(26),
    delegate: key(58),
    assetMint: key(90),
    baseTokenAccount: key(122),
    assetTokenAccount: key(154),
    policyHash: buffer.subarray(186, 218).toString("hex"),
    permissions: { buy: Boolean(flags & 1), sell: Boolean(flags & 2) },
    frozen: Boolean(flags & 4),
    revoked: Boolean(flags & 8),
    buyBudget: buffer.readBigUInt64LE(218),
    buySpent: buffer.readBigUInt64LE(226),
    maxBuyInput: buffer.readBigUInt64LE(234),
    sellBudget: buffer.readBigUInt64LE(242),
    sellSpent: buffer.readBigUInt64LE(250),
    maxSellInput: buffer.readBigUInt64LE(258),
    expiresAt: buffer.readBigUInt64LE(266),
    nextNonce: buffer.readBigUInt64LE(274),
    minBuyRateE9: buffer.readBigUInt64LE(282),
    minSellRateE9: buffer.readBigUInt64LE(290),
    lastSlot: buffer.readBigUInt64LE(298),
  };
}
