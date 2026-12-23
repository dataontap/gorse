---
name: Support 10 GB offers
description: Who pays when support adds data, discount limits, and how to test Stripe checkout in a browser
---
The customer always pays when an Agent adds 10 GB; the Agent may discount it. Agents never give data free.
**Why:** the owner's words: "Customer pays, but agent should be able to discount it." The choices (10, 25, 50%) were our default, not the owner's.
**How to apply:** the price is fixed on the order, and payment acceptance and rewards must follow the order amount, never a fixed US$20.
Browser test: Stripe's page puts the card form in an iframe. Untick "Save my information", or Pay does nothing. Backend-created Clerk users are refused at first sign-in (admin-verified email), so seed `users` and `auth_identities` in the preview database.
