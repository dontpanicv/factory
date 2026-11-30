import { existsSync } from "node:fs";
import type { Models } from "@earendil-works/pi-ai/models";
import type { Definitions } from "../../shared/server/database.ts";
import {
  definitionRoute,
  json,
  problem,
  type Route,
} from "../../shared/server/http.ts";
import type { ModelAccounts } from "./accounts.ts";
import type { Agent } from "./agents.ts";
import { CODEX_AUTH_FILE } from "./models.ts";
import type { Runner } from "./runner.ts";
import type { Runs } from "./runs.ts";

/** The endpoints of the agents and of their runs. */

const RUNS_MAX = 200;

/**
 * Save and remove agents, and `POST /agents/<name>/schedules/<index>` makes the task of a schedule now. A saved
 * agent has a model that Pi knows; its credentials can come later.
 */
export const agentsRoute = (parts: {
  readonly agents: Definitions<Agent>;
  readonly models: Models;
  readonly runner: Runner;
}): Route => {
  const definition = definitionRoute(parts.agents, {
    save: (input) => {
      const model = String(input.model ?? "");
      const slash = model.indexOf("/");
      if (
        slash > 0 &&
        parts.models.getModel(model.slice(0, slash), model.slice(slash + 1)) ===
          undefined
      ) {
        throw new Error(`Pi does not know the model ${model}.`);
      }
      return Promise.resolve(parts.agents.put(input));
    },
  });
  return async (call) => {
    const [name, action, index] = call.path;
    if (
      name !== undefined &&
      action === "schedules" &&
      index !== undefined &&
      call.method === "POST"
    ) {
      return json({ task: await parts.runner.runNow(name, Number(index)) });
    }
    const answer = await definition(call);
    // A changed agent can take tasks that wait.
    parts.runner.tick();
    return answer;
  };
};

/**
 * The ChatGPT accounts of the models. `GET /accounts` is the accounts with their limits, and if
 * the Codex CLI of this computer has a login (the agents use it without an account).
 * `POST /accounts/login` starts a device login and `DELETE /accounts/login` stops it.
 * `POST /accounts/<id>/activate` makes an account the active one and `DELETE /accounts/<id>`
 * removes one. `POST /accounts/<id>/resets/<reset>` uses a usage limit reset of an account.
 */
const loginAnswer = async (accounts: ModelAccounts, method: string) => {
  if (method === "POST") {
    return json({ login: await accounts.startLogin() });
  }
  if (method === "DELETE") {
    accounts.cancelLogin();
    return json({ ok: true });
  }
  return null;
};

export const accountsRoute =
  (accounts: ModelAccounts): Route =>
  async ({ by, method, path }) => {
    const [id, action, resetId] = path;
    if (id === undefined) {
      return method === "GET"
        ? json({
            ...accounts.view(),
            computerLogin: existsSync(CODEX_AUTH_FILE),
          })
        : null;
    }
    if (id === "login" && action === undefined) {
      return await loginAnswer(accounts, method);
    }
    if (!accounts.has(id)) {
      return problem(404, "not_found", "No such account.");
    }
    if (action === "activate" && method === "POST") {
      accounts.activate(id, by);
      return json({ ok: true });
    }
    if (action === "resets" && resetId !== undefined && method === "POST") {
      await accounts.redeemReset(id, resetId, by);
      return json({ ok: true });
    }
    if (action === undefined && method === "DELETE") {
      accounts.remove(id);
      return json({ ok: true });
    }
    return null;
  };

/** `GET /runs` lists runs, `GET /runs/<id>` is one run with its steps, and `POST /runs/<id>/stop` stops it. */
export const runsRoute =
  (parts: { readonly runner: Runner; readonly runs: Runs }): Route =>
  async ({ by, method, path, query }) => {
    const { runner, runs } = parts;
    const [id, action] = path;
    if (id === undefined) {
      const agent = query.get("agent");
      const task = query.get("task");
      return json({
        runs: runs.list(
          {
            ...(agent === null ? {} : { agent }),
            ...(task === null ? {} : { task }),
          },
          Math.min(Number(query.get("limit") ?? "50"), RUNS_MAX)
        ),
      });
    }
    const run = runs.get(id);
    if (run === null) {
      return problem(404, "not_found", "No such run.");
    }
    if (action === "stop" && method === "POST") {
      await runner.stop(run.id, by);
      return json({ ok: true });
    }
    return action === undefined
      ? json({ run, steps: await runner.steps(run) })
      : null;
  };
