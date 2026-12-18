import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { del, errorText, get, post } from "../../shared/client/api.ts";
import { FACTORY } from "../../shared/client/overview.ts";
import type { Run } from "./board.tsx";
import { fieldOf } from "./board.tsx";
import type { BoardQuery } from "./model.ts";
import { boardHref } from "./model.ts";
import {
  cronOf,
  describe,
  readWhen,
  TimeZones,
  WhenFields,
  whenOf,
} from "./when.tsx";

/**
 * The setup of a channel, in the pane of the board: its schedules and its webhooks. Both make tasks in
 * the channel. A person opens it from the channel's head; it is not in the way of the daily work.
 */

interface Schedule {
  readonly cron: string;
  readonly id: string;
  /** The next time, or null when the cron is not correct. */
  readonly next: number | null;
  readonly text: string;
  readonly zone: string;
}

interface Webhook {
  readonly createdAt: number;
  /** The start of the key. */
  readonly hint: string;
  readonly id: string;
}

interface Setup {
  readonly schedules: readonly Schedule[];
  readonly webhooks: readonly Webhook[];
}

/** What a person must confirm: a new key for a webhook, or its removal. */
interface Asking {
  readonly id: string;
  readonly kind: "remove" | "rotate";
}

const EXAMPLE_TASK =
  "Check the logs of production\nLook at the last hour and report the new errors.";
const COPIED_MS = 1500;
const TASK_PLACEHOLDER =
  "Check the logs of production for new errors\nLook at the last hour. Make a task in #pipes/dev for each new error.";

const at = (time: number) =>
  new Date(time).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** A complete request to the webhook: a person copies it, and it makes a task. */
const curlOf = (id: string, key: string) =>
  [
    `curl -X POST '${location.origin}/api/webhooks/${id}'`,
    `  -H 'Authorization: Bearer ${key}'`,
    "  -H 'Content-Type: application/json'",
    `  -d '${JSON.stringify({ text: EXAMPLE_TASK })}'`,
  ].join(" \\\n");

const CopyButton = (props: { readonly text: string }) => {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(props.text);
    setCopied(true);
    setTimeout(() => setCopied(false), COPIED_MS);
  };
  return (
    <button
      class="button button--small button--secondary"
      onClick={copy}
      type="button"
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
};

const Confirm = (props: {
  readonly action: string;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
  readonly text: string;
  readonly title: string;
}) => {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  return (
    <dialog class="confirm" onClose={props.onCancel} ref={ref}>
      <form class="stack stack--sm" method="dialog">
        <h3 class="card__title">{props.title}</h3>
        <p>{props.text}</p>
        <div class="row confirm__end">
          <button class="button button--small button--secondary" type="submit">
            Cancel
          </button>
          <button
            class="button button--small button--danger"
            onClick={props.onConfirm}
            type="button"
          >
            {props.action}
          </button>
        </div>
      </form>
    </dialog>
  );
};

