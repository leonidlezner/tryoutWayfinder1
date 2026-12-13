import { timingSafeEqual } from "node:crypto";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context, Hono, MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppContext } from "./app.js";
import {
  ADMIN_CSS,
  ADMIN_CSS_ASSET,
  adminLayout,
  composerPage,
  deletePhotoPage,
  libraryPage,
  followersPage,
  accountPage,
  forgotPage,
  linkExpiredPage,
  loginPage,
  profilePage,
  identityPage,
  reauthPage,
  resetPage,
  sessionsPage,
  type Tab,
} from "./admin-views.js";
import { changeOwnerEmail, changeOwnerPassword, getOwner, validateEmail, validateOwnerPassword } from "./owner.js";
import { createReset, invalidateResets, resetIsValid } from "./resets.js";
import { filterPhotos, getPhoto, listPhotos, setTakenAt, type LibraryFilters, type Photo } from "./photos.js";
import { deletePost, getPostByPhoto, normalizePostInput, savePost, validatePostInput, type Post } from "./posts.js";
import { listAlbums, suggestedTags } from "./albums.js";
import { extractHashtags, normalizeTag } from "./tags.js";
import { backupStatus } from "./backup.js";
import { registerAlbums } from "./admin-albums.js";
import { listFollowers } from "./followers.js";
import { followersCsv, getIdentity, parseAliases, saveAliases } from "./identity.js";
import { registerModeration } from "./admin-moderation.js";
import { unreadCount } from "./moderation.js";
import { getNotifySettings, isFailing, saveNotifySettings } from "./notifications.js";
import { hashPassword, verifyPassword } from "./password.js";
import {
  getProfile,
  ProfileImageError,
  recordVerification,
  releaseDerivative,
  saveProfile,
  storeProfileImage,
  validateProfileInput,
  MAX_LINKS,
  type Profile,
} from "./profile.js";
import { verifyRelMe } from "./verify-links.js";
import { adminHeaders, isSameOrigin } from "./security.js";
import {
  confirmPassword,
  createSession,
  findSession,
  isFresh,
  listSessions,
  revokeAllSessions,
  revokeOtherSessions,
  revokeSession,
  SESSION_TTL_MS,
  type Session,
} from "./sessions.js";
import { clearFailures, recordFailure, retryAfter } from "./throttle.js";

export type Env = { Variables: { session: Session } };

const GENERIC_LOGIN_ERROR = "Invalid username or password.";

