import type { FediverseServer } from "./fediverse.js";

export type Json = Record<string, any>;
export const CONTEXT = "https://www.w3.org/ns/activitystreams";
export const PUBLIC = "https://www.w3.org/ns/activitystreams#Public";
export const OUR_ACTOR = "https://photos.test/users/ansel";

let counter = 1000;
export const nextId = () => ++counter;

export const like = (s: FediverseServer, object: string): Json => ({
  "@context": CONTEXT,
  id: `${s.origin}/likes/${nextId()}`,
  type: "Like",
  actor: s.actorId,
  object,
});

export function note(
  s: FediverseServer,
  name: string,
  replyTo: string | null,
  content: string,
  extra: Json = {},
): Json {
  const id = extra.id ?? `${s.origin}/notes/${nextId()}`;
  return {
    id,
    type: "Note",
    attributedTo: `${s.origin}/users/${name}`,
    inReplyTo: replyTo,
    content,
    url: String(id).replace("/notes/", "/@notes/"),
    published: new Date().toISOString(),
    to: [PUBLIC],
    cc: [`${s.origin}/users/${name}/followers`, OUR_ACTOR],
    ...extra,
  };
}

export const create = (s: FediverseServer, n: Json): Json => ({
  "@context": CONTEXT,
  id: `${n.id}/activity`,
  type: "Create",
  actor: s.actorId,
  to: n.to,
  cc: n.cc,
  object: n,
});

export const del = (s: FediverseServer, objectId: string): Json => ({
  "@context": CONTEXT,
  id: `${objectId}#delete-${nextId()}`,
  type: "Delete",
  actor: s.actorId,
  object: { id: objectId, type: "Tombstone" },
});