/** One schedule to change, or a new one (`schedule` null). */
const ScheduleForm = (props: {
  /** Closes a new schedule that is not saved. */
  readonly onCancel?: () => void;
  readonly onRemove?: (id: string) => void;
  readonly onRun?: (id: string) => void;
  readonly onSave: (body: Record<string, string>) => Promise<boolean>;
  readonly schedule: Schedule | null;
}) => {
  const { schedule } = props;
  const [when, setWhen] = useState(() =>
    whenOf(
      schedule?.cron ?? "0 8 * * 1-5",
      schedule?.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
    )
  );
  const changed = (event: Event) => {
    const form = event.currentTarget as HTMLFormElement;
    setWhen((now) => readWhen(form, now));
  };
  const cron = cronOf(when);
  const saved =
    schedule !== null && schedule.cron === cron && schedule.zone === when.zone;
  const remove = () =>
    schedule === null ? props.onCancel?.() : props.onRemove?.(schedule.id);
  const run = () => schedule && props.onRun?.(schedule.id);
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    const now = readWhen(form, when);
    await props.onSave({
      cron: cronOf(now),
      text: fieldOf(form, "text"),
      zone: now.zone,
      ...(schedule === null ? {} : { id: schedule.id }),
    });
  };
  return (
    <form
      class="setup-item stack stack--sm"
      onInput={changed}
      onSubmit={submit}
    >
      <WhenFields when={when} />
      <label class="field">
        <span class="label">The task: a title, then the details</span>
        <textarea
          class="textarea setup-item__text"
          defaultValue={schedule?.text ?? ""}
          name="text"
          placeholder={TASK_PLACEHOLDER}
          required
        />
      </label>
      <div class="row setup-item__end">
        <span class="hint">
          {saved && schedule.next !== null
            ? `${describe(when)} · next ${at(schedule.next)}`
            : `${describe(when)}, ${when.zone}`}
        </span>
        {props.onRun === undefined ? null : (
          <button
            class="button button--small button--secondary"
            onClick={run}
            type="button"
          >
            Run now
          </button>
        )}
        {(schedule === null ? props.onCancel : props.onRemove) ===
        undefined ? null : (
          <button
            class="button button--small button--secondary"
            onClick={remove}
            type="button"
          >
            Remove
          </button>
        )}
        <button
          class="button button--small button--primary"
          disabled={when.repeat === "weekly" && when.days.length === 0}
          type="submit"
        >
          {schedule === null ? "Add" : "Save"}
        </button>
      </div>
    </form>
  );
};

const WebhookItem = (props: {
  /** The key, while it shows: only after it is made or rotated. */
  readonly fresh: string | undefined;
  readonly onAsk: (asking: Asking) => void;
  readonly webhook: Webhook;
}) => {
  const { fresh, webhook } = props;
  const curl = curlOf(webhook.id, fresh ?? "YOUR_KEY");
  const rotate = () => props.onAsk({ id: webhook.id, kind: "rotate" });
  const remove = () => props.onAsk({ id: webhook.id, kind: "remove" });
  return (
    <article class="setup-item stack stack--sm">
      <div class="row setup-item__end">
        <span class="mono">{webhook.id}</span>
        <span class="hint">{`key ${webhook.hint}… · made ${at(webhook.createdAt)}`}</span>
        <button
          class="button button--small button--secondary"
          onClick={rotate}
          type="button"
        >
          Rotate key
        </button>
        <button
          class="button button--small button--secondary"
          onClick={remove}
          type="button"
        >
          Remove
        </button>
      </div>
      {fresh === undefined ? (
        <p class="hint">
          Factory shows a key only when it is made or rotated. Put the key in
          place of YOUR_KEY, or rotate it to get a new one.
        </p>
      ) : (
        <div class="notice notice--warn">
          Copy the key now: Factory does not show it again.
        </div>
      )}
      <div class="setup-curl">
        <pre class="setup-curl__text">{curl}</pre>
        <CopyButton text={curl} />
      </div>
    </article>
  );
};

