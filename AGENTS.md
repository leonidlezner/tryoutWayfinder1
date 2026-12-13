## Agent skills

### Issue tracker

Issues live in GitHub Issues for `leonidlezner/tryoutWayfinder1` (via the `gh` CLI). See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root. See `docs/agents/domain.md`.

## Working agreements

### Testing: always test-first, always API and UI

- **TDD, always.** For every ticket, write the failing tests first, watch them fail for the right reason, then implement until they pass. No exceptions for "small" changes.
- **API and UI tests together.** Every user-facing behaviour is covered twice:
  - **API tests** through the HTTP seam (the existing `tests/*.test.ts` harness: fake fediverse server, fake SMTP sink, temp data directory, CLI as a subprocess).
  - **UI tests** in a real browser that click through the screens as the owner or a visitor would (forms, redirects, badges, error messages, visible text, keyboard and no-JavaScript behaviour).
- A ticket is not done until both kinds pass, the full suite is green, and the typecheck and build are clean.

### Tickets and git

- **Always give the issue URL** when mentioning a ticket, with its name and number: `https://github.com/leonidlezner/tryoutWayfinder1/issues/<n>`.
- **Never push to origin.** Commit locally on `main`. Each finished ticket gets a resolution comment and is closed with `gh issue close`.

### Verifying work

- **Look at layout changes, don't assume.** Take a screenshot or measure in a real browser. Several real bugs only showed up visually (album covers stretched, admin overflow on phones, unstyled badges). Every layout rule gets a UI test, including a mobile-width "no horizontal overflow" check.
- **Say what was and wasn't verified.** Real fediverse servers, real SMTP providers, real certificates and real restic/rclone remotes have not been tested; never present those as checked.

## Gotchas

- **Static files:** link every new static file through `versionedAsset()` in `src/assets.ts` (content-hash URL, cached for a year). A plain URL gets stuck in browser caches and hides fixes.
- **Public pages' CSP blocks `fetch()`.** In UI tests download with `page.request` and parse in the browser.
- **JSON-LD** on photo pages is an inert `<script type="application/ld+json">`; tests that forbid `<script` must allow it.
- **`escapeHtml` writes numeric entities** (`&#60;`, `&#38;`), not `&lt;`. Match that in test expectations.
- **Incoming activities go through a queue.** In tests, wait until an activity has landed before advancing the clock or asserting on counts.
- **Time in tests:** use `site.clock.advance(ms)`, never real sleeps, for anything time-based (the notifier and delivery queue poll every 30–40 ms in the harness).
- **Retired accounts answer 410**, so fake remote servers must have fetched our signing key beforehand if a test sends activities after retiring.
- **Edits and tooling:** use Python for multi-line in-place edits (macOS `sed -i` needs `''`). Docker Desktop must be running for compose and backup-image checks; stop containers and remove test images afterwards.
