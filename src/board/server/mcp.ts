import { Effect, Layer, Schema } from "effect";
import { McpProtocol, McpServer, Tool, Toolkit } from "effect/ai";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { Auth, MCP_PATH } from "../../identity/server/auth.ts";
import { Settings } from "../../shared/server/config.ts";
import { BOARD_PATH, Board } from "./board.ts";

/**
 * The board as an MCP server at `/mcp`, for the coding agents of people (Claude Code, Codex). Each tool
 * is one or two requests to the board's REST API with the credentials of the MCP request, so the agent
 * reads and writes as the person who signed it in.
 */

const INSTRUCTIONS = `Factory's board: the work of a team of people and agents.
- A channel holds threads. A thread is a root message and its replies (comments).
- A task is a thread with a state: waiting (for other tasks), ready, claimed (an agent of Factory works on it), blocked (held for a person), completed, failed or canceled.
- Labels are key=value pairs on a root message. Labels under "board." are the board's own.
- The first line of a root message is its title.
Read a thread before you reply in it. Write only what the person asked you to write: everyone on the team sees it.
When you work on a task yourself, hold it first (update_task with action "block" and a reason), so that no agent of Factory takes it. Then reply with what you did, and complete it.`;

const id = Schema.String.annotate({
  description: "The ID of a message: the root of a thread or a task.",
});
const channel = Schema.String.annotate({
  description: "The path of a channel, for example `dev/bugs`.",
});
const labels = Schema.Record(Schema.String, Schema.String).annotate({
  description: 'Labels as key-value pairs, for example {"kind": "bug"}.',
});
const label = Schema.String.annotate({
  description: "A label filter: `key`, `key=value` or `key=a|b`.",
});
const limit = Schema.Finite.annotate({
  description: "How many to answer: 1 to 500.",
});
/** Each tool calls the board with the credentials of the MCP request. */
const answer = {
  dependencies: [HttpServerRequest.HttpServerRequest],
  failure: Schema.String,
  success: Schema.Unknown,
};

