---
name: dot-esim-orders
description: >-
  Check the payment and delivery status of a Dot eSIM order (`get_order_status`)
  or resend its private access email (`resend_access_email`). Use when the user
  asks about their Dot eSIM order status, did not receive the email, or has an
  expired or already-used access link.
---

# Dot eSIM Order Status & Resend Email

Use `get_order_status` and `resend_access_email` on the Dot eSIM MCP server (`dot-esim_esim`). Both tools require signing in with the delivery email address (including any `+` alias) via Dot's OAuth sign-in flow.

## Checking Order Status

1. Call `get_order_status`:
   - Pass `order_id` (`acp_cs_<24 hex>`) if the user provided one, or omit `order_id` to look up their latest linked order.
   - If the server returns an OAuth sign-in challenge, explain that checking orders requires signing in with the exact delivery email used for the purchase (including any `+` alias).
2. Interpret the response clearly:
   - **`order_found: false`**: Inform the user no matching MCP order was found for the signed-in email. Note that eSIMs purchased directly on the Dot website are separate orders shown on the **Plans** page in the Dot app.
   - **`pending_payment` / `awaiting_payment`**: Payment has not been confirmed yet. If they already submitted payment, tell them **not** to pay again.
   - **`paid` / `provisioning` / `preparing_esim` / `sending_email`**: Payment is confirmed and Dot is preparing or sending the eSIM email. Tell them not to pay again.
   - **`access_email_sent`**: The email was sent. Remind them they can open the QR code in the Dot app by signing in with the delivery email (via `/login?esim=1`), or use the backup link in the email.
   - **`expired` / `canceled`**: The unpaid checkout closed before payment was confirmed.
   - **`needs_review`**: Payment was received, but activation needs manual review. Tell them **not** to pay again and to contact `support@dotmobile.app` with their `order_id`.
   - **`refunded`**: Payment was refunded or disputed and the eSIM access link no longer works.

## Resending the Access Email

1. Identify the exact `order_id` (`acp_cs_...`) — call `get_order_status` first if the user did not supply it.
2. **Require explicit confirmation** before calling `resend_access_email`:
   - Ask: *"Send a replacement to the original address and invalidate the previous link?"*
   - Only after the user explicitly says yes, call `resend_access_email` with `{ "order_id": "<acp_cs_...>", "confirm": true }`.
3. Communicate the outcome:
   - On `sent: true`: confirm a new private link was emailed to the order address (and mention `access_link_expires_at` if returned) and note that the previous link is now invalid.
   - If unavailable (e.g., 2-minute cooldown, 10-version limit, or `sent: false`): explain clearly and direct the user to `support@dotmobile.app` with their `order_id`.
