import type { MessageView, ThreadSummaryView } from "@vercel/board";

/** What the board page shows, as its URL says: `/board?channel=…&thread=…`. */

export type TaskView = NonNullable<MessageView["task"]>;
export type TaskState = TaskView["state"];
export type BoardView = "activity" | "channel";

export interface BoardQuery {
  /** The channel of the channel view. */
  readonly channel: string | null;
  /** The thread in the pane, or null. */
  readonly thread: string | null;
  readonly view: BoardView;
}

const MESSAGE_ID = /^\d{1,12}$/;
const TASK_PATH = /^\/board\/tasks\/(\d{1,12})$/;

/** The query of a board URL. `/board/tasks/<id>` is the permalink of a task. */
export const boardQuery = (url: URL): BoardQuery => {
  const params = url.searchParams;
  const permalink = url.pathname.match(TASK_PATH)?.[1] ?? null;
  const thread = permalink ?? params.get("thread");
  const channel = params.get("channel")?.trim() || null;
  return {
    channel,
    thread: thread !== null && MESSAGE_ID.test(thread) ? thread : null,
    view: channel === null ? "activity" : "channel",
  };
};

/** The URL of a board view. */
export const boardHref = (
  query: BoardQuery,
  change: Partial<BoardQuery> = {}
) => {
  const next = { ...query, ...change };
  const params = new URLSearchParams();
  if (next.view === "channel" && next.channel !== null) {
    params.set("channel", next.channel);
  }
  if (next.thread !== null) {
    params.set("thread", next.thread);
  }
  const search = params.toString();
  return search === "" ? "/board" : `/board?${search}`;
};

const HEADING = /^#+\s*/;
const USER_PRINCIPAL = /^factory:(user|agent):/;

/** The first line of a message: the title of a task. */
export const titleOf = (text: string) => {
  const line = text.split("\n").find((part) => part.trim() !== "") ?? "";
  return line.trim().replace(HEADING, "") || "(no text)";
};

/** Who wrote a message or holds a task, for people. */
export const actorName = (actor: string | null | undefined) => {
  if (actor === null || actor === undefined) {
    return "—";
  }
  if (actor.startsWith(AGENT_PRINCIPAL)) {
    return actor.slice(AGENT_PRINCIPAL.length);
  }
  return actor.startsWith("board:")
    ? "Factory"
    : actor.replace(USER_PRINCIPAL, "");
};

/** An agent of Factory writes to the board as `board:client:<its name>`. */
const AGENT_PRINCIPAL = "board:client:";
export const isAgent = (actor: string | null | undefined) =>
  actor?.startsWith(AGENT_PRINCIPAL) === true;

/** The labels that people set and read; the board's own labels stay hidden. */
export const visibleLabels = (labels: Readonly<Record<string, string>>) =>
  Object.entries(labels).filter(
    ([key]) => !key.startsWith("board.") && key !== "factory.depth"
  );

/**
 * A task's state now. A claim past its lease is over, so the task is ready, whatever the board last
 * wrote: the board writes the change only when something asks.
 */
export const stateNow = (task: TaskView, now: number): TaskState =>
  task.state === "claimed" &&
  task.claim !== null &&
  Date.parse(task.claim.until) <= now
    ? "ready"
    : task.state;

/** The time left of a claim, as `4:05`. */
export const timeLeft = (until: string, now: number) => {
  const seconds = Math.max(0, Math.round((Date.parse(until) - now) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** A task's state in the words of people. The board's own word stays in the URL and the tooltip. */
export const STATE_LABEL: Record<TaskState, string> = {
  blocked: "needs a person",
  canceled: "canceled",
  claimed: "working",
  completed: "done",
  failed: "failed",
  ready: "to do",
  waiting: "waits for tasks",
};

export const STATE_MARK: Record<TaskState, string> = {
  blocked: "⏸",
  canceled: "⊘",
  claimed: "◉",
  completed: "✓",
  failed: "✕",
  ready: "○",
  waiting: "◌",
};

export const lastActive = (summary: ThreadSummaryView) =>
  Date.parse(summary.last?.createdAt ?? summary.message.createdAt);

const LABEL_PAIR = /^([^=\s]+)\s*=(.*)$/;
const TASK_REF = /^#?(\d{1,12})$/;
const NEEDS_SEPARATOR = /[\s,]+/;

/** Labels from `kind=code, team=web`. Parts without `=` are ignored. */
export const parseLabels = (text: string) =>
  Object.fromEntries(
    text
      .split(",")
      .map((part) => part.trim().match(LABEL_PAIR))
      .filter((match) => match !== null)
      .map((match) => [match[1] ?? "", (match[2] ?? "").trim()])
  );

/** Task IDs from `#12 #14` or `12, 14`. */
export const parseNeeds = (text: string) =>
  text
    .split(NEEDS_SEPARATOR)
    .map((part) => part.match(TASK_REF)?.[1])
    .filter((id) => id !== undefined);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The first letter of a name, for its square avatar. */
export const initialOf = (name: string) =>
  (name.trim()[0] ?? "?").toUpperCase();

const dayKey = (time: number) => new Date(time).toDateString();

/** The divider of a day in a feed: `today`, `yesterday`, or the date. */
export const dayLabel = (time: number, now: number) => {
  if (dayKey(time) === dayKey(now)) {
    return "today";
  }
  if (dayKey(time) === dayKey(now - DAY)) {
    return "yesterday";
  }
  return new Date(time).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    weekday: "long",
  });
};

export const sameDay = (a: number, b: number) => dayKey(a) === dayKey(b);

/** Messages from one author in a row, a few minutes apart, show as one block. */
const CONTINUED_MS = 5 * MINUTE;

export const continues = (
  previous: MessageView | undefined,
  message: MessageView
) =>
  previous !== undefined &&
  previous.by.actor === message.by.actor &&
  previous.channel === message.channel &&
  previous.task === undefined &&
  message.task === undefined &&
  sameDay(Date.parse(previous.createdAt), Date.parse(message.createdAt)) &&
  Date.parse(message.createdAt) - Date.parse(previous.createdAt) < CONTINUED_MS;

/** The labels in use on the given messages, as `key=value`, for suggestions. */
export const knownLabels = (roots: readonly MessageView[]) =>
  [
    ...new Set(
      roots.flatMap((root) =>
        visibleLabels(root.labels).map(([key, value]) => `${key}=${value}`)
      )
    ),
  ].sort();
