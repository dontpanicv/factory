import type { MessageView, ThreadSummaryView } from "@vercel/board";
import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { ChannelAgents } from "../../agents/client/agents.tsx";
import { get, post } from "../../shared/client/api.ts";
import { navigate } from "../../shared/client/route.ts";
import { SideFoot } from "../../shared/client/side.tsx";
import type { Sent } from "./composer.tsx";
import { Composer } from "./composer.tsx";
import { ThreadRow, Timeline } from "./message.tsx";
import type { BoardQuery, Show, TaskState } from "./model.ts";
import { boardHref, knownLabels, titleOf } from "./model.ts";

/**
 * The board has three columns, as a mail client: a sidebar with Latest and the channels; the list of the
 * threads, each a row to read at a glance, with a composer; and the pane where the open thread reads in full.
 */

const OPEN_LIMIT = 200;
const LIST_LIMIT = 200;
const THREAD_LIMIT = 100;
const CHANNEL_LIMIT = 500;
/** How many of a channel's newest tasks the list reads, for its finished ones. */
const FINISHED_LIMIT = 30;
const FINISHED_STATES = new Set<TaskState>(["canceled", "completed", "failed"]);
/** How many of the feed's newest events fill the activity view: the most that one read answers. */
const RECENT_EVENTS = 100;
/** The feed is at its bottom when less than this many pixels are below the view. */
const BOTTOM_SLACK_PX = 48;

interface Channel {
  /** How many of its open tasks wait for a person. */
  readonly held: number;
  readonly open: number;
  readonly path: string;
}

/** What the main column lists: messages (activity), or a channel's threads and tasks. */
export type Listing =
  | { readonly kind: "feed"; readonly messages: readonly MessageView[] }
  | {
      readonly finished: readonly ThreadSummaryView[];
      readonly kind: "threads";
      readonly open: readonly ThreadSummaryView[];
      readonly threads: readonly ThreadSummaryView[];
    };

export interface BoardData {
  readonly channels: readonly Channel[];
  readonly listing: Listing;
  /** The roots of the open tasks of the whole board. */
  readonly open: readonly MessageView[];
}

interface TasksPage {
  readonly tasks: ThreadSummaryView[];
}

/** The newest messages across every channel, newest first (as Slack's activity): from the newest events of the board's feed. */
const listRecent = async (): Promise<Listing> => {
  const page = await get<{ events: Array<{ message?: MessageView }> }>(
    "/events",
    { last: RECENT_EVENTS }
  );
  const messages = new Map<string, MessageView>();
  for (const { message } of page.events) {
    if (
      message !== undefined &&
      (messages.get(message.id)?.version ?? -1) < message.version
    ) {
      messages.set(message.id, message);
    }
  }
  return {
    kind: "feed",
    messages: [...messages.values()].toSorted(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
    ),
  };
};

const listThreads = async (channel: string): Promise<Listing> => {
  const pages = await Promise.all([
    get<{ threads: ThreadSummaryView[] }>("/threads", {
      channel,
      limit: THREAD_LIMIT,
    }),
    get<TasksPage>("/tasks", { channel, limit: LIST_LIMIT, state: "open" }),
    get<TasksPage>("/tasks", {
      channel,
      latest: true,
      limit: FINISHED_LIMIT,
      state: "all",
    }),
  ]);
  const [threads, open, recent] = pages;
  return {
    finished: recent.tasks.filter(
      ({ message }) =>
        message.task !== undefined && FINISHED_STATES.has(message.task.state)
    ),
    kind: "threads",
    open: open.tasks,
    threads: threads.threads,
  };
};

const listingOf = (query: BoardQuery) =>
  query.view === "channel" && query.channel !== null
    ? listThreads(query.channel)
    : listRecent();

export const loadBoard = async (query: BoardQuery): Promise<BoardData> => {
  const [open, channels, listing] = await Promise.all([
    get<TasksPage>("/tasks", { limit: OPEN_LIMIT, state: "open" }),
    get<{ channels: Array<{ path: string }> }>("/channels", {
      limit: CHANNEL_LIMIT,
    }),
    listingOf(query),
  ]);
  const roots = open.tasks.map(({ message }) => message);
  return {
    channels: channels.channels.map((channel) => {
      const own = roots.filter((root) => root.channel === channel.path);
      return {
        held: own.filter((root) => root.task?.state === "blocked").length,
        open: own.length,
        path: channel.path,
      };
    }),
    listing,
    open: roots,
  };
};

