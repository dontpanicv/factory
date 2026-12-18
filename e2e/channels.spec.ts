import type { PlaywrightWorkerArgs } from "@playwright/test";
import { expect, test } from "@playwright/test";
import type { Api } from "./factory.ts";
import {
  api,
  BOARD,
  channel,
  FACTORY,
  NOT_SIGNED_IN,
  taskOf,
  unique,
} from "./factory.ts";

/** The setup of a channel: its schedules and its webhooks make tasks in it. */

test.describe.configure({ mode: "serial" });

const room = unique("e2e-setup");
const setup = `${FACTORY}/channels/${encodeURIComponent(room)}`;
const CHECK = "Morning check\nLook at the logs.";

/** A request of another system: it has the key of a webhook, and no session of Factory. */
const hook = async (
  playwright: PlaywrightWorkerArgs["playwright"],
  baseURL: string | undefined,
  id: string,
  key: string,
  data: unknown
) => {
  const system = await playwright.request.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    extraHTTPHeaders: NOT_SIGNED_IN,
  });
  const response = await system.post(`/api/webhooks/${id}`, {
    data,
    headers: { authorization: `Bearer ${key}` },
  });
  const answer = {
    body: await response.json().catch(() => null),
    status: response.status(),
  };
  await system.dispose();
  return answer;
};

const cancel = (factory: Api, id: string) =>
  factory.post(`${BOARD}/tasks/${id}/cancel`, { reason: "Cleanup" });

test("a channel without setup has no schedules and no webhooks", async ({
  request,
}) => {
  const factory = api(request);
  await channel(factory, room);
  const answer = await factory.get(setup);
  expect(answer.status).toBe(200);
  expect(answer.body).toEqual({ schedules: [], webhooks: [] });
});

test("a schedule with a bad cron, time zone or text is refused", async ({
  request,
}) => {
  const factory = api(request);
  const good = { cron: "0 8 * * *", text: "Check", zone: "UTC" };
  for (const body of [
    { ...good, cron: "every morning" },
    { ...good, cron: "61 8 * * *" },
    { ...good, zone: "Mars/Olympus" },
    { ...good, text: " " },
  ]) {
    const answer = await factory.post(`${setup}/schedules`, body);
    expect(answer.status, JSON.stringify(body)).toBe(400);
    expect(answer.body.error.message.length).toBeGreaterThan(0);
  }
  expect((await factory.get(setup)).body.schedules).toEqual([]);
});

test("a schedule of a channel shows its next time, and changes in place", async ({
  request,
}) => {
  const factory = api(request);
  const saved = await factory.post(`${setup}/schedules`, {
    cron: "0 8 * * *",
    text: CHECK,
    zone: "Europe/Prague",
  });
  expect(saved.status).toBe(200);
  const [schedule] = (await factory.get(setup)).body.schedules;
  expect(schedule.id).toBe(saved.body.id);
  expect(schedule.text).toBe(CHECK);
  // 08:00 in Prague is 06:00 or 07:00 in UTC.
  expect(schedule.next).toBeGreaterThan(Date.now());
  expect([6, 7]).toContain(new Date(schedule.next).getUTCHours());
  // A save with its ID changes it.
  await factory.post(`${setup}/schedules`, {
    cron: "30 9 * * 1-5",
    id: schedule.id,
    text: CHECK,
    zone: "UTC",
  });
  const changed = (await factory.get(setup)).body.schedules;
  expect(changed).toHaveLength(1);
  expect(changed[0].id).toBe(schedule.id);
  expect(changed[0].cron).toBe("30 9 * * 1-5");
  expect(new Date(changed[0].next).getUTCMinutes()).toBe(30);
});

test("a schedule makes its task in its channel now, for any agent of the channel", async ({
  request,
}) => {
  const factory = api(request);
  const [schedule] = (await factory.get(setup)).body.schedules;
  const fired = await factory.post(`${setup}/schedules/${schedule.id}/run`);
  expect(fired.status).toBe(200);
  const made = await taskOf(factory, fired.body.task);
  expect(made.labels["factory.schedule"]).toBe(schedule.id);
  expect(made.labels["factory.agent"]).toBeUndefined();
  const thread = (await factory.get(`${BOARD}/messages/${fired.body.task}`))
    .body.message;
  expect(thread.channel).toBe(room);
  expect(thread.text).toBe(CHECK);
  expect(thread.by.actor).toBe("board:client:schedule");
  await cancel(factory, fired.body.task);
  expect(
    (await factory.post(`${setup}/schedules/no-such-schedule/run`)).status
  ).toBe(400);
});

