# Dot

Dot sells a mobile eSIM online for US$1. Customers sign up with their email, pay with Stripe, and get a private link to install the eSIM. After that they can buy data, manage their line, earn rewards and get help from one account.

The same app also runs the business. Support agents, admins and one Owner each have their own screens and limits.

Live site: [gorse.dotmobile.app](https://gorse.dotmobile.app)

## What it sells

| Product | Price | What the customer gets |
|---|---|---|
| Dot eSIM | US$1, once | One eSIM profile. No data plan is included. |
| GLOBAL PAYG | US$20 | 10 GB for 30 days, added to an active Dot line |

Every purchase also earns 10.33% of its price in DOTM tokens.

## What customers can do

| Area | What they can do |
|---|---|
| **Get connected** | Buy an eSIM and install it from a private link or QR code. Follow the phone settings for iPhone or Android. |
| **Plans** | Add 10 GB of data, see their line and subscriptions, activate a new number, or ask to bring their number from another carrier. |
| **Usage** | See data, voice and text use. Set usage alerts and automatic reloads. |
| **Network** | Check coverage, satellites, the services on their plan and past changes. |
| **My 360** | See their account, line and service together on one page. |
| **Billing** | See payments, invoices, payment methods and rewards. |
| **Wallet** | Get an Ethereum wallet for DOTM rewards automatically, view its key, or use their own wallet. |
| **AI agents** | Buy an eSIM through ChatGPT, check the order and resend its email. Other AI agents can help someone start a purchase as a guest. |
| **Support** | Open a ticket, follow replies and rate the help they got. |
| **Settings** | Update their profile, addresses and notifications, and invite friends. |

Some options depend on the customer's line and plan.

New customers get short check-ins as they buy, install, add a plan and start using data. They can ask for help at any step and rate Dot from 0 to 10. The main recommendation survey waits until their eSIM is a week old.

The main customer pages work in English, Spanish and French. See [ChatGPT eSIM tools](dot/docs/esim-mcp.md) for how the ChatGPT connection works.

## Roles

Every account has one role, saved in the database. The server checks it on each protected request, so hiding a button is never the only protection. New sign-ups are customers.

| Role | Who it is for | Main screens |
|---|---|---|
| **Owner** | The one person in charge of Dot. There is only one seat. | Everything, including Owner-only pages |
| **Admin** | People who run the business day to day | `/admin`, plus the agent screens |
| **Agent** | Support staff who help customers | `/agent`, `/wnoc`, `/commons` |
| **User** | Customers | `/me` |

There are four smaller roles. A **Tester** is a customer who can also run service tests. A **Partner** sees only their own organization's wholesale records. A **BrandAdmin** manages only the brands assigned to them. **CURP** is for Mexico's ID lookup.

### Who can do what

| Action | Agent | Admin | Owner |
|---|:---:|:---:|:---:|
| Work support tickets and look up customers | Yes | Yes | Yes |
| Send a customer a payment link for 10 GB, with up to 50% off | Yes | Yes | Yes |
| See network health | Yes | Yes | Yes |
| Manage the support team, skills and shared saved answers | No | Yes | Yes |
| Manage users, orders, products, eSIM stock and campaigns | No | Yes | Yes |
| See business results | No | Yes | Yes |
| Invite customers and agents | No | Yes | Yes |
| Make someone an Admin or BrandAdmin | No | No | Yes |
| Change company sign-in (SSO), system settings, branding and release checks | No | No | Yes |
| Make someone the Owner | No | No | No |

### Agents

Agents are people on the support team. They are different from the AI agents described below.

- **Tickets:** claim a ticket in their skill area, reply, use saved answers, pass it to a qualified colleague, or escalate it to an admin.
- **Customer Lookup:** search for a customer, see how much data they have left, activate a line for them, or send them a link to pay for 10 GB more. The agent can take 10%, 25% or 50% off. The data is added after the customer pays. Before private details open, the agent must confirm why they need them. That confirmation is logged and lasts 30 minutes.
- **Their own work:** set their status, see who is online and check their own results.
- **Limits:** agents cannot open the admin dashboard, change roles, or reply to a ticket assigned to someone else.

### Admins

- **Customers:** manage accounts, groups, invitations, orders and top-ups.
- **Products and network:** manage the catalog, prices, taxes, eSIM stock, phone numbers, carriers and coverage.
- **Support team:** manage agents, assign tickets and follow response times.
- **Business:** follow sales, revenue, churn, customer ratings and where new customers get stuck.
- **Partners:** manage brands, wholesale contracts and partner billing.
- **Limits:** admins cannot open Owner-only pages, make another Admin, or change the Owner.

Admins and the Owner can preview the app as a lower role to see what that person sees. A preview can only reduce access. It never changes the role saved on the account.

### The Owner seat

Dot has exactly one Owner. Both the app and the database enforce this:

- The database allows one Owner account and one Owner invitation.
- Only the reserved email address can claim the seat, after verifying it.
- Once claimed, nobody can delete, disable, demote or transfer the Owner in the app. The Owner's email and sign-in are locked too.
- The app's own database account cannot remove these rules.

`bash test-owner-lock.sh` checks the database rules.

### AI agents for staff

Staff can also ask built-in AI agents about support, network health, maintenance, brands and business results. Each one is open only to certain roles: Agents can use the support and network ones, while the others need an Admin or the Owner. In Commons, the shared staff chat, they can suggest work. A person decides whether to turn a suggestion into a task.

### Where roles are defined

| Rule | File |
|---|---|
| Role saved on each account | `dot/shared/schema.ts` |
| Server checks for each role | `dot/server/middleware/auth.ts` |
| Page access | `dot/client/src/components/*Route.tsx` |
| Changing roles and sending invitations | `dot/server/routes.ts` |
| Single Owner rules | `dot/owner-lock.sql` |
| AI agent access | `dot/server/commons-actors.ts` |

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
