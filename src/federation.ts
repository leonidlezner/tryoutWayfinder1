import {
  createFederation,
  type Context,
  type Federation,
} from "@fedify/fedify";
import { SqliteKvStore } from "@fedify/sqlite";
import {
  Hashtag,
  Image,
  Note,
  Person,
  PropertyValue,
  PUBLIC_COLLECTION,
  Endpoints,
} from "@fedify/vocab";
import { Temporal } from "temporal-polyfill";
import type { DatabaseSync } from "node:sqlite";
import { escapeHtml } from "./html.js";
import { ensureActorKeyPairs } from "./keys.js";
import { getOwner } from "./owner.js";
import { getPhoto } from "./photos.js";
import { getPostById } from "./posts.js";
import { bioToHtml, getProfile } from "./profile.js";
import { captionToHtml } from "./tags.js";

export interface FederationDeps {
  db: DatabaseSync;
  origin: string;
  now: () => number;
}

const instant = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms);

export function createSiteFederation(deps: FederationDeps): Federation<void> {
  const { db, origin, now } = deps;
  const federation = createFederation<void>({ kv: new SqliteKvStore(db), origin });
  const mediaUrl = (name: string) => new URL(`/media/${name}`, origin);

  const ownerFor = (identifier: string) => {
    const owner = getOwner(db);
    return owner && owner.fediverseName === identifier ? owner : null;
  };

  federation
    .setActorDispatcher("/users/{identifier}", async (ctx, identifier) => {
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
    })
    .setKeyPairsDispatcher(async () => ensureActorKeyPairs(db, now));

  // Following and delivery arrive with the publishing ticket; these exist so the actor can advertise them.
  federation.setInboxListeners("/users/{identifier}/inbox", "/inbox");
  federation.setFollowersDispatcher("/users/{identifier}/followers", () => ({ items: [] }));

  federation.setObjectDispatcher(Note, "/posts/{id}", (ctx, values) => buildNote(ctx, values.id));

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

  return federation;
}

function ownerCreatedAt(db: DatabaseSync): number {
  const row = db.prepare("SELECT created_at FROM owner WHERE id = 1").get() as { created_at: number } | undefined;
  return row?.created_at ?? Date.now();
}
