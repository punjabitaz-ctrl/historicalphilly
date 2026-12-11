# Cloudflare and Stripe setup: steps for the call

Allow about 2 hours. Do Cloudflare first, then Stripe, then move the website to Cloudflare Pages
and make the GitHub repository private (Part 3). Menu names in both dashboards change
from time to time: if a label below doesn't match, use the dashboard's search box with the same words.

**Never paste a key, token or secret into chat or email.** The table at the end says where each one goes.

---

## Part 1: Cloudflare (about 45 minutes)

### 1. Check the domain is live on Cloudflare
- Dashboard > historicalphilly.com > Overview: status should say **Active** (the nameserver change
  at the web host has gone through). If it says Pending, wait: everything below needs it Active.
- DNS > Records: the four GitHub Pages `A` records, the four `AAAA` records and `www` must stay
  **DNS only (grey cloud)**. Then check https://historicalphilly.com still loads.
- SSL/TLS > Overview: set the mode to **Full**.

### 2. Upgrade to the Workers Paid plan ($5/month)
- Workers & Pages > Plans > **Workers Paid**. This covers the booking service, its database,
  and Cloudflare's email sending (about 3,000 emails a month).
- Copy the **Account ID** (Workers & Pages overview, right-hand side). It's not secret: send it to me.

### 3. Create the database
- Storage & Databases > D1 > **Create database**, name it `historicalphilly`.
- Copy the **Database ID**. It's not secret: send it to me.

### 4. Turn on email for the domain
- Email > **Email Routing** > Enable, and accept the MX and SPF records it adds.
- Add a route so nothing is lost before the mailboxes exist:
  `stay@historicalphilly.com` and `hello@historicalphilly.com` forward to **stefne@stefne.com**.
  (Cloudflare emails stefne@stefne.com once to confirm the forwarding address: click the link.)
- DNS > Records > Add: type `TXT`, name `_dmarc`, content
  `v=DMARC1; p=none; rua=mailto:hello@historicalphilly.com`
  (We tighten `p=none` to `p=quarantine` after two clean weeks.)
- I turn on Email Sending (the DKIM records) during deployment.

### 5. Sign-in for the admin page (Cloudflare Zero Trust, free)
- Left menu > **Zero Trust**. Choose a team name, e.g. `historicalphilly`
  (the team domain becomes `historicalphilly.cloudflareaccess.com`), then pick the **Free** plan.
  It may ask for a card; Free costs $0.
