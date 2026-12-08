"use client";

import { useState } from "react";
import { walletIconSource } from "@/client/wallet";

/** Provider-supplied Wallet Standard icons stay images, never inline markup. */
export function WalletIcon({
  name,
  icon,
  size = 36,
}: {
  name: string;
  icon?: unknown;
  size?: number;
}) {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const source = walletIconSource(icon);
  return (
    <span
      className="wallet-provider-icon"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      {source && source !== failedSource ? (
        <img
          src={source}
          alt=""
          width={size}
          height={size}
          decoding="async"
          onError={() => setFailedSource(source)}
        />
      ) : (
        <span>{name.trim().slice(0, 1).toUpperCase() || "W"}</span>
      )}
    </span>
  );
}
