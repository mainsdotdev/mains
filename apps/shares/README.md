# Conversation sharing

The conversation menu on desktop and iPhone can publish a read-only copy of a
chat's saved text and selected Markdown, text, PDF, or image outputs. The owner previews the
title and messages and chooses files under **Include files** before publishing.
Recipients open the files from cards in the shared conversation's browser view.
One link per conversation stays active for up to 30 days. **Turn off link**
ends access on the next request. The source Mains installation manages the link,
including from a paired iPhone. A recipient opens it in a browser without signing in.

The local backend encrypts each snapshot with its own key and puts the key in the
URL fragment. This Worker stores the encrypted conversation, expiry and a hash of the
installation's separate publishing credential in D1. The backend encrypts PDFs and
images before uploading them to a private R2 bucket. The reader requests each
file through the Worker, which checks the link before serving its encrypted bytes.
Publication, encryption
and revocation use their own service and local records. They work on a Mains
installation that has never signed in to Bridge. An interrupted publish or
revocation retains its identity so it can be retried. Deleting the source chat
schedules revocation. The next launch retries any unfinished revocation.

A share can include up to 500 saved messages. The messages and selected text files
share a 256 KiB budget before encryption. PDFs and images can be up to 25 MiB
each and 50 MiB combined. Image formats are PNG, JPEG, WebP, GIF and AVIF. The backend checks each selected
output's revision when it captures the file. A Mains installation can have 25
active links. The Worker rate-limits new links by source IP and publishing
credential. The browser renders Markdown and code blocks. The link card uses the
selected preview image and the conversation title saved when sharing. A share
without a public title uses a generic Mains title.

## Local verification

Run from `apps/shares`.

```sh
npm install
npm exec -- wrangler d1 migrations apply SHARES_DB --local
npm run dev
```

Start Desktop or `mains serve` with
`MAINS_CHAT_SHARE_URL=http://127.0.0.1:8792` in its environment. Use a disposable
profile and a chat with saved text and a PDF or image deliverable. Choose **Share
chat** on desktop or **Share conversation** on iPhone and select the deliverable
under **Include files**. Create the link, open it in a private browser window and
read the file from its card. Stop the backend and open the link again. Start it,
turn the link off and verify it no longer opens. Loopback links work from
browsers on the host. Use a reachable HTTPS origin to open a link on a separate
physical device.

`npm test` exercises the Worker with a temporary D1 database in workerd.
`npm run build` bundles the Worker and viewer without deploying them.

## Deployment

Provision a D1 database and a private R2 bucket in the Cloudflare account that
owns the share domain. Copy `wrangler.production.example.jsonc` to
`wrangler.production.jsonc` and set its database ID, custom domain and
`SHARES_MEDIA` bucket. Apply the D1 migrations before deploying the Worker
with the same config and account. Set a lifecycle rule to expire objects from
the share bucket after 32 days, which covers any upload left behind by an
interrupted operation. The Worker removes media on revocation and expiry. Desktop
and standalone backends use `https://share.mains.dev` by default and can use a
different HTTPS deployment via `MAINS_CHAT_SHARE_URL`.

The Worker serves `/s/<id>?theme=<theme>` with the Open Graph metadata and the
encrypted conversation in the same HTML response. The browser uses the URL
fragment to decrypt the conversation. Opening a file uses a separate Worker
request. Cloudflare Static Assets serves the artwork and browser bundles.
