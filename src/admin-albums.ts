import type { Context, Hono } from "hono";
import type { AppContext } from "./app.js";
import { adminLayout } from "./admin-views.js";
import {
  addPhotos,
  coverOf,
  createAlbum,
  deleteAlbum,
  getAlbum,
  listAlbums,
  members,
  movePhoto,
  MAX_DESCRIPTION,
  MAX_TITLE,
  removePhoto,
  resetOrder,
  setOrder,
  updateAlbum,
  validateAlbumText,
  type Album,
} from "./albums.js";
import { escapeHtml as h } from "./html.js";
import { getPhoto, listPhotos, type Photo } from "./photos.js";
import type { Session } from "./sessions.js";

type Env = { Variables: { session: Session } };

const text = (v: unknown) => (typeof v === "string" ? v : "");
const thumb = (p: Photo) =>
  p.derivatives ? `<img class="thumb" src="${h(p.derivatives.thumb.jpeg)}" alt="" width="64" height="64" loading="lazy">` : "";

function listPage(session: Session, albums: { album: Album; count: number }[], values: { title: string; description: string }, errors: string[]): string {
  const csrf = `<input type="hidden" name="_csrf" value="${h(session.csrfToken)}">`;
  return `<h1>Albums</h1>
${errors.length ? `<ul class="error" role="alert">${errors.map((e) => `<li>${h(e)}</li>`).join("")}</ul>` : ""}
${
  albums.length
    ? `<ul class="feed">${albums.map(({ album, count }) => `<li><a href="/admin/albums/${h(album.id)}">${h(album.title)}</a> <span class="muted">${count} ${count === 1 ? "photo" : "photos"} · /albums/${h(album.slug)}</span></li>`).join("")}</ul>`
    : '<p class="muted">No albums yet.</p>'
}
<form method="post" action="/admin/albums" class="composer"><h2>New album</h2>${csrf}
<label>Title <input name="title" maxlength="${MAX_TITLE}" value="${h(values.title)}" required></label>
<label>Description <span class="muted">(optional)</span> <textarea name="description" rows="2" maxlength="${MAX_DESCRIPTION}">${h(values.description)}</textarea></label>
<button type="submit" class="primary">Create album</button></form>`;
}

function editPage(
  session: Session,
  album: Album,
  memberPhotos: Photo[],
  cover: string | null,
  others: Photo[],
  notices: string[],
  errors: string[],
  values: { title: string; description: string; slug: string; defaultTag: string; cover: string },
): string {
  const csrf = `<input type="hidden" name="_csrf" value="${h(session.csrfToken)}">`;
  const base = `/admin/albums/${h(album.id)}`;
  const rows = memberPhotos
    .map(
      (p) => `<li class="member" data-photo="${h(p.id)}">${thumb(p)} <span>${h(p.filename)}${cover === p.id ? ' <span class="pill">cover</span>' : ""}</span>
<form method="post" action="${base}/photos/${h(p.id)}/move">${csrf}<input type="hidden" name="direction" value="up"><button type="submit">Move up</button></form>
<form method="post" action="${base}/photos/${h(p.id)}/move">${csrf}<input type="hidden" name="direction" value="down"><button type="submit">Move down</button></form>
<form method="post" action="${base}/photos/${h(p.id)}/remove">${csrf}<button type="submit">Remove</button></form></li>`,
    )
    .join("");
  const choices = others
    .map((p) => `<label class="inline pick"><input type="checkbox" name="photo_ids" value="${h(p.id)}"> ${thumb(p)} ${h(p.filename)}</label>`)
    .join("");
  return `<h1>${h(album.title)}</h1>
<p><a href="/admin/albums">All albums</a> · <a href="/albums/${h(album.slug)}">View public page</a></p>
${notices.map((m) => `<p class="notice" role="status">${h(m)}</p>`).join("")}
${errors.length ? `<ul class="error" role="alert">${errors.map((e) => `<li>${h(e)}</li>`).join("")}</ul>` : ""}
<form method="post" action="${base}" class="composer"><h2>Details</h2>${csrf}
<label>Title <input name="title" maxlength="${MAX_TITLE}" value="${h(values.title)}" required></label>
<label>Description <textarea name="description" rows="2" maxlength="${MAX_DESCRIPTION}">${h(values.description)}</textarea></label>
<label>Address (slug) <span class="muted">/albums/…; old addresses keep working</span> <input name="slug" value="${h(values.slug)}" required></label>
<label>Default hashtag <span class="muted">(suggested when posting a photo from this album)</span> <input name="default_tag" value="${h(values.defaultTag)}" placeholder="#holiday"></label>
<label>Cover <select name="cover"><option value="">First photo</option>${memberPhotos.map((p) => `<option value="${h(p.id)}"${values.cover === p.id ? " selected" : ""}>${h(p.filename)}</option>`).join("")}</select></label>
<button type="submit" class="primary">Save album</button></form>
<section><h2>Photos</h2>
<p class="muted">${album.manualOrder ? "Ordered by hand." : "Ordered by date taken."}</p>
${album.manualOrder ? `<form method="post" action="${base}/order/reset">${csrf}<button type="submit">Back to date order</button></form>` : ""}
${rows ? `<ol class="members">${rows}</ol>` : '<p class="muted">No photos in this album yet.</p>'}</section>
<form method="post" action="${base}/photos" class="composer"><h2>Add photos</h2>${csrf}
${choices ? `<div class="picks">${choices}</div><button type="submit" class="primary">Add selected photos</button>` : '<p class="muted">Every photo in the library is already in this album.</p>'}</form>
<form method="post" action="${base}/delete" class="danger">${csrf}<button type="submit" class="danger-button">Delete album</button> <span class="muted">The photos stay in the library.</span></form>`;
}

