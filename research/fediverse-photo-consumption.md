# How fediverse servers consume photo posts and albums (issue #2, v2)

Method: read server source (shallow clones, May–Dec 2026 `main`/`develop`/`dev` heads) instead of recalled behaviour. Revisions: Mastodon `a86e3ea`, Pixelfed `665d9f9`, GoToSocial `285486f` (Codeberg), Friendica `8e04915`. Paths are relative to each repo. Nothing was tested against live instances.

## Answer in brief
- **No album/gallery federation convention exists in any of the four.** Each ingests a `Note` with an `attachment` array and treats it as the gallery. The ingest code never looks at a `Collection` of images.
- **Ingest of extra attachments differs, so 4 per Note is the safe ceiling:**
  - Mastodon keeps the first 4 and silently drops the rest (`app/lib/activitypub/activity/create.rb`: `process_attachments.take(Status::MEDIA_ATTACHMENTS_LIMIT)`, limit = 4 in `app/models/status.rb`). The post is still accepted.
  - Pixelfed remote ingest has no count cap. It stores every attachment, ordered by array position. The local limit (`max_album_length`, default 4) only applies to local composition.
  - GoToSocial remote ingest has no count cap (`internal/ap/extract.go` `ExtractMediaAttachments` loops over all). The limit (`statuses-media-max-files`, default 6) is enforced only when composing locally (`internal/processing/status/common.go`).
  - Friendica stores every attachment (`src/Protocol/ActivityPub/Processor.php` `storeAttachments` loops over all). I found no count limit.
- **Pixelfed is strict: one bad attachment drops all media.** `Helpers::verifyAttachments` validates the whole array with Laravel rules. If any item fails, `importNoteAttachment` returns without storing any media. Each item needs `type` in Document/Image(/Video), a `url`, a `mediaType` in the server's allowed list, optional `name` string, `blurhash` 6–164 characters, `width`/`height` integer 1–5000. Images wider or taller than 5000 px declared in the object therefore break the whole post on Pixelfed.
- **Alt text** goes in each attachment's `name`. No server truncates it to its local UI limit on remote ingest, except Mastodon's hard cap of 10 000 characters.
- **Sensitivity** is `sensitive` on the Note (with `summary` as the content warning). It is per post, not per image.

## Per-server facts (from source)
| | Mastodon | Pixelfed | GoToSocial | Friendica |
|---|---|---|---|---|
| Local attachments per post | 4, hardcoded (`Status::MEDIA_ATTACHMENTS_LIMIT`) | `max_album_length`, default 4 (`config/pixelfed.php`), admin range 1–20 in settings | `statuses-media-max-files`, default 6 | none found |
| Remote ingest with more | first 4 kept, rest dropped | all kept | all kept | all kept |
| Alt text, local limit | `MAX_DESCRIPTION_LENGTH` = 10 000 (`description_limit`) | `max_altext_length`, default 1000 | `media-description-max-chars`, default 5000 | no limit found |
| Alt text, remote ingest | cut at 10 000 | no length check; passed through `Purify::clean` | no cap in extraction | no cap found |
| Image size limit | 16 MB (`IMAGE_LIMIT`) | admin-set | `media-local-max-size` / `media-remote-max-size`, default 40MiB | admin-set |
| Image MIME types | jpeg, png, gif, webp (HEIC/HEIF/AVIF are disabled in `media_attachment.rb`) | admin-set `media_types`, default jpeg/png/gif/mp4 | not re-checked | not re-checked |
| Alt text source field | `summary`, else `name` | `name` | not re-checked | `name` |
| Extra fields read | `blurhash` (max 5 components), `focalPoint`, `icon` thumbnail | `blurhash`, `width`, `height`, `license` | not re-checked | `blurhash`, `width`, `height`, `size`, `image` preview |
| Sensitive flag | on the Note | on the Note | on the Note | `sensitive` read from the object (`Receiver.php`), stored on the item |

## What changed from the first answer (v1)
- Mastodon "extras probably dropped" is now confirmed in code.
- Pixelfed and GoToSocial do **not** cap remote attachments; v1 guessed a cap for Pixelfed.
- Mastodon alt-text limit is 10 000 now, not 1500; v1's 1500 was from older docs. HEIC/HEIF/AVIF are disabled on current main.
- New: Pixelfed's all-or-nothing attachment validation and the 5000 px width/height cap.
- Friendica is now read from source: attachments are stored without a count cap. Its local composer limits were not found and remain unknown.

## Album and gallery conventions
- None is standardised. A `Collection` of `Image` objects is valid ActivityStreams but is not consumed as an album.
- Producer guidance:
  - Publish at most 4 `Image` attachments per Note. Split larger albums into several Notes, optionally linked with `inReplyTo`, and link to the full gallery on your own site.
  - Give every attachment `type`, `mediaType`, `url`, and alt text in `name`. Keep alt text at or below 1000 characters, which is the strictest local limit. Add `blurhash` with at most 5 components per axis (Mastodon ignores larger).
  - If you declare `width`/`height`, keep them at or below 5000 to avoid Pixelfed dropping all media.
  - Use JPEG, PNG or WebP only. Set `sensitive` per Note.

## Not verified
- Live behaviour on real instances, and Friendica's local composer limits. Friendica's `processAttachments` normalisation (`Receiver.php` ~line 1783) was only partly read.
- GoToSocial/Friendica MIME allow-lists and GoToSocial's `sensitive` handling were not re-read.

## Sources (primary)
- Mastodon: https://github.com/mastodon/mastodon/blob/main/app/lib/activitypub/activity/create.rb, .../app/models/status.rb, .../app/models/media_attachment.rb, .../app/lib/activitypub/parser/media_attachment_parser.rb, .../app/serializers/rest/instance_serializer.rb
- Pixelfed: https://github.com/pixelfed/pixelfed/blob/dev/app/Util/ActivityPub/Helpers.php, .../config/pixelfed.php
- GoToSocial: https://codeberg.org/superseriousbusiness/gotosocial (`internal/ap/extract.go`, `internal/processing/status/common.go`, `internal/config/defaults.go`, `example/config.yaml`)
- Friendica: https://github.com/friendica/friendica/blob/develop/src/Protocol/ActivityPub/Processor.php, `Receiver.php`
