# Visual vault activation — 15 December 2026

The visual editor and Automations now share the vault-backed unattended execution engine. Initial owner approval funds the allocation. Monitoring starts only after confirmation and policy/funding checks; matching trades then execute without another wallet prompt or an open browser.

## Verified deployment

- Implementation commit: `e52e3776ce89490749199d2ff1863089c81fac59`.
- Initial bridge release: `20261215T162201Z-fd32830bbc98` on `oskren.space` and `app.oskren.space`.
- App, worker and database healthy; running image fingerprint matched the reviewed build.
- Restored-backup migration and repeated migration preserved existing account, plan and run state. New group/child schema and indexes were checked.
- Existing private pilot owner, worker-only executor secret mount, database, proxy and unrelated services were preserved.
- The Solana program was unchanged by this app release. Its separate deployment evidence remains authoritative for bytecode and upgrade control.

Later presentation changes are identified by the public `/release.json`; this record names the initially verified bridge deployment.

## Validation

The full suite passed **850 tests across 67 files**, with local PostgreSQL integration tests enabled. TypeScript and production build passed. Tests cover complete signed-batch persistence, all-member confirmation, cancellation, replay, fresh balances, independent signal hydration, scope boundaries, legacy execution suppression, fee readiness and owner recovery.

Browser checks exercised real Demo autosave, activation and worker execution. A SOL-triggered 10 USDC Demo buy completed one simulated JUP trade while the editor was not open. Labelled local UI fixtures exercised funding review and confirming, monitoring, recovery and cancelled states at desktop, intermediate and phone sizes in light/dark themes, plus keyboard dismissal. Fixtures were removed before commit. These checks do not prove funded execution.

Public browser verification confirmed the correct CARS graph and new activation path. With the executor at zero SOL, preparation correctly rejected funding before any vault request, signature or deposit. Initial funding errors are presented above the editor.

## Small funded test still pending

The prepared test is SOL ≥ $50 → buy Rip Cars (CARS) once with 10 USDC. Its exact mint is `CARSsxWPkpQWvfyRBwfGMGvysJBHdHGfE46X5MNgmeta`.

A read-only Jupiter build on 15 December returned a compatible route. It was neither signed nor submitted; its amounts are temporary quotes. The on-chain token is classic SPL with six decimals. A real funded-vault simulation, automatic swap, settlement and owner recovery drill remain to be completed.

Before funding, the service executor needs its separate minimum 0.01 SOL fee reserve. Both editors enforce this check. The owner separately approves the 10 USDC vault allocation and pays the displayed funding fees/rent in SOL. No owner or operator key was used to sign or move funds during deployment or these checks.

No guarantee is made about observing every market movement, route availability, fills or timing. This is engineering verification, not independent contract certification.
