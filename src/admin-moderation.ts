import { randomBytes } from "node:crypto";
import type { Context, Hono } from "hono";
import type { AppContext } from "./app.js";
import { adminLayout } from "./admin-views.js";
import { listFollowers } from "./followers.js";
import { escapeHtml as h } from "./html.js";
import {
  addReply,
  allReplies,
  deleteReply,
  findReply,
  heldReplies,
  setReplyStatus,
  type ReplyRecord,
} from "./interactions.js";
import {
  addBlock,
  carefulMode,
  listBlocks,
  markInboxRead,
  normaliseDomain,
  isBlocked,
  recentMentions,
  removeBlock,
  setCarefulMode,
  unreadCount,
  unreadRefs,
  type BlockKind,
} from "./moderation.js";
import { getOwner } from "./owner.js";
import { verifyPassword } from "./password.js";
import { getProfile } from "./profile.js";
import { getPost } from "./posts-lookup.js";
import { recordTombstone } from "./posts.js";
import type { Session } from "./sessions.js";
import { clearFailures, recordFailure, retryAfter } from "./throttle.js";

type Env = { Variables: { session: Session } };

export const MAX_OWNER_REPLY = 500;

function safeReturn(value: unknown, fallback: string): string {
  return typeof value === "string" && /^\/admin(\/|$)/.test(value) && !value.includes("//") ? value : fallback;
}

