import { useEffect, useState } from "preact/hooks";
import { get, post } from "../../shared/client/api.ts";
import { ChevronDown } from "../../shared/client/icons.tsx";
import type { AgentRun } from "../../shared/client/overview.ts";
import { FACTORY, useOverview } from "../../shared/client/overview.ts";
import { Inline, Rich } from "../../shared/client/text.tsx";
import { duration, shortAge } from "../../shared/client/time.ts";
import { AgentSide, RunChip } from "./agents.tsx";
import { LIVE_STATES, RUN_LABEL } from "./runs.ts";

/** What an agent did on a task: the run's result, then each step in one line. */

interface Step {
  readonly at: number;
  readonly failed: boolean;
  readonly kind: "say" | "tool";
  readonly output: string;
  readonly text: string;
  readonly tool: string;
}

interface RunView {
  readonly run: AgentRun;
  readonly steps: readonly Step[];
}

const POLL_MS = 2000;
const THOUSAND = 1000;

const clock = (at: number) =>
  at === 0
    ? ""
    : new Date(at).toLocaleTimeString(undefined, {
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      });

const StepRow = (props: { readonly step: Step }) => {
  const { step } = props;
  if (step.kind === "say") {
    return (
      <li
        class={step.failed ? "step step--say step--failed" : "step step--say"}
      >
        <span class="step__time">{clock(step.at)}</span>
        <div class="step__text">
          <Rich text={step.text} />
        </div>
      </li>
    );
  }
  return (
    <li class={step.failed ? "step step--failed" : "step"}>
      <span class="step__time">{clock(step.at)}</span>
      <details class="step__tool">
        <summary>
          <span class="caret">
            <ChevronDown />
          </span>
          <span class="step__name">{step.tool}</span>
          <code class="truncate">{step.text.replaceAll("\n", " ↵ ")}</code>
          {step.failed ? <span class="step__flag">failed</span> : null}
        </summary>
        <pre class="log">{`${step.text.includes("\n") ? `${step.text}\n\n` : ""}${step.output || "(no output)"}`}</pre>
      </details>
    </li>
  );
};

/** Which steps of the log show: all of them, what the agent said, or what failed. */
const SHOWS = {
  all: { pick: (_step: Step) => true, title: "All steps" },
  failed: { pick: (step: Step) => step.failed, title: "Failed" },
  said: { pick: (step: Step) => step.kind === "say", title: "What it said" },
};
type Show = keyof typeof SHOWS;
const SHOW_ORDER: readonly Show[] = ["all", "said", "failed"];

const Log = (props: {
  readonly live: boolean;
  readonly steps: readonly Step[];
}) => {
  const [show, setShow] = useState<Show>("all");
  const pick = (event: MouseEvent) =>
    setShow((event.currentTarget as HTMLButtonElement).value as Show);
  const steps = props.steps.filter(SHOWS[show].pick);
  return (
    <section class="card">
      <header class="card__head">
        <h2 class="card__title">Log</h2>
        <span class="hint">open a step for its output</span>
      </header>
      <div class="tabs">
        {SHOW_ORDER.map((one) => (
          <button
            aria-pressed={one === show}
            class="tabs__tab"
            key={one}
            onClick={pick}
            type="button"
            value={one}
          >
            {SHOWS[one].title}
            <span class="tabs__count">
              {props.steps.filter(SHOWS[one].pick).length}
            </span>
          </button>
        ))}
      </div>
      {steps.length === 0 ? (
        <p class="empty">
          {props.live && show === "all"
            ? "The sandbox starts…"
            : "No such steps."}
        </p>
      ) : (
        <ol class="steps">
          {steps.map((step) => (
            // Steps are only added at the end: the place of a step in the log is its key.
            <StepRow key={props.steps.indexOf(step)} step={step} />
          ))}
        </ol>
      )}
    </section>
  );
};

