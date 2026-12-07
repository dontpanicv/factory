import { SqliteMigrator } from "@effect/sql-sqlite-bun";
import { Effect } from "effect";
import { SqlClient } from "effect/sql";
import { ACCOUNTS_TABLE } from "../../agents/server/accounts.ts";
import { RUNS_TABLES } from "../../agents/server/runs.ts";
import { SCHEDULE_TIMES_TABLE } from "../../board/server/channels.ts";
import { ACCESS_CHECKS_TABLE } from "../../identity/server/groups.ts";
import { SECRETS_TABLE } from "../../secrets/server/secrets.ts";
import { DEFINITIONS_TABLE } from "../../shared/server/database.ts";

/**
 * The migrations of the Factory database, in the order in which they were added. Each slice owns
 * the tables that it names here. Better Auth migrates its own tables in the same file. Use
 * expand-and-contract migrations: the previous release must still work after each one (AGENTS.md).
 */

const run = (statements: readonly string[]) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    for (const statement of statements) {
      yield* sql.unsafe(statement);
    }
  });

/**
 * The schedules were on the agents; they are on the channels now. Each schedule of an agent goes to the
 * setup of its channel. The agents keep their old `schedules` until a contract migration removes them.
 */
const channelSchedules = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const agents = yield* sql<{
    config: string;
  }>`SELECT config FROM definitions WHERE kind = 'agents'`;
  const channels = new Map<string, unknown[]>();
  for (const agent of agents) {
    const { schedules = [] } = JSON.parse(agent.config) as {
      schedules?: {
        channel: string;
        cron: string;
        text: string;
        zone?: string;
      }[];
    };
    for (const { channel, cron, text, zone } of schedules) {
      channels.set(channel, [
        ...(channels.get(channel) ?? []),
        {
          cron,
          id: crypto.randomUUID().slice(0, 8),
          text,
          zone: zone ?? "UTC",
        },
      ]);
    }
  }
  for (const [name, schedules] of channels) {
    const config = JSON.stringify({ name, schedules, webhooks: [] });
    yield* sql`INSERT INTO definitions (kind, name, config, updated_at) VALUES ('channels', ${name}, ${config}, ${Date.now()})`;
  }
});

export const migrations = SqliteMigrator.fromRecord({
  "0001_access_checks": run([ACCESS_CHECKS_TABLE]),
  "0002_factory": run([DEFINITIONS_TABLE, SECRETS_TABLE, ...RUNS_TABLES]),
  "0003_schedule_times": run([SCHEDULE_TIMES_TABLE]),
  "0004_model_accounts": run([ACCOUNTS_TABLE]),
  "0005_channel_schedules": channelSchedules,
});
