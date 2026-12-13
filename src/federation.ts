import {
  createFederation,
  type Context,
  type Federation,
} from "@fedify/fedify";
import { SqliteKvStore, SqliteMessageQueue } from "@fedify/sqlite";
import {
  Accept,
  Announce,
  Article,
  Create,
  Delete,
  Endpoints,
  Follow,
  Hashtag,
  Image,
  Like,
  Mention,
  Note,
  Person,
  PropertyValue,
  PUBLIC_COLLECTION,
  Tombstone,
  Undo,
  Update,
} from "@fedify/vocab";
import { Temporal } from "temporal-polyfill";
import type { DatabaseSync } from "node:sqlite";
import { escapeHtml } from "./html.js";
import { countFollowers, listFollowers, removeFollower, upsertFollower } from "./followers.js";
import {
  addInboxItem,
  addMention,
  carefulMode,
  holdReason,
  isBlocked,
  removeMention,
} from "./moderation.js";
import { ensureActorKeyPairs } from "./keys.js";
import { getOwner } from "./owner.js";
import { getPhoto } from "./photos.js";
import {
  addReaction,
  addReply,
  deleteReply,
  findReply,
  forgetActor,
  removeReaction,
  updateReply,
} from "./interactions.js";
import { getPostById, isTombstoned, tombstonedAt } from "./posts.js";
import { htmlToText } from "./text.js";
import { bioToHtml, getProfile } from "./profile.js";
import { captionToHtml } from "./tags.js";
import { getIdentity } from "./identity.js";

export interface FederationDeps {
  db: DatabaseSync;
  origin: string;
  now: () => number;
  /** Let delivery and remote lookups reach private addresses. Tests only. */
  allowPrivateAddress?: boolean;
  /** How often the delivery queue looks for work, in milliseconds. */
  queuePollMs?: number;
}

const instant = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms);

export interface SiteFederation {
  federation: Federation<void>;
  /** The ActivityPub Note for a Post, or null if there is none. */
  buildNote(ctx: Context<void>, postId: string): Note | null;
  /** The ActivityPub actor for the owner, or null if the identifier is not the owner. */
  buildActor(ctx: Context<void>, identifier: string): Promise<Person | null>;
  /** The Note for one of the owner's own replies, by the last path segment of its id. */
  buildOwnerReply(ctx: Context<void>, id: string): Note | null;
}