const Run = (props: {
  readonly id: string;
  readonly now: number;
  /** Tells the page whose run it is, for the sidebar. */
  readonly onAgent: (agent: string) => void;
}) => {
  const [view, setView] = useState<RunView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const live = view === null || LIVE_STATES.includes(view.run.state);
  const agent = view?.run.agent ?? null;
  const { onAgent } = props;
  useEffect(() => {
    if (agent !== null) {
      onAgent(agent);
    }
  }, [agent, onAgent]);
  useEffect(() => {
    const load = () =>
      get<RunView>(`${FACTORY}/runs/${props.id}`)
        .then(setView)
        .catch((failure: Error) => setError(failure.message));
    load();
    if (!live) {
      return;
    }
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [props.id, live]);
  const stop = () => {
    post(`${FACTORY}/runs/${props.id}/stop`).catch((failure: Error) =>
      setError(failure.message)
    );
  };
  if (view === null) {
    return <p class="empty">{error ?? "Loading…"}</p>;
  }
  const { run, steps } = view;
  const tools = steps.filter((step) => step.kind === "tool");
  return (
    <div class="fpage stack">
      <div class="page-head page-head--tight">
        <div>
          <span class="eyebrow">
            <a href={`/agents/${run.agent}`}>{run.agent}</a>
            {" worked on "}
            <a href={`/board/tasks/${run.taskId}`}>{`task #${run.taskId}`}</a>
            {` in #${run.channel}`}
          </span>
          <h1 class="title title--small">{run.title}</h1>
        </div>
        <div class="row">
          <RunChip run={run} />
          {live ? (
            <button
              class="button button--small button--secondary"
              onClick={stop}
              type="button"
            >
              Stop
            </button>
          ) : null}
        </div>
      </div>
      {error === null ? null : <div class="notice notice--bad">{error}</div>}
      {run.note === null || run.note === "" ? null : (
        <div class={run.state === "done" ? "notice" : "notice notice--warn"}>
          <Inline text={run.note} />
        </div>
      )}
      <dl class="facts">
        <dt>time</dt>
        <dd>{duration((run.endedAt ?? props.now) - run.startedAt)}</dd>
        <dt>steps</dt>
        <dd>
          {`${tools.length}${tools.some((step) => step.failed) ? `, ${tools.filter((step) => step.failed).length} failed` : ""}`}
        </dd>
        <dt>tokens</dt>
        <dd>
          {run.tokens === 0
            ? "—"
            : `${Math.round(run.tokens / THOUSAND)}k${run.cost > 0 ? ` · $${run.cost.toFixed(2)}` : ""}`}
        </dd>
        <dt>started</dt>
        <dd>{new Date(run.startedAt).toLocaleString()}</dd>
      </dl>
      <Log live={live} steps={steps} />
    </div>
  );
};

export const RunPage = (props: {
  readonly id: string;
  readonly now: number;
}) => {
  const { data } = useOverview();
  const [agent, setAgent] = useState<string | null>(null);
  return (
    <div class="workspace">
      <AgentSide agents={data?.agents ?? []} selected={agent} />
      <section class="workspace__main">
        <Run id={props.id} now={props.now} onAgent={setAgent} />
      </section>
    </div>
  );
};

/** The runs of a task, in the thread's pane. `stamp` changes when the thread does. */
export const TaskRuns = (props: {
  readonly now: number;
  readonly stamp: unknown;
  readonly taskId: string;
}) => {
  const [runs, setRuns] = useState<readonly AgentRun[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of the thread loads the runs again.
  useEffect(() => {
    get<{ runs: AgentRun[] }>(`${FACTORY}/runs`, { task: props.taskId })
      .then((answer) => setRuns(answer.runs))
      .catch(() => undefined);
  }, [props.taskId, props.stamp]);
  return runs.length === 0 ? null : (
    <ul class="task-runs">
      {runs.map((run) => (
        <li key={run.id}>
          <a
            class="task-run"
            href={`/runs/${run.id}`}
            title="Open the log of this run"
          >
            <span
              class={`task-run__state task-run__state--${RUN_LABEL[run.state].chip}`}
            >
              {RUN_LABEL[run.state].text}
            </span>
            <span class="truncate">{run.agent}</span>
            <span class="task-run__meta">
              {`${duration((run.endedAt ?? props.now) - run.startedAt)} · ${run.steps} steps · ${shortAge(run.startedAt, props.now)}`}
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
};
