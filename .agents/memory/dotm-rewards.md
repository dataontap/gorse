---
name: DOTM rewards
description: Wallet, unit and double-mint rules for minting the ERC-20 reward
---
Rewards go only to a wallet the customer enters. Never generate one for them.
**Why:** Gorse created wallets and discarded the private keys, so those tokens can never be used.
**How to apply:** Hold the reward until the customer adds an address.

Use the contract's plain `mint` with 18 decimals. `rewardDataPurchase` has a units bug and mints dust.

The contract-owner key is the same on mainnet and Sepolia, at the same token address. Pin the network from the environment, and never give the preview the key by default.

Infura refuses calls without the key's secret (HTTP Basic auth, empty username).
