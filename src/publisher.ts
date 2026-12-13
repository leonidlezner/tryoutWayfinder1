import type { SiteFederation } from "./federation.js";
import { Create, Delete, Note, PUBLIC_COLLECTION, Tombstone, Update } from "@fedify/vocab";
import { Temporal } from "temporal-polyfill";
import type { DatabaseSync } from "node:sqlite";
import { getOwner } from "./owner.js";
import type { Post } from "./posts.js";

/** Turns changes to Posts and the profile into activities delivered to followers. */
export interface Publisher {
  postSaved(post: Post, isNew: boolean): Promise<void>;
  postDeleted(post: Post, deletedAt: number): Promise<void>;
  profileUpdated(): Promise<void>;
}

export const noopPublisher: Publisher = {
  postSaved: async () => undefined,
  postDeleted: async () => undefined,
  profileUpdated: async () => undefined,
};

export function createPublisher(deps: { db: DatabaseSync; site: SiteFederation; origin: string }): Publisher {
  const { db, site, origin } = deps;
  const context = () => site.federation.createContext(new URL(origin), undefined);
  const instant = (ms: number) => Temporal.Instant.fromEpochMilliseconds(ms);

  /** Delivery is queued and retried by Fedify; a failure here must never break the owner's action. */
  async function guarded(what: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (err) {
      console.error(`Could not publish ${what}:`, err);
    }
  }

  return {
    postSaved: (post, isNew) =>
      guarded("a post", async () => {
        const owner = getOwner(db);
        if (!owner) return;
        const ctx = context();
        const note = site.buildNote(ctx, post.id);
        if (!note) return;
        const actor = ctx.getActorUri(owner.fediverseName);
        const noteUri = ctx.getObjectUri(Note, { id: post.id });
        const activity = isNew
          ? new Create({
              id: new URL(`#create`, noteUri),
              actor,
              object: note,
              tos: note.toIds,
              ccs: note.ccIds,
              published: instant(post.postedAt),
            })
          : new Update({
              id: new URL(`#update-${post.updatedAt}`, noteUri),
              actor,
              object: note,
              tos: note.toIds,
              ccs: note.ccIds,
              published: instant(post.updatedAt),
            });
        await ctx.sendActivity({ identifier: owner.fediverseName }, "followers", activity);
      }),

    postDeleted: (post, deletedAt) =>
      guarded("a deletion", async () => {
        const owner = getOwner(db);
        if (!owner) return;
        const ctx = context();
        const actor = ctx.getActorUri(owner.fediverseName);
        const noteUri = ctx.getObjectUri(Note, { id: post.id });
        await ctx.sendActivity(
          { identifier: owner.fediverseName },
          "followers",
          new Delete({
            id: new URL(`#delete`, noteUri),
            actor,
            object: new Tombstone({ id: noteUri, formerType: Note, deleted: instant(deletedAt) }),
            to: PUBLIC_COLLECTION,
            cc: ctx.getFollowersUri(owner.fediverseName),
          }),
        );
      }),

    profileUpdated: () =>
      guarded("a profile update", async () => {
        const owner = getOwner(db);
        if (!owner) return;
        const ctx = context();
        const person = await site.buildActor(ctx, owner.fediverseName);
        if (!person) return;
        const actor = ctx.getActorUri(owner.fediverseName);
        await ctx.sendActivity(
          { identifier: owner.fediverseName },
          "followers",
          new Update({
            id: new URL(`#update-${Date.now()}`, actor),
            actor,
            object: person,
            to: PUBLIC_COLLECTION,
            cc: ctx.getFollowersUri(owner.fediverseName),
          }),
        );
      }),
  };
}