function csrfValid(expected: string, given: unknown): boolean {
  if (typeof given !== "string") return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function registerAdmin(app: Hono, ctx: AppContext): void {
  const { db, now } = ctx;
  const cookieName = ctx.cookieSecure ? "__Host-session" : "session";
  const admin = app as unknown as Hono<Env>;

  // Computed once so unknown usernames cost the same as a wrong password.
  const dummyHash = hashPassword("not-a-real-password");

  const clientIp = (c: Context): string => {
    if (ctx.trustProxy) {
      const forwarded = c.req.header("x-forwarded-for")?.split(",")[0]?.trim();
      if (forwarded) return forwarded;
    }
    try {
      return getConnInfo(c).remote.address ?? "unknown";
    } catch {
      return "unknown";
    }
  };

  admin.use("/admin", adminHeaders);
  admin.use("/admin/*", adminHeaders);

  admin.use("/admin/*", async (c, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method) && !isSameOrigin(c)) {
      return c.text("Cross-origin request blocked.", 403);
    }
    await next();
  });

  // Must run before anything reads the body, so an oversized upload is refused without being buffered.
  admin.use(
    "/admin/photos",
    bodyLimit({
      maxSize: ctx.maxRequestBytes,
      onError: (c) => c.json({ error: "The upload is too large for the server to accept." }, 413),
    }),
  );

  admin.get("/admin/static/admin.css", (c) =>
    c.body(ADMIN_CSS, 200, { "Content-Type": "text/css; charset=utf-8", "Cache-Control": ADMIN_CSS_ASSET.cacheControl(c.req.query("v")) }),
  );

  /** Only addresses inside the admin are ever followed after signing in. */
  const safeNext = (value: unknown): string | undefined =>
    typeof value === "string" && /^\/admin(\/|\?|$)/.test(value) && !value.includes("//") ? value : undefined;

  const loginOptions = (notice?: string, next?: string) => ({ resetAvailable: ctx.mailer !== null, notice, next });

  admin.get("/admin/login", (c) =>
    c.html(
      loginPage(
        undefined,
        loginOptions(
          c.req.query("reset") !== undefined ? "Your password was changed. Sign in with the new one." : undefined,
          safeNext(c.req.query("next")),
        ),
      ),
    ),
  );

  admin.post("/admin/login", async (c) => {
    const form = await c.req.parseBody();
    const next = safeNext(form.next);
    const username = typeof form.username === "string" ? form.username.trim() : "";
    const password = typeof form.password === "string" ? form.password : "";
    const ip = clientIp(c);
    const keys = [`ip:${ip}`, `user:${username.toLowerCase().slice(0, 64)}`];

    const wait = retryAfter(db, keys, now());
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      return c.html(loginPage("Too many attempts. Please wait and try again.", loginOptions(undefined, next)), 429);
    }

    const owner = getOwner(db);
    const matches = await verifyPassword(password, owner?.passwordHash ?? (await dummyHash));
    if (!owner || !matches || owner.username.toLowerCase() !== username.toLowerCase()) {
      recordFailure(db, keys, now());
      return c.html(loginPage(GENERIC_LOGIN_ERROR, loginOptions(undefined, next)), 401);
    }

    clearFailures(db, keys);
    const { token } = createSession(db, now(), {
      userAgent: c.req.header("user-agent") ?? "",
      ip,
    });
    setCookie(c, cookieName, token, {
      httpOnly: true,
      secure: ctx.cookieSecure,
      sameSite: "Lax",
      path: "/",
      maxAge: SESSION_TTL_MS / 1000,
    });
    return c.redirect(next ?? "/admin", 302);
  });

  const requireSession: MiddlewareHandler<Env> = async (c, next) => {
    const token = getCookie(c, cookieName);
    const session = token ? findSession(db, token, now()) : null;
    if (!session) {
      if (token) deleteCookie(c, cookieName, { path: "/", secure: ctx.cookieSecure });
      if (c.req.method === "GET" || c.req.method === "HEAD") {
        const url = new URL(c.req.url);
        const wanted = `${url.pathname}${url.search}`;
        return c.redirect(wanted === "/admin" ? "/admin/login" : `/admin/login?next=${encodeURIComponent(wanted)}`, 302);
      }
      return c.text("Not signed in.", 403);
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
      const form = await c.req.parseBody({ all: true });
      const given = Array.isArray(form._csrf) ? form._csrf[0] : form._csrf;
      if (!csrfValid(session.csrfToken, given)) return c.text("Invalid CSRF token.", 403);
    }
    session.unread = unreadCount(db);
    session.notifyFailing = isFailing(db);
    c.set("session", session);
    await next();
  };
  admin.use("/admin", requireSession);
  admin.use("/admin/*", async (c, next) => {
    const open = ["/admin/login", "/admin/forgot"];
    if (open.includes(c.req.path) || c.req.path.startsWith("/admin/static/") || c.req.path.startsWith("/admin/reset/")) {
      return next();
    }
    return requireSession(c, next);
  });

  const shell = (title: string, tab: Tab, body: string) => (c: Context<Env>) =>
    c.html(adminLayout(title, tab, c.get("session"), body));

  const wantsJson = (c: Context) => (c.req.header("accept") ?? "").includes("application/json");
  const postJson = (post: Post | null) =>
    post
      ? {
          id: post.id,
          caption: post.caption,
          altText: post.altText,
          decorative: post.decorative,
          visibility: post.visibility,
          postedAt: new Date(post.postedAt).toISOString(),
          tags: post.tags.map((t) => t.tag),
        }
      : null;
  const postsByPhoto = () => {
    const map = new Map<string, Post>();
    for (const p of listPhotos(db)) {
      const post = getPostByPhoto(db, p.id);
      if (post) map.set(p.id, post);
    }
    return map;
  };
  const filtersFrom = (c: Context): LibraryFilters => {
    const one = (name: string) => c.req.query(name) ?? "";
    return { q: one("q"), album: one("album"), tag: one("tag"), state: one("state"), posted: one("posted") };
  };
  const libraryHtml = (c: Context<Env>, results?: Parameters<typeof libraryPage>[2]) => {
    const session = c.get("session");
    const filters = filtersFrom(c);
    const albums = listAlbums(db).map((a) => ({ id: a.id, title: a.title }));
    return adminLayout(
      "Library",
      "library",
      session,
      libraryPage(filterPhotos(db, filters), session, results, postsByPhoto(), { filters, albums, total: listPhotos(db).length }),
    );
  };
  const photoJson = (p: Photo) => ({
    id: p.id,
    filename: p.filename,
    state: p.state,
    error: p.error,
    takenAt: new Date(p.takenAt).toISOString(),
    width: p.width,
    height: p.height,
    metadata: p.metadata,
    derivatives: p.derivatives,
    post: postJson(getPostByPhoto(db, p.id)),
  });

  admin.get("/admin", (c) => c.html(libraryHtml(c)));

  admin.get("/admin/photos", (c) =>
    wantsJson(c) ? c.json({ photos: filterPhotos(db, filtersFrom(c)).map(photoJson) }) : c.redirect("/admin", 302),
  );

  admin.post("/admin/photos", async (c) => {
    const form = await c.req.parseBody({ all: true });
    const entries = Array.isArray(form.files) ? form.files : form.files ? [form.files] : [];
    const files: { name: string; data: Buffer }[] = [];
    for (const entry of entries) {
      if (typeof entry === "string") continue;
      files.push({ name: entry.name || "upload", data: Buffer.from(await entry.arrayBuffer()) });
    }
    const allowDuplicates = ["on", "true", "1"].includes(String(form.allow_duplicates ?? ""));
    const results = await ctx.photos.upload(files, { allowDuplicates });
    if (wantsJson(c)) return c.json({ results });
    return c.html(libraryHtml(c, results));
  });

  const composerValues = (post: Post | null) => ({
    caption: post?.caption ?? "",
    altText: post?.altText ?? "",
    decorative: post?.decorative ?? false,
    visibility: post?.visibility ?? "public",
  });

  const suggestionsFor = (photoId: string, caption: string) => {
    const used = new Set(extractHashtags(caption).map((t) => t.tag));
    return suggestedTags(db, photoId).filter((s) => !used.has(normalizeTag(s.tag)));
  };

  admin.get("/admin/photos/:id/post", (c) => {
    const photo = getPhoto(db, c.req.param("id"));
    if (!photo) return c.text("No such photo.", 404);
    if (photo.state !== "ready") return c.text("Only Ready photos can be posted.", 409);
    const post = getPostByPhoto(db, photo.id);
    return c.html(adminLayout("Post photo", "library", c.get("session"), composerPage(photo, post, c.get("session"), composerValues(post), [], suggestionsFor(photo.id, composerValues(post).caption))));
  });

  admin.post("/admin/photos/:id/post", async (c) => {
    const photo = getPhoto(db, c.req.param("id"));
    if (!photo) return c.text("No such photo.", 404);
    if (photo.state !== "ready") return c.text("Only Ready photos can be posted.", 409);
    const form = await c.req.parseBody({ all: true });
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    const input = normalizePostInput({
      caption: text(form.caption),
      altText: text(form.alt_text),
      decorative: form.decorative !== undefined,
      visibility: text(form.visibility),
    });
    const errors = validatePostInput(input);
    const existing = getPostByPhoto(db, photo.id);
    if (errors.length) {
      const session = c.get("session");
      return c.html(
        adminLayout("Post photo", "library", session, composerPage(photo, existing, session, { ...input }, errors, suggestionsFor(photo.id, input.caption))),
        400,
      );
    }
    const saved = savePost(db, photo.id, input, now());
    await ctx.publisher.postSaved(saved, existing === null);
    return c.redirect("/admin", 302);
  });

  admin.post("/admin/photos/:id/post/delete", async (c) => {
    const removed = deletePost(db, c.req.param("id"), now());
    if (!removed) return c.text("No such post.", 404);
    await ctx.publisher.postDeleted(removed, now());
    return c.redirect("/admin", 302);
  });

  admin.get("/admin/photos/:id/delete", (c) => {
    const photo = getPhoto(db, c.req.param("id"));
    if (!photo) return c.text("No such photo.", 404);
    const session = c.get("session");
    return c.html(adminLayout("Delete photo", "library", session, deletePhotoPage(photo, getPostByPhoto(db, photo.id), session)));
  });

  admin.post("/admin/photos/:id/delete", async (c) => {
    const form = await c.req.parseBody({ all: true });
    if (form.confirm !== "delete") return c.text("Deleting a photo needs confirmation.", 400);
    if (!(await ctx.photos.delete(c.req.param("id")))) return c.text("No such photo.", 404);
    return c.redirect("/admin", 302);
  });

  // ---- Profile ---------------------------------------------------------------------------------
  const ownerHandle = () => {
    const owner = getOwner(db)!;
    return { handle: `@${owner.fediverseName}@${ctx.hostname}`, actorUrl: `${ctx.origin}/users/${owner.fediverseName}` };
  };
  const formValues = (p: Profile) => ({
    displayName: p.displayName,
    bio: p.bio,
    links: p.links.map((l) => ({ label: l.label, url: l.url })),
    discoverable: p.discoverable,
    indexable: p.indexable,
  });

  const verifyLink = (position: number) => {
    const link = getProfile(db).links.find((l) => l.position === position);
    if (!link) return;
    const { actorUrl } = ownerHandle();
    ctx.queue.push(async () => {
      const ok = await verifyRelMe(link.url, actorUrl, { allowPrivate: ctx.allowPrivateNetworks });
      recordVerification(db, position, link.url, ok, now());
    });
  };

  admin.use("/admin/profile", bodyLimit({ maxSize: 25 * 1024 * 1024, onError: (c) => c.text("The upload is too large.", 413) }));

  admin.get("/admin/profile", (c) => {
    const profile = getProfile(db);
    if (wantsJson(c)) {
      return c.json({
        profile: { displayName: profile.displayName, bio: profile.bio, discoverable: profile.discoverable, indexable: profile.indexable },
        links: profile.links.map((l) => ({
          label: l.label,
          url: l.url,
          verified: l.verifiedAt !== null,
          checked: l.checkedAt !== null,
        })),
      });
    }
    const session = c.get("session");
    return c.html(
      adminLayout("Profile", "profile", session, profilePage(profile, ownerHandle().handle, session, formValues(profile))),
    );
  });

  admin.post("/admin/profile", async (c) => {
    const form = await c.req.parseBody({ all: true });
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    const links: { label: string; url: string }[] = [];
    for (let i = 1; i <= MAX_LINKS; i++) {
      const label = text(form[`link${i}_label`]).trim();
      const url = text(form[`link${i}_url`]).trim();
      if (label || url) links.push({ label, url });
    }
    const input = {
      displayName: text(form.display_name).trim(),
      bio: text(form.bio).replace(/\r\n?/g, "\n").trim(),
      links,
      discoverable: form.discoverable !== undefined,
      indexable: form.indexable !== undefined,
    };
    const errors = validateProfileInput(input);
    const current = getProfile(db);

    const uploaded: Partial<Record<"avatar" | "header", string | null>> = {};
    const newFiles: string[] = [];
    for (const kind of ["avatar", "header"] as const) {
      const file = Array.isArray(form[kind]) ? form[kind][0] : form[kind];
      if (typeof file !== "string" && file && file.size > 0) {
        try {
          const name = await storeProfileImage(ctx.store, kind, Buffer.from(await file.arrayBuffer()));
          uploaded[kind] = name;
          newFiles.push(name);
        } catch (err) {
          if (!(err instanceof ProfileImageError)) throw err;
          errors.push(`${kind === "avatar" ? "Profile picture" : "Header image"}: ${err.message}`);
        }
      } else if (form[`remove_${kind}`] !== undefined) {
        uploaded[kind] = null;
      }
    }

    if (errors.length) {
      for (const name of newFiles) await releaseDerivative(db, ctx.store, name);
      const session = c.get("session");
      return c.html(
        adminLayout("Profile", "profile", session, profilePage(current, ownerHandle().handle, session, input, errors)),
        400,
      );
    }

    const { toVerify } = saveProfile(db, { ...input, ...uploaded }, now());
    if (uploaded.avatar !== undefined) await releaseDerivative(db, ctx.store, current.avatar);
    if (uploaded.header !== undefined) await releaseDerivative(db, ctx.store, current.header);
    for (const position of toVerify) verifyLink(position);
    await ctx.publisher.profileUpdated();
    return c.redirect("/admin/profile", 302);
  });

  admin.post("/admin/profile/verify", (c) => {
    for (const link of getProfile(db).links) verifyLink(link.position);
    return c.redirect("/admin/profile", 302);
  });

  admin.post("/admin/photos/:id/retry", (c) => {
    const outcome = ctx.photos.retry(c.req.param("id"));
    if (outcome === "missing") return c.text("No such photo.", 404);
    if (outcome === "not-failed") return c.text("Only Failed photos can be retried.", 409);
    return c.redirect("/admin", 302);
  });

  admin.post("/admin/photos/:id/taken-at", async (c) => {
    const form = await c.req.parseBody({ all: true });
    const value = typeof form.taken_at === "string" ? form.taken_at : "";
    const ms = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value) ? Date.parse(`${value}:00Z`) : NaN;
    if (Number.isNaN(ms)) return c.text("Enter a valid date and time.", 400);
    if (!setTakenAt(db, c.req.param("id"), ms)) return c.text("No such photo.", 404);
    return c.redirect("/admin", 302);
  });

  // ---- Forgotten password ----------------------------------------------------------------------

  admin.get("/admin/forgot", (c) => c.html(forgotPage(ctx.mailer !== null, false)));

  admin.post("/admin/forgot", async (c) => {
    if (!ctx.mailer) return c.html(forgotPage(false, false), 404);
    const form = await c.req.parseBody();
    const given = typeof form.email === "string" ? form.email.trim().toLowerCase() : "";
    const owner = getOwner(db);
    // The answer is the same whoever asks and whatever they type, so it reveals nothing about the owner.
    if (owner && given === owner.email.toLowerCase()) {
      const token = createReset(db, now());
      if (token) {
        const link = `${ctx.origin}/admin/reset/${token}`;
        const mailer = ctx.mailer;
        // Sent in the background so a slow mail server cannot be told apart from a wrong address.
        void mailer
          .send({
            to: owner.email,
            subject: `Reset your password for ${ctx.hostname}`,
            text: `Someone, hopefully you, asked to reset the owner password for ${ctx.hostname}.

Open this link within one hour to choose a new password:

${link}

The link works once. If you did not ask for this, ignore this email: your password stays as it is.
`,
          })
          .catch((err) => console.error("Could not send the password reset email:", err instanceof Error ? err.message : err));
      }
    }
    return c.html(forgotPage(true, true));
  });

  const resetResponse = (c: Context, body: string, status: 200 | 400 | 410 = 200) => {
    // The link carries a secret, so nothing may be revealed to other sites. "no-referrer" would be stricter but makes
    // browsers send "Origin: null" on the form post, which the same-origin check rightly refuses.
    c.header("Referrer-Policy", "same-origin");
    return c.html(body, status);
  };

  admin.get("/admin/reset/:token", (c) => {
    const token = c.req.param("token");
    return resetIsValid(db, token, now()) ? resetResponse(c, resetPage(token)) : resetResponse(c, linkExpiredPage(), 410);
  });

  admin.post("/admin/reset/:token", async (c) => {
    const token = c.req.param("token");
    if (!resetIsValid(db, token, now())) return resetResponse(c, linkExpiredPage(), 410);
    const owner = getOwner(db)!;
    const form = await c.req.parseBody();
    const password = typeof form.password === "string" ? form.password : "";
    const errors: string[] = [];
    if (password !== form.confirm) errors.push("The two passwords are not the same.");
    const problem = validateOwnerPassword(password, owner);
    if (problem) errors.push(problem);
    if (errors.length) return resetResponse(c, resetPage(token, errors), 400);
    await changeOwnerPassword(db, password, now());
    revokeAllSessions(db);
    return c.redirect("/admin/login?reset=1", 302);
  });

  // ---- Re-authentication -----------------------------------------------------------------------
  /** A guarded action calls this first: it redirects to the password prompt unless the password was confirmed in the last 5 minutes. */
  const requireFresh = (c: Context<Env>, next: string): Response | null =>
    isFresh(c.get("session"), now()) ? null : c.redirect(`/admin/reauth?next=${encodeURIComponent(next)}`, 303);

  /** Checks the owner's password, with the same escalating delay as signing in. */
  async function passwordMatches(given: string): Promise<"ok" | "wrong" | "throttled"> {
    const keys = ["reauth:owner"];
    if (retryAfter(db, keys, now()) > 0) return "throttled";
    const owner = getOwner(db);
    if (owner && given && (await verifyPassword(given, owner.passwordHash))) {
      clearFailures(db, keys);
      return "ok";
    }
    recordFailure(db, keys, now());
    return "wrong";
  }

  admin.get("/admin/reauth", (c) => c.html(reauthPage(c.get("session"), safeNext(c.req.query("next")) ?? "/admin")));

  admin.post("/admin/reauth", async (c) => {
    const form = await c.req.parseBody();
    const next = safeNext(form.next) ?? "/admin";
    const session = c.get("session");
    const result = await passwordMatches(typeof form.password === "string" ? form.password : "");
    if (result === "ok") {
      confirmPassword(db, session.id, now());
      return c.redirect(next, 302);
    }
    return c.html(
      reauthPage(session, next, result === "throttled" ? "Too many attempts. Please wait a moment." : "That is not your password."),
      result === "throttled" ? 429 : 403,
    );
  });

  // ---- Account settings ------------------------------------------------------------------------
  const backupView = () => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'last_backup_at'").get() as { value: string } | undefined;
    return backupStatus(row ? Number(row.value) : null, now());
  };
  const accountView = () => ({
    backup: backupView(),
    email: getOwner(db)!.email,
    emailConfigured: ctx.mailer !== null,
    notifications: getNotifySettings(db),
  });
  const accountHtml = (c: Context<Env>, notices: string[] = [], errors: string[] = [], status: 200 | 400 | 403 | 429 = 200) =>
    c.html(adminLayout("Account", "account", c.get("session"), accountPage(c.get("session"), accountView(), notices, errors)), status);

  admin.get("/admin/account", (c) => {
    if (wantsJson(c)) {
      const view = accountView();
      return c.json({ ...view, failing: ctx.mailer !== null && isFailing(db) });
    }
    return accountHtml(c, c.req.query("saved") === "notifications" ? ["Notification settings saved."] : []);
  });

  admin.post("/admin/account/notifications", async (c) => {
    const form = await c.req.parseBody({ all: true });
    const on = (name: string) => form[name] !== undefined;
    saveNotifySettings(
      db,
      { enabled: on("enabled"), followers: on("followers"), replies: on("replies"), mentions: on("mentions"), held: on("held") },
      now(),
    );
    return c.redirect("/admin/account?saved=notifications", 302);
  });

  admin.post("/admin/account/password", async (c) => {
    const form = await c.req.parseBody();
    const owner = getOwner(db)!;
    const check = await passwordMatches(typeof form.current_password === "string" ? form.current_password : "");
    if (check !== "ok") {
      return accountHtml(c, [], [check === "throttled" ? "Too many attempts. Please wait a moment." : "Your current password is not right."], check === "throttled" ? 429 : 403);
    }
    const password = typeof form.password === "string" ? form.password : "";
    const errors: string[] = [];
    if (password !== form.confirm) errors.push("The two new passwords are not the same.");
    const problem = validateOwnerPassword(password, owner);
    if (problem) errors.push(problem);
    if (errors.length) return accountHtml(c, [], errors, 400);
    await changeOwnerPassword(db, password, now());
    revokeOtherSessions(db, c.get("session").id);
    confirmPassword(db, c.get("session").id, now());
    return c.redirect("/admin/account", 302);
  });

  admin.post("/admin/account/email", async (c) => {
    const form = await c.req.parseBody();
    const check = await passwordMatches(typeof form.current_password === "string" ? form.current_password : "");
    if (check !== "ok") {
      return accountHtml(c, [], [check === "throttled" ? "Too many attempts. Please wait a moment." : "Your current password is not right."], check === "throttled" ? 429 : 403);
    }
    const email = typeof form.email === "string" ? form.email.trim() : "";
    const problem = validateEmail(email);
    if (problem) return accountHtml(c, [], [problem], 400);
    changeOwnerEmail(db, email, now());
    confirmPassword(db, c.get("session").id, now());
    return c.redirect("/admin/account", 302);
  });

  registerModeration(admin, ctx, wantsJson, requireFresh);
  registerAlbums(admin, ctx, wantsJson);

  admin.get("/admin/followers", (c) => {
    const followers = listFollowers(db);
    if (wantsJson(c)) {
      return c.json({
        followers: followers.map((f) => ({
          actorId: f.actorId,
          handle: f.handle,
          name: f.name,
          followedAt: new Date(f.followedAt).toISOString(),
        })),
      });
    }
    const session = c.get("session");
    return c.html(adminLayout("Followers", "followers", session, followersPage(followers)));
  });

  // ---- Identity: moving in, moving out, retiring, exporting followers --------------------------
  const identityView = () => {
    const owner = getOwner(db)!;
    return {
      handle: `@${owner.fediverseName}@${ctx.hostname}`,
      actorUrl: `${ctx.origin}/users/${owner.fediverseName}`,
      ...getIdentity(db),
    };
  };
  const identityHtml = (c: Context<Env>, notices: string[] = [], errors: string[] = [], status: 200 | 400 = 200) =>
    c.html(adminLayout("Identity", "identity", c.get("session"), identityPage(c.get("session"), identityView(), notices, errors)), status);

  admin.get("/admin/identity", (c) => {
    if (wantsJson(c)) {
      const { alsoKnownAs, movedTo, retired } = getIdentity(db);
      return c.json({ alsoKnownAs, movedTo, retired });
    }
    return identityHtml(c, c.req.query("done") ? [c.req.query("done")!] : []);
  });

  admin.get("/admin/identity/followers.csv", (c) => {
    const stale = requireFresh(c, "/admin/identity");
    if (stale) return stale;
    return c.body(followersCsv(listFollowers(db)), 200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="followers.csv"',
      "Cache-Control": "no-store",
    });
  });

  admin.post("/admin/identity/aliases", async (c) => {
    const stale = requireFresh(c, "/admin/identity");
    if (stale) return stale;
    const form = await c.req.parseBody();
    const parsed = parseAliases(typeof form.aliases === "string" ? form.aliases : "");
    if ("error" in parsed) return identityHtml(c, [], [parsed.error], 400);
    saveAliases(db, parsed.aliases);
    return c.redirect("/admin/identity?done=Aliases%20saved.", 302);
  });

  admin.post("/admin/identity/move", async (c) => {
    const stale = requireFresh(c, "/admin/identity");
    if (stale) return stale;
    if (getIdentity(db).movedTo || getIdentity(db).retired) return identityHtml(c, [], ["This account has already moved or been retired."], 400);
    const form = await c.req.parseBody();
    const target = typeof form.target === "string" ? form.target.trim() : "";
    if (!/^https:\/\/|^http:\/\//.test(target)) return identityHtml(c, [], ["Enter the full address of your new account."], 400);
    const result = await ctx.publisher.moveTo(target);
    if (result === "unreachable") return identityHtml(c, [], ["Could not reach that account. Check the address and try again."], 400);
    if (result === "not-an-alias") {
      return identityHtml(c, [], ["That account does not list this one as an alias (“also known as”) yet. Add it in the new account's settings first."], 400);
    }
    return c.redirect("/admin/identity?done=Your%20account%20has%20moved.", 302);
  });

  admin.post("/admin/identity/retire", async (c) => {
    const stale = requireFresh(c, "/admin/identity");
    if (stale) return stale;
    const form = await c.req.parseBody();
    const typed = typeof form.confirm === "string" ? form.confirm.trim() : "";
    if (typed !== identityView().handle) return identityHtml(c, [], ["Type your Handle exactly to confirm."], 400);
    await ctx.publisher.retire();
    return c.redirect("/admin/identity?done=This%20account%20has%20been%20retired.", 302);
  });

  admin.get("/admin/sessions", (c) => {
    const session = c.get("session");
    return c.html(adminLayout("Sessions", "sessions", session, sessionsPage(listSessions(db, now()), session)));
  });

  admin.post("/admin/sessions/revoke", async (c) => {
    const form = await c.req.parseBody();
    if (typeof form.session_id === "string") revokeSession(db, form.session_id);
    return c.redirect("/admin/sessions", 302);
  });

  admin.post("/admin/logout", (c) => {
    revokeSession(db, c.get("session").id);
    deleteCookie(c, cookieName, { path: "/", secure: ctx.cookieSecure });
    return c.redirect("/admin/login", 302);
  });

  admin.post("/admin/logout-all", (c) => {
    revokeAllSessions(db);
    deleteCookie(c, cookieName, { path: "/", secure: ctx.cookieSecure });
    return c.redirect("/admin/login", 302);
  });
}
