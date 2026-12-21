# DOTM Token - Ethereum Mainnet Launch Guide

## Prerequisites

Before deploying to Mainnet, ensure you have:

1. **Infura API Key** - Set as `INFURA_API_KEY` in secrets
2. **Admin Private Key** - Set as `PRIVATE_KEY` or `ADMIN_PRIVATE_KEY` in secrets
3. **Etherscan API Key** - Set as `ETHERSCAN_API_KEY` for contract verification
4. **ETH for Gas** - Ensure admin wallet has at least 0.1 ETH for deployment + minting

## Deployment Steps

### Step 1: Deploy Contract to Mainnet

```bash
npx hardhat run scripts/deploy-mainnet.js --network mainnet
```

This will:
- Deploy the DOTMToken contract to Ethereum Mainnet
- Automatically verify the contract on Etherscan
- Output the new contract address

### Step 2: Update Environment Variables

After deployment, update these secrets:
- `TOKEN_ADDRESS` - Set to the new Mainnet contract address
- `ETHEREUM_URL` - Set to `https://mainnet.infura.io/v3/YOUR_INFURA_KEY`

### Step 3: Mint Founder Tokens

#### Option A: Using Admin Dashboard
1. Go to `/admin/token-minting`
2. Paste founder wallet addresses (one per line)
3. Click "Mint Founder Tokens"
4. Each founder receives 100.33 DOTM

#### Option B: Using Command Line
1. Create `founders.json` with addresses:
```json
{
  "addresses": [
    "0x1234...",
    "0x5678..."
  ]
}
```

2. Run:
```bash
npx hardhat run scripts/mint-founders.js --network mainnet
```

## Token Distribution

| Member Type | DOTM Tokens | Trigger |
|-------------|-------------|---------|
| Founders | 100.33 DOTM | Manual batch mint |
| New Members | 10.33 DOTM | First purchase/signup |
| Purchase Reward | 10.33% of purchase | Automatic on purchase |

## Contract Details

- **Max Supply**: 10,333,333 DOTM
- **Token Symbol**: DOTM
- **Decimals**: 18
- **Reward Rate**: 10.33% on data purchases

## Verification on Etherscan

After deployment, the contract is automatically verified. Users can:
1. View token balance at `https://etherscan.io/address/WALLET_ADDRESS`
2. View token contract at `https://etherscan.io/token/CONTRACT_ADDRESS`
3. All minting transactions are publicly verifiable

## Troubleshooting

### "Insufficient ETH balance"
Ensure admin wallet has enough ETH for gas fees (~0.05 ETH per batch mint)

### "Admin key not configured"
Set `ADMIN_PRIVATE_KEY` or `PRIVATE_KEY` in secrets

### "TOKEN_ADDRESS not set"
Update `TOKEN_ADDRESS` secret with the deployed Mainnet contract address

## Security Notes

- Never share private keys
- Admin wallet controls minting permissions
- All transactions are immutable on blockchain
- Contract ownership can be transferred if needed
