import { escapeHtml as h } from "./html.js";
import type { Photo, UploadResult } from "./photos.js";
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
<link rel="stylesheet" href="/admin/static/admin.css"></head>`;

export function loginPage(error?: string): string {
  return `${head("Sign in")}<body class="login"><main>
<h1>Sign in</h1>
${error ? `<p class="error" role="alert">${h(error)}</p>` : ""}
<form method="post" action="/admin/login">
<label>Username <input name="username" autocomplete="username" required autofocus></label>
<label>Password <input name="password" type="password" autocomplete="current-password" required></label>
<button type="submit">Sign in</button>
</form></main></body></html>`;
}

export function adminLayout(
  title: string,
  active: Tab | "sessions",
  session: Session,
  body: string,
): string {
  const csrf = `<input type="hidden" name="_csrf" value="${h(session.csrfToken)}">`;
  return `${head(title)}<body><header>
<nav>${tabs
    .map((t) => `<a href="${t.href}"${t.key === active ? ' aria-current="page"' : ""}>${t.label}</a>`)
    .join("")}</nav>
<div class="account"><a href="/admin/sessions"${active === "sessions" ? ' aria-current="page"' : ""}>Sessions</a>
<form method="post" action="/admin/logout">${csrf}<button type="submit">Sign out</button></form></div>
</header><main>${body}</main></body></html>`;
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
header{display:flex;justify-content:space-between;align-items:center;padding:10px 24px;border-bottom:1px solid #eee}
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
.muted{color:#777}
.state{padding:1px 8px;border-radius:9px;background:#eee;font-size:13px}
.state.ready{background:#d9f2dc}.state.processing{background:#fff0c2}.state.failed{background:#fbd3d3}
td.thumb{width:60px}.upload{margin-bottom:16px}.rejected{color:#a00}
td form{display:flex;gap:6px;align-items:center}td input{width:auto}
`;

const STATE_LABEL = { processing: "Processing", ready: "Ready", failed: "Failed" } as const;

const takenInput = (ms: number) => new Date(ms).toISOString().slice(0, 16);

export function libraryPage(photos: Photo[], session: Session, results?: UploadResult[]): string {
  const csrf = `<input type="hidden" name="_csrf" value="${h(session.csrfToken)}">`;
  const summary = results
    ? `<section aria-label="Upload results"><h2>Upload results</h2><ul>${results
        .map(
          (r) =>
            `<li class="${r.status}">${h(r.filename)}: ${
              r.status === "accepted" ? "accepted, processing" : `rejected. ${h(r.reason ?? "")}`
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
<td><form method="post" action="/admin/photos/${h(p.id)}/taken-at">${csrf}<input type="datetime-local" name="taken_at" value="${takenInput(p.takenAt)}" aria-label="Date taken (UTC)"> <button type="submit">Save</button></form></td>
</tr>`,
    )
    .join("");
  return `<h1>Library</h1>
<form method="post" action="/admin/photos" enctype="multipart/form-data" class="upload">${csrf}
<label>Upload photos <input type="file" name="files" accept="image/jpeg,image/png,image/webp" multiple required></label>
<button type="submit">Upload</button></form>
${summary}
${photos.length ? `<table><thead><tr><th></th><th>Photo</th><th>State</th><th>Date taken (UTC)</th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="muted">No photos yet.</p>'}`;
}
