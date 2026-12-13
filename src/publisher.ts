import type { SiteFederation } from "./federation.js";
import { Create, Delete, Move, Note, PUBLIC_COLLECTION, Person, Tombstone, Update } from "@fedify/vocab";
import { Temporal } from "temporal-polyfill";
import type { DatabaseSync } from "node:sqlite";
import { getOwner } from "./owner.js";
import type { ReplyRecord } from "./interactions.js";
import type { Post } from "./posts.js";
import { recordMove, recordRetired } from "./identity.js";

/** Turns changes to Posts and the profile into activities delivered to followers. */
export interface Publisher {
  postSaved(post: Post, isNew: boolean): Promise<void>;
  postDeleted(post: Post, deletedAt: number): Promise<void>;
  profileUpdated(): Promise<void>;
  /** The owner answered somebody's reply: deliver it to them and to followers. */
  ownerReplied(reply: ReplyRecord): Promise<void>;
  /** The owner took a reply back. */
  ownerReplyDeleted(reply: ReplyRecord, deletedAt: number): Promise<void>;
  /** Moves the account: checks the new one lists this one as an alias, then tells every follower. */
  moveTo(target: string): Promise<"moved" | "unreachable" | "not-an-alias">;
  /** Tells every follower the account is deleted. */
  retire(): Promise<void>;
}

export const noopPublisher: Publisher = {
  postSaved: async () => undefined,
  postDeleted: async () => undefined,
  profileUpdated: async () => undefined,
  ownerReplied: async () => undefined,
  ownerReplyDeleted: async () => undefined,
  moveTo: async () => "unreachable",
  retire: async () => undefined,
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

    ownerReplied: (reply) =>
      guarded("a reply", async () => {
        const owner = getOwner(db);
        if (!owner) return;
        const ctx = context();
        const id = reply.id.split("/").pop()!;
        const note = site.buildOwnerReply(ctx, id);
        if (!note) return;
        const activity = new Create({
          id: new URL("#create", note.id!),
          actor: ctx.getActorUri(owner.fediverseName),
          object: note,
          tos: note.toIds,
          ccs: note.ccIds,
          published: instant(reply.publishedAt),
        });
        const sender = { identifier: owner.fediverseName };
        if (reply.toActor && reply.inbox) {
          await ctx.sendActivity(
            sender,
            {
              id: new URL(reply.toActor),
              inboxId: new URL(reply.inbox),
              endpoints: reply.sharedInbox ? { sharedInbox: new URL(reply.sharedInbox) } : null,
            },
            activity,
          );
        }
        await ctx.sendActivity(sender, "followers", activity);
      }),

    ownerReplyDeleted: (reply, deletedAt) =>
      guarded("a reply deletion", async () => {
        const owner = getOwner(db);
        if (!owner) return;
        const ctx = context();
        const id = reply.id.split("/").pop()!;
        const noteUri = ctx.getObjectUri(Note, { id });
        const activity = new Delete({
          id: new URL("#delete", noteUri),
          actor: ctx.getActorUri(owner.fediverseName),
          object: new Tombstone({ id: noteUri, formerType: Note, deleted: instant(deletedAt) }),
          to: PUBLIC_COLLECTION,
          cc: ctx.getFollowersUri(owner.fediverseName),
        });
        const sender = { identifier: owner.fediverseName };
        if (reply.toActor && reply.inbox) {
          await ctx.sendActivity(
            sender,
            {
              id: new URL(reply.toActor),
              inboxId: new URL(reply.inbox),
              endpoints: reply.sharedInbox ? { sharedInbox: new URL(reply.sharedInbox) } : null,
            },
            activity,
          );
        }
        await ctx.sendActivity(sender, "followers", activity);
      }),

    async moveTo(target) {
      const owner = getOwner(db);
      if (!owner) return "unreachable";
      const ctx = context();
      let remote;
      try {
        remote = await ctx.lookupObject(target);
      } catch {
        return "unreachable";
      }
      if (!(remote instanceof Person)) return "unreachable";
      const actor = ctx.getActorUri(owner.fediverseName);
      if (!remote.aliasIds.some((a) => a.href === actor.href)) return "not-an-alias";
      const targetUri = remote.id!;
      recordMove(db, targetUri.href);
      await guarded("a move", () =>
        ctx.sendActivity(
          { identifier: owner.fediverseName },
          "followers",
          new Move({
            id: new URL(`#move-${Date.now()}`, actor),
            actor,
            object: actor,
            target: targetUri,
            to: PUBLIC_COLLECTION,
            cc: ctx.getFollowersUri(owner.fediverseName),
          }),
        ),
      );
      return "moved";
    },

    retire: async () => {
      const owner = getOwner(db);
      if (!owner) return;
      const ctx = context();
      const actor = ctx.getActorUri(owner.fediverseName);
      recordRetired(db);
      await guarded("the account deletion", () =>
        ctx.sendActivity(
          { identifier: owner.fediverseName },
          "followers",
          new Delete({
            id: new URL(`#delete-${Date.now()}`, actor),
            actor,
            object: actor,
            to: PUBLIC_COLLECTION,
            cc: ctx.getFollowersUri(owner.fediverseName),
          }),
        ),
      );
    },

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
