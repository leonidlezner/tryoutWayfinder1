# How fediverse servers consume photo posts and albums (issue #2)

Confidence: limits for Mastodon, Pixelfed and GoToSocial come from their docs and instance API (checked). Ingest behaviour and Friendica details come from recall of the source code and are marked *(unverified)*. Test against live instances before depending on them.

## Answer in brief
- **There is no album or gallery convention.** Every server treats a "gallery" as a single `Note` (or `Page`) with an `attachment` array of `Image` objects. Alt text goes in each attachment's `name`. Sensitivity is `sensitive: true` on the Note, with `summary` as the content warning.
- **Four attachments per post is the lowest common denominator.** Mastodon's limit is fixed at 4 and Pixelfed's default is 4. GoToSocial defaults to 6, and its docs warn that raising the limit may break federation. Friendica's limit is unknown.
- **Mastodon ignores extra attachments.** I believe it drops everything beyond the 4th on ingest *(unverified)*. It does not reject the post. If an album is split across several posts, they appear as separate posts with no grouping.

## Per-server summary
| | Mastodon | Pixelfed | GoToSocial | Friendica |
|---|---|---|---|---|
| Attachments per post (local) | 4 (hardcoded; `max_media_attachments` in the instance API) | 4 by default (`max_album_length`, `max_album_limit` in config); admin-configurable | 6 by default (`statuses-media-max-files`) | no small fixed limit known *(unverified)* |
| Remote post with more attachments | extras dropped *(unverified)* | probably capped to its own album limit *(unverified)* | accepts and stores them *(unverified)* | accepts and shows all *(unverified)* |
| Alt text limit | 1500 characters (`description_limit`) | 1000 characters (`max_alt_text_length`) | 5000 characters by default (`media-description-max-chars`) | no hard limit known |
| Image size limit | 16 MiB; 33.2 Mpx | about 15 MB (admin-set) | 40 MiB by default (`media-local-max-size`) | depends on the admin |
| Image types | jpeg, png, gif, webp, avif, heic/heif | jpeg, png, gif (plus mp4) | jpeg, png, gif, webp (plus mp4) | broad |
| Sensitive flag | `sensitive` on the post; the whole post is hidden behind a click-through | same: one flag per post | same | same, plus a content-warning `summary` |
| Presentation | grid of up to 4, cropped; focal point supported | photo-first carousel or grid; Pixelfed is the best fit for photos | gallery view at the bottom of the post | inline gallery |

## Details
- **Mastodon.** `GET /api/v2/instance` reports `statuses.max_media_attachments: 4`, `media_attachments.description_limit: 1500`, `image_size_limit` 16777216 and `image_matrix_limit` 33177600. Remote attachments are read from `attachment[]`. Each entry's `url`, `mediaType`, `name` (alt text), `blurhash` and `focalPoint` are used. `sensitive` and `summary` on the Note drive the content warning.
- **Pixelfed.** `/api/v2.1/config` reports `media.max_album_limit: 4`, `max_alt_text_length: 1000` and `image_size_limit` 15360000, with mime types jpeg, png, gif and mp4. Its UI is built around multi-image posts. Pixelfed also has a separate "Collections" feature (`max_collection_length` 100). It is local, not a federation convention *(unverified)*.
- **GoToSocial.** The docs describe a gallery view at the bottom of a post. The default is 6 attachments, and the config comment warns that going way higher than the default might break federation. The alt text limit is 5000 characters by default.
- **Friendica.** It federates attachments both as ActivityPub `attachment` and as its native Diaspora/DFRN content. It uses a content-warning `summary` and the `sensitive` flag. Details are from memory only *(unverified)*.

## Album and gallery conventions
- None is standardized. An ActivityPub `Collection` or `OrderedCollection` of `Image` objects is valid vocabulary, but I know of no major server that renders a Collection as an album. Treat a Collection as invisible to consumers.
- Implication for a producer: publish one `Note` with up to 4 `Image` attachments. Larger albums should be split into several Notes, for example "1/3", optionally with `inReplyTo` chaining. Link to the full gallery on the producer's own site in the Note content.
- Put alt text in every attachment's `name`. Keep it at or below 1000 characters, which is Pixelfed's limit and the lowest of the servers compared here.
- Set `sensitive` per post, never per image. Add `blurhash`, `width`, `height` and `mediaType` on each Image.
- Keep each image under about 15 MB (Pixelfed's limit) and use JPEG, PNG or WebP.

## Sources
- Mastodon instance API: https://docs.joinmastodon.org/methods/instance/
- Pixelfed instance and config API: https://developers.pixelfed.org/api/instance
- GoToSocial statuses config: https://docs.gotosocial.org/en/latest/configuration/statuses/
- GoToSocial media config: https://docs.gotosocial.org/en/stable/configuration/media/
- GoToSocial posts guide: https://docs.gotosocial.org/en/latest/user_guide/posts/
