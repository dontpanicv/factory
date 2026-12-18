import type { MessageView } from "@vercel/board";
import type { VNode } from "preact";
import { Inline, plain, Rich } from "../../shared/client/text.tsx";
import { shortAge } from "../../shared/client/time.ts";
import type { BoardQuery, TaskState, TaskView } from "./model.ts";
import {
  actorName,
  boardHref,
  continues,
  dayLabel,
  excerptOf,
  factsOf,
  initialOf,
  isAgent,
  STATE_LABEL,
  STATE_MARK,
  sameDay,
  stateNow,
  titleOf,
  visibleLabels,
} from "./model.ts";

export const Avatar = (props: {
  /** An agent of Factory has a filled avatar. */
  readonly agent?: boolean;
  readonly name: string;
  readonly small?: boolean;
}) => {
  const classes = ["avatar"];
  if (props.small === true) {
    classes.push("avatar--small");
  }
  if (props.agent === true) {
    classes.push("avatar--agent");
  }
  return (
    <span aria-hidden="true" class={classes.join(" ")}>
      {initialOf(props.name)}
    </span>
  );
};

/** A task's state with its mark: `○ to do`. The board's own word is in the tooltip. */
export const StateMark = (props: { readonly state: TaskState }) => (
  <span
    class={`task-state task-state--${props.state}`}
    title={`Board state: ${props.state}`}
  >
    <span aria-hidden="true">{STATE_MARK[props.state]}</span>
    {STATE_LABEL[props.state]}
  </span>
);

/** The one thing about a task that matters now: who holds it, what it waits for, how it ended. */
const taskNow = (task: TaskView, state: TaskState) => {
  switch (state) {
    case "claimed":
      return task.claim === null ? "" : `by ${actorName(task.claim.actor)}`;
    case "blocked":
      return task.blocked?.reason ?? "";
    case "waiting":
      return `needs ${task.needs.map((id) => `#${id}`).join(" ")}`;
    case "completed":
      return task.result ?? "";
    case "failed":
    case "canceled":
      return task.reason ?? "";
    default:
      return task.for === null ? "" : `for ${actorName(task.for)}`;
  }
};

/** The words of Factory's labels that need no value. `factory.agent` is the agent's name. */
const FACTORY_LABEL: Record<string, string> = {
  "factory.schedule": "scheduled",
  "factory.webhook": "webhook",
};

/** Factory's own labels as words: where a task came from, and which agent it is for. */
const FactoryLabel = (props: {
  readonly name: string;
  readonly query: BoardQuery | undefined;
  readonly value: string;
}) => {
  if (props.name === "factory.from") {
    return (
      <a
        class="tag tag--muted"
        href={
          props.query === undefined
            ? `/board/tasks/${props.value}`
            : boardHref(props.query, { thread: props.value })
        }
        title="The task that this task came from"
      >{`from #${props.value}`}</a>
    );
  }
  return (
    <span class="tag tag--muted">
      {FACTORY_LABEL[props.name] ?? `for ${props.value}`}
    </span>
  );
};

export const Labels = (props: {
  /** The short facts of the text (`Kind: code`), as tags before the labels. */
  readonly facts?: ReadonlyArray<readonly [string, string]>;
  readonly labels: Readonly<Record<string, string>>;
  readonly query?: BoardQuery;
}) => {
  const labels = visibleLabels(props.labels);
  const facts = props.facts ?? [];
  return labels.length + facts.length === 0 ? null : (
    <div class="labels">
      {facts.map(([key, value]) => (
        <span class="tag" key={key} title={key}>
          {value}
        </span>
      ))}
      {labels.map(([key, value]) =>
        key.startsWith("factory.") ? (
          <FactoryLabel
            key={key}
            name={key}
            query={props.query}
            value={value}
          />
        ) : (
          <span class="tag" key={key}>{`${key}=${value}`}</span>
        )
      )}
    </div>
  );
};

const Attachments = (props: { readonly message: MessageView }) =>
  props.message.attachments.length === 0 ? null : (
    <div class="labels">
      {props.message.attachments.map((file) => (
        <a
          class="tag tag--muted"
          href={`/api/board/attachments/${encodeURIComponent(file.id)}`}
          key={file.id}
          rel="noopener"
          target="_blank"
        >
          {`📎 ${file.name}`}
        </a>
      ))}
    </div>
  );

const Age = (props: { readonly at: string; readonly now: number }) => (
  <time
    class="age"
    dateTime={props.at}
    title={new Date(props.at).toLocaleString()}
  >
    {shortAge(Date.parse(props.at), props.now)}
  </time>
);

interface Replies {
  readonly count: number;
  readonly last: MessageView | null;
}