/** What a person does with the board: each write reloads the view, and a failure shows its message. */
export type Run = (write: () => Promise<unknown>) => Promise<boolean>;

/** The trimmed value of a form field. */
export const fieldOf = (form: HTMLFormElement, name: string) => {
  const value = new FormData(form).get(name);
  return typeof value === "string" ? value.trim() : "";
};

// The sidebar

const SideItem = (props: {
  readonly children: ComponentChildren;
  readonly count?: number | undefined;
  readonly current: boolean;
  /** How many of the counted tasks wait for a person. */
  readonly held?: number | undefined;
  readonly href: string;
  readonly title: string;
}) => (
  <a
    aria-current={props.current ? "page" : undefined}
    class="side__item"
    href={props.href}
    title={props.title}
  >
    <span class="truncate">{props.children}</span>
    <span class="spacer" />
    {props.held === undefined || props.held === 0 ? null : (
      <span class="side__count side__count--held">{props.held}</span>
    )}
    {props.count === undefined || props.count === 0 ? null : (
      <span class="side__count">{props.count}</span>
    )}
  </a>
);

/** The channels by the first part of their path: `fix/web` is `#web` under `fix`. */
const channelGroups = (channels: readonly Channel[]) => {
  const groups = new Map<string, Channel[]>();
  for (const channel of channels) {
    const slash = channel.path.indexOf("/");
    const group = slash === -1 ? "" : channel.path.slice(0, slash);
    groups.set(group, [...(groups.get(group) ?? []), channel]);
  }
  // Channels without a group come first, as the viewer lists them.
  return [...groups.entries()].toSorted(([a], [b]) =>
    a === "" || b === "" ? Number(a !== "") - Number(b !== "") : 0
  );
};

/** The form of "+": a channel that exists before anything posts to it. */
const NewChannel = (props: {
  readonly onDone: () => void;
  readonly query: BoardQuery;
  readonly run: Run;
}) => {
  const create = async (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const channel = fieldOf(form, "path").toLowerCase();
    if (await props.run(() => post("/channels", { path: channel }))) {
      props.onDone();
      navigate(
        boardHref(props.query, {
          channel,
          show: "all",
          thread: null,
          view: "channel",
        })
      );
    }
  };
  const cancel = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      props.onDone();
    }
  };
  return (
    <form class="side__new" onSubmit={create}>
      <input
        aria-label="Channel path"
        autoFocus
        class="input mono"
        name="path"
        onKeyDown={cancel}
        pattern="[a-z0-9_\-]+(/[a-z0-9_\-]+)*"
        placeholder="fix/web"
        required
        title="Lowercase parts with / between them. The part before / groups the channel."
      />
    </form>
  );
};

export const BoardSide = (props: {
  readonly data: BoardData;
  readonly query: BoardQuery;
  readonly run: Run;
}) => {
  const { data, query } = props;
  const [adding, setAdding] = useState(false);
  const toggle = () => setAdding((value) => !value);
  const done = () => setAdding(false);
  return (
    <aside class="board__side">
      <nav aria-label="Board" class="side__scroll">
        <SideItem
          count={data.open.length}
          current={query.view === "activity"}
          held={
            data.open.filter((root) => root.task?.state === "blocked").length
          }
          href={boardHref(query, {
            channel: null,
            thread: null,
            view: "activity",
          })}
          title={`The newest messages of every channel · ${data.open.length} open tasks`}
        >
          Latest
        </SideItem>
        <div class="side__head">
          <span class="label">Channels</span>
          <span class="spacer" />
          <button
            aria-expanded={adding}
            class="side__tool"
            onClick={toggle}
            title="New channel"
            type="button"
          >
            +
          </button>
        </div>
        {adding ? (
          <NewChannel onDone={done} query={query} run={props.run} />
        ) : null}
        {data.channels.length === 0 && !adding ? (
          <p class="side__empty">No channels yet. Make one with +.</p>
        ) : null}
        {channelGroups(data.channels).map(([group, channels]) => (
          <div class="side__group" key={group}>
            {group === "" ? null : (
              <span class="side__group-name">{group}</span>
            )}
            {channels.map((channel) => (
              <SideItem
                count={channel.open}
                current={query.channel === channel.path}
                held={channel.held}
                href={boardHref(query, {
                  channel: channel.path,
                  show: "all",
                  thread: null,
                  view: "channel",
                })}
                key={channel.path}
                title={`#${channel.path}${channel.open === 0 ? "" : ` · ${channel.open} open tasks`}${channel.held === 0 ? "" : `, ${channel.held} wait for a person`}`}
              >
                <span class="side__hash">#</span>
                {group === ""
                  ? channel.path
                  : channel.path.slice(group.length + 1)}
              </SideItem>
            ))}
          </div>
        ))}
      </nav>
      <SideFoot />
    </aside>
  );
};

