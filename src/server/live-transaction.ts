import { createHash } from "node:crypto";
import {
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  getTransactionEncoder,
} from "@solana/kit";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { AppError } from "./errors";

export function decodeSwapTransaction(base64: string, walletAddress: string) {
  if (
    base64.length > 1800 ||
    !/^([A-Za-z0-9+/]{4})*([A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)
  )
    throw new AppError(400, "Invalid transaction encoding.");
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length > 1232 || bytes.length < 100)
    throw new AppError(400, "Invalid transaction size.");
  try {
    const transaction = getTransactionDecoder().decode(bytes);
    if (!Buffer.from(getTransactionEncoder().encode(transaction)).equals(bytes))
      throw new Error();
    const message = getCompiledTransactionMessageDecoder().decode(
      transaction.messageBytes,
    );
    if (
      message.version !== 0 ||
      message.header.numSignerAccounts !== 1 ||
      message.staticAccounts[0] !== walletAddress ||
      Object.keys(transaction.signatures).length !== 1
    )
      throw new Error();
    const messageBytes = Buffer.from(transaction.messageBytes);
    return {
      transaction,
      message,
      messageBytes,
      messageHash: createHash("sha256").update(messageBytes).digest("hex"),
    };
  } catch {
    throw new AppError(
      400,
      "This wallet or route isn’t supported for this swap. Request a new quote or choose another compatible Solana wallet.",
    );
  }
}

export function verifySignedSwap(
  unsignedBase64: string,
  signedBase64: string,
  walletAddress: string,
  messageHash: string,
) {
  const original = decodeSwapTransaction(unsignedBase64, walletAddress);
  const signed = decodeSwapTransaction(signedBase64, walletAddress);
  if (
    original.messageHash !== messageHash ||
    signed.messageHash !== messageHash ||
    !signed.messageBytes.equals(original.messageBytes)
  )
    throw new AppError(
      400,
      "The wallet changed the approved transaction. Request a fresh quote.",
    );
  const signature = Object.values(signed.transaction.signatures)[0];
  if (
    !signature ||
    !nacl.sign.detached.verify(
      signed.messageBytes,
      new Uint8Array(signature),
      bs58.decode(walletAddress),
    )
  )
    throw new AppError(
      401,
      "The transaction does not contain a valid signature from your verified wallet.",
    );
  return bs58.encode(new Uint8Array(signature));
}
