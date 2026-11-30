import { useCallback, useEffect, useRef, useState } from "preact/hooks";
import { del, get, post } from "../../shared/client/api.ts";
import { Checks, values } from "../../shared/client/editor.tsx";
import {
  type Agent,
  type AgentRun,
  FACTORY,
  type Overview,
  type Schedule,
  useOverview,
} from "../../shared/client/overview.ts";
import { navigate, useUrl } from "../../shared/client/route.ts";
import { Select } from "../../shared/client/select.tsx";
import { plain } from "../../shared/client/text.tsx";
import { duration, shortAge } from "../../shared/client/time.ts";
import { consumes, RUN_LABEL } from "./runs.ts";

/** The agents: who they are, what they can reach, and what they did. */

/** The form of an agent: the Save button in the head of the page sends it. */
const FORM = "agent";
const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh"];
const RUNS_SHOWN = 15;
const COMMA = /\s*,\s*/;
const TRAILING_SLASH = /\/$/;

export const RunChip = (props: { readonly run: AgentRun }) => (
  <span class={`chip chip--${RUN_LABEL[props.run.state].chip}`}>
    {RUN_LABEL[props.run.state].text}
  </span>
);

/** The runs of an agent, newest first. Each is a row to read at a glance: what the task was, and how the run ended. */
const RunRows = (props: {
  readonly now: number;
  readonly runs: readonly AgentRun[];
}) => (
  <>
    {props.runs.map((run) => {
      const { chip, text } = RUN_LABEL[run.state];
      const note = plain(run.note ?? "");
      return (
        <article class="entry" key={run.id}>
          <div class="entry__gutter">
            <span class={`task-run__state task-run__state--${chip}`} />
          </div>
          <div class="entry__body">
            <div class="entry__head">
              <a class="entry__title" href={`/runs/${run.id}`}>
                {run.title}
              </a>
              <time class="age">{shortAge(run.startedAt, props.now)}</time>
            </div>
            {note === "" ? null : <p class="entry__excerpt">{note}</p>}
            <div class="entry__meta">
              <span class={`task-run__state--${chip}`}>{text}</span>
              <a href={`/board/tasks/${run.taskId}`}>{`#${run.taskId}`}</a>
              <span>{`#${run.channel}`}</span>
              <span>
                {duration((run.endedAt ?? props.now) - run.startedAt)}
              </span>
              <span>{`${run.steps} steps`}</span>
            </div>
          </div>
        </article>
      );
    })}
  </>
);

const status = (agent: Agent) => {
  if (!agent.enabled) {
    return { chip: "skipped", text: "off" };
  }
  const [live] = agent.live;
  if (live !== undefined) {
    return {
      chip: "running",
      text:
        agent.live.length === 1
          ? `on #${live.taskId}`
          : `${agent.live.length} tasks`,
    };
  }
  return { chip: "queued", text: "idle" };
};

/** The agents in the sidebar of their pages, each with what it does now. */
export const AgentSide = (props: {
  readonly agents: readonly Agent[];
  readonly selected: string | null;
}) => (
  <aside class="workspace__side">
    <nav aria-label="Agents" class="side__scroll">
      <div class="side__head">
        <span class="label">Agents</span>
        <span class="spacer" />
        <a
          aria-current={props.selected === "new" ? "page" : undefined}
          class="side__tool"
          href="/agents/new"
          title="New agent"
        >
          +
        </a>
      </div>
      {props.agents.length === 0 ? (
        <p class="side__empty">No agent yet. Make one with +.</p>
      ) : null}
      {props.agents.map((agent) => {
        const now = status(agent);
        return (
          <a
            aria-current={agent.name === props.selected ? "page" : undefined}
            class="side__item"
            href={`/agents/${agent.name}`}
            key={agent.name}
            title={agent.description}
          >
            <span class={`side__dot side__dot--${now.chip}`} />
            <span class="truncate">{agent.name}</span>
            <span class="spacer" />
            <span class="side__state">{now.text}</span>
          </a>
        );
      })}
    </nav>
  </aside>
);

