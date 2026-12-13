import type { DatabaseSync } from "node:sqlite";
import type { Mailer } from "./mailer.js";
import { getOwner } from "./owner.js";
import {
  BATCH_INTERVAL_MS,
  composeEmail,
  countNews,
  earliestNews,
  ensureStartingLine,
  getNotifySettings,
  getNotifyState,
  NOTIFY_KINDS,
  recordFailure,
  recordSent,
  SETTLE_MS,
  type NotifyKind,
} from "./notifications.js";

export interface Notifier {
  /** One look at whether an email is due. Called by a timer; also callable directly. */
  tick(): Promise<void>;
  start(pollMs: number): void;
  stop(): Promise<void>;
}

export function createNotifier(deps: {
  db: DatabaseSync;
  mailer: Mailer;
  hostname: string;
  origin: string;
  now: () => number;
}): Notifier {
  const { db, mailer, hostname, origin, now } = deps;
  let timer: NodeJS.Timeout | null = null;
  let running: Promise<void> | null = null;

  async function work(): Promise<void> {
    const owner = getOwner(db);
    if (!owner) return;
    const at = now();
    ensureStartingLine(db, at);
    const settings = getNotifySettings(db);
    if (!settings.enabled) return;

    const state = getNotifyState(db);
    if (at < state.nextAttemptAt) return; // waiting out a retry pause
    if (state.failures === 0 && state.lastSentAt && at - state.lastSentAt < BATCH_INTERVAL_MS) return; // at most one an hour

    const counts = countNews(db, settings, `${origin}/users/${owner.fediverseName}`, at);
    const total = counts.held + counts.mentions + counts.followers + counts.replies;
    if (total === 0) return;

    // Let a burst of activity (the replies that follow a new photo, say) settle so it goes out as one email.
    if (state.failures === 0) {
      const first = earliestNews(db, settings, `${origin}/users/${owner.fediverseName}`, at);
      if (first !== null && at - first < SETTLE_MS) return;
    }

    const { subject, text } = composeEmail({ hostname, origin, counts });
    try {
      await mailer.send({ to: owner.email, subject, text });
    } catch (err) {
      recordFailure(db, err instanceof Error ? err.message : String(err), at);
      return;
    }
    recordSent(db, NOTIFY_KINDS.filter((k): k is NotifyKind => settings[k]), at);
  }

  const tick = (): Promise<void> => {
    // A slow mail server must not pile up overlapping attempts.
    running ??= work()
      .catch((err) => console.error("Notification check failed:", err))
      .finally(() => {
        running = null;
      });
    return running;
  };

  return {
    tick,
    start(pollMs) {
      void tick();
      timer = setInterval(() => void tick(), pollMs);
      timer.unref();
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      await running;
    },
  };
}
