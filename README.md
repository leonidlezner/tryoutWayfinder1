# Photo site

A single-user photo web app that publishes a stream of photos and albums and federates over ActivityPub. See `GLOSSARY.md` for vocabulary.

## Run locally

```sh
npm install
SITE_HOSTNAME=photos.localhost npm run dev   # http://localhost:3000
```

Configuration (environment): `SITE_HOSTNAME` (required), `DATA_DIR` (default `./data`), `PORT` (default 3000), `HOST` (default `0.0.0.0`), `COOKIE_SECURE` (default `true`; set `false` only to sign in over plain HTTP locally), `TRUST_PROXY` (default `false`; `true` behind Caddy so client IPs come from `X-Forwarded-For`). All state lives in `DATA_DIR/app.sqlite`.

## Create the owner

There is no signup. Create the single owner from the command line (interactive; refused if an owner already exists):

```sh
SITE_HOSTNAME=photos.localhost npx tsx src/cli.ts createowner
# Docker:  docker compose exec app node dist/cli.js createowner
```

Then sign in at `/admin`. Passwords need 12+ characters and must not be common.

## Run with Docker Compose

```sh
cp .env.example .env   # set SITE_HOSTNAME
docker compose up -d --build
```

Caddy terminates HTTPS for `SITE_HOSTNAME`; app data lives in the `photo-data` volume.

## Photos

Upload JPEG, PNG or WebP files from the admin Library (`/admin`). Each file is processed in the background into thumbnail and display versions (JPEG and WebP, EXIF stripped, sRGB). Originals are kept untouched under `DATA_DIR/originals` and are never served; derivatives are served from `/media/<hash>.<ext>` with immutable caching.

## Posting

In the admin Library, use **Post…** on a Ready photo to write a caption, alt text (required unless the photo is marked decorative) and choose Public or Unlisted. Public posts appear on the Stream at `/` (48 per page); every post has a page at `/photos/<id>`. Unlisted posts are reachable only by that link and are marked `noindex`.

## Tests and checks

```sh
npm test            # all tests go through the HTTP seam (tests/harness)
npm run typecheck
```
