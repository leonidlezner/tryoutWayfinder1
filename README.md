# Photo site

A single-user photo web app that publishes a stream of photos and albums and federates over ActivityPub. See `GLOSSARY.md` for vocabulary.

## Run locally

```sh
npm install
SITE_HOSTNAME=photos.localhost npm run dev   # http://localhost:3000
```

Configuration (environment): `SITE_HOSTNAME` (required), `DATA_DIR` (default `./data`), `PORT` (default 3000), `HOST` (default `0.0.0.0`). All state lives in `DATA_DIR/app.sqlite`.

## Run with Docker Compose

```sh
cp .env.example .env   # set SITE_HOSTNAME
docker compose up -d --build
```

Caddy terminates HTTPS for `SITE_HOSTNAME`; app data lives in the `photo-data` volume.

## Tests and checks

```sh
npm test            # all tests go through the HTTP seam (tests/harness)
npm run typecheck
```
