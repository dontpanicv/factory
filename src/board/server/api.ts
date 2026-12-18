import type { Board } from "@vercel/board";
import type { Definitions } from "../../shared/server/database.ts";
import type { Route } from "../../shared/server/http.ts";
import { json, problem } from "../../shared/server/http.ts";
import type { Channel, Scheduler } from "./channels.ts";
import { hashOf, makeTask, newId, newKey, nextRun } from "./channels.ts";

/**
 * The setup of a channel at `/api/factory/channels/<channel>`: `GET` is its schedules and webhooks.
 * `POST schedules` saves a schedule (with an `id`: changes it), `DELETE schedules/<id>` removes one,
 * `POST schedules/<id>/run` makes its task now. `POST webhooks` makes a webhook and `POST
 * webhooks/<id>/rotate` gives it a new key: both answer the key, one time. `DELETE webhooks/<id>` removes one.
 */

interface Parts {
  readonly board: Board;
  readonly channels: Definitions<Channel>;
  readonly scheduler: Scheduler;
}

const BEARER = /^Bearer\s+/iu;

export const WEBHOOK_PATH = "/api/webhooks";

const viewOf = (channel: Channel) => ({
  schedules: channel.schedules.map((schedule) => ({
    ...schedule,
    next: nextRun(schedule, new Date())?.getTime() ?? null,
  })),
  webhooks: channel.webhooks.map(({ createdAt, hint, id }) => ({
    createdAt,
    hint,
    id,
  })),
});

export const channelsRoute = (parts: Parts): Route => {
  const { channels } = parts;
  const read = (name: string): Channel =>
    channels.get(name) ?? { name, schedules: [], webhooks: [] };
  const change = (name: string, edit: (channel: Channel) => Channel) =>
    channels.put(edit(read(name)));

  const schedules = async (
    name: string,
    method: string,
    id: string | undefined,
    action: string | undefined,
    body: () => Promise<Record<string, unknown>>
  ) => {
    if (id === undefined && method === "POST") {
      const input = await body();
      const old = read(name).schedules.some((one) => one.id === input.id);
      const schedule = {
        cron: String(input.cron ?? "").trim(),
        // Only a schedule of this channel changes: an unknown ID makes a new schedule.
        id: old ? String(input.id) : newId(),
        text: String(input.text ?? "").trim(),
        zone: String(input.zone ?? "UTC").trim(),
      };
      change(name, (channel) => ({
        ...channel,
        schedules: old
          ? channel.schedules.map((one) =>
              one.id === schedule.id ? schedule : one
            )
          : [...channel.schedules, schedule],
      }));
      return json({
        ...schedule,
        next: nextRun(schedule, new Date())?.getTime() ?? null,
      });
    }
    if (id !== undefined && action === "run" && method === "POST") {
      return json({ task: await parts.scheduler.fire(name, id) });
    }
    if (id !== undefined && action === undefined && method === "DELETE") {
      change(name, (channel) => ({
        ...channel,
        schedules: channel.schedules.filter((one) => one.id !== id),
      }));
      return json({ ok: true });
    }
    return null;
  };

  const webhooks = (
    name: string,
    method: string,
    id: string | undefined,
    action: string | undefined
  ) => {
    if (id === undefined && method === "POST") {
      const { key, ...kept } = newKey();
      const webhook = { createdAt: Date.now(), id: newId(), ...kept };
      change(name, (channel) => ({
        ...channel,
        webhooks: [...channel.webhooks, webhook],
      }));
      return json({
        createdAt: webhook.createdAt,
        hint: webhook.hint,
        id: webhook.id,
        key,
      });
    }
    const webhook = read(name).webhooks.find((one) => one.id === id);
    if (webhook === undefined) {
      return problem(404, "not_found", "The channel has no such webhook.");
    }
    if (action === "rotate" && method === "POST") {
      const { key, ...kept } = newKey();
      change(name, (channel) => ({
        ...channel,
        webhooks: channel.webhooks.map((one) =>
          one.id === webhook.id ? { ...one, ...kept } : one
        ),
      }));
      return json({
        createdAt: webhook.createdAt,
        hint: kept.hint,
        id: webhook.id,
        key,
      });
    }
    if (action === undefined && method === "DELETE") {
      change(name, (channel) => ({
        ...channel,
        webhooks: channel.webhooks.filter((one) => one.id !== webhook.id),
      }));
      return json({ ok: true });
    }
    return null;
  };

  return async ({ body, method, path }) => {
    const [name, kind, id, action] = path;
    if (name === undefined) {
      return null;
    }
    if (kind === undefined) {
      return method === "GET" ? json(viewOf(read(name))) : null;
    }
    if (kind === "schedules") {
      return await schedules(name, method, id, action, body);
    }
    return kind === "webhooks" ? webhooks(name, method, id, action) : null;
  };
};

/**
 * `POST /api/webhooks/<id>` from another system, with `Authorization: Bearer <key>` and the body
 * `{"text": "…"}`: it makes a task with this text in the webhook's channel.
 */
export const webhookAnswer = async (
  parts: Omit<Parts, "scheduler">,
  request: Request,
  id: string
): Promise<Response> => {
  const hash = hashOf(
    (request.headers.get("authorization") ?? "").replace(BEARER, "")
  );
  const channel = parts.channels
    .list()
    .find((one) =>
      one.webhooks.some(
        (webhook) => webhook.id === id && webhook.keyHash === hash
      )
    );
  if (channel === undefined) {
    return problem(401, "unauthorized", "No such webhook, or a wrong key.");
  }
  const input = (await request.json().catch(() => null)) as {
    text?: unknown;
  } | null;
  const text = typeof input?.text === "string" ? input.text.trim() : "";
  if (text === "") {
    return problem(
      400,
      "invalid",
      'The body needs "text": the task, a title on the first line, then the details.'
    );
  }
  try {
    const task = await makeTask(parts.board, "webhook", channel.name, {
      labels: { "factory.webhook": id },
      text,
    });
    return json({ task }, 201);
  } catch (error) {
    return problem(
      400,
      "invalid",
      error instanceof Error ? error.message : String(error)
    );
  }
};
