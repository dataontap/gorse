---
name: ChatGPT eSIM tools
description: Constraints for the eSIM MCP server, its sign-in and its delivery links
---
Clerk is the OAuth server for ChatGPT. On the published site Clerk sends customers to the app's own approval page, not a hosted one.
**Why:** Sandbox Clerk uses its hosted pages, so a missing approval page only fails after publishing.
**How to apply:** Test the app's approval page directly in preview, starting signed out.

ChatGPT cannot send custom API keys, and OpenAI's plugin rules (checked December 2026) allow selling physical goods only.
**Why:** An eSIM is a digital product, so a public listing may be refused.
**How to apply:** Keep OAuth, use it privately, and recheck the rules before a public submission.

Activation codes are delivered only by a single-use link; never put them in emails, tool answers or logs. Refund status is asked from Stripe at the time of use, because the live webhook does not subscribe to refunds.

“Do not treat a Stripe payment as proof of email ownership.”
**Why:** Anyone can pay using a returning customer's address. A guest purchase must not affect that customer's existing lines, account or wallet.
**How to apply:** Keep delivery independent of sign-in. Require an explicit order-specific claim with the verified delivery address before linking purchases or assigning rewards. Do not collapse + aliases.