interface Row extends Schedule {
  readonly key: number;
}

const zoneHere = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** The schedules of an agent: each makes a task for the agent at its times. */
const Schedules = (props: {
  readonly agent: Agent | null;
  readonly channels: readonly string[];
  readonly onRun: (index: number) => void;
}) => {
  const [rows, setRows] = useState<Row[]>(() =>
    (props.agent?.schedules ?? []).map((schedule, key) => ({
      ...schedule,
      key,
    }))
  );
  const add = () =>
    setRows((now) => [
      ...now,
      {
        channel: props.agent?.channels[0]?.replace(TRAILING_SLASH, "") ?? "",
        cron: "0 8 * * *",
        key: Date.now(),
        text: "",
        zone: zoneHere(),
      },
    ]);
  const remove = (event: MouseEvent) => {
    const key = Number((event.currentTarget as HTMLButtonElement).value);
    setRows((now) => now.filter((row) => row.key !== key));
  };
  const run = (event: MouseEvent) =>
    props.onRun(Number((event.currentTarget as HTMLButtonElement).value));
  return (
    <div class="stack stack--sm">
      {rows.length === 0 ? (
        <p class="hint">
          No schedule. The agent works only when a task comes to its channels.
        </p>
      ) : null}
      {rows.map((row, index) => {
        const next = props.agent?.next[row.key] ?? null;
        const saved = row.key < (props.agent?.schedules.length ?? 0);
        return (
          <div class="schedule" key={row.key}>
            <label class="field">
              <span class="label">When (cron)</span>
              <input
                class="input mono"
                defaultValue={row.cron}
                name="schedule.cron"
                placeholder="0 8 * * *"
                required
              />
            </label>
            <label class="field">
              <span class="label">Time zone</span>
              <input
                class="input"
                defaultValue={row.zone}
                name="schedule.zone"
                required
              />
            </label>
            <label class="field">
              <span class="label">Task in channel</span>
              <input
                class="input"
                data-suggest="channels"
                defaultValue={row.channel}
                name="schedule.channel"
                placeholder="ops/checks"
                required
              />
            </label>
            <label class="field schedule__text">
              <span class="label">The task: a title, then the details</span>
              <textarea
                class="textarea"
                defaultValue={row.text}
                name="schedule.text"
                placeholder={
                  "Check the logs of production for new errors\nLook at the last hour. Make a task in #pipes/dev for each new error."
                }
                required
              />
            </label>
            <div class="schedule__end">
              {saved ? (
                <>
                  <span class="hint">
                    {next === null
                      ? "no next run"
                      : `next ${new Date(next).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`}
                  </span>
                  <button
                    class="button button--small button--secondary"
                    onClick={run}
                    type="button"
                    value={index}
                  >
                    Run now
                  </button>
                </>
              ) : (
                <span class="hint">save the agent to start it</span>
              )}
              <button
                aria-label="Remove the schedule"
                class="button button--small button--secondary"
                onClick={remove}
                type="button"
                value={row.key}
              >
                Remove
              </button>
            </div>
          </div>
        );
      })}
      <div>
        <button
          class="button button--small button--secondary"
          onClick={add}
          type="button"
        >
          + Add a schedule
        </button>
      </div>
      <datalist id="channels">
        {props.channels.map((channel) => (
          <option key={channel} value={channel} />
        ))}
      </datalist>
    </div>
  );
};

const Section = (props: {
  readonly children: preact.ComponentChildren;
  readonly hint: string;
  readonly title: string;
}) => (
  <section class="card">
    <header class="card__head">
      <h2 class="card__title">{props.title}</h2>
      <span class="hint truncate">{props.hint}</span>
    </header>
    <div class="card__body stack">{props.children}</div>
  </section>
);