- Settings > Authentication > Login methods: keep **One-time PIN** (a code sent by email).
- Access > Applications > **Add an application** > Self-hosted:
  - Name: `Booking admin`
  - Domain: `api.historicalphilly.com`, path `admin`
  - Policy: name `Owners`, action **Allow**, include **Emails**:
    `stefne@stefne.com` and the technology manager's address
    (not the @historicalphilly.com addresses yet: they can't receive the sign-in code until the mailboxes exist).
  - Session duration: 24 hours.
- After saving, open the application and copy the **Application Audience (AUD) Tag**.
  It's not secret: send me the AUD tag, the team domain and the two email addresses.

### 6. A deploy key for me (so you don't have to run any commands)
- Profile icon > My Profile > **API Tokens** > Create Token > template **Edit Cloudflare Workers** > Use template.
  - Add permission: Account > **D1** > Edit.
  - Add permission: Zone > **DNS** > Edit.
  - Account resources: this account. Zone resources: Specific zone > historicalphilly.com.
  - TTL: end date 90 days from today.
- Create it, but **don't copy it anywhere yet**. I'll open a secure form in this chat; paste it
  there. I never see the value, and it only works from this project's environment.
- With it I create the tables, deploy the service to `api.historicalphilly.com`,
  turn on Email Sending and set the non-Stripe settings.

---

## Part 2: Stripe (about 30 minutes)

### 1. Business details
- Business type: company, **Historical Philly LLC**, with its EIN and business address.
- Industry/description: short-term vacation rentals (lodging). Website: `https://historicalphilly.com`.
- Bank account for payouts: the LLC's account.
- Settings > Public details: statement descriptor `HISTORICAL PHILLY` (22 characters max: it's what
  guests see on their card statement), support email `stefne@stefne.com` for now, support phone.
- Settings > Branding: upload the logo; brand color `#a63f2a`, accent `#b8975a`.

### 2. Payment methods
- Settings > Payments > Payment methods: keep **Cards**, **Apple Pay**, **Google Pay** and **Link** on.
- Turn **off** methods that settle days later (ACH Direct Debit, bank transfers, "buy now pay later").
  The booking service confirms a stay only when the payment is complete at checkout. A slow method
  would leave the dates held without a confirmation.

### 3. Start in test mode
- Use the **Sandbox / Test mode** switch. Everything below is done in test mode first.

### 4. A restricted key for the booking service
- Developers > API keys > **Create restricted key**, name `Booking service`:
  - Checkout Sessions: **Write**
  - Refunds: **Write**
  - PaymentIntents: **Read**
  - Everything else: None
- Don't copy it into chat. See "Where secrets go" below.

### 5. Webhook
- Developers > Webhooks > **Add endpoint** (or "Add destination"):
  - URL: `https://api.historicalphilly.com/api/stripe/webhook`
  - Events: `checkout.session.completed` and `checkout.session.expired`
- Open it and reveal the **Signing secret** (starts with `whsec_`).

### 6. Put the two Stripe secrets into Cloudflare (after I've deployed)
- Cloudflare > Workers & Pages > `historicalphilly-booking` > Settings > **Variables and Secrets** > Add:
  - Type **Secret**, name `STRIPE_SECRET_KEY`, value = the restricted key from step 4
  - Type **Secret**, name `STRIPE_WEBHOOK_SECRET`, value = the signing secret from step 5
- Tell me when it's done. I'll run a test booking with Stripe's test card `4242 4242 4242 4242`
  (any future date, any CVC) and then refund it from the admin page.

### 7. Going live (after the test passes and Stefne signs off)
- Switch Stripe to live mode, repeat steps 4 and 5 there (live keys and webhook are separate),
  and replace the two Cloudflare secrets with the live values.
- Make one real low-value booking, then refund it.

### Fees, for the pricing talk
- Stripe charges about **2.9% + $0.30** per US card payment, about **$29.30 on a $1,000 stay**.
  Refunds don't return Stripe's fee.
- Airbnb usually takes about 3% from the host, or about 15% if the host pays all fees.
  So the 10% direct discount costs Stefne roughly 7 to 10 points of margin compared with Airbnb,
  depending on which Airbnb fee setting the listings use. Worth checking in the Airbnb host settings.

---

## Part 3: Move the website to Cloudflare Pages, then make the repository private (about 25 minutes)

Why: on GitHub's free plan a private repository can't run GitHub Pages. Cloudflare Pages can publish
from a private repository for free. Do the steps in this order and the site stays up throughout.
Best done at a quiet time of day: the switch in step 4 can take a few minutes to settle.

### 1. Create the Pages project
- Cloudflare > Workers & Pages > **Create** > Pages > **Connect to Git** > GitHub.
- When GitHub asks, install the Cloudflare app for **Only select repositories** > `historicalphilly`.
- Project name: `historicalphilly`. Production branch: `main`.
- Build settings: Framework preset **None**, Build command `sh build.sh`, Build output directory `public`.
  (The build copies the website into `public` and leaves out the booking service code.)
- **Save and Deploy**, then wait for it to finish (about a minute).

### 2. Check the copy before switching
- Open `https://historicalphilly.pages.dev` and click through: home, all three houses, the map on
  Explore and on Medical stays, FAQ, the booking page. Send a test enquiry from the home page.
- `https://historicalphilly.pages.dev/booking/README.md` should say **not found** (the code isn't published).

### 3. Keep preview links private
- Pages project > Settings > General > **Access policy** (or "Enable access policy" for preview deployments):
  turn it on. Preview links for branches then need the same email sign-in as the admin page.

### 4. Point the domain at Cloudflare Pages
- Pages project > **Custom domains** > Set up a custom domain > `historicalphilly.com`.
  Cloudflare offers to replace the existing GitHub Pages DNS records: **accept**.
- Add a second custom domain: `www.historicalphilly.com`, and accept again.
- Wait until both show **Active** (usually a few minutes; the certificate is issued automatically).
- Rules > **Redirect Rules** > create from the template "Redirect from WWW to root"
  (https://www.historicalphilly.com/* to https://historicalphilly.com/${1}, status 301).
- Check `https://historicalphilly.com` and `https://www.historicalphilly.com` both open the site.

### 5. Turn off GitHub Pages, then make the repository private
- GitHub > `historicalphilly` repository > Settings > **Pages**: remove the custom domain and **Unpublish site**
  (or set Source to "None").
- Settings > General > Danger Zone > **Change repository visibility** > **Private**.
- Make a tiny test change later on: Cloudflare should still build and publish it from the private repository.

### 6. After the move
- Google Search Console and Bing keep working: Google is verified by DNS and Bing by
  `BingSiteAuth.xml`, which the build still publishes.
- From now on, every branch gets a private preview link, so changes can be checked before they go live.
- Undo, if anything goes wrong in step 4: delete the two custom domains in the Pages project and
  re-add the GitHub Pages DNS records (A: 185.199.108.153, .109.153, .110.153, .111.153;
  www CNAME: punjabitaz-ctrl.github.io). Keep this until the move is done.

## Where secrets go (never in chat)

| Item | Secret? | Where it goes |
|---|---|---|
| Cloudflare Account ID | No | Send to me |
| D1 Database ID | No | Send to me |
| Zero Trust team domain, AUD tag, admin emails | No | Send to me |
| Cloudflare API token | **Yes** | The secure form I open in this chat |
| Stripe restricted key | **Yes** | Cloudflare > Worker > Variables and Secrets |
| Stripe webhook signing secret | **Yes** | Cloudflare > Worker > Variables and Secrets |
| Airbnb calendar links | Treat as secret | The admin page, Houses tab |

## What I do once I have the above
1. Fill in `wrangler.toml` (account, database, Access settings), create the tables, deploy.
   The admin email list is saved as a Cloudflare secret, not in this public repository.
2. Turn on Email Sending, set where alerts go (stefne@stefne.com for now) and the IP salt.
3. Check `api.historicalphilly.com/api/health`, the admin sign-in, and a test enquiry email.
4. After the Stripe secrets are in: a test booking, the webhook, both confirmation emails and a refund.
5. Report back with what passed, then we enter the Airbnb calendar links and prices together.
