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

Dot shares the Data On Tap live Stripe account with Gorse (user approved).
**Why:** Same company, little checkout activity.
**How to apply:** Sell only the dedicated Dot product there; leave Gorse products, webhooks and active subscriptions alone.

“This will be going to production on carrier side not staging.”
**Why:** Dot uses the production carrier for real eSIMs. A test payment must never issue a real line.
**How to apply:** Keep Stripe sandbox independent of the carrier. Use verified live payments only. Dot uses its own `DOT_CARRIER_*` secrets: the existing `OXIO_*` secrets turned out to be staging-only, although the user had believed they were production. A carrier 401 means a bad key/token pair; 404 on a dummy customer lookup means sign-in works. This does not authorize importing old users or reconnecting other Gorse services.

“I only need one owner now and I want to claim it first and leave it unchangeable.”
**Why:** The owner wants exclusive control, not first-come-first-served administration.
**How to apply:** Reserve a single verified identity per environment, without expiry or in-app transfer. Require separate authorization for recovery.