/** The form's values as an agent. */
const agentOf = (form: FormData) => {
  const all = (name: string) => form.getAll(name).map(String);
  const crons = all("schedule.cron");
  const zones = all("schedule.zone");
  const channels = all("schedule.channel");
  const texts = all("schedule.text");
  return {
    channels: [
      ...values(form, "channels"),
      ...String(form.get("patterns") ?? "")
        .split(COMMA)
        .filter((pattern) => pattern !== ""),
    ],
    description: String(form.get("description") ?? ""),
    enabled: form.has("enabled"),
    image: String(form.get("image") ?? "").trim(),
    instructions: String(form.get("instructions") ?? ""),
    maxTurns: Number(form.get("maxTurns")),
    model: String(form.get("model") ?? ""),
    name: String(form.get("name") ?? "").trim(),
    parallel: Number(form.get("parallel")),
    projects: values(form, "projects"),
    resources: values(form, "resources"),
    schedules: crons.map((cron, index) => ({
      channel: (channels[index] ?? "").trim(),
      cron: cron.trim(),
      text: (texts[index] ?? "").trim(),
      zone: (zones[index] ?? "").trim(),
    })),
    secrets: values(form, "secrets"),
    skills: values(form, "skills"),
    thinking: String(form.get("thinking") ?? ""),
  };
};

interface SectionProps {
  readonly agent: Agent | null;
  readonly overview: Overview;
}

const RoleSection = (props: Pick<SectionProps, "agent">) => {
  const { agent } = props;
  return (
    <Section hint="Who it is and how it must work" title="Role">
      <div class="fields">
        <label class="field">
          <span class="label">Name</span>
          <input
            class="input mono"
            defaultValue={agent?.name ?? ""}
            name="name"
            pattern="[a-z0-9][a-z0-9\-]*"
            placeholder="sre"
            readOnly={agent !== null}
            required
          />
        </label>
        <label class="field fields__wide">
          <span class="label">Role, in one line</span>
          <input
            class="input"
            defaultValue={agent?.description ?? ""}
            name="description"
            placeholder="Reads the logs of production and reports new errors."
          />
        </label>
      </div>
      <label class="field">
        <span class="label">Instructions</span>
        <textarea
          class="textarea"
          defaultValue={agent?.instructions ?? ""}
          name="instructions"
          placeholder={
            "What it must do with a task, step by step.\nWhere it must hand the work on: “make a task in #pipes/dev for each new error”."
          }
        />
      </label>
      <label class="check">
        <input
          defaultChecked={agent?.enabled ?? true}
          name="enabled"
          type="checkbox"
        />
        It takes tasks and runs its schedules
      </label>
    </Section>
  );
};

const SandboxSection = (props: SectionProps) => {
  const { agent, overview } = props;
  return (
    <Section hint="What its tools can reach" title="Sandbox">
      <div class="fields">
        <div class="field">
          <span class="label">Repositories</span>
          <Checks
            chosen={agent?.projects ?? []}
            empty="No project yet. Add one in Setup."
            name="projects"
            options={overview.projects.map((project) => project.name)}
          />
        </div>
        <div class="field">
          <span class="label">Shared resources</span>
          <Checks
            chosen={agent?.resources ?? []}
            empty="No shared resource yet. Add one in Setup."
            name="resources"
            options={overview.resources.map((resource) => resource.name)}
          />
        </div>
        <div class="field">
          <span class="label">Secrets, as environment variables</span>
          <Checks
            chosen={agent?.secrets ?? []}
            empty="No secret yet. Add one in Setup."
            name="secrets"
            options={overview.secrets}
          />
        </div>
      </div>
      <label class="field">
        <span class="label">Container image</span>
        <input
          class="input mono"
          defaultValue={agent?.image ?? ""}
          name="image"
          placeholder={`${overview.image}  (Factory's own: git, curl, ripgrep, jq)`}
        />
      </label>
    </Section>
  );
};