export function createSiteFederation(deps: FederationDeps): SiteFederation {
  const { db, origin, now } = deps;
  const federation = createFederation<void>({
    kv: new SqliteKvStore(db),
    queue: new SqliteMessageQueue(db, { pollInterval: { milliseconds: deps.queuePollMs ?? 1000 } }),
    // The server starts the queue worker itself, so it can stop it cleanly on shutdown.
    manuallyStartQueue: true,
    origin,
    allowPrivateAddress: deps.allowPrivateAddress ?? false,
    // The signature scheme every fediverse server understands.
    firstKnock: "draft-cavage-http-signatures-12",
  });
  const mediaUrl = (name: string) => new URL(`/media/${name}`, origin);

  const ownerFor = (identifier: string) => {
    const owner = getOwner(db);
    return owner && owner.fediverseName === identifier ? owner : null;
  };

  async function buildActor(ctx: Context<void>, identifier: string): Promise<Person | null> {
      const owner = ownerFor(identifier);
      if (!owner) return null;
      const profile = getProfile(db);
      const identity = getIdentity(db);
      const keys = await ctx.getActorKeyPairs(identifier);
      return new Person({
        id: ctx.getActorUri(identifier),
        preferredUsername: owner.fediverseName,
        name: profile.displayName || owner.fediverseName,
        summary: bioToHtml(profile.bio) || null,
        url: ctx.getActorUri(identifier),
        inbox: ctx.getInboxUri(identifier),
        endpoints: new Endpoints({ sharedInbox: ctx.getInboxUri() }),
        followers: ctx.getFollowersUri(identifier),
        manuallyApprovesFollowers: false,
        aliases: identity.alsoKnownAs.map((a) => new URL(a)),
        successor: identity.movedTo ? new URL(identity.movedTo) : null,
        discoverable: profile.discoverable,
        indexable: profile.indexable,
        icon: profile.avatar ? new Image({ url: mediaUrl(profile.avatar), mediaType: "image/jpeg" }) : null,
        image: profile.header ? new Image({ url: mediaUrl(profile.header), mediaType: "image/jpeg" }) : null,
        attachments: profile.links.map(
          (l) =>
            new PropertyValue({
              name: l.label,
              value: `<a href="${escapeHtml(l.url)}" rel="me nofollow noopener noreferrer" target="_blank">${escapeHtml(
                l.url.replace(/^https?:\/\//, ""),
              )}</a>`,
            }),
        ),
        published: instant(ownerCreatedAt(db)),
        publicKey: keys[0]?.cryptographicKey,
        assertionMethods: keys.map((k) => k.multikey),
      });
  }

  federation
    .setActorDispatcher("/users/{identifier}", (ctx, identifier) => buildActor(ctx, identifier))
    .setKeyPairsDispatcher(async () => ensureActorKeyPairs(db, now));

  federation
    .setInboxListeners("/users/{identifier}/inbox", "/inbox")
    .on(Follow, async (ctx, follow) => {
      if (follow.id == null || follow.objectId == null || isBlocked(db, follow.actorId)) return;
      const target = ctx.parseUri(follow.objectId);
      if (target?.type !== "actor" || !ownerFor(target.identifier)) return;
      const remote = await follow.getActor(ctx);
      if (remote?.id == null || remote.inboxId == null || isBlocked(db, remote.id)) return;
      const isNew = !listFollowers(db).some((x) => x.actorId === remote.id!.href);
      const name = remote.preferredUsername?.toString() ?? remote.id.pathname.split("/").filter(Boolean).pop() ?? "";
      upsertFollower(
        db,
        {
          actorId: remote.id.href,
          handle: `@${name}@${remote.id.host}`,
          name: remote.name?.toString() || name,
          inbox: remote.inboxId.href,
          sharedInbox: remote.endpoints?.sharedInbox?.href ?? null,
          followId: follow.id.href,
        },
        now(),
      );
      if (isNew) addInboxItem(db, "follower", remote.id.href, now());
      await ctx.sendActivity(
        { identifier: target.identifier },
        remote,
        new Accept({
          id: new URL(`#accepts/${encodeURIComponent(follow.id.href)}`, ctx.getActorUri(target.identifier)),
          actor: ctx.getActorUri(target.identifier),
          object: follow,
        }),
      );
    })
    .on(Undo, async (ctx, undo) => {
      const object = await undo.getObject(ctx);
      if (undo.actorId == null) return;
      if (object instanceof Follow) removeFollower(db, undo.actorId.href);
      else if (object instanceof Like || object instanceof Announce) {
        const target = ownPost(ctx, object.objectId);
        if (target) removeReaction(db, target, undo.actorId.href, object instanceof Like ? "like" : "boost");
      }
    })
    .on(Like, (ctx, like) => react(ctx, like, "like"))
    .on(Announce, (ctx, announce) => react(ctx, announce, "boost"))
    .on(Create, async (ctx, create) => {
      if (isBlocked(db, create.actorId)) return;
      const note = await create.getObject(ctx);
      if (!(note instanceof Note || note instanceof Article) || !authentic(create.actorId, note)) return;
      if (isTombstoned(db, "reply", note.id!.href)) return;
      const target = replyTarget(ctx, note.replyTargetId);
      const owner = getOwner(db);
      if (!owner) return;
      const html = String(note.content ?? "");
      const text = htmlToText(html);
      if (!text) return;
      const who = await describe(create.actorId!, () => create.getActor(ctx));
      const published = note.published ? Number(note.published.epochMilliseconds) : now();

      if (!target) {
        // Not an answer to anything of ours. If it names us it goes to the owner's inbox, and only there.
        const ours = ctx.getActorUri(owner.fediverseName);
        const audience = [...create.toIds, ...create.ccIds, ...note.toIds, ...note.ccIds];
        let mentioned = audience.some((u) => u.href === ours.href);
        for await (const tag of note.getTags(ctx)) {
          if (tag instanceof Mention && tag.href?.href === ours.href) mentioned = true;
        }
        if (mentioned) {
          addMention(db, {
            id: note.id!.href,
            actorId: create.actorId!.href,
            handle: who.handle,
            name: who.name,
            url: linkOf(note),
            content: text,
            createdAt: now(),
          });
        }
        return;
      }

      // Only replies anyone could read are kept: Public (to) or Unlisted (cc). Followers-only and direct are dropped.
      const audience = [...create.toIds, ...create.ccIds, ...note.toIds, ...note.ccIds];
      if (!audience.some((u) => u.href === PUBLIC_COLLECTION.href)) return;
      if (target.reply && target.reply.postId !== target.postId) return;
      const reason = holdReason({ carefulMode: carefulMode(db), accountPublishedAt: who.publishedAt, now: now(), html });
      const added = addReply(
        db,
        {
          id: note.id!.href,
          postId: target.postId,
          parentId: target.reply?.id ?? null,
          actorId: create.actorId!.href,
          handle: who.handle,
          name: who.name,
          url: linkOf(note),
          content: text,
          publishedAt: Math.min(published, now()),
          status: reason ? "held" : "visible",
          holdReason: reason,
          inbox: who.inbox,
          sharedInbox: who.sharedInbox,
          toActor: null,
        },
        now(),
      );
      if (added && reason) addInboxItem(db, "held_reply", note.id!.href, now());
    })
    .on(Update, async (ctx, update) => {
      if (isBlocked(db, update.actorId)) return;
      const note = await update.getObject(ctx);
      if (!(note instanceof Note || note instanceof Article) || !authentic(update.actorId, note)) return;
      const existing = findReply(db, note.id!.href);
      if (!existing || existing.actorId !== update.actorId!.href) return;
      const text = htmlToText(String(note.content ?? ""));
      if (text) updateReply(db, existing.id, existing.actorId, text, existing.name);
    })
    .on(Delete, (ctx, del) => {
      if (del.actorId == null || del.objectId == null) return;
      if (del.actorId.href === del.objectId.href) {
        // A remote account that deleted itself no longer follows, likes or replies to anything.
        removeFollower(db, del.actorId.href);
        forgetActor(db, del.actorId.href);
        return;
      }
      deleteReply(db, del.objectId.href, del.actorId.href, now());
      removeMention(db, del.objectId.href, del.actorId.href);
    });

  /** The Post a URL refers to, if it is one of ours. */
  function ownPost(ctx: { parseUri: Context<void>["parseUri"] }, id: URL | null): string | null {
    if (!id) return null;
    const parsed = ctx.parseUri(id);
    if (parsed?.type !== "object" || parsed.class !== Note) return null;
    const postId = parsed.values.id;
    return postId && getPostById(db, postId) ? postId : null;
  }

  /** What a reply answers: one of our Posts, or a reply we already hold. */
  function replyTarget(ctx: { parseUri: Context<void>["parseUri"] }, id: URL | null) {
    if (!id) return null;
    const postId = ownPost(ctx, id);
    if (postId) return { postId, reply: null };
    const reply = findReply(db, id.href);
    return reply ? { postId: reply.postId, reply } : null;
  }

  /** The note must be by the actor who signed the activity, and live on that actor's own origin. */
  function authentic(actor: URL | null, note: Note | Article): boolean {
    if (!actor || !note.id || !note.attributionId) return false;
    return note.attributionId.href === actor.href && note.id.origin === actor.origin;
  }

  const linkOf = (note: Note | Article): string => {
    const u = note.url;
    const href = u instanceof URL ? u.href : (note.id?.href ?? "");
    return /^https?:\/\//.test(href) ? href : (note.id?.href ?? "");
  };

  interface Described {
    handle: string;
    name: string;
    /** When the remote account was created, if the server says. */
    publishedAt: number | null;
    inbox: string | null;
    sharedInbox: string | null;
  }

  async function describe(
    actorId: URL,
    load: () => Promise<{
      preferredUsername?: unknown;
      name?: unknown;
      published?: { epochMilliseconds: number } | null;
      inboxId?: URL | null;
      endpoints?: { sharedInbox?: URL | null } | null;
    } | null>,
  ): Promise<Described> {
    let actor: Awaited<ReturnType<typeof load>> = null;
    try {
      actor = await load();
    } catch {
      actor = null;
    }
    const fallback = actorId.pathname.split("/").filter(Boolean).pop() ?? actorId.host;
    const username = actor?.preferredUsername ? String(actor.preferredUsername) : fallback;
    return {
      handle: `@${username}@${actorId.host}`,
      name: actor?.name ? String(actor.name) : username,
      publishedAt: actor?.published ? Number(actor.published.epochMilliseconds) : null,
      inbox: actor?.inboxId?.href ?? null,
      sharedInbox: actor?.endpoints?.sharedInbox?.href ?? null,
    };
  }

  async function react(
    ctx: { parseUri: Context<void>["parseUri"] } & object,
    activity: Like | Announce,
    kind: "like" | "boost",
  ): Promise<void> {
    if (!activity.actorId || isBlocked(db, activity.actorId)) return;
    const postId = ownPost(ctx, activity.objectId);
    if (!postId) return;
    const who = await describe(activity.actorId, () => activity.getActor(ctx as never));
    addReaction(db, { postId, actorId: activity.actorId.href, kind, handle: who.handle, name: who.name }, now());
  }

  federation
    .setFollowersDispatcher("/users/{identifier}/followers", (ctx, identifier) => {
      if (!ownerFor(identifier)) return null;
      return {
        items: listFollowers(db)
          .filter((f) => !isBlocked(db, f.actorId))
          .map((f) => ({
          id: new URL(f.actorId),
          inboxId: new URL(f.inbox),
          endpoints: f.sharedInbox ? { sharedInbox: new URL(f.sharedInbox) } : null,
        })),
      };
    })
    .setCounter(() => countFollowers(db));

  federation.setObjectDispatcher(Note, "/posts/{id}", (ctx, values) => {
    const deletedAt = tombstonedAt(db, "post", values.id);
    if (deletedAt !== null) {
      return new Tombstone({
        id: ctx.getObjectUri(Note, { id: values.id }),
        formerType: Note,
        deleted: instant(deletedAt),
      });
    }
    return buildNote(ctx, values.id) ?? buildOwnerReply(ctx, values.id);
  });

  /** One of the owner's own text-only replies to somebody else's reply. */
  function buildOwnerReply(ctx: Context<void>, id: string): Note | null {
    const owner = getOwner(db);
    const reply = findReply(db, `${origin}/posts/${id}`);
    if (!owner || !reply || reply.actorId !== ctx.getActorUri(owner.fediverseName).href || !reply.parentId) return null;
    const parent = findReply(db, reply.parentId);
    const followers = ctx.getFollowersUri(owner.fediverseName);
    const mentioned = parent ? new URL(parent.actorId) : null;
    const mention = mentioned
      ? `<span class="h-card"><a href="${escapeHtml(mentioned.href)}" class="u-url mention">${escapeHtml(parent!.handle.split("@").slice(0, 2).join("@"))}</a></span> `
      : "";
    const body = captionToHtml(reply.content, (tag) => `${origin}/tags/${encodeURIComponent(tag)}`, escapeHtml);
    return new Note({
      id: ctx.getObjectUri(Note, { id }),
      attribution: ctx.getActorUri(owner.fediverseName),
      replyTarget: new URL(reply.parentId),
      content: body.replace(/^<p>/, `<p>${mention}`) || `<p>${mention}</p>`,
      url: new URL(`/photos/${getPostById(db, reply.postId)?.photoId ?? ""}`, origin),
      published: instant(reply.publishedAt),
      to: PUBLIC_COLLECTION,
      ccs: [...(mentioned ? [mentioned] : []), followers],
      tags: mentioned ? [new Mention({ name: parent!.handle, href: mentioned })] : [],
    });
  }

  function buildNote(ctx: Context<void>, postId: string): Note | null {
    const post = getPostById(db, postId);
    const owner = getOwner(db);
    if (!post || !owner) return null;
    const photo = getPhoto(db, post.photoId);
    if (!photo?.derivatives) return null;
    const actor = ctx.getActorUri(owner.fediverseName);
    const followers = ctx.getFollowersUri(owner.fediverseName);
    const publicPost = post.visibility === "public";
    return new Note({
      id: ctx.getObjectUri(Note, { id: post.id }),
      attribution: actor,
      content: captionToHtml(post.caption, (tag) => `${origin}/tags/${encodeURIComponent(tag)}`, escapeHtml),
      url: new URL(`/photos/${photo.id}`, origin),
      published: instant(post.postedAt),
      updated: post.updatedAt > post.postedAt ? instant(post.updatedAt) : null,
      to: publicPost ? PUBLIC_COLLECTION : followers,
      cc: publicPost ? followers : PUBLIC_COLLECTION,
      attachments: [
        new Image({
          url: mediaUrl(photo.derivatives.display.jpeg.replace("/media/", "")),
          mediaType: "image/jpeg",
          name: post.decorative ? null : post.altText,
          width: photo.derivatives.display.width,
          height: photo.derivatives.display.height,
        }),
      ],
      tags: post.tags.map(
        (t) => new Hashtag({ name: `#${t.display}`, href: new URL(`/tags/${encodeURIComponent(t.tag)}`, origin) }),
      ),
    });
  }

  return { federation, buildNote, buildActor, buildOwnerReply };
}

function ownerCreatedAt(db: DatabaseSync): number {
  const row = db.prepare("SELECT created_at FROM owner WHERE id = 1").get() as { created_at: number } | undefined;
  return row?.created_at ?? Date.now();
}
