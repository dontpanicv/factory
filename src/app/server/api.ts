import type { Models } from "@earendil-works/pi-ai/models";
import type { Board } from "@vercel/board";
import type { ModelAccounts } from "../../agents/server/accounts.ts";
import {
  accountsRoute,
  agentsRoute,
  runsRoute,
} from "../../agents/server/api.ts";
import type { Runner } from "../../agents/server/runner.ts";
import type { Stores } from "../../agents/server/stores.ts";
import { channelsRoute } from "../../board/server/api.ts";
import type { Channel, Scheduler } from "../../board/server/channels.ts";
import { flowRoute } from "../../flow/server/api.ts";
import { projectsRoute } from "../../projects/server/api.ts";
import { resourceStates, resourcesRoute } from "../../sandbox/server/api.ts";
import type { SandboxProvider } from "../../sandbox/server/sandbox.ts";
import { DEFAULT_IMAGE } from "../../sandbox/server/sandbox.ts";
import { secretsRoute } from "../../secrets/server/api.ts";
import type { Definitions } from "../../shared/server/database.ts";
import type { Call, Route } from "../../shared/server/http.ts";
import { json, problem } from "../../shared/server/http.ts";
import { skillsRoute } from "../../skills/server/api.ts";

/**
 * Factory's REST API at `/api/factory`: each slice has its own part of it, and the root is one
 * view of all slices for the pages.
 */

export const FACTORY_PATH = "/api/factory";

/** The slices of Factory at work in this process. */
export interface FactoryParts extends Stores {
  readonly accounts: ModelAccounts;
  readonly board: Board;
  /** The setup of the channels: their schedules and webhooks. */
  readonly channels: Definitions<Channel>;
  readonly models: Models;
  /** Where a browser opens a port of a task's sandbox, with `{task}` and `{port}`. Null: no preview. */
  readonly preview: string | null;
  readonly provider: SandboxProvider;
  readonly runner: Runner;
  readonly scheduler: Scheduler;
}

/** All definitions with their state now: what the pages show. */
const overview =
  (parts: FactoryParts): Route =>
  async () => {
    const { agents, board, models, projects, provider, runs } = parts;
    return json({
      agents: agents.list().map((agent) => ({
        ...agent,
        last: runs.list({ agent: agent.name }, 1)[0] ?? null,
        live: runs.list({ agent: agent.name, live: true }),
      })),
      channels: (await board.channels()).channels.map(
        (channel) => channel.path
      ),
      image: DEFAULT_IMAGE,
      models: (await models.getAvailable()).map(
        (model) => `${model.provider}/${model.id}`
      ),
      preview: parts.preview,
      projects: projects.list(),
      resources: await resourceStates(parts),
      sandbox: provider.kind,
      secrets: parts.secrets.names(),
      skills: parts.skills.list(),
    });
  };

/** The route of each first part of the address after `/api/factory`. */
export const routesOf = (parts: FactoryParts): Record<string, Route> => ({
  "": overview(parts),
  accounts: accountsRoute(parts.accounts),
  agents: agentsRoute(parts),
  channels: channelsRoute(parts),
  flow: flowRoute(parts),
  projects: projectsRoute(parts.projects),
  resources: resourcesRoute(parts),
  runs: runsRoute(parts),
  secrets: secretsRoute(parts.secrets),
  skills: skillsRoute(parts.skills),
});

/** Answer one request of a signed-in person. */
export const handle = async (
  routes: Record<string, Route>,
  request: Request,
  by: string
): Promise<Response> => {
  const url = new URL(request.url);
  const [slice = "", ...path] = url.pathname
    .slice(FACTORY_PATH.length)
    .split("/")
    .filter((part) => part !== "")
    .map(decodeURIComponent);
  const call: Call = {
    body: async () =>
      (await request.json().catch(() => ({}))) as Record<string, unknown>,
    by,
    method: request.method,
    path,
    query: url.searchParams,
  };
  try {
    const answer = await routes[slice]?.(call);
    return answer ?? problem(404, "not_found", "No such endpoint.");
  } catch (error) {
    return problem(
      400,
      "invalid",
      error instanceof Error ? error.message : String(error)
    );
  }
};