const ModelSection = (props: SectionProps) => {
  const { agent, overview } = props;
  const models =
    agent === null ||
    agent.model === "" ||
    overview.models.includes(agent.model)
      ? overview.models
      : [agent.model, ...overview.models];
  return (
    <Section
      hint="The brain: it runs in Factory, not in the sandbox"
      title="Model"
    >
      <div class="fields fields--model">
        <div class="field">
          <span class="label">Model</span>
          <Select
            label="Model"
            name="model"
            options={[
              { label: "Choose a model…", value: "" },
              ...models.map((model) => ({ label: model, value: model })),
            ]}
            value={agent?.model ?? ""}
          />
        </div>
        <div class="field">
          <span class="label">Thinking</span>
          <Select
            label="Thinking"
            name="thinking"
            options={THINKING.map((level) => ({ label: level, value: level }))}
            value={agent?.thinking ?? "medium"}
          />
        </div>
        <label class="field">
          <span class="label">Most tool rounds</span>
          <input
            class="input mono"
            defaultValue={String(agent?.maxTurns ?? 80)}
            inputMode="numeric"
            name="maxTurns"
            pattern="[0-9]+"
            required
          />
        </label>
        <label class="field">
          <span class="label">Tasks at one time</span>
          <input
            class="input mono"
            defaultValue={String(agent?.parallel ?? 1)}
            inputMode="numeric"
            name="parallel"
            pattern="[0-9]+"
            required
          />
        </label>
      </div>
      {overview.models.length === 0 ? (
        <div class="notice notice--warn">
          No model has credentials. Add a secret with the provider's key
          (ANTHROPIC_API_KEY, OPENAI_API_KEY) in Setup, or log in with Pi on
          this computer.
        </div>
      ) : null}
    </Section>
  );
};

const when = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** What an agent is and what it did, to read: its work now, where its tasks come from, and its runs. */
const Activity = (props: {
  readonly agent: Agent;
  readonly now: number;
  readonly runs: readonly AgentRun[];
}) => {
  const { agent } = props;
  return (
    <>
      <dl class="facts facts--read">
        <dt>now</dt>
        <dd>
          {agent.live.length === 0
            ? status(agent).text
            : agent.live.map((run) => (
                <a class="fact-line" href={`/runs/${run.id}`} key={run.id}>
                  {`works on #${run.taskId}`}
                </a>
              ))}
        </dd>
        <dt>channels</dt>
        <dd>
          {agent.channels.length === 0 ? "none" : null}
          {agent.channels.map((channel) => (
            <a
              class="fact-line"
              href={`/board?channel=${encodeURIComponent(channel)}`}
              key={channel}
            >{`#${channel}`}</a>
          ))}
        </dd>
        <dt>schedules</dt>
        <dd>
          {agent.schedules.length === 0 ? "none" : null}
          {agent.schedules.map((schedule, index) => {
            const next = agent.next[index] ?? null;
            return (
              <span
                class="fact-line"
                key={`${schedule.cron}|${schedule.channel}`}
              >
                <span class="mono">{schedule.cron}</span>
                {` → #${schedule.channel}`}
                <span class="muted">
                  {next === null ? "" : ` · next ${when(next)}`}
                </span>
              </span>
            );
          })}
        </dd>
        <dt>model</dt>
        <dd>{`${agent.model || "none"} · ${agent.thinking}`}</dd>
      </dl>
      <section class="card">
        <header class="card__head">
          <h2 class="card__title">Runs</h2>
          <span class="hint">the newest first; open one for its log</span>
        </header>
        {props.runs.length === 0 ? (
          <p class="empty">It did no task yet.</p>
        ) : (
          <RunRows now={props.now} runs={props.runs} />
        )}
      </section>
    </>
  );
};

/** The name of the agent with what it does now, and its role in one line. */
const AgentTitle = (props: { readonly agent: Agent | null }) => {
  const { agent } = props;
  if (agent === null) {
    return <h1 class="title title--small">New agent</h1>;
  }
  const now = status(agent);
  return (
    <div>
      <h1 class="title title--small">
        {agent.name}
        <span class={`chip chip--${now.chip}`}>{now.text}</span>
      </h1>
      {agent.description === "" ? null : (
        <p class="page-head__lede">{agent.description}</p>
      )}
    </div>
  );
};

