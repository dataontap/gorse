---
name: Clerk custom sign-up forms
description: Why Dot's own sign-up forms must use the current Clerk hooks, and how to test them in a browser
---
Sign-up forms must use `useSignUp` from `@clerk/react`, never the `/legacy` hooks.
**Why:** Clerk Protect can challenge a sign-up. Legacy hooks never show the challenge, so the sign-up stays incomplete with `protect_check` and the customer is stuck after a correct code.
**How to apply:** An automated browser cannot pass the challenge. On the development instance only, get a token from Clerk's `POST /v1/testing_tokens` and add it as `__clerk_testing_token` to Clerk requests, with a `+clerk_test` address and code 424242.
Live Clerk requires a password, so code-only first visits create the account with a random one.
