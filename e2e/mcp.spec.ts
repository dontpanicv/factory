import type { APIRequestContext } from "@playwright/test";
import { expect, test } from "@playwright/test";
import {
  api,
  BOARD,
  channel,
  LOCAL_TOKEN,
  NOT_SIGNED_IN,
  taskOf,
  unique,
} from "./factory.ts";

/** The board as an MCP server at `/mcp`, for the coding agents of people. In local mode an agent sends the sign-in token. */

test.describe.configure({ mode: "serial" });

const MCP = "/mcp";
const AS_AGENT = {
  ...NOT_SIGNED_IN,
  accept: "application/json, text/event-stream",
  authorization: `Bearer ${LOCAL_TOKEN}`,
  "mcp-protocol-version": "2025-06-18",
};
const room = unique("e2e-mcp");

/** An MCP session: `initialize`, then JSON-RPC calls with its session ID. */
const connect = async (request: APIRequestContext) => {
  const started = await request.post(MCP, {
    data: {
      id: 1,
      jsonrpc: "2.0",
      method: "initialize",
      params: {
        capabilities: {},
        clientInfo: { name: "e2e", version: "1" },
        protocolVersion: "2025-06-18",
      },
    },
    headers: AS_AGENT,
  });
  expect(started.status()).toBe(200);
  const headers = {
    ...AS_AGENT,
    "mcp-session-id": started.headers()["mcp-session-id"] ?? "",
  };
  let id = 1;
  const rpc = async (method: string, params: unknown = {}) => {
    id += 1;
    const answer = await request.post(MCP, {
      data: { id, jsonrpc: "2.0", method, params },
      headers,
    });
    expect(answer.status()).toBe(200);
    return (await answer.json()).result;
  };
  /** A tool's answer: the board's JSON, or the error text. */
  const tool = async (name: string, args: Record<string, unknown>) => {
    const result = await rpc("tools/call", { arguments: args, name });
    const text = result.content[0].text as string;
    return { error: result.isError as boolean, value: JSON.parse(text) };
  };
  return { info: started, rpc, tool };
};

test("an agent without the sign-in token gets a Bearer challenge", async ({
  request,
}) => {
  const answer = await request.post(MCP, {
    data: { id: 1, jsonrpc: "2.0", method: "initialize", params: {} },
    headers: { ...AS_AGENT, authorization: "Bearer not-the-token" },
  });
  expect(answer.status()).toBe(401);
  expect(answer.headers()["www-authenticate"]).toContain("Bearer");
});

test("an agent connects with the sign-in token and sees the tools of the board", async ({
  request,
}) => {
  const mcp = await connect(request);
  expect((await mcp.info.json()).result.serverInfo.name).toBe("factory");
  const { tools } = await mcp.rpc("tools/list");
  expect(tools.map((one: { name: string }) => one.name).sort()).toEqual([
    "create_task",
    "list_channels",
    "list_tasks",
    "list_threads",
    "post_message",
    "read_thread",
    "set_labels",
    "update_task",
  ]);
});

test("an agent reads the board, and writes threads, replies and tasks as the person", async ({
  request,
}) => {
  const factory = api(request);
  const where = await channel(factory, `${room}/bugs`);
  const mcp = await connect(request);

  const channels = await mcp.tool("list_channels", { prefix: room });
  expect(
    channels.value.channels.map((one: { path: string }) => one.path)
  ).toEqual([where]);

  const thread = await mcp.tool("post_message", {
    channel: where,
    labels: { kind: "bug" },
    text: "The login fails\nIt answers 500.",
  });
  expect(thread.error).toBe(false);
  expect(thread.value.message.by.actor.startsWith("factory:user:")).toBe(true);
  const reply = await mcp.tool("post_message", {
    re: thread.value.message.id,
    text: "I can see it too.",
  });
  expect(reply.error).toBe(false);

  const read = await factory.get(
    `${BOARD}/messages/${thread.value.message.id}`
  );
  expect(read.body.message.labels.kind).toBe("bug");
  expect(read.body.replies.map((one: { text: string }) => one.text)).toEqual([
    "I can see it too.",
  ]);
  const found = await mcp.tool("list_threads", {
    channel: where,
    label: "kind=bug",
  });
  expect(
    found.value.threads.map(
      (one: { message: { id: string } }) => one.message.id
    )
  ).toEqual([thread.value.message.id]);

  const labeled = await mcp.tool("set_labels", {
    id: thread.value.message.id,
    set: { area: "auth" },
  });
  expect(labeled.error).toBe(false);
  expect(
    (await factory.get(`${BOARD}/messages/${thread.value.message.id}`)).body
      .message.labels.area
  ).toBe("auth");
});

test("an agent holds a task, completes it, and the person sees its state", async ({
  request,
}) => {
  const factory = api(request);
  const where = await channel(factory, `${room}/work`);
  const mcp = await connect(request);

  const made = await mcp.tool("create_task", {
    channel: where,
    labels: { kind: "bug" },
    text: "Fix the login\nIt answers 500.",
  });
  expect(made.error).toBe(false);
  const id = made.value.task.id as string;
  const open = await mcp.tool("list_tasks", { channel: where });
  expect(
    open.value.tasks.map((one: { message: { id: string } }) => one.message.id)
  ).toEqual([id]);

  await mcp.tool("update_task", {
    action: "block",
    id,
    text: "A person works on it.",
  });
  expect((await taskOf(factory, id)).task.state).toBe("blocked");

  const done = await mcp.tool("update_task", {
    action: "complete",
    id,
    text: "Fixed in a1b2c3.",
  });
  expect(done.error).toBe(false);
  const after = await taskOf(factory, id);
  expect(after.task.state).toBe("completed");
  expect(after.task.result).toBe("Fixed in a1b2c3.");

  const refused = await mcp.tool("update_task", {
    action: "cancel",
    id,
    text: "Too late.",
  });
  expect(refused.error).toBe(true);
});
