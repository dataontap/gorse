# Dot

Dot sells a mobile eSIM online for US$1. Customers sign up with their email, pay with Stripe, and get a private link to install the eSIM. They can then buy data and manage their lines on the website or through ChatGPT.

Live site: [gorse.dotmobile.app](https://gorse.dotmobile.app)

## What it does

| Product | Price | What the customer gets |
|---|---|---|
| Dot eSIM | US$1, once | One eSIM profile. No data plan is included. |
| GLOBAL PAYG | US$20 | 10 GB for 30 days, added to an active Dot line |

- **Customer area:** eSIM setup, plans, usage, payments, wallet and invitations.
- **Staff areas:** separate screens for the Owner, admins, agents and partners.
- **DOTM rewards:** every purchase earns 10.33% of its price in DOTM tokens, sent to an Ethereum wallet created for each customer.
- **ChatGPT:** customers can buy an eSIM, check an order and resend its email. See [ChatGPT eSIM tools](dot/docs/esim-mcp.md).

## Run it

You need Node 20, PostgreSQL 16 command-line tools, and Clerk development keys in `CLERK_SECRET_KEY`, `CLERK_PUBLISHABLE_KEY` and `VITE_CLERK_PUBLISHABLE_KEY`. Checkout also needs the Replit Stripe connection.

```bash
cd dot
npm ci --ignore-scripts
npm run dev
```

Open port 5000. The first start creates a private local database in `.dot-dev/`. The preview uses Stripe's sandbox, never contacts the mobile carrier, and saves eSIM emails to `.dot-dev/mail` instead of sending them.

## Check your changes

Run these from `dot/`, except the last one:

| Command | Checks |
|---|---|
| `npm run check` | Types |
| `npm run build` | Production build |
| `npm test` | Automated tests. Many need a separate test database. |
| `bash test-checkout.sh` | Payments, one eSIM per payment, private links and refunds, in a throwaway database |
| `bash test-owner-lock.sh` | The single Owner rule. Start the preview first. |
| `python scripts/pii_audit.py` | Secrets and personal details. Run from the main folder. |

GitHub runs the privacy check, types and build on every pull request.

## Where things are

```text
dot/
  client/            React website
    src/dot/         Dot's home, sign-up, login and ChatGPT approval pages
  server/            Express server
    checkout/        Stripe payments, eSIM delivery and ChatGPT tools
  shared/            Database schema and code used by both sides
  migrations/        Database changes
  tests/             Automated tests
  docs/              Operations, releases and ChatGPT guides
  launch.mjs         Starts the server with only the settings Dot may use
  preview.sh         Starts the local database and preview
scripts/             Privacy check and post-merge setup
```

## How an eSIM order works

1. The customer pays on Stripe's page.
2. Dot confirms the payment with Stripe. Coming back from the payment page is not proof of payment.
3. Dot orders one eSIM from the carrier. If the carrier's answer is unclear, the order waits for a person to review it and is never sent twice.
4. Dot emails a private link that works once and expires after 24 hours.
5. Dot mints the DOTM reward to the customer's wallet.

Sign-in uses Clerk with email only, on Dot's own pages.

## Publish

Dot runs on Replit. Publishing runs the privacy check and build, then starts `dot/` with `npm start`. Merging to `main` does not publish the site. Read the [operations guide](dot/docs/operations.md) before you publish, change the database or turn on live payments. [Releases](dot/docs/releases.md) lists what changed and any known issues.

## Earlier version

Dot replaced Gorse, an older Flask, Firebase and Android app. Its code is no longer in `main`, but is kept in Git history and the `archive/gorse-origin-20261221` tag. Its data and accounts are separate and were not moved to Dot.

## License

The code uses the [MIT License](LICENSE). The hosted service has its own [Terms of Service](TERMS_OF_SERVICE.md).