export const ChannelSetup = (props: {
  readonly channel: string;
  readonly onError: (message: string) => void;
  readonly query: BoardQuery;
  readonly run: Run;
}) => {
  const path = `${FACTORY}/channels/${encodeURIComponent(props.channel)}`;
  const [setup, setSetup] = useState<Setup | null>(null);
  const [adding, setAdding] = useState(false);
  /** The keys that show now, by webhook. */
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [asking, setAsking] = useState<Asking | null>(null);
  const { onError } = props;
  const load = useCallback(() => {
    get<Setup>(path)
      .then(setSetup)
      .catch((failure) => onError(errorText(failure)));
  }, [path, onError]);
  useEffect(load, [load]);
  const act = async (write: () => Promise<unknown>) => {
    const done = await props.run(write);
    load();
    return done;
  };

  const save = async (body: Record<string, string>) => {
    const done = await act(() => post(`${path}/schedules`, body));
    if (done && !("id" in body)) {
      setAdding(false);
    }
    return done;
  };
  const toggleAdding = () => setAdding((now) => !now);
  const stopAdding = () => setAdding(false);
  const removeSchedule = (id: string) =>
    act(() => del(`${path}/schedules/${id}`));
  const runSchedule = (id: string) =>
    act(() => post(`${path}/schedules/${id}/run`));
  /** Makes a webhook, or gives one a new key, and shows the key. */
  const keyOf = async (url: string) => {
    try {
      const { id, key } = await post<{ id: string; key: string }>(url);
      setKeys((now) => ({ ...now, [id]: key }));
    } catch (failure) {
      onError(errorText(failure));
    }
    load();
  };
  const addWebhook = () => keyOf(`${path}/webhooks`);
  const confirm = async () => {
    const now = asking;
    setAsking(null);
    if (now?.kind === "rotate") {
      await keyOf(`${path}/webhooks/${now.id}/rotate`);
    } else if (now?.kind === "remove") {
      await act(() => del(`${path}/webhooks/${now.id}`));
    }
  };
  const cancel = () => setAsking(null);

  return (
    <aside class="board__pane">
      <header class="col-head">
        <h2 class="col-head__title">Setup</h2>
        <span class="col-head__meta truncate">{`of #${props.channel}`}</span>
        <span class="spacer" />
        <a
          aria-label="Close"
          class="col-head__tool"
          href={boardHref(props.query, { setup: false })}
          title="Close (Esc)"
        >
          ×
        </a>
      </header>
      {setup === null ? (
        <p class="empty">Loading…</p>
      ) : (
        <div class="pane__scroll setup">
          <section class="stack stack--sm">
            <div class="setup__head">
              <h3 class="card__title">Schedules</h3>
              <span class="hint">each makes a task here at its times</span>
              <span class="spacer" />
              <button
                aria-expanded={adding}
                class="side__tool"
                onClick={toggleAdding}
                title="New schedule"
                type="button"
              >
                +
              </button>
            </div>
            {setup.schedules.length === 0 && !adding ? (
              <p class="hint">No schedule. Add one with +.</p>
            ) : null}
            {setup.schedules.map((schedule) => (
              <ScheduleForm
                key={`${schedule.id}|${schedule.cron}|${schedule.zone}|${schedule.text}`}
                onRemove={removeSchedule}
                onRun={runSchedule}
                onSave={save}
                schedule={schedule}
              />
            ))}
            {adding ? (
              <ScheduleForm
                onCancel={stopAdding}
                onSave={save}
                schedule={null}
              />
            ) : null}
            <TimeZones />
          </section>
          <section class="stack stack--sm">
            <div class="setup__head">
              <h3 class="card__title">Webhooks</h3>
              <span class="hint">other systems make tasks here</span>
              <span class="spacer" />
              <button
                class="side__tool"
                onClick={addWebhook}
                title="New webhook, with its key"
                type="button"
              >
                +
              </button>
            </div>
            {setup.webhooks.length === 0 ? (
              <p class="hint">
                No webhook. Add one with +: you get a curl request with its key
                to copy.
              </p>
            ) : null}
            {setup.webhooks.map((webhook) => (
              <WebhookItem
                fresh={keys[webhook.id]}
                key={webhook.id}
                onAsk={setAsking}
                webhook={webhook}
              />
            ))}
          </section>
        </div>
      )}
      {asking === null ? null : (
        <Confirm
          action={asking.kind === "rotate" ? "Rotate key" : "Remove"}
          onCancel={cancel}
          onConfirm={confirm}
          text={
            asking.kind === "rotate"
              ? "The old key stops at once. Each system that uses it needs the new key."
              : "Requests to this webhook stop at once. The tasks that it made stay."
          }
          title={
            asking.kind === "rotate"
              ? `Rotate the key of webhook ${asking.id}?`
              : `Remove webhook ${asking.id}?`
          }
        />
      )}
    </aside>
  );
};
