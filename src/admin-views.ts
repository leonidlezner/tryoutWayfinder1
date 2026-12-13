import { escapeHtml as h } from "./html.js";
import type { Follower } from "./followers.js";
import { NO_FILTERS, type LibraryFilters, type Photo, type UploadResult } from "./photos.js";
import { MAX_ALT_TEXT, MAX_CAPTION, type Post, type PostInput } from "./posts.js";
import { MAX_BIO, MAX_DISPLAY_NAME, MAX_LINKS, MAX_LINK_LABEL, type Profile } from "./profile.js";
import { versionedAsset } from "./assets.js";
import type { Session } from "./sessions.js";

export type Tab = "library" | "albums" | "inbox";

const tabs: { key: Tab; label: string; href: string }[] = [
  { key: "library", label: "Library", href: "/admin" },
  { key: "albums", label: "Albums", href: "/admin/albums" },
  { key: "inbox", label: "Inbox", href: "/admin/inbox" },
];

const head = (title: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow,noarchive">
<title>${h(title)}</title>
<link rel="stylesheet" href="${ADMIN_CSS_ASSET.url}"></head>`;

export interface LoginOptions {
  /** Show the "Forgot password?" link: only when the site can send email. */
  resetAvailable?: boolean;
  notice?: string;
  /** Where to go after signing in, already checked to be inside the admin. */
  next?: string;
}

export function loginPage(error?: string, opts: LoginOptions = {}): string {
  return `${head("Sign in")}<body class="login"><main>
<h1>Sign in</h1>
${opts.notice ? `<p class="notice" role="status">${h(opts.notice)}</p>` : ""}
${error ? `<p class="error" role="alert">${h(error)}</p>` : ""}
<form method="post" action="/admin/login">
${opts.next ? `<input type="hidden" name="next" value="${h(opts.next)}">` : ""}
<label>Username <input name="username" autocomplete="username" required autofocus></label>
<label>Password <input name="password" type="password" autocomplete="current-password" required></label>
<button type="submit">Sign in</button>
</form>
${opts.resetAvailable ? '<p><a href="/admin/forgot">Forgot password?</a></p>' : ""}</main></body></html>`;
}

/** A small stand-alone page in the style of the login page, for the steps taken before or outside a session. */
const cardPage = (title: string, body: string) =>
  `${head(title)}<body class="login"><main><h1>${h(title)}</h1>${body}</main></body></html>`;

export function forgotPage(resetAvailable: boolean, sent: boolean): string {
  if (!resetAvailable) {
    return cardPage(
      "Reset password",
      `<p>This site is not set up to send email, so the password cannot be reset by email.</p>
<p>If you have lost it, run <code>changepassword</code> on the server (for example <code>docker compose exec app node dist/cli.js changepassword</code>).</p>
<p><a href="/admin/login">Back to sign in</a></p>`,
    );
  }
  if (sent) {
    return cardPage(
      "Check your email",
      `<p>If that address belongs to the owner of this site, a link to choose a new password is on its way. It works once and for one hour.</p>
<p><a href="/admin/login">Back to sign in</a></p>`,
    );
  }
  return cardPage(
    "Reset password",
    `<form method="post" action="/admin/forgot">
<label>Email address of the owner <input name="email" type="email" autocomplete="email" required autofocus></label>
<button type="submit">Send reset link</button></form>
<p><a href="/admin/login">Back to sign in</a></p>`,
  );
}

export function resetPage(token: string, errors: string[] = []): string {
  return cardPage(
    "Choose a new password",
    `${errors.length ? `<ul class="error" role="alert">${errors.map((e) => `<li>${h(e)}</li>`).join("")}</ul>` : ""}
<form method="post" action="/admin/reset/${h(token)}">
<label>New password <input name="password" type="password" autocomplete="new-password" minlength="12" required autofocus></label>
<label>New password again <input name="confirm" type="password" autocomplete="new-password" minlength="12" required></label>
<p class="muted">At least 12 characters. Everyone signed in will be signed out.</p>
<button type="submit">Change password</button></form>`,
  );
}

export const linkExpiredPage = (): string =>
  cardPage(
    "Link expired",
    `<p>This reset link has already been used, has expired, or is not valid.</p><p><a href="/admin/forgot">Ask for a new one</a> · <a href="/admin/login">Sign in</a></p>`,
  );

export function reauthPage(session: Session, next: string, error?: string): string {
  return cardPage(
    "Confirm your password",
    `<p class="muted">This is a sensitive action, so please type your password again.</p>
${error ? `<p class="error" role="alert">${h(error)}</p>` : ""}
<form method="post" action="/admin/reauth"><input type="hidden" name="_csrf" value="${h(session.csrfToken)}"><input type="hidden" name="next" value="${h(next)}">
<label>Password <input name="password" type="password" autocomplete="current-password" required autofocus></label>
<button type="submit">Continue</button></form>
<p><a href="/admin">Cancel</a></p>`,
  );
}

export interface AccountView {
  backup: { lastAt: string | null; overdue: boolean };
  email: string;
  emailConfigured: boolean;
  notifications: { enabled: boolean; followers: boolean; replies: boolean; mentions: boolean; held: boolean };
}

export function accountPage(session: Session, view: AccountView, notices: string[] = [], errors: string[] = []): string {
  const csrf = `<input type="hidden" name="_csrf" value="${h(session.csrfToken)}">`;
  const n = view.notifications;
  const box = (name: string, label: string, on: boolean) =>
    `<label class="inline"><input type="checkbox" name="${name}"${on ? " checked" : ""}> ${label}</label>`;
  return `<h1>Account</h1>
${notices.map((m) => `<p class="notice" role="status">${h(m)}</p>`).join("")}
${errors.length ? `<ul class="error" role="alert">${errors.map((e) => `<li>${h(e)}</li>`).join("")}</ul>` : ""}
<form method="post" action="/admin/account/notifications" class="composer"><h2>Email notifications</h2>${csrf}
${view.emailConfigured ? "" : '<p class="muted">This site is not set up to send email, so these settings have no effect until it is. See the README for the SMTP settings.</p>'}
<p class="muted">You get at most one email an hour, listing only how many new things there are and a link to your inbox, never what anyone said.</p>
${box("enabled", "Email me about new activity", n.enabled)}
<fieldset><legend>What to email me about</legend>
${box("mentions", "Mentions", n.mentions)}
${box("held", "Replies waiting for my approval", n.held)}
${box("replies", "Replies to my photos", n.replies)}
${box("followers", "New followers", n.followers)}</fieldset>
<button type="submit" class="primary">Save notification settings</button></form>
<form method="post" action="/admin/account/password" class="composer"><h2>Change password</h2>${csrf}
<label>Current password <input type="password" name="current_password" autocomplete="current-password" required></label>
<label>New password <input type="password" name="password" autocomplete="new-password" minlength="12" required></label>
<label>New password again <input type="password" name="confirm" autocomplete="new-password" minlength="12" required></label>
<p class="muted">You stay signed in here; every other session is signed out.</p>
<button type="submit" class="primary">Change password</button></form>
<form method="post" action="/admin/account/email" class="composer"><h2>Email address</h2>${csrf}
<p class="muted">Password reset links and notifications are sent here. Currently <strong>${h(view.email)}</strong>.</p>
<label>New email address <input type="email" name="email" autocomplete="email" required></label>
<label>Current password <input type="password" name="current_password" autocomplete="current-password" required></label>
<button type="submit" class="primary">Change email address</button></form>
<section class="composer" aria-labelledby="backups-h"><h2 id="backups-h">Backups</h2>
${
  view.backup.lastAt === null
    ? '<p class="muted">No backup has run yet. See the README to set up the nightly backup.</p>'
    : `<p>Last backup: <time datetime="${h(view.backup.lastAt)}">${h(view.backup.lastAt.slice(0, 16).replace("T", " "))} UTC</time></p>${
        view.backup.overdue ? '<p class="error" role="alert">The last backup is overdue. Check that the nightly backup is running.</p>' : ""
      }`
}</section>
<p><a href="/admin/sessions">Manage sessions</a> · <a href="/admin/identity">Identity and moving</a></p>`;
}

export function adminLayout(
  title: string,
  active: Tab | "sessions" | "profile" | "followers" | "account" | "identity",
  session: Session,
  body: string,
): string {
  const csrf = `<input type="hidden" name="_csrf" value="${h(session.csrfToken)}">`;
  return `${head(title)}<body><header>
<nav>${tabs
    .map(
      (t) =>
        `<a href="${t.href}"${t.key === active ? ' aria-current="page"' : ""}>${t.label}${
          t.key === "inbox" && session.unread ? ` <span class="badge">${session.unread}</span>` : ""
        }</a>`,
    )
    .join("")}</nav>
<div class="account"><a href="/admin/account"${active === "account" ? ' aria-current="page"' : ""}>Account</a>
<a href="/admin/followers"${active === "followers" ? ' aria-current="page"' : ""}>Followers</a>
<a href="/admin/profile"${active === "profile" ? ' aria-current="page"' : ""}>Profile</a>
<a href="/admin/sessions"${active === "sessions" ? ' aria-current="page"' : ""}>Sessions</a>
<form method="post" action="/admin/logout">${csrf}<button type="submit">Sign out</button></form></div>
</header>${
    session.notifyFailing
      ? `<div class="banner" role="alert"><strong>Notification emails are failing.</strong> Your inbox still has everything. <a href="/admin/account">Check the settings</a></div>`
      : ""
  }<main>${body}</main></body></html>`;
}

export function sessionsPage(sessions: Session[], current: Session): string {
  const rows = sessions
    .map((s) => {
      const isCurrent = s.id === current.id;
      return `<tr><td>${h(s.userAgent || "unknown browser")}${isCurrent ? " <strong>(this session)</strong>" : ""}</td>
<td>${h(s.ip)}</td><td>${new Date(s.createdAt).toISOString()}</td><td>${new Date(s.lastSeenAt).toISOString()}</td>
<td>${
        isCurrent
          ? ""
          : `<form method="post" action="/admin/sessions/revoke"><input type="hidden" name="_csrf" value="${h(current.csrfToken)}"><input type="hidden" name="session_id" value="${h(s.id)}"><button type="submit">Revoke</button></form>`
      }</td></tr>`;
    })
    .join("");
  const current2 = `<input type="hidden" name="_csrf" value="${h(current.csrfToken)}">`;
  return `<h1>Sessions</h1>
<table><thead><tr><th>Browser</th><th>IP</th><th>Signed in</th><th>Last used</th><th></th></tr></thead><tbody>${rows}</tbody></table>
<form method="post" action="/admin/logout-all">${current2}<button type="submit">Sign out everywhere</button></form>`;
}

export const ADMIN_CSS = `
*{box-sizing:border-box}
body{margin:0;font:15px/1.45 system-ui,sans-serif;color:#222;background:#fff}
body > header{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px 16px;padding:10px 24px;border-bottom:1px solid #eee}
nav a,.account a{margin-right:16px;text-decoration:none;color:#555}
nav a[aria-current],.account a[aria-current]{color:#000;font-weight:600}
.account{display:flex;align-items:center}.account form{display:inline}
main{padding:16px 24px 60px;max-width:1100px}
body.login main{max-width:340px;margin:12vh auto}
label{display:block;margin:10px 0}input{display:block;width:100%;padding:7px;border:1px solid #bbb;border-radius:4px;font:inherit}
button{font:inherit;cursor:pointer;padding:6px 12px;border:1px solid #999;background:#fff;border-radius:4px}
form button[type=submit]:only-child{margin-top:4px}
table{border-collapse:collapse;width:100%;margin-bottom:16px}td,th{padding:6px 8px;border-bottom:1px solid #eee;text-align:left}
.error{color:#a00;background:#fdecec;padding:8px;border-radius:4px}
ul.error{padding:8px 8px 8px 28px}
textarea{display:block;width:100%;padding:7px;border:1px solid #bbb;border-radius:4px;font:inherit}
label.inline{display:flex;gap:6px;align-items:center}label.inline input{width:auto;display:inline}
fieldset{border:1px solid #ddd;border-radius:4px;margin:12px 0}
.preview{display:block;max-width:100%;max-height:320px;width:auto;height:auto;margin:8px 0}
.composer{max-width:640px}button.primary,.danger-button{background:#222;color:#fff;border-color:#222}
.danger-button{background:#a00;border-color:#a00}form.danger{margin-top:20px}td.actions a{margin-right:8px}
.muted{color:#777}
.members{list-style:none;padding:0}.member{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:6px 0}.thumb{object-fit:cover;width:48px;height:48px;border-radius:3px}.picks{display:flex;flex-direction:column;gap:6px;margin:8px 0}.pick{display:flex;gap:8px;align-items:center}.pill{font-size:12px;background:#eee;border-radius:8px;padding:1px 6px}
.banner{background:#fdecec;border-bottom:1px solid #f1b5b5;color:#7a1f1f;padding:10px 24px}
.mod-reply{border:1px solid #e5e5e5;border-radius:6px;padding:10px 12px;margin:10px 0}
.mod-reply header{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.mod-reply .text{white-space:pre-line;overflow-wrap:anywhere;margin:6px 0}.reason{color:#a60;margin:4px 0}
.mod-reply .actions{display:flex;gap:6px;flex-wrap:wrap;align-items:center}.inline-form{display:inline}
.block-domain{display:inline-flex;gap:4px}.block-domain input{width:130px;padding:4px}
.reply-form{margin-top:8px;max-width:520px}.feed{list-style:none;padding:0}.feed li{margin:8px 0}
.careful{margin-bottom:16px}.pill.hold{background:#ffe0b3}
.badge{display:inline-block;background:#c33;color:#fff;border-radius:9px;padding:0 6px;font-size:11px;line-height:17px;font-weight:600;vertical-align:middle}
form.composer + form{margin-top:16px}
@media (max-width:700px){
body > header{padding:10px 12px}main{padding:12px 12px 60px}.banner{padding:10px 12px}
.account{flex-wrap:wrap;gap:6px 0}table{display:block;overflow-x:auto}
.link-row{grid-template-columns:1fr}.mod-reply header{gap:4px 8px}
}
.notice{background:#e8f5e9;padding:8px;border-radius:4px}
.link-row{display:grid;grid-template-columns:1fr 2fr auto;gap:10px;align-items:end}
.profile-img{display:block;max-width:100%;height:auto;margin:6px 0}.profile-img.avatar{width:96px;border-radius:50%}.profile-img.header{max-height:120px;width:auto}
td.thumb img{display:block}
.state{padding:1px 8px;border-radius:9px;background:#eee;font-size:13px}
.state.ready{background:#d9f2dc}.state.processing{background:#fff0c2}.state.failed{background:#fbd3d3}
td.thumb{width:60px}.upload{margin-bottom:16px}.rejected{color:#a00}.duplicate{color:#a60}
.filters{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:end;margin:16px 0 4px}.filters label{display:flex;flex-direction:column;font-size:14px;gap:2px}.filters input,.filters select{font:inherit;padding:4px 6px;max-width:100%}
td form.inline-form{display:inline}
td form{display:flex;gap:6px;align-items:center}td input{width:auto}
`;

export const ADMIN_CSS_ASSET = versionedAsset("/admin/static/admin.css", ADMIN_CSS);

const STATE_LABEL = { processing: "Processing", ready: "Ready", failed: "Failed" } as const;

const takenInput = (ms: number) => new Date(ms).toISOString().slice(0, 16);

export function libraryPage(
  photos: Photo[],
  session: Session,
  results?: UploadResult[],
  posts: Map<string, Post> = new Map(),
  filter?: { filters: LibraryFilters; albums: { id: string; title: string }[]; total: number },
): string {
  const csrf = `<input type="hidden" name="_csrf" value="${h(session.csrfToken)}">`;
  const summary = results
    ? `<section aria-label="Upload results"><h2>Upload results</h2><ul>${results
        .map(
          (r) =>
            `<li class="${r.status}">${h(r.filename)}: ${
              r.status === "accepted"
                ? "accepted, processing"
                : r.status === "duplicate"
                  ? `skipped as a duplicate. ${h(r.reason ?? "")}`
                  : `rejected. ${h(r.reason ?? "")}`
            }</li>`,
        )
        .join("")}</ul></section>`
    : "";
  const rows = photos
    .map(
      (p) => `<tr>
<td class="thumb">${p.derivatives ? `<img src="${h(p.derivatives.thumb.jpeg)}" alt="" width="48" loading="lazy">` : ""}</td>
<td>${h(p.filename)}${p.error ? `<div class="error">${h(p.error)}</div>` : ""}</td>
<td><span class="state ${p.state}">${STATE_LABEL[p.state]}</span></td>
<td>${posts.has(p.id) ? `<span class="state ready">${posts.get(p.id)!.visibility === "public" ? "Public" : "Unlisted"}</span>` : "&mdash;"}</td>
<td><form method="post" action="/admin/photos/${h(p.id)}/taken-at">${csrf}<input type="datetime-local" name="taken_at" value="${takenInput(p.takenAt)}" aria-label="Date taken (UTC)"> <button type="submit">Save</button></form></td>
<td class="actions">${
        p.state === "ready"
          ? `<a href="/admin/photos/${h(p.id)}/post">${posts.has(p.id) ? "Edit post" : "Post…"}</a> `
          : ""
      }${
        p.state === "failed"
          ? `<form method="post" action="/admin/photos/${h(p.id)}/retry" class="inline-form">${csrf}<button type="submit">Retry</button></form> `
          : ""
      }<a href="/admin/photos/${h(p.id)}/delete">Delete…</a></td>
</tr>`,
    )
    .join("");
  const f = filter?.filters ?? NO_FILTERS;
  const option = (value: string, label: string, current: string) =>
    `<option value="${h(value)}"${value === current ? " selected" : ""}>${h(label)}</option>`;
  const active = Object.values(f).some((v) => v.trim() !== "");
  const filterBar = filter
    ? `<form method="get" action="/admin" class="filters" role="search" aria-label="Filter the Library">
<label>Search <input type="search" name="q" value="${h(f.q)}" placeholder="File name, caption or alt text"></label>
<label>Album <select name="album">${option("", "Any album", f.album)}${filter.albums.map((a) => option(a.id, a.title, f.album)).join("")}</select></label>
<label>Tag <input name="tag" value="${h(f.tag)}" placeholder="#sunset"></label>
<label>State <select name="state">${option("", "Any state", f.state)}${option("ready", "Ready", f.state)}${option("processing", "Processing", f.state)}${option("failed", "Failed", f.state)}</select></label>
<label>Posted <select name="posted">${option("", "Posted or not", f.posted)}${option("posted", "Posted", f.posted)}${option("unposted", "Not posted", f.posted)}</select></label>
<button type="submit">Filter</button>${active ? ' <a href="/admin">Clear filters</a>' : ""}
</form>
<p class="muted" aria-live="polite">Showing ${photos.length} of ${filter.total} ${filter.total === 1 ? "photo" : "photos"}.</p>`
    : "";
  const empty = filter && active ? '<p class="muted">No photos match these filters.</p>' : '<p class="muted">No photos yet.</p>';
  return `<h1>Library</h1>
<form method="post" action="/admin/photos" enctype="multipart/form-data" class="upload">${csrf}
<label>Upload photos <input type="file" name="files" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif" multiple required></label>
<p class="muted">JPEG, PNG, WebP or HEIC, up to 50 MB and 100 megapixels each.</p>
<label class="inline"><input type="checkbox" name="allow_duplicates"> Upload duplicates anyway</label>
<button type="submit">Upload</button></form>
${summary}
${filterBar}
${photos.length ? `<table><thead><tr><th></th><th>Photo</th><th>State</th><th>Post</th><th>Date taken (UTC)</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : empty}`;
}

export interface ComposerValues {
  caption: string;
  altText: string;
  decorative: boolean;
  visibility: string;
}

export function composerPage(
  photo: Photo,
  post: Post | null,
  session: Session,
  values: ComposerValues,
  errors: string[] = [],
  suggestions: { tag: string; album: string }[] = [],
): string {
  const csrf = `<input type="hidden" name="_csrf" value="${h(session.csrfToken)}">`;
  const preview = photo.derivatives
    ? `<img class="preview" src="${h(photo.derivatives.display.jpeg)}" alt="" width="${photo.derivatives.display.width}" height="${photo.derivatives.display.height}">`
    : "";
  const vis = (value: string, label: string) =>
    `<label class="inline"><input type="radio" name="visibility" value="${value}"${values.visibility === value ? " checked" : ""}> ${label}</label>`;
  return `<h1>${post ? "Edit post" : "Post photo"}</h1>
<p class="muted">${h(photo.filename)}</p>
${errors.length ? `<ul class="error" role="alert">${errors.map((e) => `<li>${h(e)}</li>`).join("")}</ul>` : ""}
${preview}
<form method="post" action="/admin/photos/${h(photo.id)}/post" class="composer">${csrf}
<label>Caption <span class="muted">(hashtags like #sunset become tags; up to ${MAX_CAPTION} characters)</span>
<textarea name="caption" rows="4" maxlength="${MAX_CAPTION}">${h(values.caption)}</textarea></label>
<label>Alt text <span class="muted">(describe the photo for people who cannot see it; up to ${MAX_ALT_TEXT} characters)</span>
<textarea name="alt_text" rows="2" maxlength="${MAX_ALT_TEXT}">${h(values.altText)}</textarea></label>
<label class="inline"><input type="checkbox" name="decorative"${values.decorative ? " checked" : ""}> This photo is decorative and needs no alt text</label>
${suggestions.length ? `<p class="muted suggest">Suggested ${suggestions.length === 1 ? "hashtag" : "hashtags"}: ${suggestions.map((s) => `<strong>#${h(s.tag)}</strong> (album “${h(s.album)}”)`).join(", ")}. Type ${suggestions.length === 1 ? "it" : "them"} into the caption to use ${suggestions.length === 1 ? "it" : "them"}.</p>` : ""}
<fieldset><legend>Visibility</legend>${vis("public", "Public: appears in the Stream")}${vis("unlisted", "Unlisted: reachable only by its link")}</fieldset>
<button type="submit" class="primary">${post ? "Save changes" : "Publish post"}</button>
<a href="/admin">Cancel</a>
</form>
${post ? `<form method="post" action="/admin/photos/${h(photo.id)}/post/delete" class="danger">${csrf}<button type="submit">Delete post (keeps the photo)</button></form>
<p><a href="/photos/${h(photo.id)}">View public page</a></p>` : ""}`;
}

export function deletePhotoPage(photo: Photo, post: Post | null, session: Session): string {
  const csrf = `<input type="hidden" name="_csrf" value="${h(session.csrfToken)}">`;
  return `<h1>Delete photo?</h1>
<p><strong>${h(photo.filename)}</strong> will be permanently deleted, including its original file and all generated versions. This cannot be undone.</p>
<ul>
${post ? `<li>Its ${post.visibility === "public" ? "public" : "unlisted"} post will be removed.</li>` : "<li>It has no post.</li>"}
<li>It will be removed from any albums.</li>
</ul>
<form method="post" action="/admin/photos/${h(photo.id)}/delete">${csrf}<input type="hidden" name="confirm" value="delete">
<button type="submit" class="danger-button">Delete permanently</button> <a href="/admin">Cancel</a></form>`;
}

export interface ProfileFormValues {
  displayName: string;
  bio: string;
  links: { label: string; url: string }[];
  discoverable: boolean;
  indexable: boolean;
}

export function profilePage(
  profile: Profile,
  handle: string,
  session: Session,
  values: ProfileFormValues,
  errors: string[] = [],
  notice?: string,
): string {
  const csrf = `<input type="hidden" name="_csrf" value="${h(session.csrfToken)}">`;
  const slots = Array.from({ length: MAX_LINKS }, (_, i) => {
    const link = values.links[i] ?? { label: "", url: "" };
    const saved = profile.links.find((l) => l.url === link.url && link.url !== "");
    const status = saved
      ? saved.verifiedAt !== null
        ? '<span class="state ready">Verified</span>'
        : saved.checkedAt !== null
          ? '<span class="state failed">Not verified</span>'
          : '<span class="state processing">Checking…</span>'
      : "";
    return `<div class="link-row"><label>Label <input name="link${i + 1}_label" value="${h(link.label)}" maxlength="${MAX_LINK_LABEL}"></label>
<label>Address <input name="link${i + 1}_url" value="${h(link.url)}" placeholder="https://"></label>${status}</div>`;
  }).join("");
  const image = (kind: "avatar" | "header", name: string | null, label: string) => `<fieldset><legend>${label}</legend>
${name ? `<img class="profile-img ${kind}" src="/media/${h(name)}" alt="">` : '<p class="muted">None set.</p>'}
<label>Upload a new one <input type="file" name="${kind}" accept="image/jpeg,image/png,image/webp"></label>
${name ? `<label class="inline"><input type="checkbox" name="remove_${kind}"> Remove</label>` : ""}</fieldset>`;
  return `<h1>Profile</h1>
<p class="muted">This is how you appear on the fediverse as <strong>${h(handle)}</strong>. Changes show up immediately on your profile page and in the actor document other servers read.</p>
${notice ? `<p class="notice" role="status">${h(notice)}</p>` : ""}
${errors.length ? `<ul class="error" role="alert">${errors.map((e) => `<li>${h(e)}</li>`).join("")}</ul>` : ""}
<form method="post" action="/admin/profile" enctype="multipart/form-data" class="composer">${csrf}
<label>Display name <input name="display_name" value="${h(values.displayName)}" maxlength="${MAX_DISPLAY_NAME}"></label>
<label>Bio <span class="muted">(plain text, up to ${MAX_BIO} characters)</span><textarea name="bio" rows="4" maxlength="${MAX_BIO}">${h(values.bio)}</textarea></label>
${image("avatar", profile.avatar, "Profile picture (cropped square)")}
${image("header", profile.header, "Header image (cropped 3:1)")}
<fieldset><legend>Links</legend>
<p class="muted">Up to ${MAX_LINKS}. A link is marked verified when its page links back to your profile with <code>rel="me"</code>.</p>${slots}</fieldset>
<label class="inline"><input type="checkbox" name="discoverable"${values.discoverable ? " checked" : ""}> Suggest my account to other people (discoverable)</label>
<label class="inline"><input type="checkbox" name="indexable"${values.indexable ? " checked" : ""}> Allow my public posts to be found by search (indexable)</label>
<button type="submit" class="primary">Save profile</button></form>
<form method="post" action="/admin/profile/verify">${csrf}<button type="submit">Check links again</button></form>`;
}

export function followersPage(followers: Follower[]): string {
  const rows = followers
    .map(
      (f) => `<tr><td>${h(f.name)}</td><td><a href="${h(f.actorId)}" rel="noopener noreferrer">${h(f.handle)}</a></td><td>${new Date(f.followedAt).toISOString().slice(0, 10)}</td></tr>`,
    )
    .join("");
  return `<h1>Followers</h1>
<p class="muted">${followers.length} ${followers.length === 1 ? "account follows" : "accounts follow"} you. New followers are accepted automatically.</p>
${followers.length ? `<table><thead><tr><th>Name</th><th>Account</th><th>Since</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="muted">No followers yet.</p>'}`;
}

export function identityPage(
  session: Session,
  view: { handle: string; actorUrl: string; alsoKnownAs: string[]; movedTo: string | null; retired: boolean },
  notices: string[] = [],
  errors: string[] = [],
): string {
  const csrf = `<input type="hidden" name="_csrf" value="${h(session.csrfToken)}">`;
  const moved = view.movedTo
    ? `<p class="notice">This account has <strong>moved</strong> to <a href="${h(view.movedTo)}" rel="noopener noreferrer">${h(view.movedTo)}</a>. It stays online so followers can find the way.</p>`
    : `<form method="post" action="/admin/identity/move" class="composer"><h2>Move to another account</h2>${csrf}
<p class="muted">First make the new account list this one as an alias (“also known as”) in its own settings: its alias must be <code>${h(view.actorUrl)}</code>. Followers who use Mastodon-compatible software then move over automatically. Photos and replies do not move.</p>
<label>Address of your new account <input type="url" name="target" placeholder="https://other.example/users/you" required></label>
<button type="submit" class="primary">Move to this account</button></form>`;
  return `<h1>Identity</h1>
${notices.map((m) => `<p class="notice" role="status">${h(m)}</p>`).join("")}
${errors.length ? `<ul class="error" role="alert">${errors.map((e) => `<li>${h(e)}</li>`).join("")}</ul>` : ""}
<p class="muted">These actions ask for your password again. Your Handle is <strong>${h(view.handle)}</strong>. Changing the site's domain name is a move to a new account; see the README.</p>
<form method="post" action="/admin/identity/aliases" class="composer"><h2>Moving in</h2>${csrf}
<label>Accounts that are also you <textarea name="aliases" rows="3" placeholder="https://old.example/users/you">${h(view.alsoKnownAs.join("\n"))}</textarea></label>
<p class="muted">One https address per line. Needed when you move <em>to</em> this account from an older one.</p>
<button type="submit" class="primary">Save aliases</button></form>
${moved}
<section class="composer"><h2>Followers</h2><p><a href="/admin/identity/followers.csv" download>Download followers (CSV)</a></p></section>
${
  view.retired
    ? '<p class="notice">This account has been retired.</p>'
    : `<form method="post" action="/admin/identity/retire" class="composer"><h2>Retire this account</h2>${csrf}
<p class="muted">Tells every follower that the account is deleted. The address then answers “gone” for good. This cannot be undone.</p>
<label>Type your Handle to confirm <input name="confirm" autocomplete="off" placeholder="${h(view.handle)}" required></label>
<button type="submit" class="danger-button">Retire this account</button></form>`
}`;
}
