# Dot eSIM Plugin for Google Antigravity

Connect Google Antigravity (App, CLI, IDE, and Remote Agents) directly to Dot's live Streamable HTTP MCP server at `https://gorse.dotmobile.app/mcp/esim`.

## What's Included

### MCP Server (`esim`)
- **Endpoint**: `https://gorse.dotmobile.app/mcp/esim` (Streamable HTTP, stateless)
- **Authentication**: Mixed (`noauth` + OAuth 2.1 PKCE `S256` via Clerk, public client `GKLKAaLC7ADgn7c0`, no client secret)
- **Public tools** (no sign-in required):
  - `get_products` — View the US$1.00 Dot eSIM profile (`esim_beta`), reward (`0.1033 DOTM`), and delivery details.
  - `create_checkout` — Create a Stripe Checkout link after explicit user confirmation.
- **Signed-in tools** (OAuth 2.1 with verified delivery email):
  - `get_order_status` — Check payment, provisioning, and email delivery status for an order.
  - `resend_access_email` — Email a replacement private link and invalidate the previous link after explicit confirmation.

### Skills
- `/buy-dot-esim` — Guides product lookup, private `attempt_id` handling, explicit US$1.00 confirmation, and Stripe Checkout delivery.
- `/dot-esim-orders` — Guides signed-in order status checks and confirmed access-email resends.

### Rules
- `rules/AGENTS.md` — Enforces Dot branding, private `attempt_id` handling, explicit checkout/resend confirmation, and payment safety.

## Installation

### Workspace Auto-Discovery
Opening `dataontap/gorse` in Antigravity automatically discovers this plugin via `.agents/plugins.json`.

### Standalone CLI Validation & Install
```bash
agy plugin validate --strict ./plugins/dot-esim
agy plugin install ./plugins/dot-esim
```

## OAuth Setup for Signed-In Tools (`get_order_status`, `resend_access_email`)

`get_products` and `create_checkout` work immediately with guest checkout (`noauth`).

To enable browser sign-in for `get_order_status` and `resend_access_email` across Antigravity surfaces, allowlist Antigravity's two OAuth callback URLs on the Clerk OAuth application (`GKLKAaLC7ADgn7c0` / `Dot eSIM for ChatGPT`):

- **Antigravity App, CLI, and IDE (local)**: `https://antigravity.google/oauth-callback`
- **Antigravity Remote Agents**: `https://antigravity.google.com/oauth/callback`

## Example Prompts

- *"Show me the Dot eSIM available for purchase and what is included"*
- *"I want to buy a Dot eSIM"*
- *"Check the status of my latest Dot eSIM order"*
- *"Resend the access email for my Dot eSIM order"*