// The main column

export type Connection = "connecting" | "live" | "retrying";

const SHOWS: ReadonlyArray<{ readonly show: Show; readonly title: string }> = [
  { show: "all", title: "All" },
  { show: "open", title: "Open" },
  { show: "done", title: "Finished" },
];

const MainHead = (props: {
  readonly connection: Connection;
  readonly data: BoardData;
  readonly onMenu: () => void;
  readonly query: BoardQuery;
}) => {
  const { data, query } = props;
  const { listing } = data;
  const oneChannel = query.channel !== null && !query.channel.endsWith("/");
  const counts: Record<Show, number> =
    listing.kind === "threads"
      ? {
          all: listing.threads.length,
          done: listing.finished.length,
          open: listing.open.length,
        }
      : { all: 0, done: 0, open: 0 };
  return (
    <>
      <header class="col-head">
        <button
          aria-label="Channels"
          class="col-head__menu col-head__tool"
          onClick={props.onMenu}
          type="button"
        >
          ☰
        </button>
        <h1 class="col-head__title">
          {query.view === "channel" ? `#${query.channel ?? ""}` : "Latest"}
        </h1>
        {query.view === "channel" ? null : (
          <span class="col-head__meta truncate">
            the newest messages of every channel
          </span>
        )}
        {oneChannel && query.channel !== null ? (
          <ChannelAgents channel={query.channel} />
        ) : null}
        <span class="spacer" />
        {oneChannel ? (
          <a
            aria-current={query.setup ? "page" : undefined}
            aria-label="Schedules & webhooks"
            class={`button button--small ${query.setup ? "button--primary" : "button--secondary"}`}
            href={boardHref(query, { setup: !query.setup, thread: null })}
            title="The schedules and webhooks that make tasks in this channel"
          >
            {"\u2699\uFE0E"}
            {/* A pane makes the column narrow: then the icon stays, and the words go. */}
            <span class="col-head__setup-label">Schedules & webhooks</span>
          </a>
        ) : null}
        <span
          class={`live live--${props.connection}`}
          title="Board events come in as they happen"
        >
          {props.connection}
        </span>
      </header>
      {listing.kind === "threads" ? (
        <nav aria-label="Threads to show" class="tabs">
          {SHOWS.map(({ show, title }) => (
            <a
              aria-current={query.show === show ? "page" : undefined}
              class="tabs__tab"
              href={boardHref(query, { show })}
              key={show}
            >
              {title}
              <span class="tabs__count">{counts[show]}</span>
            </a>
          ))}
        </nav>
      ) : null}
    </>
  );
};

