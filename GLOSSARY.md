# Photo Site

A single-user photo web app that publishes a stream of photos and web-only albums, and federates the stream over ActivityPub.

## Language

**Photo**:
An uploaded image with alt text, kept in the library whether or not it is posted. It can belong to many **Albums**.
_Avoid_: Picture, image, upload

**Post**:
A single **Photo** published with a caption and a visibility (public or unlisted); the only thing that federates.
_Avoid_: Status, note, toot, entry

**Stream**:
The **Posts** in order of when they were posted.
_Avoid_: Feed, timeline, gallery

**Album**:
A web-only, titled collection of **Photos** ordered by date taken unless reordered by hand. It never federates by itself.
_Avoid_: Gallery, collection, set

**Follower**:
A remote fediverse account that subscribes to the site's **Posts**.
_Avoid_: Subscriber, fan

**Reply**:
A remote account's public text response to a **Post**, shown under it unless hidden or held.
_Avoid_: Comment, mention

**Original**:
The untouched file uploaded for a **Photo**, never served publicly.
_Avoid_: Master, source file

**Derivative**:
A generated, metadata-stripped version of a **Photo** used for display or federation.
_Avoid_: Rendition, thumbnail (a thumbnail is one kind of derivative)

**Handle**:
The `@username@hostname` address that identifies the site on the fediverse.
_Avoid_: Account name, ID

**Profile**:
The site's public display name, avatar, header image, bio and links as shown to the fediverse.
_Avoid_: Bio page, About

**Owner**:
The single person who administers the site and whose **Handle** the site presents.
_Avoid_: Admin, user, account holder

**Tag**:
A hashtag from a **Post**'s caption that has its own public page listing the public **Posts** using it.
_Avoid_: Label, category, keyword
