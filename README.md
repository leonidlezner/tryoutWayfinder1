# Photo site

A single-user photo web app that publishes a stream of photos and albums and federates over ActivityPub. See `GLOSSARY.md` for vocabulary.

## Run locally

```sh
npm install
SITE_HOSTNAME=photos.localhost npm run dev   # http://localhost:3000
```

Configuration (environment): `SITE_HOSTNAME` (required), `DATA_DIR` (default `./data`), `PORT` (default 3000), `HOST` (default `0.0.0.0`), `COOKIE_SECURE` (default `true`; set `false` only to sign in over plain HTTP locally), `TRUST_PROXY` (default `false`; `true` behind Caddy so client IPs come from `X-Forwarded-For`), `PUBLIC_ORIGIN` (default `https://$SITE_HOSTNAME`; the origin every ActivityPub URL is built from). Outgoing email is optional and only used for password reset: `SMTP_HOST` (setting it turns email on), `SMTP_PORT` (default 587), `SMTP_SECURE` (`starttls` default, `tls`, or `none` for local testing), `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM` (default `no-reply@$SITE_HOSTNAME`). Without SMTP the site starts normally and logs a warning. All state lives in `DATA_DIR/app.sqlite`.

## Create the owner

There is no signup. Create the single owner from the command line (interactive; refused if an owner already exists):

```sh
SITE_HOSTNAME=photos.localhost npx tsx src/cli.ts createowner
# Docker:  docker compose exec app node dist/cli.js createowner
```

Then sign in at `/admin`. Passwords need 12+ characters and must not be common.

If you forget the password: with email configured, use **Forgot password?** on the sign-in page (the link works once, for one hour, and signs everyone out). Otherwise, on the server:

```sh
npx tsx src/cli.ts changepassword        # or: docker compose exec app node dist/cli.js changepassword
npx tsx src/cli.ts revoke-sessions       # sign every session out, leaving the password alone
```

Sensitive actions (blocking a domain, and later moving or retiring the account) ask for your password again unless you confirmed it in the last 5 minutes; signing in counts. You can change your password and email address under **Account** in the admin.

## Run with Docker Compose

```sh
cp .env.example .env   # set SITE_HOSTNAME
docker compose up -d --build
```

Caddy terminates HTTPS for `SITE_HOSTNAME`; app data lives in the `photo-data` volume.

## Photos

Upload JPEG, PNG, WebP or HEIC files from the admin Library (`/admin`), up to 50 MB and 100 megapixels each. Each file is processed in the background into thumbnail and display versions (JPEG and WebP, EXIF stripped, sRGB); HEIC is decoded by a WebAssembly decoder in a worker thread, so no native libraries are needed. Originals are kept untouched under `DATA_DIR/originals` and are never served; derivatives are served from `/media/<hash>.<ext>` with immutable caching.

Uploading a file identical to an existing photo is skipped with a warning; tick "Upload duplicates anyway" to add it again. A photo that fails processing shows its error in the Library and can be retried or deleted.

## Posting

In the admin Library, use **Post…** on a Ready photo to write a caption, alt text (required unless the photo is marked decorative) and choose Public or Unlisted. Public posts appear on the Stream at `/` (48 per page); every post has a page at `/photos/<id>`. Unlisted posts are reachable only by that link and are marked `noindex`.

## Fediverse identity

