---
name: buy-dot-esim
description: >-
  Browse and purchase a US$1.00 Dot eSIM profile via the Dot eSIM MCP server
  (`get_products` and `create_checkout`). Use when the user asks about buying a
  Dot eSIM, asks what is included, or wants a Stripe checkout link for a Dot
  eSIM profile.
---

# Buy a Dot eSIM

Use the Dot eSIM MCP server (`dot-esim_esim`) to inspect the current Dot eSIM product and open a Stripe Checkout link. `get_products` and `create_checkout` support both anonymous guest checkout and signed-in Dot accounts.

## Workflow

1. **Fetch the live product and a fresh `attempt_id`**
   - Call `get_products` (`{}`) for every new purchase.
   - Keep the returned `attempt_id` strictly private: **do not display it**, do not accept a user-supplied `attempt_id`, and reuse it unchanged if you retry `create_checkout` for this same purchase.

2. **Explain what is included and ask about delivery email**
   - Summarize clearly from `get_products`:
     - **Dot eSIM profile**: US$1.00 one-time (`esim_beta`)
     - **No data plan or subscription included**
     - Includes `0.1033 DOTM` reward after payment
     - Delivered in the Dot app after payment, opened from email (no account required up front)
   - Ask which email address should receive it, or whether the user prefers to enter their email directly on Stripe. (If signed in, delivery uses only the verified primary email.)

3. **Obtain explicit confirmation before calling `create_checkout`**
   - Ask the user to confirm:
     - With an email: *"Please confirm one US$1.00 payment for a Dot eSIM profile, no data plan, delivered to `<email>`."*
     - With Stripe collection: *"Please confirm one US$1.00 payment for a Dot eSIM profile, no data plan, delivered to the email you enter on Stripe."*
   - Wait for explicit confirmation before proceeding.

4. **Create the Stripe checkout session**
   - Call `create_checkout` with:
     - `product_id`: `"esim_beta"`
     - `attempt_id`: the private `attempt_id` from step 1
     - `email`: the confirmed email (omit `email` if the user chose Stripe email collection)
   - Never ask for passwords, phone numbers, device registration, or card details.

5. **Deliver the checkout link and next steps**
   - Share `checkout_url` and `order_id` (`acp_cs_...`).
   - Advise the user:
     - Complete payment on the Stripe page and keep their `order_id` reference.
     - Dot emails the eSIM after payment is confirmed (the email opens `/login?esim=1` with a one-time emailed code to view the QR code in the Dot app, with a single-use backup link in the email).
     - A browser redirect does not prove payment. If delivery is delayed, **do not pay again** — contact `support@dotmobile.app` with the `order_id`.
