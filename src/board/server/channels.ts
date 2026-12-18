import type { Database } from "bun:sqlite";
import type { Board } from "@vercel/board";
import { Cron, Effect, Schema } from "effect";
import type { Definitions } from "../../shared/server/database.ts";
import { definitions } from "../../shared/server/database.ts";
import { text } from "../../shared/server/schema.ts";

/**
 * The setup of a channel: its schedules and its webhooks. Both make tasks in the channel; any agent of
 * the channel takes them. A webhook keeps only the hash of its key: the key shows one time, when it is made.
 */

const Schedule = Schema.Struct({
  /** Five fields: minute, hour, day, month, weekday. */
  cron: Schema.String,
  id: Schema.String,
  /** The text of the task. */
  text: Schema.String,
  /** An IANA time zone: `Europe/Prague`. */
  zone: text("UTC"),
});
type Schedule = typeof Schedule.Type;

const Webhook = Schema.Struct({
  createdAt: Schema.Finite,
  /** The start of the key, so a person knows which key a system has. */
  hint: Schema.String,
  id: Schema.String,
  /** SHA-256 of the key, as hex. */
  keyHash: Schema.String,
});

export const Channel = Schema.Struct({
  /** The path of the channel on the board. */
  name: Schema.String,
  schedules: Schema.Array(Schedule).pipe(
    Schema.withDecodingDefault(
      Effect.succeed<readonly (typeof Schedule.Encoded)[]>([])
    )
  ),
  webhooks: Schema.Array(Webhook).pipe(
    Schema.withDecodingDefault(
      Effect.succeed<readonly (typeof Webhook.Encoded)[]>([])
    )
  ),
});
export type Channel = typeof Channel.Type;

/** The next time of a schedule after `after`, or null when its cron or its zone is not correct. */
export const nextRun = (
  schedule: { readonly cron: string; readonly zone: string },
  after: Date
): Date | null => {
  try {
    return Cron.next(Cron.parseUnsafe(schedule.cron, schedule.zone), after);
  } catch {
    return null;
  }
};

const check = (channel: Channel) => {
  for (const schedule of channel.schedules) {
    if (schedule.text.trim() === "") {
      throw new Error("A schedule needs the text of its task.");
    }
    if (nextRun(schedule, new Date()) === null) {
      throw new Error(
        `"${schedule.cron}" in ${schedule.zone} is not a schedule. Use five fields: minute hour day month weekday.`
      );
    }
  }
};

export const channelsOf = (db: Database) =>
  definitions<Channel>(
    db,
    "channels",
    Schema.decodeUnknownSync(Channel),
    check
  );

/** The next time of each schedule, so a schedule that was due while Factory was down fires late. */
export const SCHEDULE_TIMES_TABLE = `CREATE TABLE schedule_times (
    key TEXT PRIMARY KEY,
    next_at INTEGER NOT NULL
  )`;

const KEY_BYTES = 32;
const HINT_LENGTH = 8;
/** The schedules are checked this often. */
const TICK_MS = 20_000;

export const hashOf = (key: string) =>
  new Bun.CryptoHasher("sha256").update(key).digest("hex");

/** A new webhook key: its value, and what the webhook keeps of it. */
export const newKey = () => {
  const key = `fwh_${Buffer.from(crypto.getRandomValues(new Uint8Array(KEY_BYTES))).toString("base64url")}`;
  return { hint: key.slice(0, HINT_LENGTH), key, keyHash: hashOf(key) };
};

export const newId = () => crypto.randomUUID().slice(0, 8);

/** Make a task in a channel, as `actor`. A channel that the board does not have yet is made first. */
export const makeTask = async (
  board: Board,
  actor: string,
  channel: string,
  input: { readonly labels: Record<string, string>; readonly text: string }
) => {
  const as = board.as(actor);
  try {
    return (await as.tasks.create(channel, input)).task.id;
  } catch {
    await board.createChannel(channel);
    return (await as.tasks.create(channel, input)).task.id;
  }
};

export interface Scheduler {
  readonly close: () => void;
  /** Make the task of a schedule now. Answers the task's ID. */
  readonly fire: (channel: string, id: string) => Promise<string>;
}

/** Fires the schedules of all channels at their times. */
export const startScheduler = (parts: {
  readonly board: Board;
  readonly channels: Definitions<Channel>;
  readonly db: Database;
  readonly log: (message: string) => void;
}): Scheduler => {
  const { board, channels, db, log } = parts;
  const fireOne = (channel: string, schedule: Schedule) =>
    makeTask(board, "schedule", channel, {
      labels: { "factory.schedule": schedule.id },
      text: schedule.text,
    });
  /** The next time of each schedule, by `id|cron|zone`: a changed schedule starts again. */
  const due = new Map(
    db
      .query<{ key: string; next_at: number }, []>(
        "SELECT key, next_at FROM schedule_times"
      )
      .all()
      .map((row) => [row.key, row.next_at])
  );
  const tick = async () => {
    const now = Date.now();
    const all = channels.list().flatMap((channel) =>
      channel.schedules.map((schedule) => ({
        channel: channel.name,
        key: `${schedule.id}|${schedule.cron}|${schedule.zone}`,
        schedule,
      }))
    );
    const keys = new Set(all.map((one) => one.key));
    for (const key of [...due.keys()].filter((one) => !keys.has(one))) {
      due.delete(key);
      db.query("DELETE FROM schedule_times WHERE key = ?").run(key);
    }
    // A schedule that is new has no time yet: it gets its first time, and does not fire. A schedule
    // that was due while Factory was down has its old time: it fires now, one time.
    const late = all.filter((one) => now >= (due.get(one.key) ?? now + 1));
    for (const one of all) {
      if (!due.has(one.key) || late.includes(one)) {
        const at =
          nextRun(one.schedule, new Date(now))?.getTime() ??
          Number.MAX_SAFE_INTEGER;
        due.set(one.key, at);
        db.query(
          `INSERT INTO schedule_times (key, next_at) VALUES (?, ?)
           ON CONFLICT (key) DO UPDATE SET next_at = excluded.next_at`
        ).run(one.key, at);
      }
    }
    await Promise.all(
      late.map((one) =>
        fireOne(one.channel, one.schedule).catch((error) =>
          log(`schedule ${one.schedule.id} of #${one.channel}: ${error}`)
        )
      )
    );
  };
  const timer = setInterval(
    () => tick().catch((error) => log(`schedules: ${error}`)),
    TICK_MS
  );
  return {
    close: () => clearInterval(timer),
    fire: (channel, id) => {
      const schedule = channels
        .get(channel)
        ?.schedules.find((one) => one.id === id);
      return schedule === undefined
        ? Promise.reject(new Error("The channel has no such schedule."))
        : fireOne(channel, schedule);
    },
  };
};