The site is one ActivityPub `Person`, `@<fediverse name>@<SITE_HOSTNAME>`, built on [Fedify](https://fedify.dev). WebFinger is at `/.well-known/webfinger`, the actor at `/users/<name>` (ActivityPub for servers, a profile page for browsers), minimal NodeInfo (no usage statistics) at `/nodeinfo/2.1`, and every Post is an ActivityPub `Note` at `/posts/<id>`. Edit the display name, bio, pictures, up to four links (checked for a `rel="me"` link back) and the discoverable/indexable flags under **Profile** in the admin.

Remote accounts can follow the site; follows are accepted automatically and listed under **Followers** in the admin. Posting, editing or deleting a Post sends a signed `Create`, `Update` or `Delete` to every follower (a Post is one `Note` with one image, its alt text and its hashtags; Unlisted posts are addressed to followers with Public in `cc`), and saving the profile sends an `Update` of the actor. Deliveries go through a persistent queue stored in the database and are retried automatically. A deleted Post's URL answers `410 Gone` with a `Tombstone`. Albums and Photos that are not posted never federate.

Incoming likes, boosts and replies from other servers appear on the Photo page: like and boost counts with the handles of who did it, and replies as a threaded list. Replies are reduced to plain text (no markup, no images, no avatars; remote media is never fetched or shown), link back to the original, and only public and unlisted ones are kept: followers-only and direct messages are dropped. A reply is accepted only if it was written by the account that signed it, on that account's own server. Remote edits and deletes of replies are mirrored silently, and a remote account that deletes itself takes its replies and reactions with it.

## Moderation

New replies are held for your approval when the author's account is under 7 days old (or its age is not known), when the reply has 3 or more links (mentions and hashtags do not count), or when **careful mode** is on. Held replies, mentions of you and new followers collect in the admin **Inbox** (a badge shows how many are unread). Per reply you can approve, hide or delete it, block the account or its whole domain (a domain block asks for your password), or answer it; answers go out as text-only replies mentioning the person. Blocked accounts and domains are ignored on arrival, removed from your followers, purged from the site, and nothing is delivered to them. Mentions that are not replies to your photos appear only in the Inbox, never on a public page.

The signing keys are created on first use and stored in the database. They are your identity: back them up with everything else, and do not lose them.

## Tests and checks

```sh
npm test            # API tests: the HTTP seam, with fake fediverse and SMTP servers (tests/*.test.ts)
npm run test:ui     # UI tests: a real browser (Playwright, Chromium) clicking through the screens (tests/ui)
npm run test:all    # typecheck, then both
npm run typecheck
```

The first time, install the browser for the UI tests: `npx playwright install chromium`. Every feature is covered by both kinds of test, written test-first (see `AGENTS.md`).

## Email notifications

The admin Inbox is the source of truth; email is only a nudge. With SMTP configured, the site sends at most one email an hour, only when something is new, after a five-minute settle time so a burst goes out together. Defaults: held replies and mentions on; new followers and ordinary replies off. Change this under Account, which also has a master switch. Emails contain only counts and a link to `/admin/inbox` (sign-in required), never reply text or remote handles. A failed send is retried after 1, 5 and 15 minutes; after that, every admin page shows "Notification emails are failing" and sending continues hourly. The inbox is never affected.

## Tag pages

`/tags/<tag>` lists the Public Posts that use a hashtag, newest first, with numbered pages and an Atom feed at `/tags/<tag>/feed.atom`. Tags are case-insensitive (the URL is lowercase; the heading uses the casing of the most recent Post). Unlisted Posts never appear, and there is no tag index. Hashtags in captions on photo pages link to these pages.

## Identity: moving, retiring, changing the domain

Under Account → Identity and moving (each action asks for your password again):

- **Moving in:** list the older accounts that are also you (`alsoKnownAs`), so they can move to this one.
- **Moving out:** enter the address of your new account. It must already list this account as an alias. A `Move` activity goes to every follower and the actor is marked `movedTo`; it stays online so the move can be found. Followers on Mastodon-compatible software move across by themselves; photos and replies do not.
- **Retiring:** type your Handle to confirm. A `Delete` of the actor goes to followers and the address then answers `410 Gone` for good.
- **Followers CSV:** a Mastodon-format file (`Account address,Show boosts,Notify on new posts,Languages`).

**Changing the hostname is a Move to a new actor.** Fediverse identities are tied to the domain (`@you@domain`), so a new domain means a new account on this software. Set up the new site, add the old actor's address as an alias there, then move from the old site. Keep the old domain and site running for as long as you can: remote servers must be able to reach the old actor to confirm the move, and followers who have not moved yet still follow the old address. Posts and replies stay on the old site.

## Albums

Admin → Albums. An album has a title, an optional description, a cover (the first photo unless you pick one), an editable address (`/albums/<slug>`) and an optional default hashtag that the post composer suggests for photos in it. A photo can be in many albums. Photos are shown by date taken, oldest first, until you reorder them by hand (Move up / Move down); "Back to date order" undoes that. Renaming the address keeps every old address working with a permanent redirect.

Public pages: `/albums` (overview) and `/albums/<slug>`. A photo without a Post that is in an album gets a public page without likes, boosts or replies; a photo that is in no album and has no Post is not public. Albums never federate and are not part of the Stream.

## Backups and restore

Everything that matters is in the data directory: `app.sqlite` (posts, replies, followers, albums, settings **and the actor's signing key**), `originals/` and `derivatives/`. Losing the signing key means losing the fediverse identity, so the backup always includes it.

`cli backup --to=<folder>` makes `<folder>` an up-to-date, consistent copy while the site keeps running: a SQLite snapshot (`VACUUM INTO`), then the picture files, with deleted photos removed from the copy. It writes `BACKUP.json` and records the time, which the admin shows under Account → Backups (with a warning once the last backup is more than 36 hours old). The folder must be outside the data directory.

**Nightly, off-site (Docker).** Set one destination in `.env`, enable the profile, and start it:

```sh
# .env
COMPOSE_PROFILES=backup
RESTIC_REPOSITORY=sftp:backup@example.org:/photos   # and RESTIC_PASSWORD=...   (restic; keeps 7 daily, 4 weekly, 6 monthly)
# or
RCLONE_REMOTE=b2:my-bucket/photos                   # and put rclone.conf in ./deploy/rclone/   (rclone sync)
docker compose up -d --build
docker compose exec backup /app/deploy/backup.sh    # run one now to test it
```

The `backup` service runs `deploy/backup.sh` every night at 03:00 UTC (`BACKUP_HOUR`). The script exits non-zero if anything fails, and does so loudly when no destination is configured. Without Docker, run `deploy/backup.sh` from cron or a systemd timer with `BACKUP_CLI="node dist/cli.js"`, `DATA_DIR`, `BACKUP_STAGING` and the same destination variables.

**Restore onto a clean machine.** Fetch the copy back (`restic restore latest --target /restore`, or `rclone sync <remote> /restore`), then, with an **empty** data directory:

```sh
# Docker: use a fresh volume, or `docker compose down` and remove the old photo-data volume first
docker compose run --rm -v /restore:/restore app node dist/cli.js restore --from=/restore
docker compose up -d
```

`restore` checks the database first, refuses a directory that already has data, and removes anything it wrote if it fails half way. Use the same `SITE_HOSTNAME` as before: the actor, its key and all follower relationships come back as they were, so followers notice nothing. This procedure is exercised by `tests/backup.test.ts`, which restores onto a clean directory and checks the key, content and sign-in.
