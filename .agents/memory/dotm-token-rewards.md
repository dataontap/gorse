---
name: DOTM token reward path
description: How DOTM rewards are minted/recorded, and the two non-obvious constraints that bite (units + ABI).
---

# DOTM token reward path

Rewards fire off **verified Stripe payment**, NOT OXIO eSIM activation. The single
consolidation point is `lines_service.mark_payment_received`, which spawns a daemon
thread `_distribute_reward(line_id)` → `ethereum_helper.ensure_wallet_and_reward(...)`.
All Stripe webhook paths funnel through `mark_payment_received`, so reward logic must
live there (or downstream of it), never in the activation path.

Two rewards per first purchase:
- 10.33% per-purchase reward (every paid purchase), idempotent per purchase via the
  dedicated claim table `purchase_token_rewards` (UNIQUE on `line_id`). Claim with
  `INSERT ... ON CONFLICT (line_id) DO NOTHING RETURNING id` BEFORE minting; mint only
  if the claim is won; on mint failure DELETE the claim so a later verified payment
  retries. `token_assignments.reason='purchase_line_<id>'` is audit only, NOT the
  idempotency key (an EXISTS-check there is not atomic and can double-mint on a race).
- one-time flat first-purchase bonus (10.33 regular / 100.33 founder), idempotent per
  user via `first_transaction_bonuses` (UNIQUE on user_id, claimed with
  `INSERT ... ON CONFLICT (user_id) DO NOTHING RETURNING id` BEFORE minting; on mint
  failure the claim row is deleted so a later attempt can retry).

`ensure_wallet_and_reward(..., purchase_ref)` REQUIRES `purchase_ref` (the line id) to
do the 10.33% reward — with no stable key it refuses to mint (cannot guarantee
idempotency). All Stripe webhooks gate on `payment_status in ('paid','no_payment_required')`
before calling `mark_payment_received`, so async/delayed payment methods never reward an
uncaptured purchase.

## Constraint 1 — store DOTM units, never wei
`token_assignments.token_amount` and `first_transaction_bonuses.bonus_amount` are
`NUMERIC(18,9)`. Storing wei (amount × 10^18) **overflows the column** and silently
loses the audit row. Always store DOTM units (e.g. `100.33`), rounded to ≤9 decimals.

**Why:** an earlier version inserted wei here and the audit/history rows vanished.
**How to apply:** any new INSERT into these tables uses DOTM units; only the on-chain
`mint()` call multiplies by 10^18.

## Constraint 2 — mint via generic `mint()` only
The deployed DOTMToken ABI has `mint(address,uint256)` and
`rewardDataPurchase(address,cents)`. The legacy
`awardFirstTransactionBonusFounding/Regular`, `awardNewMember` functions do **NOT**
exist on the ABI and raise "function ... not found in this contract's abi". Use the
shared `ethereum_helper._mint_dotm(addr, amount_dotm)` helper for flat/founding bonuses.

## On-chain ledger drift (historic)
Early mainnet reward mints sent RAW units (no ×10^18) — e.g. a "10.33 DOTM" reward
transferred 10 wei — and at least one tx_hash stored in `token_assignments` was never
mined on mainnet or Sepolia. So `balanceOf` can be ~0 for wallets whose DB ledger shows
real rewards. `token_assignments` is the authoritative reward record; on-chain balance
may lag until a reconciliation/re-mint pass. Don't "fix" the balance display by
substituting the DB ledger for the chain read — surface chain truth plus an error state,
and treat reconciliation as its own task.

## Surfacing in history
`/api/token/transactions` reads Etherscan (hardcoded **mainnet**) AND `token_assignments`
(deduped by tx_hash). Testnet rewards only appear via the token_assignments fallback.
