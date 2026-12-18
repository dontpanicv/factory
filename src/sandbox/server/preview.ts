import type { Server, ServerWebSocket } from "bun";

/**
 * The preview of the sandboxes: `<task>-<port>.<domain>` serves that port of the box of the task, for a
 * person who is signed in to Factory. It is a Bun server of its own, because it also bridges WebSockets
 * (the hot reload of Vite). The Factory session never reaches a box.
 */

interface SocketData {
  readonly headers: Record<string, string>;
  readonly protocols: readonly string[];
  readonly queue: (string | Uint8Array<ArrayBuffer>)[];
  upstream: WebSocket | null;
  readonly url: string;
}

/** `<task>-<port>.<domain>`, with a port of the host or not. */
const PREVIEW_HOST =
  /^(?<task>[a-z0-9]+)-(?<port>\d{1,5})\.(?<domain>[^:]+)(?::\d+)?$/u;
const HOP_BY_HOP = [
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
];
const FACTORY_COOKIE = /^(?:(?:__Secure-)?better-auth\.|factory_local=)/u;
/** Local mode: Factory sends the browser here with its token, and the preview keeps the token in a cookie of its own host. */
export const PREVIEW_SIGN_IN = "/.factory/sign-in";
const LOCAL_COOKIE_AGE_SECONDS = 400 * 24 * 60 * 60;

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
  /** Local mode: true when the value is the sign-in token of Factory. Null in Google mode. */
  readonly isLocalToken: ((value: string | null) => boolean) | null;
  /** Starts the sign-in to Factory; `?next=` gives the address to come back to. */
  readonly login: string;
  readonly port: number;
  /** True when a person is signed in to Factory. */
  readonly signedIn: (headers: Headers) => Promise<boolean>;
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
    if (!(await options.signedIn(request.headers))) {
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
    return { origin: `${ip}:${port}`, port };
  };

  const forward = async (
    request: Request,
    found: { origin: string; port: string }
  ) => {
    const url = new URL(request.url);
    const headers = new Headers(request.headers);
    for (const name of [...headers.keys()]) {
      if (HOP_BY_HOP.includes(name)) {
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
    const bodyless = request.method === "GET" || request.method === "HEAD";
    const response = await fetch(
      `http://${found.origin}${url.pathname}${url.search}`,
      {
        body: bodyless ? null : request.body,
        decompress: false,
        headers,
        method: request.method,
        redirect: "manual",
      }
    ).catch(() => null);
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

  /** Local mode: keep the token in a cookie of the preview's host, and go to the page that asked for the sign-in. */
  const signIn = (
    request: Request,
    isLocalToken: (value: string | null) => boolean
  ) => {
    const url = new URL(request.url);
    const token = url.searchParams.get("token");
    if (!isLocalToken(token)) {
      return new Response("The sign-in token is not valid.", { status: 401 });
    }
    const next = url.searchParams.get("next") ?? "/";
    // Only a path of this preview: never an address of a different host.
    const path = next.startsWith("/") && !next.startsWith("//") ? next : "/";
    return new Response(null, {
      headers: {
        location: path,
        "referrer-policy": "no-referrer",
        "set-cookie": `factory_local=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${LOCAL_COOKIE_AGE_SECONDS}${url.protocol === "https:" ? "; Secure" : ""}`,
      },
      status: 303,
    });
  };

  return Bun.serve<SocketData>({
    fetch: async (request, server) => {
      if (
        options.isLocalToken !== null &&
        new URL(request.url).pathname === PREVIEW_SIGN_IN
      ) {
        return signIn(request, options.isLocalToken);
      }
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
