# Email for historicalphilly.com (Cloudflare)

Goal: two real mailboxes, stefne@ and hello@, with stay@ delivering to both. Website enquiries and
booking emails are sent from stay@. Cost: covered by the Workers Paid plan ($5/month), which the
booking service already needs.

## Recommended tool: cfmail-oss

Open source (MIT) web mail that runs as a Cloudflare Worker: shared mailboxes with members, sending
through Cloudflare Email Sending, full messages stored in R2, and signed webhooks
(message.received, message.sent) that can later feed enquiries into the lead list.

Cautions, and how we handle them:
- Small project with few users: fork it into the Historical Philly GitHub account and deploy from
  the fork at a pinned version, so nothing changes unless we choose to update it.
- Some code comments are in Malay: no effect on use. We read the code before deploying it.
- No two-factor sign-in of its own: put the whole mail app behind Cloudflare Access, the same as
  the booking admin page, so signing in needs a one-time code sent to an allowed address.

Rejected: ResolveHQ (not open source, sends through Resend), reccado (heavier to run),
orange-inbox (workable fallback if cfmail-oss disappoints).

## Steps

1. DNS is on Cloudflare (done). There were no MX records before, so no existing email will break.
2. Cloudflare dashboard > Email > Email Routing: enable for historicalphilly.com. Cloudflare adds
   the MX and SPF records. Add DMARC: `_dmarc` TXT `v=DMARC1; p=quarantine; rua=mailto:hello@historicalphilly.com`.
3. Enable Email Sending for the domain (`npx wrangler email sending enable historicalphilly.com`);
   it adds the DKIM records.
4. Fork cfmail-oss, create its D1 database and R2 bucket, deploy it to `mail.historicalphilly.com`.
5. Cloudflare Zero Trust > Access: one application covering `mail.historicalphilly.com` and
   `api.historicalphilly.com/admin`, allowing only stefne@ and the technology manager's address.
6. In cfmail-oss create the mailboxes stefne@ and hello@. Create stay@ as a shared mailbox with
   both as members (or an Email Routing rule copying stay@ to both).
7. Optional: forward a copy of everything to an existing personal inbox (cfmail-oss FORWARD_DEFAULT)
   for the first month, as a safety net.
8. Booking service: `npx wrangler secret put NOTIFY_TO` = stefne@historicalphilly.com.
9. Website forms: once the booking service is live they post to it; until then they keep using
   FormSubmit to stefne@stefne.com. Switch FormSubmit to stay@ once mail works.
10. Test: send to each address from Gmail and Outlook, reply from each mailbox, check spam
    placement and the SPF, DKIM and DMARC results in the received headers.

Later: point the cfmail-oss message.received webhook at the booking service so emailed enquiries
land in the Enquiries list too.