const AgentTabs = (props: {
  readonly name: string;
  readonly settings: boolean;
}) => (
  <nav aria-label="Views of the agent" class="tabs">
    <a
      aria-current={props.settings ? undefined : "page"}
      class="tabs__tab"
      href={`/agents/${props.name}`}
    >
      Activity
    </a>
    <a
      aria-current={props.settings ? "page" : undefined}
      class="tabs__tab"
      href={`/agents/${props.name}?tab=settings`}
    >
      Settings
    </a>
  </nav>
);

/** The page of one agent: what it did (Activity), and its definition (Settings). A new agent has only its definition. */
const AgentEditor = (props: {
  readonly agent: Agent | null;
  readonly now: number;
  readonly onChange: () => void;
  readonly overview: Overview;
  /** The Settings show, not the Activity. */
  readonly settings: boolean;
}) => {
  const { agent, overview } = props;
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [sure, setSure] = useState(false);
  const [runs, setRuns] = useState<readonly AgentRun[]>([]);
  const name = agent?.name ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the overview comes again every few seconds, and the runs with it.
  useEffect(() => {
    if (name !== null) {
      get<{ runs: AgentRun[] }>(`${FACTORY}/runs`, {
        agent: name,
        limit: RUNS_SHOWN,
      })
        .then((answer) => setRuns(answer.runs))
        .catch(() => undefined);
    }
  }, [name, overview]);
  const write = async (work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
      props.onChange();
      return true;
    } catch (failure) {
      setError((failure as Error).message);
      return false;
    }
  };
  const save = async (event: SubmitEvent) => {
    event.preventDefault();
    const next = agentOf(new FormData(event.currentTarget as HTMLFormElement));
    // The model is Factory's own dropdown, so the browser cannot check it.
    if (next.model === "") {
      setError("Choose a model. Without one the agent cannot do a task.");
      return;
    }
    if (await write(() => post(`${FACTORY}/agents`, next))) {
      setSaved(true);
      navigate(`/agents/${next.name}?tab=settings`);
    }
  };
  const edited = () => setSaved(false);
  const remove = async () => {
    if (!sure) {
      setSure(true);
      return;
    }
    if (await write(() => del(`${FACTORY}/agents/${name}`))) {
      navigate("/agents");
    }
  };
  const runNow = (index: number) =>
    write(() => post(`${FACTORY}/agents/${name}/schedules/${index}`));
  // Channels that the agent has and the board does not (a prefix such as `pipes/`) stay as text.
  const patterns = (agent?.channels ?? []).filter(
    (channel) => !overview.channels.includes(channel)
  );
  const settings = props.settings || agent === null;
  return (
    <div class="fpage stack">
      <div class="page-head page-head--sticky page-head--tight">
        <AgentTitle agent={agent} />
        {settings ? (
          <div class="row">
            {saved ? <span class="hint">Saved.</span> : null}
            {agent === null ? null : (
              <button
                class="button button--small button--secondary"
                onClick={remove}
                type="button"
              >
                {sure ? "Really delete it?" : "Delete"}
              </button>
            )}
            <button class="button button--primary" form={FORM} type="submit">
              Save
            </button>
          </div>
        ) : null}
      </div>
      {agent === null ? null : (
        <AgentTabs name={agent.name} settings={settings} />
      )}
      {error === null ? null : <div class="notice notice--bad">{error}</div>}
      {agent === null || settings ? null : (
        <Activity agent={agent} now={props.now} runs={runs} />
      )}
      {/* The form stays while Activity shows: its edits are not lost. */}
      <form
        class="stack"
        hidden={!settings}
        id={FORM}
        onInput={edited}
        onSubmit={save}
      >
        <RoleSection agent={agent} />
        <Section
          hint="The tasks of these channels are its work"
          title="Channels"
        >
          <Checks
            chosen={agent?.channels ?? []}
            empty="The board has no channel yet. Make one on the board, or write a name below."
            name="channels"
            options={overview.channels}
          />
          <label class="field">
            <span class="label">More channels, with commas</span>
            <input
              class="input mono"
              defaultValue={patterns.join(", ")}
              name="patterns"
              placeholder="pipes/  (pipes and all channels below it)"
            />
          </label>
        </Section>
        <Section hint="Each makes a task for this agent" title="Schedules">
          <Schedules
            agent={agent}
            channels={overview.channels}
            onRun={runNow}
          />
        </Section>
        <SandboxSection agent={agent} overview={overview} />
        <Section
          hint="Skills in a repository's .agents/skills are found without a setting"
          title="Skills"
        >
          <Checks
            chosen={agent?.skills ?? []}
            empty="No skill yet. Write or upload one in Setup."
            name="skills"
            options={overview.skills.map((skill) => skill.name)}
          />
        </Section>
        <ModelSection agent={agent} overview={overview} />
      </form>
    </div>
  );
};

