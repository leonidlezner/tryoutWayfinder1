import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const migrations: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `CREATE TABLE settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) STRICT;`,
  },
  {
    version: 2,
    sql: `CREATE TABLE owner (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      username TEXT NOT NULL,
      fediverse_name TEXT NOT NULL,
      email TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      csrf_token TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      last_seen_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      user_agent TEXT NOT NULL,
      ip TEXT NOT NULL
    ) STRICT;
    CREATE TABLE login_failures (
      key TEXT PRIMARY KEY,
      failures INTEGER NOT NULL,
      last_failure_at INTEGER NOT NULL,
      blocked_until INTEGER NOT NULL
    ) STRICT;`,
  },
  {
    version: 3,
    sql: `CREATE TABLE photos (
      id TEXT PRIMARY KEY,
      filename TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      byte_size INTEGER NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('processing', 'ready', 'failed')),
      error TEXT,
      width INTEGER,
      height INTEGER,
      taken_at INTEGER NOT NULL,
      metadata TEXT NOT NULL DEFAULT '{}',
      thumb_jpeg TEXT,
      thumb_webp TEXT,
      display_jpeg TEXT,
      display_webp TEXT,
      display_width INTEGER,
      display_height INTEGER,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX photos_content_hash ON photos (content_hash);`,
  },
  {
    version: 4,
    sql: `CREATE TABLE posts (
      id TEXT PRIMARY KEY,
      photo_id TEXT NOT NULL UNIQUE REFERENCES photos (id) ON DELETE CASCADE,
      caption TEXT NOT NULL,
      alt_text TEXT NOT NULL,
      decorative INTEGER NOT NULL CHECK (decorative IN (0, 1)),
      visibility TEXT NOT NULL CHECK (visibility IN ('public', 'unlisted')),
      posted_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX posts_stream ON posts (visibility, posted_at);
    CREATE TABLE post_tags (
      post_id TEXT NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      tag TEXT NOT NULL,
      display TEXT NOT NULL,
      PRIMARY KEY (post_id, tag)
    ) STRICT;
    CREATE INDEX post_tags_tag ON post_tags (tag);
    CREATE TABLE tombstones (
      kind TEXT NOT NULL,
      id TEXT NOT NULL,
      deleted_at INTEGER NOT NULL,
      PRIMARY KEY (kind, id)
    ) STRICT;`,
  },
  {
    version: 5,
    sql: `CREATE TABLE actor_keys (
      algorithm TEXT PRIMARY KEY CHECK (algorithm IN ('rsa', 'ed25519')),
      private_jwk TEXT NOT NULL,
      public_jwk TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      display_name TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      avatar TEXT,
      header TEXT,
      discoverable INTEGER NOT NULL DEFAULT 1,
      indexable INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE profile_links (
      position INTEGER PRIMARY KEY CHECK (position BETWEEN 0 AND 3),
      label TEXT NOT NULL,
      url TEXT NOT NULL,
      verified_at INTEGER,
      checked_at INTEGER
    ) STRICT;`,
  },
  {
    version: 6,
    sql: `CREATE TABLE followers (
      actor_id TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      name TEXT NOT NULL,
      inbox TEXT NOT NULL,
      shared_inbox TEXT,
      follow_id TEXT NOT NULL,
      followed_at INTEGER NOT NULL
    ) STRICT;`,
  },
  {
    version: 7,
    sql: `CREATE TABLE reactions (
      post_id TEXT NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
      actor_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('like', 'boost')),
      handle TEXT NOT NULL,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (post_id, actor_id, kind)
    ) STRICT;
    CREATE TABLE replies (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL REFERENCES posts (id) ON DELETE CASCADE,
      parent_id TEXT,
      actor_id TEXT NOT NULL,
      handle TEXT NOT NULL,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      content TEXT NOT NULL,
      published_at INTEGER NOT NULL,
      received_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX replies_post ON replies (post_id, published_at);
    CREATE INDEX replies_actor ON replies (actor_id);
    CREATE INDEX reactions_actor ON reactions (actor_id);`,
  },
  {
    version: 8,
    sql: `ALTER TABLE replies ADD COLUMN status TEXT NOT NULL DEFAULT 'visible' CHECK (status IN ('visible', 'held', 'hidden'));
    ALTER TABLE replies ADD COLUMN hold_reason TEXT;
    ALTER TABLE replies ADD COLUMN inbox TEXT;
    ALTER TABLE replies ADD COLUMN shared_inbox TEXT;
    ALTER TABLE replies ADD COLUMN to_actor TEXT;
    CREATE TABLE blocks (
      kind TEXT NOT NULL CHECK (kind IN ('account', 'domain')),
      value TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (kind, value)
    ) STRICT;
    CREATE TABLE mentions (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      handle TEXT NOT NULL,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX mentions_actor ON mentions (actor_id);
    CREATE TABLE inbox_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      kind TEXT NOT NULL CHECK (kind IN ('follower', 'mention', 'held_reply')),
      ref TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      read_at INTEGER,
      UNIQUE (kind, ref)
    ) STRICT;`,
  },
  {
    version: 9,
    sql: `ALTER TABLE sessions ADD COLUMN reauth_at INTEGER;
    UPDATE sessions SET reauth_at = created_at;
    CREATE TABLE password_resets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      token_hash TEXT NOT NULL UNIQUE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      used_at INTEGER
    ) STRICT;`,
  },
  {
    version: 10,
    sql: `CREATE TABLE albums (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      default_tag TEXT NOT NULL,
      cover_photo_id TEXT REFERENCES photos (id) ON DELETE SET NULL,
      manual_order INTEGER NOT NULL CHECK (manual_order IN (0, 1)),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE album_old_slugs (
      slug TEXT PRIMARY KEY,
      album_id TEXT NOT NULL REFERENCES albums (id) ON DELETE CASCADE
    ) STRICT;
    CREATE TABLE album_photos (
      album_id TEXT NOT NULL REFERENCES albums (id) ON DELETE CASCADE,
      photo_id TEXT NOT NULL REFERENCES photos (id) ON DELETE CASCADE,
      position INTEGER NOT NULL,
      PRIMARY KEY (album_id, photo_id)
    ) STRICT;
    CREATE INDEX album_photos_photo ON album_photos (photo_id);`,
  },
];

export function openDatabase(dataDir: string): DatabaseSync {
  mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(join(dataDir, "app.sqlite"));
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  migrate(db);
  return db;
}

export function migrate(db: DatabaseSync): void {
  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;",
  );
  const applied = new Set(
    (db.prepare("SELECT version FROM schema_migrations").all() as { version: number }[]).map(
      (r) => r.version,
    ),
  );
  for (const m of migrations) {
    if (applied.has(m.version)) continue;
    db.exec("BEGIN");
    try {
      db.exec(m.sql);
      db.prepare("INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)").run(
        m.version,
        new Date().toISOString(),
      );
      db.exec("COMMIT");
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }
}

export function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as {
    v: number | null;
  };
  return row.v ?? 0;
}
