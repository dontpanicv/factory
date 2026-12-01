import type { Server, ServerWebSocket } from "bun";

/**
 * The preview of the sandboxes: `<task>-<port>.<domain>` serves that port of the box of the task, for a
 * person who is signed in to Factory. It is a Bun server of its own, because it also bridges WebSockets
 * (the hot reload of Vite). The Factory session never reaches a box.
 */

export interface PreviewUser {
  readonly email: string;
  readonly name: string;
}

interface SocketData {
  readonly headers: Record<string, string>;
  readonly protocols: readonly string[];
  readonly queue: (string | Uint8Array<ArrayBuffer>)[];
  upstream: WebSocket | null;
  readonly url: string;
}

/** `<task>-<port>.<domain>`, with a port of the host or not. */
const PREVIEW_HOST = /^([a-z0-9]+)-(\d{1,5})\.([^:]+)(?::\d+)?$/;
const HOP_BY_HOP = [
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];
const FACTORY_COOKIE = /^(?:__Secure-)?better-auth\./;
/** The identity for the dev login of Pipes (`/api/auth/dev-login`): only this proxy sets it. */
const DEV_LOGIN_HEADER = /^x-pipes-dev-/;

const withoutFactoryCookies = (cookie: string | null) =>
  (cookie ?? "")
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !FACTORY_COOKIE.test(part))
    .join("; ");

export const startPreview = (options: {
  /** The IP address of the box of a task that runs, or null. */
  readonly address: (task: string) => Promise<string | null>;
  /** The host of Factory: previews are one level below it. */
  readonly domain: string;
  /** Starts the sign-in to Factory; `?next=` gives the address to come back to. */
  readonly login: string;
  readonly port: number;
  /** The person signed in to Factory, or null. */
  readonly user: (headers: Headers) => Promise<PreviewUser | null>;
}) => {
  const target = async (request: Request) => {
    const [, task = "", port = "", domain = ""] =
      (request.headers.get("host") ?? "").toLowerCase().match(PREVIEW_HOST) ??
      [];
    if (domain !== options.domain) {
      return new Response("This is not the address of a preview.", {
        status: 404,
      });
    }
    const user = await options.user(request.headers);
    if (user === null) {
      // A new sign-in also replaces a session cookie that is only for the host of Factory.
      const back = new URL(request.url);
      back.protocol = new URL(options.login).protocol;
      return request.method === "GET"
        ? Response.redirect(
            `${options.login}?next=${encodeURIComponent(back.href)}`,
            302
          )
        : new Response("Sign in to Factory first.", { status: 401 });
    }
    const ip = await options.address(task);
    if (ip === null) {
      return new Response(`Task ${task} has no sandbox that runs.`, {
        status: 404,
      });
    }
    return { origin: `${ip}:${port}`, port, user };
  };

  const forward = async (
    request: Request,
    found: { origin: string; port: string; user: PreviewUser }
  ) => {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    for (const name of [...headers.keys()]) {
      if (DEV_LOGIN_HEADER.test(name) || HOP_BY_HOP.includes(name)) {
        headers.delete(name);
      }
    }
    // The Host stays the public one: the server in the box allows it (Vite: `allowedHosts`) and builds its links with it.
    const cookie = withoutFactoryCookies(request.headers.get("cookie"));
    if (cookie === "") {
      headers.delete("cookie");
    } else {
      headers.set("cookie", cookie);
    }
    let path = url.pathname;
    // The login of Pipes signs in the person of Factory: Pipes runs with PIPES_DEV_LOGIN=true.
    if (request.method === "GET" && path === "/api/auth/login") {
      path = "/api/auth/dev-login";
      headers.set("x-pipes-dev-email", found.user.email);
      headers.set("x-pipes-dev-name", found.user.name);
    }
    const bodyless = request.method === "GET" || request.method === "HEAD";
    const response = await fetch(`http://${found.origin}${path}${url.search}`, {
      body: bodyless ? null : request.body,
      decompress: false,
      headers,
      method: request.method,
      redirect: "manual",
    }).catch(() => null);
    if (response === null) {
      return new Response(
        `Nothing answers on port ${found.port} of the sandbox.`,
        { status: 502 }
      );
    }
    const out = new Headers(response.headers);
    for (const name of HOP_BY_HOP) {
      out.delete(name);
    }
    return new Response(response.body, {
      headers: out,
      status: response.status,
      statusText: response.statusText,
    });
  };

  const upgrade = (
    request: Request,
    server: Server<SocketData>,
    origin: string
  ) => {
    const url = new URL(request.url);
    const protocols = (request.headers.get("sec-websocket-protocol") ?? "")
      .split(",")
      .map((protocol) => protocol.trim())
      .filter((protocol) => protocol !== "");
    const cookie = withoutFactoryCookies(request.headers.get("cookie"));
    const upgraded = server.upgrade(request, {
      data: {
        // The public Host and Origin, as for HTTP: Vite checks both for its hot reload socket.
        headers: {
          host: request.headers.get("host") ?? "",
          origin: request.headers.get("origin") ?? "",
          ...(cookie === "" ? {} : { cookie }),
        },
        protocols,
        queue: [],
        upstream: null,
        url: `ws://${origin}${url.pathname}${url.search}`,
      },
      // The browser closes a socket whose answer has none of the subprotocols that it asked for.
      ...(protocols[0] === undefined
        ? {}
        : { headers: { "sec-websocket-protocol": protocols[0] } }),
    });
    return upgraded
      ? undefined
      : new Response("The WebSocket upgrade failed.", { status: 400 });
  };

  return Bun.serve<SocketData>({
    fetch: async (request, server) => {
      const found = await target(request);
      if (found instanceof Response) {
        return found;
      }
      return request.headers.get("upgrade")?.toLowerCase() === "websocket"
        ? upgrade(request, server, found.origin)
        : await forward(request, found);
    },
    // Only the reverse proxy on this host connects.
    hostname: "127.0.0.1",
    port: options.port,
    websocket: {
      close: (socket) => {
        socket.data.upstream?.close();
      },
      message: (socket, message) => {
        const { upstream } = socket.data;
        const data =
          typeof message === "string" ? message : new Uint8Array(message);
        if (upstream?.readyState === WebSocket.OPEN) {
          upstream.send(data);
        } else {
          socket.data.queue.push(data);
        }
      },
      open: (socket: ServerWebSocket<SocketData>) => {
        // Bun's WebSocket takes request headers, which the DOM type does not show.
        const upstream = new WebSocket(socket.data.url, {
          headers: socket.data.headers,
          protocols: [...socket.data.protocols],
        } as unknown as string[]);
        upstream.binaryType = "arraybuffer";
        upstream.addEventListener("open", () => {
          for (const message of socket.data.queue.splice(0)) {
            upstream.send(message);
          }
        });
        upstream.addEventListener("message", (event) => {
          socket.send(
            typeof event.data === "string"
              ? event.data
              : new Uint8Array(event.data as ArrayBuffer)
          );
        });
        upstream.addEventListener("close", () => socket.close());
        upstream.addEventListener("error", () => socket.close());
        socket.data.upstream = upstream;
      },
    },
  });
};
