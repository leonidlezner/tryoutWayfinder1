# Interop acceptance checklist

Run this once against each server type: **Mastodon, Pixelfed, GoToSocial, Friendica**. It needs the site deployed on a real public hostname (HTTPS, a real certificate), SMTP optional, and an account on each remote server. Copy the table below per server and fill it in; record any failure as a follow-up issue and link it here.

Legend: ✅ works · ⚠️ works with a quirk (note it) · ❌ broken (open an issue) · — not applicable

Setup: sign in at `/admin`, have one test photo ready. In the remote account, use a throwaway profile.

| # | Step | How to check | Result |
|---|------|--------------|--------|
| 1 | **Find the profile** | Search for `@name@your.host` on the remote server. Name, bio, avatar and header show. | |
| 2 | **Follow** | Press Follow. It is accepted at once; the remote shows "Following"; the follower appears in Admin → Followers and in the Inbox. | |
| 3 | **Post (image + alt text)** | Admin → Library → Post… with caption `Interop test #interoptest` and alt text. The remote timeline shows the image, the caption, a working hashtag, and the alt text (ALT badge or tooltip). | |
| 4 | **Edit** | Change the caption. The remote copy updates (some servers show "edited"). | |
| 5 | **Like** | Like the post from the remote. Count and handle appear on the photo page. | |
| 6 | **Boost** | Boost it. Count and handle appear. | |
| 7 | **Reply** | Reply from the remote. A new account's first replies are *held*: check the Inbox shows it, approve it, and see it on the photo page as plain text with a link to the original. | |
| 8 | **Reply back** | Answer from Admin → Replies. The remote shows the answer in the thread and notifies the author. | |
| 9 | **Mention** | Mention `@name@your.host` in a post. It appears under Mentions in the Inbox. | |
| 10 | **Unlist** | Switch the post to Unlisted. It disappears from the Stream and feeds; the remote copy is not broken. | |
| 11 | **Delete** | Delete the post. The remote copy disappears (or shows as deleted); `/posts/<id>` answers 410. | |
| 12 | **Block** | Block the remote account (Inbox → Blocks). Its likes/replies are purged; it can no longer interact. Unblock afterwards. | |
| 13 | **Unfollow** | Unfollow from the remote. It leaves Admin → Followers. | |
| 14 | **Move** | Needs a second account: set it to list this actor under "also known as", then Admin → Account → Identity and moving → Move. The remote follower is migrated (or sees "moved"). Do this last; it cannot be undone. | |

## Claims from the research to confirm or correct

Mark each as *confirmed* or *corrected* with what you saw.

- [ ] Delivery works with draft-cavage HTTP signatures only (no RFC 9421 needed) on all four.
- [ ] Unlisted posts (Public in `cc`, not in `to`) are not shown on remote public timelines but are visible to followers.
- [ ] Mastodon shows the alt text from the `Image` attachment's `name`.
- [ ] A new remote account's replies are held as designed (the site reads the account's creation date).
- [ ] Remote servers accept the actor `Move` and `Delete` activities as sent.
- [ ] NodeInfo without usage statistics does not upset any of the four.
- [ ] `robots.txt` blocking AI crawlers does not stop any of the four fetching profiles or media.

## Results

| Server (software + version) | Date | Steps 1–14 summary | Follow-up issues |
|---|---|---|---|
| Mastodon | | | |
| Pixelfed | | | |
| GoToSocial | | | |
| Friendica | | | |