/** The line of facts of a row: the state and what matters about it now, who wrote it, where, its replies, its labels. */
const ThreadFacts = (props: {
  readonly channel: boolean;
  readonly message: MessageView;
  readonly now: number;
  readonly query: BoardQuery;
  readonly replies: Replies | undefined;
  readonly state: TaskState | null;
}) => {
  const { message, now, query, state } = props;
  const name = actorName(message.by.actor);
  const reply = message.re !== null;
  const note =
    message.task === undefined || state === null
      ? ""
      : taskNow(message.task, state);
  const count = props.replies?.count ?? 0;
  const last = props.replies?.last ?? null;
  return (
    <div class="entry__meta">
      {state === null ? null : (
        <span class={`task-state task-state--${state}`}>
          {STATE_LABEL[state]}
        </span>
      )}
      {note === "" ? null : (
        <span class="entry__note truncate">
          <Inline text={plain(note)} />
        </span>
      )}
      <span>{`${name}${reply ? " replied" : ""}`}</span>
      {props.channel ? (
        <a
          href={boardHref(query, {
            channel: message.channel,
            show: "all",
            thread: null,
            view: "channel",
          })}
        >{`#${message.channel}`}</a>
      ) : null}
      <span>{`#${message.re ?? message.id}`}</span>
      {count === 0 ? null : (
        <span class="entry__replies">
          {`${count} ${count === 1 ? "reply" : "replies"}`}
          {last === null
            ? ""
            : ` · ${shortAge(Date.parse(last.createdAt), now)}`}
        </span>
      )}
      {reply || message.deleted ? null : (
        <Labels
          facts={factsOf(message.text)}
          labels={message.labels}
          query={query}
        />
      )}
    </div>
  );
};

/**
 * A thread in a list, to read at a glance: the state of a task or who wrote it, the title, two lines of the
 * text, and a line of facts. The whole row opens the thread in the pane.
 */
export const ThreadRow = (props: {
  /** In Latest: the row names its channel. */
  readonly channel?: boolean;
  readonly message: MessageView;
  readonly now: number;
  readonly query: BoardQuery;
  readonly replies?: Replies;
  /** In Latest, a reply shows below the title of its thread. */
  readonly thread?: string;
}) => {
  const { message, now, query } = props;
  const reply = message.re !== null;
  const root = message.re ?? message.id;
  const state = message.task === undefined ? null : stateNow(message.task, now);
  const excerpt = message.deleted
    ? "message removed"
    : excerptOf(message.text, reply ? 0 : 1);
  const classes = ["entry"];
  if (query.thread === root) {
    classes.push("entry--open");
  }
  if (state === "completed" || state === "canceled") {
    classes.push("entry--finished");
  }
  return (
    <article class={classes.join(" ")} id={`m${message.id}`}>
      <div class="entry__gutter">
        {state === null ? (
          <Avatar
            agent={isAgent(message.by.actor)}
            name={actorName(message.by.actor)}
            small
          />
        ) : (
          <span
            aria-hidden="true"
            class={`entry__mark task-state--${state}`}
            title={STATE_LABEL[state]}
          >
            {STATE_MARK[state]}
          </span>
        )}
      </div>
      <div class="entry__body">
        <div class="entry__head">
          <a class="entry__title" href={boardHref(query, { thread: root })}>
            {reply
              ? `Re: ${props.thread ?? `#${root}`}`
              : titleOf(message.text)}
          </a>
          <Age at={message.createdAt} now={now} />
        </div>
        {excerpt === "" ? null : <p class="entry__excerpt">{excerpt}</p>}
        <ThreadFacts
          channel={props.channel === true}
          message={message}
          now={now}
          query={query}
          replies={props.replies}
          state={state}
        />
      </div>
    </article>
  );
};

/**
 * One message of the open thread: an avatar, the author and when, the text, the labels. A continued message
 * (same author, a few minutes later) leaves out the avatar and the author.
 */
export const Message = (props: {
  readonly continued?: boolean;
  readonly message: MessageView;
  readonly now: number;
  readonly query: BoardQuery;
  /** The text to show in place of the message's own: the root of a thread shows without its title. */
  readonly text?: string;
}) => {
  const { message, now } = props;
  const name = actorName(message.by.actor);
  const time = new Date(message.createdAt).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
  return (
    <article
      class={`message${props.continued === true ? "message--continued" : ""}`}
      id={`m${message.id}`}
    >
      <div class="message__gutter">
        {props.continued === true ? (
          <time class="message__time" dateTime={message.createdAt}>
            {time}
          </time>
        ) : (
          <Avatar agent={isAgent(message.by.actor)} name={name} />
        )}
      </div>
      <div class="message__body">
        {props.continued === true ? null : (
          <div class="message__meta">
            <strong class="message__author">{name}</strong>
            <Age at={message.createdAt} now={now} />
            <span class="spacer" />
            <span class="message__id">{`#${message.id}`}</span>
          </div>
        )}
        {message.deleted ? (
          <p class="message__removed">message removed</p>
        ) : (
          <div class="message__text">
            <Rich text={props.text ?? message.text} />
          </div>
        )}
        <Attachments message={message} />
        <Labels labels={message.labels} query={props.query} />
      </div>
    </article>
  );
};

/**
 * Messages oldest first, with a divider at each new day, and messages from one author in a row as one block.
 * `item` renders one message, given whether it continues the one before.
 */
export const Timeline = (props: {
  readonly item: (message: MessageView, continued: boolean) => VNode;
  readonly messages: readonly MessageView[];
  readonly now: number;
}) => {
  const rows: VNode[] = [];
  let previous: MessageView | undefined;
  for (const message of props.messages) {
    const created = Date.parse(message.createdAt);
    const newDay =
      previous === undefined ||
      !sameDay(Date.parse(previous.createdAt), created);
    if (newDay) {
      rows.push(
        <div class="divider" key={`day-${message.id}`}>
          {dayLabel(created, props.now)}
        </div>
      );
    }
    rows.push(props.item(message, !newDay && continues(previous, message)));
    previous = message;
  }
  return <>{rows}</>;
};