/** A scrolling feed that keeps to the bottom while you are there, and holds still while you read. */
const Feed = (props: {
  readonly children: ComponentChildren;
  /** The newest item: when it changes, something new came in below. */
  readonly last: string;
  /** The view: when it changes, the feed goes to the bottom. */
  readonly scope: string;
}) => {
  const ref = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const seen = useRef(props.last);
  const [behind, setBehind] = useState(false);
  const toBottom = () => {
    const element = ref.current;
    if (element !== null) {
      element.scrollTop = element.scrollHeight;
    }
    pinned.current = true;
    setBehind(false);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new scope starts at the bottom.
  useLayoutEffect(toBottom, [props.scope]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new last item moves the feed.
  useLayoutEffect(() => {
    // biome-ignore lint/suspicious/noUnnecessaryConditions: the scroll handler sets the ref to false.
    if (pinned.current) {
      toBottom();
    } else if (props.last !== seen.current) {
      setBehind(true);
    }
    seen.current = props.last;
  }, [props.last]);
  const scrolled = () => {
    const element = ref.current;
    if (element !== null) {
      const atBottom =
        element.scrollHeight - element.scrollTop - element.clientHeight <
        BOTTOM_SLACK_PX;
      pinned.current = atBottom;
      if (atBottom) {
        setBehind(false);
      }
    }
  };
  return (
    <div class="feed-wrap">
      <div class="feed" onScroll={scrolled} ref={ref}>
        {props.children}
      </div>
      {behind ? (
        <button class="feed__jump" onClick={toBottom} type="button">
          new messages ↓
        </button>
      ) : null}
    </div>
  );
};

const ActivityFeed = (props: {
  readonly messages: readonly MessageView[];
  readonly now: number;
  readonly query: BoardQuery;
}) => {
  const { messages, now, query } = props;
  const titles = new Map(
    messages.map((message) => [message.id, titleOf(message.text)])
  );
  // Newest first: each message is a row of its own.
  const item = (message: MessageView) => (
    <ThreadRow
      channel
      key={message.id}
      message={message}
      now={now}
      query={query}
      {...(message.re !== null && titles.has(message.re)
        ? { thread: titles.get(message.re) ?? "" }
        : {})}
    />
  );
  return (
    <div class="feed-wrap">
      <div class="feed">
        {messages.length === 0 ? (
          <p class="empty">
            Nothing on the board yet. Make a channel with +, then start a thread
            in it.
          </p>
        ) : (
          <Timeline item={item} messages={messages} now={now} />
        )}
      </div>
    </div>
  );
};

const EMPTY: Record<Show, string> = {
  all: "Nothing in this channel yet. Start a thread below.",
  done: "No finished tasks in this channel.",
  open: 'No open tasks. Turn on "task" in the composer.',
};

const ChannelFeed = (props: {
  readonly listing: Extract<Listing, { kind: "threads" }>;
  readonly now: number;
  readonly query: BoardQuery;
}) => {
  const { listing, now, query } = props;
  const threads = {
    all: listing.threads,
    done: listing.finished,
    open: listing.open,
  }[query.show];
  const summaries = new Map(
    threads.map((summary) => [summary.message.id, summary])
  );
  const item = (message: MessageView) => {
    const summary = summaries.get(message.id);
    return (
      <ThreadRow
        key={message.id}
        message={message}
        now={now}
        query={query}
        replies={{ count: summary?.replies ?? 0, last: summary?.last ?? null }}
      />
    );
  };
  // The board lists threads by latest activity, newest last: so does the feed.
  return (
    <Feed
      last={threads.at(-1)?.message.id ?? ""}
      scope={boardHref(query, { thread: null })}
    >
      {threads.length === 0 ? (
        <p class="empty">{EMPTY[query.show]}</p>
      ) : (
        <Timeline
          item={item}
          messages={threads.map((summary) => summary.message)}
          now={now}
        />
      )}
    </Feed>
  );
};

/** The composer posts where the page is, as in Slack: only a channel has one. It starts threads or tasks. */
const MainComposer = (props: {
  readonly channel: string;
  readonly data: BoardData;
  readonly onError: (message: string) => void;
  readonly onSent: (sent: Sent) => void;
}) => {
  const { channel } = props;
  return (
    <Composer
      channel={channel}
      known={knownLabels(props.data.open)}
      onError={props.onError}
      onSent={props.onSent}
      placeholder={`message #${channel}…`}
      scope={`channel:${channel}`}
      tasks="toggle"
    />
  );
};

export const BoardMain = (props: {
  readonly connection: Connection;
  readonly data: BoardData;
  readonly now: number;
  readonly onError: (message: string) => void;
  readonly onMenu: () => void;
  readonly onSent: (sent: Sent) => void;
  readonly query: BoardQuery;
}) => {
  const { data, now, query } = props;
  const { listing } = data;
  let body: ComponentChildren;
  if (listing.kind === "threads") {
    body = (
      <>
        <ChannelFeed listing={listing} now={now} query={query} />
        <MainComposer
          channel={query.channel ?? ""}
          data={data}
          onError={props.onError}
          onSent={props.onSent}
        />
      </>
    );
  } else {
    body = <ActivityFeed messages={listing.messages} now={now} query={query} />;
  }
  return (
    <section class="board__main">
      <MainHead
        connection={props.connection}
        data={data}
        onMenu={props.onMenu}
        query={query}
      />
      {body}
    </section>
  );
};
