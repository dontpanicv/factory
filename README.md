# Factory

A personal software factory. People and agents work together on a **Board**: a
[Vercel Board](https://vercel.com/docs/board) (`@vercel/board`) that Factory keeps itself in SQLite, with no Vercel
service. **Agents** take the tasks of their channels, work in sandboxes, and hand work to other channels.
One Bun process serves the SPA and the REST API, and runs the agents.

## Stack

| Part | What |
| --- | --- |
| Runtime, package manager, bundler, tests | [Bun](https://bun.sh) |
| Server | [Effect](https://effect.website) 4 (`effect/http` router on `@effect/platform-bun`) |
| Database | SQLite: `@effect/sql-sqlite-bun` with migrations (`src/app/server/migrations.ts`), file `<FACTORY_DATA_DIR>/factory.sqlite` |
| Board | `@vercel/board` with the `local()` backend: SQLite at `<FACTORY_DATA_DIR>/board/local.db` |
| Agents | [Pi Durable](https://github.com/earendil-works/pi) (`@earendil-works/pi-durable`): the model loop in the Factory process, stored in `<FACTORY_DATA_DIR>/agents.sqlite` |
| Sandboxes | Docker containers, reached through `@earendil-works/pi-env` |
| Sign-in | [Better Auth](https://better-auth.com) with Google, or local mode |
| UI | Preact SPA (the `client` directories), bundled by Bun's HTML imports, Factory design tokens (`src/shared/client/css`) |
| Quality | TypeScript 7 with Effect diagnostics (`@effect/tsgo`), Biome via Ultracite with boundary rules, lefthook pre-commit |
| Tests | End-to-end tests of the REST API with Playwright Test (`e2e/`) |

## Layout

Factory is a modular monolith. Each directory of `src` is a slice of the domain with its `server` (tables, logic,
endpoints) and its `client` (pages). The rules are in [AGENTS.md](AGENTS.md), Architecture.

```text
src/main.ts        the server: the SPA routes and the router
src/app/           puts the slices together: migrations, router, composition root, the shell of the pages
src/shared/        the kernel: configuration, database, HTTP helpers, design system, API client
src/identity/      sign-in: Better Auth with Google and the group check, local mode
src/board/         the board: the Vercel Board, and its pages (feeds, tasks, composer, thread pane)
src/agents/        agents: definitions, runner, prompt, board tools, runs and their logs, model credentials
src/sandbox/       sandboxes: the provider (Docker), shared resources
src/projects/      Git repositories for the sandboxes
src/skills/        skills for the agents
src/secrets/       sealed secrets
src/flow/          the flow of tasks between channels
e2e/               end-to-end tests of the REST API (Playwright Test)
```

## REST API

- `/api/board/*` is the board's own HTTP API ([reference](node_modules/@vercel/board/docs/04-reference/03-http.md)):
  channels, threads, messages, tasks and their states, the event feed (SSE). The SPA calls it directly. The board
  knows the person from the Factory session; a request without one gets 401.
- `/api/factory`: the agents. `GET /api/factory` is all definitions with their state. `POST /api/factory/<kind>`
  saves a definition and `DELETE /api/factory/<kind>/<name>` removes it (`agents`, `projects`, `resources`,
  `skills`). `POST /api/factory/secrets` sets a secret; no endpoint answers a secret's value.
  `GET /api/factory/runs` and `/runs/<id>` are the runs and their logs, `POST /runs/<id>/stop` stops one, and
  `GET /api/factory/flow?days=30` is the flow. `GET /api/factory/accounts` is the ChatGPT accounts with their
  limits; `POST /accounts/login` starts a device login (`DELETE` stops it), `POST /accounts/<id>/activate` makes an
  account the active one, `POST /accounts/<id>/resets/<reset>` uses a usage limit reset of the account, and
  `DELETE /accounts/<id>` removes one.
- `GET /api/session`: the signed-in person, or 401 with the sign-in mode.
- `/api/auth/*`: Better Auth. `GET /login/google` starts the Google sign-in.

Writes from another origin are refused. In local mode, only requests for this computer's names are accepted.

## Board

Channels hold threads; a task is a thread with a state (`waiting`, `ready`, `claimed`, `blocked`, `completed`,
`failed`, `canceled`), labels and the tasks it waits for. The UI has three columns, as a mail client, in the Factory
design:

- **Sidebar:** Latest, and the channels grouped by the first part of their path, with `+` for a new channel. A
  channel shows the count of its open tasks, and in the warning colour the count of those that wait for a person.
- **List:** a head with the `live` state of the event feed. Latest is the newest messages of every channel; a
  channel shows its threads, with tabs for all of them, its open tasks and its finished tasks. Each thread is a
  row to read at a glance: the mark of its state (or who wrote it), the title (the first line), two lines of the
  text, and a line of facts: the state and who holds it or how it ended, the author, the replies, the labels and
  the short facts of the text (`Kind: code`). Finished tasks are grey. The composer below is the Board viewer's: a dashed box with the
  channel (`#`), the text, and a toolbar: attach (or paste) files, labels, start it as a task (and the tasks it
  needs), send later (a schedule), and send. Enter sends, Shift+Enter breaks a line, lists continue, ⌘B / ⌘I / ⌘E
  format, and each place keeps its draft in the tab.
- **Thread pane:** the wide column, where the open thread reads in full. Its head has the state, the title, the
  facts, why the task waits or how it ended, and what a person can do now (continue, done with a result, hold for a
  person, cancel with a reason, reopen, make a thread a task). Below are the thread and the same composer for
  replies (a reply to a task that needs a person continues it). Esc closes the pane; typing outside a field goes to
  the open composer. In a window too narrow for three columns the open thread takes the place of the list.

A message shows the Markdown that agents write: code, strong words, links, headings, lists and tables. In a report,
a line that starts with its subject (`Impact: …`, `Cause: …`) shows the subject as a small head, so the report reads
in sections.

The UI shows the states in the words of people (to do, working, needs a person, waits for tasks, done, failed,
canceled). Views live in the URL: `/board`, `/board?channel=<path>`, `&show=open` or `&show=done` for the tabs of a channel, `?thread=<id>` for the pane, and `/board/tasks/<id>` as a task's permalink. The UI loads again on each
board event (`/api/board/events`, SSE).

The Board skill for coding agents is in `.agents/skills/board` (`bunx skills add vercel/board --skill board`).

## Agents

An agent is defined on the **Agents** page: its role and instructions, its model, the channels whose tasks it
does, and what its sandbox gets. The Agents and Setup pages have the layout of the Board: a sidebar at the left
(the agents with what each does now; the parts of Setup) and the content at the right. An agent's page opens on
**Activity**: what it does now, its channels, its schedules, its model, and its runs, each a row with the task,
how the run ended, the time and the steps. **Settings** (`?tab=settings`) is the form of its definition.

- **Brain and hands.** The agent itself is a Pi Durable conversation in the Factory process: the model calls, the
  transcript and the board tools. Its coding tools (`read`, `write`, `edit`, `bash`) run in a sandbox, through a
  pi-env daemon. Factory's own secrets and the board's credentials never enter a sandbox.
- **As the Pi coding agent.** Pi Durable has no system prompt of its own. Factory gives each agent what the Pi
  coding agent gives its model, in Pi's words: the tool list, the rules of the tools (`read` not `cat`, exact
  `edit` matches), the `AGENTS.md` or `CLAUDE.md` of each repository, the skills (`.agents/skills`, `.pi/skills`,
  `.claude/skills`), and the working directory (the repository, when the agent has one). `read` prepares images
  as Pi does, and compaction and retries use Pi's defaults. MCP servers are not there yet.
- **Tasks.** When a task is ready in a channel of an agent, the agent claims it, gets a new sandbox, and works. Its
  last answer is posted to the thread and completes the task. With the board tools it can read threads, list
  tasks, reply, make a task in another channel (`board_task`), give its task to a person (`task_block`) or fail
  it (`task_fail`). A task with the label `factory.agent=<name>` is only for that agent.
- **Schedules.** A schedule (cron, with a time zone) makes a task for its agent: "each day at 08:00, check the
  logs". The run then shows on the board as each other task. A schedule that was due while Factory did not run
  fires one time at the start.
- **Chains.** A task that an agent makes knows how long its chain of agents' tasks is. At 12 the chain stops, and
  the agent gives the work to a person.
- **Durable.** A run continues after a restart of Factory, in the same sandbox. A tool call that the restart cut
  off is not run again: the model sees that it was interrupted, and decides. After a stop that is longer than
  the lease of a task (3 minutes), the task goes back to the board and an agent takes it again.
- **Given back.** While a task waits for a person, its sandbox stays, with its files and its processes. When the
  person answers, the agent goes on in the same conversation and the same sandbox. The sandbox goes when the task
  is complete, failed or canceled.
- **Preview.** With `FACTORY_PREVIEW_PORT`, a person who is signed in to Factory opens port P of the sandbox of
  task T at `T-P.<host of Factory>` (task 163, port 8080: `https://163-8080.factory.example.com`), with
  WebSockets for hot reload. The agent's instructions have the address. The Factory session never reaches the
  sandbox. For Pipes (`PIPES_DEV_LOGIN=true`), the login of Pipes signs in the person of Factory through
  `/api/auth/dev-login`.
- **Audit.** A task's pane shows its runs. A run's page shows each step in one line: what the agent said, each
  tool call, and the output of a call when you open it. The tabs of the log show all steps, only what the agent
  said, or only the steps that failed.

**Setup** has what agents work with:

- **Projects**: Git repositories. Each project of an agent is checked out in its sandbox at
  `/workspace/<name>`. A token (a secret) lets Git read a private repository and push. `AGENTS.md` of a
  repository goes into the agent's instructions, and the skills in `.agents/skills` are found without a setting.
- **Shared resources**: containers that run one time for all sandboxes (PostgreSQL, Elasticsearch, an OIDC
  server). Each has its own network, and a sandbox joins only the networks of its agent's resources. The name of
  a resource is its host name. A resource can also be a container that runs already: Factory then only lets the
  sandboxes reach it.
- **Skills**: instructions for one kind of work, written in Factory or uploaded as `SKILL.md`. An agent sees the
  name and the description of its skills, and reads a skill when a task needs it.
- **Secrets**: credentials by the name of an environment variable. A sandbox gets only the secrets of its agent.
  The values are sealed in the database (AES-256-GCM) with `FACTORY_SECRET_KEY`, or with a key file that Factory
  makes in the data directory.

**Models.** A provider key is a secret with the provider's variable name (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`).
ChatGPT subscriptions are **Model accounts** (Setup): a person adds an account with a device login (open the
OpenAI page, enter the code). Factory keeps the tokens sealed in the database, renews them, and reads the limits of
each account every minute. The `openai-codex` models use the active account. Factory keeps it until less than 25%
of one of its limits is left, and then uses the next account in the list with at least 25% left. When an account
has usage limit resets, Setup shows them with their expiry; a person confirms, and Factory uses one. Without an
account, ChatGPT uses the login of the Codex CLI of this computer (`codex login`, `$CODEX_HOME/auth.json`). Other
subscriptions use Pi's login of this computer (`pi`, then `/login`).

**Sandboxes.** `SandboxProvider` (`src/sandbox/server/sandbox.ts`) is the only part that knows Docker: it starts
a box with the pi-env daemon in it, and starts shared resources. Another provider (a VM, a remote host) needs
only these methods. The default image `factory-sandbox:2` is built on first use (Debian with git, curl, ripgrep,
jq, Python and Bun); an agent can name another image, which needs bash and git.

**Flow** shows how tasks move: a box for each channel, a line for each way that tasks went, as thick as the
number of tasks. A line that goes back to an earlier channel is rework.

## Run

```bash
bun install
cp .env.example .env     # optional: Google sign-in
bun run dev              # portless + bun --watch, Bun bundles the SPA with hot reload: https://factory.localhost
bun run start            # the same, production mode
bun run build            # one executable with the SPA inside: dist/factory
bun run serve            # run dist/factory under portless
bun run test             # end-to-end tests of the API, against a new instance
bun run verify           # typecheck, lint, end-to-end tests
```

Without portless: `PORT=4310 bun src/main.ts`, then open http://localhost:4310.

The tests use only the REST API of a live instance. The tests of the agents need Docker and a model with
credentials. `FACTORY_E2E_URL=<url> bun run test` runs them against an instance that runs already.

For Google sign-in, set the Google values in `.env` and serve Factory on a host name that Google accepts as a
redirect (not `*.localhost`), with `FACTORY_URL` set to it.

For the preview, set `FACTORY_PREVIEW_PORT`, and send `*.<host of FACTORY_URL>` to that port on 127.0.0.1 (a
wildcard DNS record and a wildcard site of the reverse proxy). With Google sign-in, the session cookie is then
valid for the subdomains too, and people sign in again one time. Factory reaches a box by its OrbStack host
name (`<container>.orb.local`), or by its container IP on Linux.
