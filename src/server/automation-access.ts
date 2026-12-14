import { isSolanaMint } from "../core/registry";
import { AppError } from "./errors";

/** Private-pilot gate for new permissions/execution, never owner recovery. */
export function requireAllowedAutomationOwner(ownerAddress: string): void {
  const configured = process.env.AUTOMATION_ALLOWED_OWNER_ADDRESSES;
  const addresses = configured?.split(",").map((value) => value.trim());
  if (!addresses?.length || addresses.some((value) => !isSolanaMint(value)))
    throw new AppError(
      503,
      "Live automation is unavailable until private test access is configured.",
    );
  if (!isSolanaMint(ownerAddress) || !addresses.includes(ownerAddress))
    throw new AppError(
      403,
      "This wallet is not enabled for the private Live test.",
    );
}