test("a removed schedule is gone", async ({ request }) => {
  const factory = api(request);
  const [schedule] = (await factory.get(setup)).body.schedules;
  expect((await factory.del(`${setup}/schedules/${schedule.id}`)).status).toBe(
    200
  );
  expect((await factory.get(setup)).body.schedules).toEqual([]);
});

test("a webhook makes a task in its channel with the text of a request that has its key", async ({
  baseURL,
  playwright,
  request,
}) => {
  const factory = api(request);
  const made = await factory.post(`${setup}/webhooks`);
  expect(made.status).toBe(200);
  const { id, key } = made.body;
  expect(key.startsWith("fwh_")).toBe(true);
  // The setup lists the webhook, and not its key.
  const listed = (await factory.get(setup)).body.webhooks;
  expect(listed).toEqual([
    { createdAt: made.body.createdAt, hint: key.slice(0, 8), id },
  ]);
  const sent = await hook(playwright, baseURL, id, key, {
    text: "Deploy failed\nThe pipeline of main is red.",
  });
  expect(sent.status).toBe(201);
  const task = await taskOf(factory, sent.body.task);
  expect(task.labels["factory.webhook"]).toBe(id);
  expect(task.task.state).toBe("ready");
  const thread = (await factory.get(`${BOARD}/messages/${sent.body.task}`)).body
    .message;
  expect(thread.channel).toBe(room);
  expect(thread.text).toBe("Deploy failed\nThe pipeline of main is red.");
  expect(thread.by.actor).toBe("board:client:webhook");
  await cancel(factory, sent.body.task);
});

test("a webhook refuses a wrong key and a request without text", async ({
  baseURL,
  playwright,
  request,
}) => {
  const factory = api(request);
  const [{ id }] = (await factory.get(setup)).body.webhooks;
  const wrong = await hook(playwright, baseURL, id, "fwh_wrong", {
    text: "Hi",
  });
  expect(wrong.status).toBe(401);
  const other = await hook(playwright, baseURL, "no-such-hook", "fwh_x", {
    text: "Hi",
  });
  expect(other.status).toBe(401);
  // The key is right: only the body is wrong.
  const { key } = (await factory.post(`${setup}/webhooks/${id}/rotate`)).body;
  for (const data of [{}, { text: "  " }, { text: 7 }]) {
    const answer = await hook(playwright, baseURL, id, key, data);
    expect(answer.status, JSON.stringify(data)).toBe(400);
    expect(answer.body.error.message).toContain("text");
  }
});

test("a rotated key replaces the old key of a webhook", async ({
  baseURL,
  playwright,
  request,
}) => {
  const factory = api(request);
  const [{ id }] = (await factory.get(setup)).body.webhooks;
  const old = (await factory.post(`${setup}/webhooks/${id}/rotate`)).body.key;
  const rotated = await factory.post(`${setup}/webhooks/${id}/rotate`);
  expect(rotated.status).toBe(200);
  expect(rotated.body.id).toBe(id);
  expect(rotated.body.key).not.toBe(old);
  expect(
    (await hook(playwright, baseURL, id, old, { text: "Old key" })).status
  ).toBe(401);
  const sent = await hook(playwright, baseURL, id, rotated.body.key, {
    text: "New key",
  });
  expect(sent.status).toBe(201);
  await cancel(factory, sent.body.task);
});

test("a removed webhook takes no more requests", async ({
  baseURL,
  playwright,
  request,
}) => {
  const factory = api(request);
  const [{ id }] = (await factory.get(setup)).body.webhooks;
  const { key } = (await factory.post(`${setup}/webhooks/${id}/rotate`)).body;
  expect((await factory.del(`${setup}/webhooks/${id}`)).status).toBe(200);
  expect((await factory.get(setup)).body.webhooks).toEqual([]);
  expect(
    (await hook(playwright, baseURL, id, key, { text: "Too late" })).status
  ).toBe(401);
  expect((await factory.del(`${setup}/webhooks/${id}`)).status).toBe(404);
});
