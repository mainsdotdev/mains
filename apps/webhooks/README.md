# Mains Webhook Relay

This Cloudflare Worker accepts triggers for Pulse, Mate routines and Playbook Entries. Mains
registers and reads its queue with a device credential stored on the backend.
Generic senders use a separate bearer secret for each webhook. The Worker encrypts each
accepted event to the backend before storing it in D1. The owning Mains backend
runs the routine or Playbook.

In a saved Pulse or Mate routine's settings, choose **Add webhook**, then copy
the URL and secret.

For a Playbook, expand the Entry, choose **Webhook** and select **Add webhook**.
Copy the URL and secret from the expanded card. **Send test event** checks
delivery to that Entry only. Enable the triggers in the canvas toolbar to
launch the connected steps for incoming events. Each webhook Entry has its
own URL. The first Mate receives the JSON as reference data.

Send a JSON `POST` with `Authorization: Bearer <secret>`.

```json
{"eventId":"ticket-123","event":"ticket.created","data":{"ticketId":"123"}}
```

`202` confirms queuing and returns a delivery ID. Reuse the same `eventId` when
retrying the same event. Payloads are capped at 16 KiB. A delivery expires after
15 minutes, and its deduplication receipt remains for seven days after expiry.

## GitHub

Open **GitHub webhook** in the automation's webhook settings and select an event
and any actions to filter by. For example, select `pull_request` with `opened`
and `reopened`. Enable it and copy the displayed URL and
secret into the repository webhook settings. Select `application/json` and
subscribe to the same event on GitHub.

The relay verifies [GitHub's signature](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries)
against the original request bytes before accepting the event. A signed `ping`
confirms the connection. Events outside the filter return a successful response
without entering the queue. Accepted events use the GitHub delivery ID for
deduplication and pass the GitHub event name and JSON to the automation as
`event` and `data`. GitHub requests have a 256 KiB limit.

Editing the filter keeps the URL and secret. Disabling and re-enabling the
GitHub webhook issues a new secret. The generic webhook uses its own credentials.

## Local test

Run from `apps/webhooks`:

```sh
npm install
npm test
npm run typecheck
npm exec -- wrangler d1 migrations apply WEBHOOK_DB --local
npm run dev
```

Set `MAINS_WEBHOOK_RELAY_URL=http://127.0.0.1:8791` on the Mains backend to use
the local receiver. Production and self-hosted relays use an HTTPS origin.
To try GitHub signing locally, set `GITHUB_WEBHOOK_KEY` in the Worker's local
`.dev.vars` file to a 32-byte random value encoded as base64url. Keep that file
outside version control.

## Hosted deployment

The production relay at `https://hooks.mains.dev` uses the dedicated
`mains-webhook-relay` D1 database configured in `wrangler.jsonc`. From
`apps/webhooks`, apply migrations and deploy with the production profile:

```sh
npm exec -- wrangler d1 migrations apply WEBHOOK_DB --remote --profile mains-production
npm exec -- wrangler deploy --profile mains-production
```

Enable GitHub ingress by setting the `GITHUB_WEBHOOK_KEY`
[Worker secret](https://developers.cloudflare.com/workers/configuration/secrets/)
to a 32-byte random value encoded as base64url. Keep the value stable across
deployments. Replacing it changes the signing secret of every configured GitHub
webhook. The database holds filter settings and a per-webhook generation ID.

The scheduled trigger clears expired deliveries and rate-limit entries. Device
registration and delivery traffic use this Worker's own database. For a separate
installation, use its own Cloudflare account ID, custom domain, and D1 database
ID in the Worker configuration.

Webhooks created against the earlier development receiver can be registered
again from their settings. Use the URL shown after registration in the sender.
