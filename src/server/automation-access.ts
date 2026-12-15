import { isSolanaMint } from "../core/registry";
import { AppError } from "./errors";

/** Public Live still requires a canonical, separately verified wallet owner. */
export function requireAllowedAutomationOwner(ownerAddress: string): void {
  if (!isSolanaMint(ownerAddress))
    throw new AppError(
      400,
      "Connect and verify a valid Solana wallet before activating.",
    );
}