export function registerAlbums(admin: Hono<Env>, ctx: AppContext, wantsJson: (c: Context) => boolean): void {
  const { db, now } = ctx;
  const layout = (c: Context<Env>, title: string, body: string) => adminLayout(title, "albums", c.get("session"), body);

  const photosOf = (album: Album) => members(db, album.id).flatMap((id) => getPhoto(db, id) ?? []);
  const view = (c: Context<Env>, album: Album, notices: string[] = [], errors: string[] = [], values?: Parameters<typeof editPage>[7], status: 200 | 400 = 200) => {
    const inAlbum = new Set(members(db, album.id));
    return c.html(
      layout(
        c,
        album.title,
        editPage(
          c.get("session"),
          album,
          photosOf(album),
          coverOf(db, album),
          listPhotos(db).filter((p) => !inAlbum.has(p.id)),
          notices,
          errors,
          values ?? { title: album.title, description: album.description, slug: album.slug, defaultTag: album.defaultTag, cover: album.coverPhotoId ?? "" },
        ),
      ),
      status,
    );
  };
  const find = (c: Context) => getAlbum(db, c.req.param("id") ?? "");

  admin.get("/admin/albums", (c) => {
    const albums = listAlbums(db).map((album) => ({ album, count: members(db, album.id).length }));
    if (wantsJson(c)) {
      return c.json({ albums: albums.map(({ album, count }) => ({ id: album.id, slug: album.slug, title: album.title, photoCount: count })) });
    }
    return c.html(layout(c, "Albums", listPage(c.get("session"), albums, { title: "", description: "" }, [])));
  });

  admin.post("/admin/albums", async (c) => {
    const form = await c.req.parseBody();
    const title = text(form.title).trim();
    const description = text(form.description).trim();
    const errors = validateAlbumText(title, description);
    if (errors.length) {
      const albums = listAlbums(db).map((album) => ({ album, count: members(db, album.id).length }));
      return c.html(layout(c, "Albums", listPage(c.get("session"), albums, { title, description }, errors)), 400);
    }
    return c.redirect(`/admin/albums/${createAlbum(db, { title, description }, now()).id}`, 302);
  });

  admin.get("/admin/albums/:id", (c) => {
    const album = find(c);
    if (!album) return c.text("No such album.", 404);
    if (wantsJson(c)) {
      return c.json({
        id: album.id,
        slug: album.slug,
        title: album.title,
        description: album.description,
        defaultTag: album.defaultTag,
        cover: coverOf(db, album),
        manualOrder: album.manualOrder,
        photos: members(db, album.id).map((id) => ({ id })),
      });
    }
    return view(c, album, c.req.query("saved") ? ["Album saved."] : []);
  });

  admin.post("/admin/albums/:id", async (c) => {
    const album = find(c);
    if (!album) return c.text("No such album.", 404);
    const form = await c.req.parseBody();
    const values = {
      title: text(form.title).trim(),
      description: text(form.description).trim(),
      slug: text(form.slug).trim(),
      defaultTag: text(form.default_tag).trim(),
      cover: text(form.cover).trim(),
    };
    const errors = updateAlbum(db, album.id, values, now());
    if (errors.length) return view(c, album, [], errors, values, 400);
    return c.redirect(`/admin/albums/${album.id}?saved=1`, 302);
  });

  admin.post("/admin/albums/:id/photos", async (c) => {
    const album = find(c);
    if (!album) return c.text("No such album.", 404);
    const form = await c.req.parseBody({ all: true });
    const raw = ([] as unknown[]).concat(form.photo_ids ?? []).flatMap((v) => text(v).split(","));
    addPhotos(db, album.id, raw.map((s) => s.trim()).filter(Boolean));
    return c.redirect(`/admin/albums/${album.id}`, 302);
  });

  admin.post("/admin/albums/:id/photos/:photoId/remove", (c) => {
    const album = find(c);
    if (!album) return c.text("No such album.", 404);
    removePhoto(db, album.id, c.req.param("photoId"));
    return c.redirect(`/admin/albums/${album.id}`, 302);
  });

  admin.post("/admin/albums/:id/photos/:photoId/move", async (c) => {
    const album = find(c);
    if (!album) return c.text("No such album.", 404);
    const form = await c.req.parseBody();
    const direction = text(form.direction);
    if (direction !== "up" && direction !== "down") return c.text("Direction must be up or down.", 400);
    movePhoto(db, album.id, c.req.param("photoId"), direction);
    return c.redirect(`/admin/albums/${album.id}`, 302);
  });

  admin.post("/admin/albums/:id/order", async (c) => {
    const album = find(c);
    if (!album) return c.text("No such album.", 404);
    const form = await c.req.parseBody();
    setOrder(db, album.id, text(form.order).split(",").map((s) => s.trim()).filter(Boolean));
    return c.redirect(`/admin/albums/${album.id}`, 302);
  });

  admin.post("/admin/albums/:id/order/reset", (c) => {
    const album = find(c);
    if (!album) return c.text("No such album.", 404);
    resetOrder(db, album.id);
    return c.redirect(`/admin/albums/${album.id}`, 302);
  });

  admin.post("/admin/albums/:id/delete", (c) => {
    if (!deleteAlbum(db, c.req.param("id") ?? "")) return c.text("No such album.", 404);
    return c.redirect("/admin/albums", 302);
  });
}
