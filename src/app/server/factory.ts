import { join } from "node:path";
import { Context, Effect, Layer, Option } from "effect";
import { SqlClient } from "effect/sql";
import { accountsOf } from "../../agents/server/accounts.ts";
import { agentsOf } from "../../agents/server/agents.ts";
import { makeModels } from "../../agents/server/models.ts";
import { startRunner } from "../../agents/server/runner.ts";
import { runsOf } from "../../agents/server/runs.ts";
import { Board } from "../../board/server/board.ts";
import { channelsOf, startScheduler } from "../../board/server/channels.ts";
import { projectsOf } from "../../projects/server/projects.ts";
import { resourcesOf } from "../../sandbox/server/resources.ts";
import { docker } from "../../sandbox/server/sandbox.ts";
import {
  sealerOf,
  sealPassphrase,
  secretKey,
  secretsOf,
} from "../../secrets/server/secrets.ts";
import { databaseFile, Settings } from "../../shared/server/config.ts";
import { openDatabase } from "../../shared/server/database.ts";
import { skillsOf } from "../../skills/server/skills.ts";
import type { FactoryParts } from "./api.ts";

/**
 * The composition root of the slices: each slice gets the database and the other slices that it
 * needs, and the runner of the agents starts.
 */
export class Factory extends Context.Service<Factory, FactoryParts>()(
  "factory/Factory"
) {}

const INSTANCE_LENGTH = 6;

export const FactoryLive = Layer.effect(
  Factory,
  Effect.gen(function* () {
    const settings = yield* Settings;
    const board = yield* Board;
    // The runner is not an Effect: its log lines run with the services of this layer.
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    // The migrations made the tables of the slices.
    yield* SqlClient.SqlClient;
    const db = openDatabase(databaseFile(settings));
    const sealer = sealerOf(secretKey(sealPassphrase(settings.dataDir)));
    const secrets = secretsOf(db, sealer);
    secrets.sealAll();
    const log = (message: string) => runFork(Effect.logInfo(message));
    const accounts = yield* Effect.acquireRelease(
      Effect.sync(() => accountsOf(db, sealer, log)),
      (opened) => Effect.sync(opened.close)
    );
    const stores = {
      agents: agentsOf(db),
      projects: projectsOf(db),
      resources: resourcesOf(db),
      runs: runsOf(db),
      secrets,
      skills: skillsOf(db),
    };
    const models = makeModels({ accounts, secret: secrets.value });
    // The boxes of this Factory: one data directory, one Factory.
    const provider = docker(
      new Bun.CryptoHasher("sha256")
        .update(settings.dataDir)
        .digest("hex")
        .slice(0, INSTANCE_LENGTH)
    );
    const preview = Option.getOrNull(
      Option.map(settings.preview, (one) => one.url)
    );
    const runner = yield* Effect.acquireRelease(
      Effect.promise(() =>
        startRunner({
          board: board.team,
          file: join(settings.dataDir, "agents.sqlite"),
          log,
          models,
          preview,
          provider,
          stores,
        })
      ),
      (started) => Effect.promise(() => started.close())
    );
    const channels = channelsOf(db);
    const scheduler = yield* Effect.acquireRelease(
      Effect.sync(() =>
        startScheduler({ board: board.team, channels, db, log })
      ),
      (started) => Effect.sync(started.close)
    );
    return {
      ...stores,
      accounts,
      board: board.team,
      channels,
      models,
      preview,
      provider,
      runner,
      scheduler,
    };
  })
);