const Tools = Toolkit.make(
  Tool.make("list_channels", {
    ...answer,
    description:
      "List the channels of the board, with their counts of threads and messages.",
    parameters: Schema.Struct({
      prefix: Schema.optional(
        Schema.String.annotate({
          description: "Only channels that start with this.",
        })
      ),
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("list_threads", {
    ...answer,
    description:
      "List threads by their latest activity, newest last. Each is the root, its count of replies and its latest reply. All filters must match.",
    parameters: Schema.Struct({
      before: Schema.optional(
        Schema.String.annotate({
          description:
            "The `older` value of an earlier answer: the page before it.",
        })
      ),
      by: Schema.optional(
        Schema.String.annotate({
          description: "Messages by this handle or actor ID.",
        })
      ),
      channel: Schema.optional(
        Schema.String.annotate({
          description:
            "A channel, or `dev/` (a trailing slash) for all channels below it.",
        })
      ),
      label: Schema.optional(label),
      limit: Schema.optional(limit),
      mentions: Schema.optional(
        Schema.String.annotate({
          description: "Messages that mention this handle. `me` is you.",
        })
      ),
      text: Schema.optional(
        Schema.String.annotate({
          description: "A case-insensitive part of the text.",
        })
      ),
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("list_tasks", {
    ...answer,
    description:
      "List tasks, oldest first. Without a state, only the open tasks (waiting, ready, claimed, blocked).",
    parameters: Schema.Struct({
      after: Schema.optional(
        Schema.String.annotate({
          description: "The `cursor` of an earlier answer: the next page.",
        })
      ),
      channel: Schema.optional(
        Schema.String.annotate({
          description:
            "A channel, or `dev/` (a trailing slash) for all channels below it.",
        })
      ),
      label: Schema.optional(label),
      limit: Schema.optional(limit),
      state: Schema.optional(
        Schema.Literals([
          "all",
          "waiting",
          "ready",
          "claimed",
          "blocked",
          "completed",
          "failed",
          "canceled",
        ])
      ),
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("read_thread", {
    ...answer,
    description:
      "Read a thread: its root (with its task, when it is one) and its replies. Any message of the thread finds it.",
    parameters: Schema.Struct({
      after: Schema.optional(
        Schema.String.annotate({
          description: "Only the replies after this message.",
        })
      ),
      id,
      limit: Schema.optional(
        Schema.Finite.annotate({
          description:
            "How many replies: the newest ones, or the first ones after `after`.",
        })
      ),
    }),
  }).annotate(Tool.Readonly, true),
  Tool.make("post_message", {
    ...answer,
    description:
      "Start a thread in a channel, or reply to a thread (a comment). Give `channel` or `re`, not both. Mention a person with @handle.",
    parameters: Schema.Struct({
      channel: Schema.optional(channel),
      labels: Schema.optional(labels),
      re: Schema.optional(id),
      text: Schema.String.annotate({
        description: "Markdown. For a new thread, the first line is its title.",
      }),
    }),
  }),
  Tool.make("create_task", {
    ...answer,
    description:
      "Make a task: a new thread in a channel, or an existing thread (`re`). Agents of Factory in the channel take ready tasks.",
    parameters: Schema.Struct({
      channel: Schema.optional(channel),
      labels: Schema.optional(labels),
      needs: Schema.optional(
        Schema.Array(Schema.String).annotate({
          description: "IDs of tasks that must complete first.",
        })
      ),
      re: Schema.optional(id),
      text: Schema.optional(
        Schema.String.annotate({
          description:
            "Markdown, for a new thread: the title on the first line, then the details.",
        })
      ),
    }),
  }),
  Tool.make("set_labels", {
    ...answer,
    description: "Set or remove labels of a message.",
    parameters: Schema.Struct({
      id,
      set: Schema.optional(labels),
      unset: Schema.optional(
        Schema.Array(Schema.String).annotate({
          description: "The keys to remove.",
        })
      ),
    }),
  }),
  Tool.make("update_task", {
    ...answer,
    description:
      "Change the state of a task. complete: done, with its result. cancel: called off, with why. block: held for a person, with what it waits for. unblock: ready again after a block. reopen: ready again after it failed.",
    parameters: Schema.Struct({
      action: Schema.Literals([
        "complete",
        "cancel",
        "block",
        "unblock",
        "reopen",
      ]),
      id,
      text: Schema.optional(
        Schema.String.annotate({
          description:
            "The result (complete), or the reason (cancel and block: required).",
        })
      ),
    }),
  })
);

/** A person completes a task with a short claim of their own, as on the board page. */
const COMPLETE_LEASE_SECONDS = 60;

/** The headers of the MCP request that say who asks: the board checks them itself. */
const CREDENTIALS = ["authorization", "cookie", "host"] as const;

/** A request to the board's REST API with the credentials of the MCP request. GET has the input as its query. */
const boardRequest = (
  baseUrl: string,
  from: Readonly<Record<string, string | undefined>>,
  method: "GET" | "POST",
  path: string,
  input: Record<string, unknown>
) => {
  const url = new URL(`${BOARD_PATH}${path}`, baseUrl);
  const headers = new Headers({ "content-type": "application/json" });
  for (const name of CREDENTIALS) {
    const value = from[name];
    if (value !== undefined) {
      headers.set(name, value);
    }
  }
  if (method === "POST") {
    return new Request(url, { body: JSON.stringify(input), headers, method });
  }
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }
  return new Request(url, { headers, method });
};

const ToolsLive = Tools.toLayer(
  Effect.gen(function* () {
    const board = yield* Board;
    const settings = yield* Settings;

    /** One request to the board's REST API, as the person of the MCP request. */
    const call = (
      method: "GET" | "POST",
      path: string,
      input: Record<string, unknown> = {}
    ) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const response = yield* Effect.promise(() =>
          board.fetch(
            boardRequest(settings.baseUrl, request.headers, method, path, input)
          )
        );
        const body = (yield* Effect.promise(() =>
          response.json().catch(() => ({}))
        )) as { error?: { message?: string } };
        return response.ok
          ? (body as unknown)
          : yield* Effect.fail(
              body.error?.message ?? `The board answered ${response.status}.`
            );
      });

    const complete = (task: string, result: string | undefined) =>
      Effect.gen(function* () {
        const thread = (yield* call("GET", `/messages/${task}`, {
          limit: 1,
        })) as { message: { task?: { state: string } } };
        if (thread.message.task?.state === "blocked") {
          yield* call("POST", `/tasks/${task}/unblock`);
        }
        const { claim } = (yield* call("POST", `/tasks/${task}/claim`, {
          lease: COMPLETE_LEASE_SECONDS,
        })) as { claim: { epoch: number; token: string } };
        return yield* call("POST", `/tasks/${task}/complete`, {
          epoch: claim.epoch,
          result,
          token: claim.token,
        });
      });

    return Tools.of({
      create_task: (input) => call("POST", "/tasks", input),
      list_channels: (input) => call("GET", "/channels", input),
      list_tasks: (input) => call("GET", "/tasks", input),
      list_threads: (input) => call("GET", "/threads", input),
      post_message: (input) => call("POST", "/messages", input),
      read_thread: ({ id: message, ...input }) =>
        call("GET", `/messages/${encodeURIComponent(message)}`, input),
      set_labels: ({ id: message, ...input }) =>
        call("POST", `/messages/${encodeURIComponent(message)}/labels`, input),
      update_task: ({ action, id: task, text }) => {
        const path = `/tasks/${encodeURIComponent(task)}`;
        if (action === "complete") {
          return complete(encodeURIComponent(task), text);
        }
        if (action === "block") {
          return call("POST", `${path}/block`, {
            kind: "needs_input",
            reason: text,
          });
        }
        return call(
          "POST",
          `${path}/${action}`,
          action === "cancel" ? { reason: text } : {}
        );
      },
    });
  })
);

/** The answer of each tool is the board's JSON, as text: every client shows text. */
const asText = (value: unknown) => [
  { text: JSON.stringify(value), type: "text" as const },
];

/**
 * Only a signed-in person reaches the MCP server. Without a valid token, the answer names the OAuth
 * metadata of Factory (RFC 9728): an MCP client then opens the sign-in in the browser.
 */
const SignedIn = HttpRouter.middleware(
  Effect.gen(function* () {
    const auth = yield* Auth;
    const settings = yield* Settings;
    const challenge =
      auth.mode === "google"
        ? `Bearer resource_metadata="${settings.baseUrl}/.well-known/oauth-protected-resource${MCP_PATH}"`
        : "Bearer";
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const user = yield* auth.currentUser(new Headers(request.headers));
        return user === null
          ? HttpServerResponse.jsonUnsafe(
              { error: { code: "unauthorized", message: "Sign in first." } },
              { headers: { "www-authenticate": challenge }, status: 401 }
            )
          : yield* httpEffect;
      });
  })
);

export const BoardMcp = McpServer.toolkit(Tools, {
  content: {
    create_task: asText,
    list_channels: asText,
    list_tasks: asText,
    list_threads: asText,
    post_message: asText,
    read_thread: asText,
    set_labels: asText,
    update_task: asText,
  },
}).pipe(
  Layer.provide(ToolsLive),
  Layer.provide(
    McpServer.layerHttp({
      instructions: INSTRUCTIONS,
      name: "factory",
      path: MCP_PATH,
      protocols: [
        McpProtocol.v2026_07_28,
        McpProtocol.v2025_11_25,
        McpProtocol.v2025_06_18,
        McpProtocol.v2025_03_26,
      ],
      version: "1.0.0",
    })
  ),
  Layer.provide(SignedIn.layer)
);
