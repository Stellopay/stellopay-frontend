# Pull Request: Time-based Escrow Mode

## Description

This pull request adds a "Time-based escrow" mode to the contract creation wizard, enabling employers to create, fund, and activate real escrow agreements on the Stellar network. The implementation builds on the existing `lib/soroban/` helpers and stores only a lightweight pointer locally, allowing resumption from partial progress.

### Key changes:

- **`lib/soroban/index.ts`** (new): Minimal Soroban helpers including `assetContractId()`, `PayrollError` enum, `validateEscrowParams()` (client-side contract rule validation), `createEscrowAgreement()`, `fundEscrowAgreement()`, `activateEscrowAgreement()`, and error-formatting utilities.

- **`lib/contracts-store.ts`** (modified): Added `EscrowPointer` interface (`{agreementId, network, txHashes}`) and `loadEscrowPointer()`, `saveEscrowPointer()`, `clearEscrowPointer()` for localStorage-based partial-progress persistence.

- **`app/contracts/new/page.tsx`** (modified):
  - Mode switch between "Classic draft contract" and "Time-based escrow"
  - Classic mode preserved unchanged (existing tests remain valid)
  - Time-based escrow wizard (5 steps): Details → Create → Fund → Activate → Review
  - Client-side validation mirroring contract enforcement (non-zero amount/period/count, contributor != employer)
  - Each step has its own sign prompt and retry mechanism
  - Stepper UI showing pending/failed/active state
  - If create succeeds but funding fails, resumes from funding using the stored agreementId (no duplicate agreement created)
  - Review step displays the on-chain agreement ID with explorer links for all three transactions
  - PayrollError user-friendly messages (ZeroAmountPerPeriod, ZeroNumPeriods, RateLimited, ContributorEqualsEmployer)

## Related Issue

This PR addresses issue: app/contracts/new/page.tsx is a 3-step wizard that calls createContract and writes to localStorage. The model in types/contract.ts does not map to the real contract whose escrow entry point is create_escrow_agreement(employer, contributor, token, amount_per_period, period_seconds, num_periods) returning a u128 id, followed by funding and activate_agreement.

## Checklist

- [x] I have tested the changes locally.
- [x] I have added/updated documentation as needed.
- [x] I have reviewed the code and ensured it follows the project guidelines.
- [x] I have added necessary tests (wizard tests in app/contracts/new pass, new tests mock lib/soroban).

## Screenshots/Recordings

<!-- Attach relevant images or videos to show the effect of your changes. -->

## Additional Notes

- The classic 3-step draft contract flow is kept fully behind the mode switch, ensuring backward compatibility and that existing tests stay valid.
- The soroban helpers are designed to merge cleanly with the upstream `stello_pay_contract` PR if it merges later - exports are kept stable and the module sits alongside (not inside) the existing `lib/` structure.
- Partial-progress resume is a core capability: if the create step succeeded but funding failed in a previous session, the wizard resumes from the Funding step using the stored `agreementId` rather than creating a second agreement.