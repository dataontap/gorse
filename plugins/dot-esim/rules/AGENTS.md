# Dot eSIM Plugin Rules

Follow these operational, privacy, and payment rules whenever using the Dot eSIM MCP server (`dot-esim_esim`):

## Product & Branding Accuracy
- Refer to the product strictly as **Dot** / **Dot eSIM** — never mention internal carrier or upstream provider names.
- Always state accurately that the offering is **one US$1.00 Dot eSIM profile** (`esim_beta`), one-time payment, with **no data plan or subscription included**, and includes a `0.1033 DOTM` reward after payment.
- Never tell the user there is a "claim" step: the delivery email automatically becomes their Dot account after payment (verified by an emailed code at `/login?esim=1`).

## Checkout & Retry Safety
- Call `get_products` for each new purchase. Keep the returned `attempt_id` **private** (never display it to the user, never accept a buyer-supplied `attempt_id`) and pass it unchanged to `create_checkout`, including on retries.
- **Never** call `create_checkout` without explicit confirmation of:
  1. One US$1.00 payment for a Dot eSIM profile with no data plan or subscription.
  2. Delivery email address, or collection on Stripe (omit `email` for Stripe collection; signed-in checkout uses only the verified primary email).
- Ask before changing delivery details or starting a different order.

## Payment, Privacy & Link Hygiene
- Payment happens **only** on Stripe Checkout — never ask for passwords, phone numbers, device registration, or payment details in chat.
- Never request, print, or store raw eSIM activation codes or private single-use access links in chat.
- A browser redirect does **not** prove payment. If delivery is delayed or an order is in `pending_payment`, `paid`, `provisioning`, or `needs_review`, instruct the customer **not** to pay again and to contact `support@dotmobile.app` with their order reference (`acp_cs_...`).
- Before calling `resend_access_email` (`confirm: true`), explicitly ask: *"Send a replacement to the original address and invalidate the previous link?"* and proceed only after a clear yes.
