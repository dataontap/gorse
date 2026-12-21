---
name: Dot replacement boundaries
description: Identity, branding and archive requirements for the replacement
---
The user chose “Fresh Clerk accounts and databases” and “keep all dot branding. None of the OXIO branding.” Keep the original signup wording, layout and links.
**Why:** Original Firebase users and production data are for future archival use, not automatic migration.
**How to apply:** Keep provider identifiers internal, do not link by email, and never point replacement scripts or tests at Gorse. The legacy memory entries apply only to archived Flask code.

“Skip Google sign in . Only rely on the clerk email sign in.”
**Why:** The user chose email-only authentication for Dot.
**How to apply:** Keep social providers off in both environments and use Clerk email verification for membership.

The $1 no-expiry eSIM is priced in Canadian dollars.
**Why:** The user specified Canadian dollars despite the Stripe sandbox defaulting to USD.
**How to apply:** Use a one-time CA$1.00 price for this eSIM in both test and live checkout.
