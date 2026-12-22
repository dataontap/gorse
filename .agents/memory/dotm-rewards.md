---
name: DOTM rewards
description: Wallet, key custody, unit and double-mint rules for minting the ERC-20 reward
---
The owner wants a wallet created automatically for every account, with rewards minted to it at purchase. Customers may switch to their own wallet.
**Why:** Gorse worked this way but discarded the private keys, so those tokens can never be used.
**How to apply:** Save the encrypted key before using an address. Never rotate the credential encryption secret without re-encrypting the wallet keys, and never delete them. Keep the key endpoint ahead of the request loggers, which record response bodies.

Use the contract's plain `mint` with 18 decimals. `rewardDataPurchase` has a units bug and mints dust.

The contract-owner key is the same on mainnet and Sepolia, at the same token address. Pin the network from the environment, and never give the preview the key by default.

Infura refuses calls without the key's secret (HTTP Basic auth, empty username).
