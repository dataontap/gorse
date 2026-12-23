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
**How to apply:** Keep delivery independent of sign-in. The confirmed activation address takes priority over both the signed-in account and Stripe payer. Do not collapse + aliases. Require verification of the delivery address for status and resends, not a separate claim.

## Guest orders belong to the delivery email automatically
Rule: never add a "claim your order" step. The email given in chat or collected by Stripe finds or creates the Dot account, line and reward after payment.
**Why:** the owner said "no need to claim if all chatgpt users will provide an email address with the transaction".
**How to apply:** Clerk email verification at sign-in is the only proof needed. A carrier email conflict falls back to a separate carrier contact so a paid order is still delivered.

## Schema before publish
Publishing does not apply `dot/checkout.sql` to the live database. New columns must be applied there (as the database owner, after owner approval) BEFORE publishing.
**Why:** a publish without them stopped all order processing on 2026-12-22, including website and PAYG orders.