/**
 * The agents that do the tasks of a channel, in the channel's head on the board, and a menu to
 * give the channel to one more agent.
 */
export const ChannelAgents = (props: { readonly channel: string }) => {
  const [agents, setAgents] = useState<readonly Agent[] | null>(null);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const load = useCallback(() => {
    get<Overview>(FACTORY)
      .then((overview) => setAgents(overview.agents))
      .catch(() => undefined);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new channel can be the first sight of a new agent.
  useEffect(load, [props.channel]);
  useEffect(() => {
    if (!open) {
      return;
    }
    const close = (event: MouseEvent) => {
      if (!root.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);
  if (agents === null) {
    return null;
  }
  const here = agents.filter(
    (agent) => agent.enabled && consumes(agent, props.channel)
  );
  const others = agents.filter((agent) => !consumes(agent, props.channel));
  const toggle = () => setOpen((now) => !now);
  const assign = async (event: MouseEvent) => {
    const name = (event.currentTarget as HTMLButtonElement).value;
    const agent = agents.find((one) => one.name === name);
    setOpen(false);
    if (agent !== undefined) {
      await post(`${FACTORY}/agents`, {
        ...agent,
        channels: [...agent.channels, props.channel],
      }).catch(() => undefined);
      load();
    }
  };
  return (
    <span class="col-head__agents" ref={root}>
      {here.map((agent) => (
        <a
          href={`/agents/${agent.name}`}
          key={agent.name}
          title={`${agent.name} does the tasks of this channel${agent.description === "" ? "" : `: ${agent.description}`}`}
        >
          {agent.name}
        </a>
      ))}
      {others.length === 0 && agents.length > 0 ? null : (
        <button
          aria-expanded={open}
          aria-haspopup="menu"
          class="col-head__assign"
          onClick={toggle}
          title="Give the tasks of this channel to an agent"
          type="button"
        >
          + agent
        </button>
      )}
      {open ? (
        <div class="menu menu--wide" role="menu">
          {others.map((agent) => (
            <button
              class="menu__item"
              key={agent.name}
              onClick={assign}
              role="menuitem"
              type="button"
              value={agent.name}
            >
              <span class="truncate">{agent.name}</span>
            </button>
          ))}
          <a class="menu__item" href="/agents/new" role="menuitem">
            New agent…
          </a>
        </div>
      ) : null}
    </span>
  );
};

export const AgentsPage = (props: {
  /** The agent in the address, `new`, or null. */
  readonly name: string | null;
  readonly now: number;
}) => {
  const { data, error, reload } = useOverview();
  const url = useUrl();
  if (data === null) {
    return <p class="empty">{error ?? "Loading…"}</p>;
  }
  const selected = props.name ?? data.agents[0]?.name ?? "new";
  const agent = data.agents.find((one) => one.name === selected) ?? null;
  return (
    <div class="workspace">
      <AgentSide agents={data.agents} selected={selected} />
      <section class="workspace__main">
        <AgentEditor
          agent={agent}
          key={selected}
          now={props.now}
          onChange={reload}
          overview={data}
          settings={url.searchParams.get("tab") === "settings"}
        />
      </section>
    </div>
  );
};