export function registerModeration(admin: Hono<Env>, ctx: AppContext, wantsJson: (c: Context) => boolean): void {
  const { db, now } = ctx;
  const ourActor = () => `${ctx.origin}/users/${getOwner(db)!.fediverseName}`;
  const text = (v: unknown) => (typeof v === "string" ? v : "");

  const layout = (c: Context<Env>, title: string, body: string, active: "inbox" | "followers" = "inbox") =>
    adminLayout(title, active === "inbox" ? "inbox" : "followers", c.get("session"), body);

  // ---- views ----------------------------------------------------------------------------------

  const csrf = (s: Session) => `<input type="hidden" name="_csrf" value="${h(s.csrfToken)}">`;
  const ownHandle = () => `@${getOwner(db)!.fediverseName}@${ctx.hostname}`;

  function replyRow(r: ReplyRecord & { photoId?: string }, s: Session, returnTo: string): string {
    const own = r.actorId === ourActor();
    const hidden = (extra: string) =>
      `${csrf(s)}<input type="hidden" name="return_to" value="${h(returnTo)}"><input type="hidden" name="reply_id" value="${h(r.id)}">${extra}`;
    const action = (path: string, label: string, cls = "") =>
      `<form method="post" action="/admin/replies/${path}" class="inline-form">${hidden("")}<button type="submit"${cls ? ` class="${cls}"` : ""}>${label}</button></form>`;
    const host = (() => {
      try {
        return new URL(r.actorId).host;
      } catch {
        return "";
      }
    })();
    const moderation = own
      ? action("delete", "Delete")
      : `${r.status !== "visible" ? action("approve", r.status === "held" ? "Approve" : "Show again") : ""}
${r.status !== "hidden" ? action("hide", "Hide") : ""}${action("delete", "Delete")}
<form method="post" action="/admin/blocks/account" class="inline-form">${hidden(`<input type="hidden" name="actor_id" value="${h(r.actorId)}">`)}<button type="submit">Block account</button></form>
<form method="post" action="/admin/blocks/domain" class="inline-form block-domain">${hidden(`<input type="hidden" name="domain" value="${h(host)}"><input type="password" name="current_password" placeholder="Your password" autocomplete="current-password" required aria-label="Your password">`)}<button type="submit">Block ${h(host)}</button></form>`;
    const replyForm =
      !own && r.status === "visible"
        ? `<form method="post" action="/admin/replies/reply" class="reply-form">${hidden("")}<label>Reply as ${h(ownHandle())}<textarea name="text" rows="2" maxlength="${MAX_OWNER_REPLY}" required></textarea></label><button type="submit">Send reply</button></form>`
        : "";
    const status =
      r.status === "visible"
        ? '<span class="state ready">Shown</span>'
        : r.status === "held"
          ? '<span class="state processing">Held</span>'
          : '<span class="state failed">Hidden</span>';
    return `<article class="mod-reply" data-status="${r.status}">
<header><strong>${h(r.name)}</strong> <span class="muted">${h(own ? ownHandle() : r.handle)}</span> ${status}${own ? ' <span class="pill">you</span>' : ""}
${r.photoId ? `<a href="/photos/${h(r.photoId)}">on the photo</a>` : ""}</header>
${r.status === "held" && r.holdReason ? `<p class="reason">${h(r.holdReason)}</p>` : ""}
<div class="text">${h(r.content)}</div>
<div class="actions">${moderation}</div>${replyForm}
</article>`;
  }

  // ---- inbox ----------------------------------------------------------------------------------

  admin.get("/admin/inbox", (c) => {
    const unread = unreadCount(db);
    const newFollowers = unreadRefs(db, "follower");
    const newMentions = unreadRefs(db, "mention");
    const held = heldReplies(db);
    const followers = listFollowers(db).slice(0, 50);
    const mentions = recentMentions(db);
    const careful = carefulMode(db);
    const peek = c.req.query("peek") !== undefined;
    const session = c.get("session");

    const response = wantsJson(c)
      ? c.json({
          unread,
          carefulMode: careful,
          held: held.map((r) => ({ id: r.id, text: r.content, reason: r.holdReason ?? "", handle: r.handle, status: r.status })),
          followers: followers.map((f) => ({ actorId: f.actorId, handle: f.handle, unread: newFollowers.has(f.actorId) })),
          mentions: mentions.map((m) => ({ id: m.id, handle: m.handle, text: m.content, unread: newMentions.has(m.id) })),
        })
      : c.html(
          adminLayout(
            "Inbox",
            "inbox",
            session,
            `<h1>Inbox</h1>
<form method="post" action="/admin/inbox/careful-mode" class="careful">${csrf(session)}
<label class="inline"><input type="checkbox" name="careful_mode"${careful ? " checked" : ""}> Careful mode: hold every reply for my approval</label>
<button type="submit">Save</button>
<p class="muted">Replies are always held when the author's account is under 7 days old, when its age is not known, or when the reply has 3 or more links.</p></form>
<section><h2>Needs review (${held.length})</h2>
${held.length ? held.map((r) => replyRow(r, session, "/admin/inbox")).join("") : '<p class="muted">No replies are waiting.</p>'}</section>
<section><h2>Mentions</h2>
${mentions.length ? `<ul class="feed">${mentions.map((m) => `<li>${newMentions.has(m.id) ? '<span class="pill hold">new</span> ' : ""}<strong>${h(m.name)}</strong> <span class="muted">${h(m.handle)}</span> mentioned you${/^https?:\/\//.test(m.url) ? ` (<a href="${h(m.url)}" rel="nofollow noopener noreferrer">original</a>)` : ""}<div class="text">${h(m.content)}</div></li>`).join("")}</ul>` : '<p class="muted">Nobody has mentioned you.</p>'}</section>
<section><h2>Followers</h2>
${followers.length ? `<ul class="feed">${followers.map((f) => `<li>${newFollowers.has(f.actorId) ? '<span class="pill hold">new</span> ' : ""}<strong>${h(f.name)}</strong> <span class="muted">${h(f.handle)}</span> follows you</li>`).join("")}</ul>` : '<p class="muted">No followers yet.</p>'}</section>
<p><a href="/admin/replies">All replies</a> · <a href="/admin/blocks">Blocked accounts and domains</a></p>`,
          ),
        );
    if (!peek) markInboxRead(db, now());
    return response;
  });

  admin.post("/admin/inbox/careful-mode", async (c) => {
    const form = await c.req.parseBody({ all: true });
    setCarefulMode(db, form.careful_mode !== undefined);
    return c.redirect("/admin/inbox", 302);
  });

  // ---- replies --------------------------------------------------------------------------------

  admin.get("/admin/replies", (c) => {
    const all = allReplies(db);
    if (wantsJson(c)) {
      const ours = ourActor();
      return c.json({
        replies: all.map((r) => ({
          id: r.id,
          status: r.status,
          text: r.content,
          handle: r.handle,
          own: r.actorId === ours,
          reason: r.holdReason,
          photoId: r.photoId,
        })),
      });
    }
    const session = c.get("session");
    return c.html(
      adminLayout(
        "Replies",
        "inbox",
        session,
        `<h1>Replies</h1>
<p class="muted">Everything people have said in reply to your photos. Only <em>Shown</em> replies appear on the site.</p>
${all.length ? all.map((r) => replyRow(r, session, "/admin/replies")).join("") : '<p class="muted">No replies yet.</p>'}`,
      ),
    );
  });

  const reply = (id: unknown) => findReply(db, text(id));

  admin.post("/admin/replies/approve", async (c) => {
    const form = await c.req.parseBody({ all: true });
    if (!setReplyStatus(db, text(form.reply_id), "visible")) return c.text("No such reply.", 404);
    return c.redirect(safeReturn(form.return_to, "/admin/inbox"), 302);
  });

  admin.post("/admin/replies/hide", async (c) => {
    const form = await c.req.parseBody({ all: true });
    if (!setReplyStatus(db, text(form.reply_id), "hidden")) return c.text("No such reply.", 404);
    return c.redirect(safeReturn(form.return_to, "/admin/inbox"), 302);
  });

  admin.post("/admin/replies/delete", async (c) => {
    const form = await c.req.parseBody({ all: true });
    const removed = deleteReply(db, text(form.reply_id), null, now());
    if (!removed) return c.text("No such reply.", 404);
    if (removed.actorId === ourActor()) {
      recordTombstone(db, "post", removed.id.split("/").pop()!, now());
      await ctx.publisher.ownerReplyDeleted(removed, now());
    }
    return c.redirect(safeReturn(form.return_to, "/admin/replies"), 302);
  });

  admin.post("/admin/replies/reply", async (c) => {
    const form = await c.req.parseBody({ all: true });
    const parent = reply(form.reply_id);
    if (!parent) return c.text("No such reply.", 404);
    const body = text(form.text).replace(/\r\n?/g, "\n").trim();
    if (!body) return c.text("Write something first.", 400);
    if (body.length > MAX_OWNER_REPLY) return c.text(`A reply can be at most ${MAX_OWNER_REPLY} characters.`, 400);
    if (parent.status !== "visible") return c.text("Only replies shown on the site can be answered.", 409);
    if (isBlocked(db, parent.actorId)) return c.text("That account is blocked.", 409);
    const owner = getOwner(db)!;
    const id = randomBytes(9).toString("base64url");
    const noteId = `${ctx.origin}/posts/${id}`;
    const when = now();
    addReply(
      db,
      {
        id: noteId,
        postId: parent.postId,
        parentId: parent.id,
        actorId: ourActor(),
        handle: ownHandle(),
        name: getProfile(db).displayName || owner.fediverseName,
        url: `${ctx.origin}/photos/${getPost(db, parent.postId)?.photoId ?? ""}`,
        content: body,
        publishedAt: when,
        status: "visible",
        holdReason: null,
        inbox: parent.inbox,
        sharedInbox: parent.sharedInbox,
        toActor: parent.actorId,
      },
      when,
    );
    await ctx.publisher.ownerReplied(findReply(db, noteId)!);
    return c.redirect(safeReturn(form.return_to, "/admin/replies"), 302);
  });

  // ---- blocks ---------------------------------------------------------------------------------

  /** A domain block is a big hammer, so the owner proves it is them: the password is checked every time. */
  async function passwordOk(form: Record<string, unknown>): Promise<{ ok: true } | { ok: false; status: 403 | 429 }> {
    const keys = ["reauth:owner"];
    if (retryAfter(db, keys, now()) > 0) return { ok: false, status: 429 };
    const given = text(form.current_password);
    const owner = getOwner(db);
    if (!owner || !given || !(await verifyPassword(given, owner.passwordHash))) {
      recordFailure(db, keys, now());
      return { ok: false, status: 403 };
    }
    clearFailures(db, keys);
    return { ok: true };
  }

  admin.get("/admin/blocks", (c) => {
    const blocks = listBlocks(db);
    if (wantsJson(c)) return c.json({ blocks: blocks.map((b) => ({ kind: b.kind, value: b.value })) });
    const session = c.get("session");
    const rows = blocks
      .map(
        (b) => `<tr><td>${b.kind === "account" ? "Account" : "Domain"}</td><td>${h(b.value)}</td><td>${new Date(b.createdAt).toISOString().slice(0, 10)}</td>
<td><form method="post" action="/admin/blocks/remove">${csrf(session)}<input type="hidden" name="kind" value="${b.kind}"><input type="hidden" name="value" value="${h(b.value)}"><button type="submit">Unblock</button></form></td></tr>`,
      )
      .join("");
    return c.html(
      adminLayout(
        "Blocks",
        "inbox",
        session,
        `<h1>Blocked accounts and domains</h1>
<p class="muted">Blocked accounts cannot follow you, like, boost or reply, and nothing is sent to them. A blocked domain covers every account on that server and its subdomains.</p>
${blocks.length ? `<table><thead><tr><th>Type</th><th>Blocked</th><th>Since</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : '<p class="muted">Nothing is blocked.</p>'}
<form method="post" action="/admin/blocks/domain" class="composer">${csrf(session)}<h2>Block a domain</h2>
<label>Domain <input name="domain" placeholder="spam.example" required></label>
<label>Your password <input type="password" name="current_password" autocomplete="current-password" required></label>
<button type="submit" class="danger-button">Block domain</button></form>`,
      ),
    );
  });

  admin.post("/admin/blocks/account", async (c) => {
    const form = await c.req.parseBody({ all: true });
    const actor = text(form.actor_id);
    try {
      if (!/^https?:$/.test(new URL(actor).protocol)) throw new Error("scheme");
    } catch {
      return c.text("That is not an account address.", 400);
    }
    if (actor === ourActor()) return c.text("You cannot block yourself.", 400);
    addBlock(db, "account", actor, now());
    return c.redirect(safeReturn(form.return_to, "/admin/blocks"), 302);
  });

  admin.post("/admin/blocks/domain", async (c) => {
    const form = await c.req.parseBody({ all: true });
    const check = await passwordOk(form);
    if (!check.ok) {
      return c.text(check.status === 429 ? "Too many attempts. Wait a little." : "Your password is needed to block a domain.", check.status);
    }
    const domain = normaliseDomain(text(form.domain));
    if (!domain) return c.text("That is not a domain name.", 400);
    if (domain === ctx.hostname.toLowerCase()) return c.text("You cannot block your own site.", 400);
    addBlock(db, "domain", domain, now());
    return c.redirect(safeReturn(form.return_to, "/admin/blocks"), 302);
  });

  admin.post("/admin/blocks/remove", async (c) => {
    const form = await c.req.parseBody({ all: true });
    const kind = text(form.kind) as BlockKind;
    if (kind !== "account" && kind !== "domain") return c.text("Unknown block type.", 400);
    if (!removeBlock(db, kind, text(form.value))) return c.text("No such block.", 404);
    return c.redirect("/admin/blocks", 302);
  });
}
