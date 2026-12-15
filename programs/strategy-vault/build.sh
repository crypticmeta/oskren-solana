#!/usr/bin/env bash
set -euo pipefail

vault_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
vault_builder="${OSKREN_CARGO_BUILD_SBF:-cargo-build-sbf}"

# Mainnet no longer accepts new SBPF v0/v1/v2 deployments. Keep the target and
# platform toolchain explicit instead of inheriting an older CLI's defaults.
exec "$vault_builder" \
  --arch v3 \
  --tools-version v1.58 \
  --manifest-path "$vault_root/Cargo.toml" \
  --sbf-out-dir "$vault_root/target/deploy" \
  "$@"
