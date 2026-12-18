import { expect, test } from "@playwright/test";
import type { Api } from "./factory.ts";
import { api, FACTORY, unique } from "./factory.ts";

/** The definitions of agents. The work of agents is in `work.spec.ts`; the schedules of channels in `channels.spec.ts`. */

test.describe.configure({ mode: "serial" });

const name = unique("e2e-agent");
const room = unique("e2e-agents");
/** A model that Pi knows. These agents take no task, so it needs no credentials. */
const model = "anthropic/claude-haiku-4-5";

const overviewOf = async (factory: Api) =>
  (await factory.get(FACTORY)).body.agents.find(
    (one: { name: string }) => one.name === name
  );

test("an agent is saved with its defaults", async ({ request }) => {
  const saved = await api(request).post(`${FACTORY}/agents`, { model, name });
  expect(saved.status).toBe(200);
  expect(saved.body).toEqual({
    channels: [],
    description: "",
    enabled: true,
    image: "",
    instructions: "",
    maxTurns: 80,
    model,
    name,
    parallel: 1,
    projects: [],
    resources: [],
    secrets: [],
    skills: [],
    thinking: "medium",
  });
});

test("an agent with a bad name, model or limit is refused", async ({
  request,
}) => {
  const factory = api(request);
  for (const body of [
    { model, name: "Bad Name" },
    { model, name: "" },
    { name },
    { model: "", name },
    { model: "claude", name },
    { model: "anthropic/no-such-model", name },
    { model, name, thinking: "a lot" },
    { model, name, parallel: 0 },
    { maxTurns: 1.5, model, name },
    { channels: "not-a-list", model, name },
  ]) {
    const answer = await factory.post(`${FACTORY}/agents`, body);
    expect(answer.status, JSON.stringify(body)).toBe(400);
    expect(answer.body.error.code).toBe("invalid");
    expect(answer.body.error.message.length).toBeGreaterThan(0);
  }
  // The refused changes did not change the agent.
  expect((await overviewOf(factory)).thinking).toBe("medium");
});

test("the overview has the agent with its runs", async ({ request }) => {
  const factory = api(request);
  await factory.post(`${FACTORY}/agents`, {
    channels: [`${room}/`],
    description: "Checks things.",
    // It takes no task: these tests are about its definition.
    enabled: false,
    model,
    name,
  });
  const agent = await overviewOf(factory);
  expect(agent.last).toBeNull();
  expect(agent.live).toEqual([]);
  expect(agent.channels).toEqual([`${room}/`]);
});

test("the runs of an agent without work are an empty list, and the agent is removed", async ({
  request,
}) => {
  const factory = api(request);
  const runs = await factory.get(`${FACTORY}/runs`, { agent: name });
  expect(runs.body).toEqual({ runs: [] });
  expect((await factory.del(`${FACTORY}/agents/${name}`)).status).toBe(200);
  expect(await overviewOf(factory)).toBeUndefined();
});
