import type { Database } from "bun:sqlite";
import { Effect, Schema } from "effect";
import { definitions } from "../../shared/server/database.ts";
import { Name, names, text } from "../../shared/server/schema.ts";

/** Agents: who they are, which channels they work on, and what their sandboxes get. */

export const Agent = Schema.Struct({
  /** Channels whose tasks it does. `pipes/` is `pipes` and all channels below it. */
  channels: names,
  /** Its role, in one line. */
  description: text(),
  enabled: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(true))
  ),
  /** The container image of its sandbox. Empty: the Factory image. */
  image: text(),
  instructions: text(),
  /** The most tool rounds of one run. */
  maxTurns: Schema.Finite.pipe(Schema.withDecodingDefault(Effect.succeed(80))),
  /** `provider/model`, as Pi names it. */
  model: text(),
  name: Name,
  /** How many tasks it does at one time. */
  parallel: Schema.Finite.pipe(Schema.withDecodingDefault(Effect.succeed(1))),
  /** Repositories that are checked out in its sandbox. */
  projects: names,
  /** Shared resources that its sandbox can reach. */
  resources: names,
  /** Secrets that its sandbox gets as environment variables. */
  secrets: names,
  skills: names,
  thinking: text("medium"),
});
export type Agent = typeof Agent.Type;

/** Does the agent do the tasks of this channel? `pipes/` is `pipes` and all channels below it. */
export const consumes = (
  agent: { readonly channels: readonly string[] },
  channel: string
) =>
  agent.channels.some((pattern) =>
    pattern.endsWith("/")
      ? channel === pattern.slice(0, -1) || channel.startsWith(pattern)
      : channel === pattern
  );

/** The thinking levels of Pi. */
const THINKING = ["off", "minimal", "low", "medium", "high", "xhigh"];
const MODEL = /^[^/\s]+\/\S+$/u;

/** The settings that an agent needs to work. Throws an Error that says what is wrong. */
const check = (agent: Agent) => {
  if (!MODEL.test(agent.model)) {
    throw new Error("An agent needs a model, as provider/model.");
  }
  if (!THINKING.includes(agent.thinking)) {
    throw new Error(`The thinking is one of: ${THINKING.join(", ")}.`);
  }
  for (const count of [agent.maxTurns, agent.parallel]) {
    if (!(Number.isInteger(count) && count >= 1)) {
      throw new Error(
        "The tool rounds and the tasks at one time are whole numbers, 1 or more."
      );
    }
  }
};

export const agentsOf = (db: Database) =>
  definitions<Agent>(db, "agents", Schema.decodeUnknownSync(Agent), check);
