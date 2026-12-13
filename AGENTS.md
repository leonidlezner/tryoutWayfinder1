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
