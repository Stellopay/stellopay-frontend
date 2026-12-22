# Pull Request: Time-based Escrow Mode

## Overview
Adds a "Time-based escrow" mode to the contract creation wizard, allowing employers to create, fund, and activate real escrow agreements on-chain.

## Changes

### 1. `lib/soroban/index.ts` (new file)
Minimal Soroban helpers for time-based escrow agreements:
- `assetContractId(passphrase)` - Derives the Stellar Asset Contract ID from a passphrase
- `PayrollError` enum - Error types: `ZeroAmountPerPeriod`, `ZeroNumPeriods`, `RateLimited`, `ContributorEqualsEmployer`, `InvalidToken`
- `validateEscrowParams(employer, contributor, amountPerPeriod, periodSeconds, numPeriods, tokenContractId)` - Client-side validation mirroring contract enforcement
- `createEscrowAgreement(employer, contributor, tokenContractId, amountPerPeriod, periodSeconds, numPeriods, networkPassphrase)` - Creates on-chain escrow agreement, returns agreementId and txHash
- `fundEscrowAgreement(agreementId, contributor, tokenContractId, amountPerPeriod, amountTotal, networkPassphrase)` - Funds the agreement (token approve + transfer)
- `activateEscrowAgreement(agreementId, networkPassphrase)` - Activates the escrow agreement
- `formatSorobanError(error)` - Formats Soroban errors into user-friendly messages
- `isRateLimitedError(error)`, `isZeroAmountError(error)`, `isContributorEqualsEmployerError(error)` - Error type checkers

### 2. `lib/contracts-store.ts` (modified)
- Added `EscrowPointer` interface: `{ agreementId: string, network: string, txHashes: string[] }`
- Added `loadEscrowPointer(account)`, `saveEscrowPointer(account, pointer)`, `clearEscrowPointer(account)` - LocalStorage operations for partial-progress resume
- Stores only `{ agreementId, network, txHashes }` locally as a pointer to the on-chain state

### 3. `app/contracts/new/page.tsx` (modified)
- **Mode switch**: Toggle between "Classic draft contract" and "Time-based escrow"
- **Classic mode**: Original 3-step wizard (Parties → Terms → Milestones → Review) unchanged - existing tests remain valid
- **Time-based mode** (5 steps):
  1. **Details** - Contributor address, token SAC contract ID, amount per period, period length (seconds), number of periods; client-side validation for non-zero values and contributor != employer
  2. **Create** - Sign prompt for `create_escrow_agreement(employer, contributor, token, amount_per_period, period_seconds, num_periods)` returning u128 id
  3. **Fund** - Sign prompt for token approve + transfer funding; if create succeeded but funding failed, resumes from funding using stored agreementId rather than creating a second agreement
  4. **Activate** - Sign prompt for `activate_agreement`
  5. **Review** - Shows on-chain agreement ID with links to explorer transactions for create, fund, and activate steps
- **Stepper UI**: Colored step indicators showing which step is pending/failed/active
- **PayrollError messages**: User-friendly messages for ZeroAmountPerPeriod, ZeroNumPeriods, RateLimited, and ContributorEqualsEmployer errors
- **Resume from partial progress**: If a previous session had create succeed but funding fail, the wizard resumes from the Funding step using the stored agreementId

## Testing
- `npx vitest run app/contracts lib/soroban` - Runs existing contract tests and new soroban mock tests
- `npm run type-check` - TypeScript type checking
- Wizard tests in `app/contracts/new` pass with the mode switch
- New tests mock `lib/soroban` helpers

## How to Test
```bash
cd stellopay-frontend
npx vitest run app/contracts lib/soroban
npm run type-check
```