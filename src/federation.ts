import {
  createFederation,
  type Context,
  type Federation,
} from "@fedify/fedify";
import { SqliteKvStore, SqliteMessageQueue } from "@fedify/sqlite";
import {
  Accept,
  Delete,
  Endpoints,
  Follow,
  Hashtag,
  Image,
  Note,
  Person,
  PropertyValue,
  PUBLIC_COLLECTION,
  Tombstone,
  Undo,
} from "@fedify/vocab";
import { Temporal } from "temporal-polyfill";
import type { DatabaseSync } from "node:sqlite";
import { escapeHtml } from "./html.js";
import { countFollowers, listFollowers, removeFollower, upsertFollower } from "./followers.js";
import { ensureActorKeyPairs } from "./keys.js";
import { getOwner } from "./owner.js";
import { getPhoto } from "./photos.js";
import { getPostById, tombstonedAt } from "./posts.js";
import { bioToHtml, getProfile } from "./profile.js";
import { captionToHtml } from "./tags.js";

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
      if (follow.id == null || follow.objectId == null) return;
      const target = ctx.parseUri(follow.objectId);
      if (target?.type !== "actor" || !ownerFor(target.identifier)) return;
      const remote = await follow.getActor(ctx);
      if (remote?.id == null || remote.inboxId == null) return;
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
      // Everyone is accepted for now; blocking arrives with moderation.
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
      if (object instanceof Follow && undo.actorId != null) removeFollower(db, undo.actorId.href);
    })
    .on(Delete, (ctx, del) => {
      // A remote account that deleted itself no longer follows anyone.
      if (del.actorId != null && del.objectId != null && del.actorId.href === del.objectId.href) {
        removeFollower(db, del.actorId.href);
      }
    });

  federation
    .setFollowersDispatcher("/users/{identifier}/followers", (ctx, identifier) => {
      if (!ownerFor(identifier)) return null;
      return {
        items: listFollowers(db).map((f) => ({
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
    return buildNote(ctx, values.id);
  });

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

  return { federation, buildNote, buildActor };
}

function ownerCreatedAt(db: DatabaseSync): number {
  const row = db.prepare("SELECT created_at FROM owner WHERE id = 1").get() as { created_at: number } | undefined;
  return row?.created_at ?? Date.now();
}
