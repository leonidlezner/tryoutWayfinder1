# ActivityPub stack options for a single-user photo publisher (issue #3)

Requirement: single user, photo-first site, full inbound interaction (likes, replies, boosts).
Activity data checked via GitHub/Codeberg APIs on 2026-12-13.

| Option | Lang | Status (Dec 2026) | Inbound likes/replies/boosts | Photo fit | Extensibility |
|---|---|---|---|---|---|
| **Fedify** | TypeScript (Node/Deno/Bun) | Very active; pushed today, 2.4.x, ~1k stars | Framework: you implement inbox handlers, get signatures, delivery, queues, WebFinger, collections | Fully custom: your site, `Image`/`Note` attachments | Highest; library inside your own app |
| **GoToSocial** | Go | Very active (v0.23.0-rc2, 2026-12-11) | Full (Mastodon-style API, moderation, notifications) | Supports media but is a microblog server; no gallery UI of its own | Low (use its client API; no plugins) |
| **snac2** | C | Active (updated 2026-12-12) | Yes; minimal web UI, notifications | Basic image attachments | Low; tiny, hackable only in C |
| **microblog.pub** | Python (SQLite) | Dormant 2023-07-14 to 2026-11-25, no commits in 2024-2025; two security-fix commits 2026-11-25 (SSRF, HTTP-signature/identity spoofing, ACL bypass, XSS). No GitHub releases, last tag `2.0.0-rc.13`; ~1.2k stars; GitHub is only a mirror of sourcehut | Yes: consumes notes, articles, videos, pictures from Mastodon/Pixelfed etc. (README) | Markdown notes, image attachments, EXIF stripped; no gallery | Moderate (themes, Python; Micropub, IndieAuth, Webmentions, RSS) |
| **Pixelfed** | PHP/Laravel | Active (v0.15.2 Oct 2026, pushed today, ~7k stars) | Full | Best native photo UX | Heavy multi-user platform; overkill for one user, hard to embed in a custom site |
| **ActivityPods** | TypeScript (Moleculer, Solid pods) | Active (pushed 2026-12-11), ~260 stars | Yes, within its Solid/pod model | Generic; photo UI would be custom | Powerful but a large, unusual architecture |
| **Bridgy Fed** | Python | Active, ~1.3k stars | Bridges a web site/Bluesky into the fediverse; interactions come back as webmentions/comments, with less fidelity | Works with microformats2 sites | Not self-hosted by you; depends on a third-party service |
| **Hand-rolled** | any | n/a | You must build HTTP signatures, inbox, delivery retries, WebFinger, actor/collections, and spam handling | Total control | Total, but highest cost and interop-bug risk |

## Analysis
- **microblog.pub:** single-user and feature-complete for inbound interactions, but maintenance is sporadic (a 3-year gap, then a security burst in Nov 2026), still labelled release-candidate with "rough edges" per its README. Viable but a maintenance risk; does not change the recommendation.
- **Backend server (GoToSocial/snac2/microblog.pub):** quick to get a working actor with full inbound interactions. But the photo site would be a separate client that posts through an API, and the "site" experience (gallery, showing replies) must be built on top. The server itself shows the social UI, not a photo-first one.
- **Pixelfed:** right look, wrong shape. It is a multi-user social platform (Laravel, queues, Redis, DB) and is not designed to be the engine behind a custom personal site.
- **ActivityPods:** interesting data-ownership model, but extra concepts (Solid, pods, Moleculer) for little single-user benefit.
- **Bridgy Fed:** lowest effort and a good fallback or complement (static site, POSSE), but interaction fidelity and control are limited, and it depends on someone else's service.
- **Fedify:** removes the hard protocol parts (signatures, delivery, queue, key management, WebFinger, collections) while letting the site own storage, UI and moderation. It is actively maintained and has a first-class TypeScript/web-framework story. It fits a custom photo-first site best. The cost is that you write inbox handlers and store inbound activities yourself.
- **Hand-rolled:** not justified; Fedify covers the same ground with less risk.

## Recommendation
Build on **Fedify** for a custom photo-first site (it keeps full control of the UX and inbound handling). If speed matters more than a custom UI, **GoToSocial** is the best off-the-shelf backend. Bridgy Fed is a possible stopgap or secondary bridge. Avoid Pixelfed (too heavy), ActivityPods (unneeded complexity) and hand-rolling.

Caveats: microblog.pub was verified against its GitHub mirror (API + README, 2026-12-13); sourcehut (primary dev home) was not checked. The other repos' stats are from the APIs above. Feature claims reflect general project knowledge, not hands-on testing.
