import { Effect, Layer, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { PREVIEW_SIGN_IN } from "../../sandbox/server/preview.ts";
import type { SettingsShape } from "../../shared/server/config.ts";
import { Settings } from "../../shared/server/config.ts";
import { Auth, cookieOf, isLocalHost, LOCAL_COOKIE } from "./auth.ts";

/** The endpoints of the sign-in: the session, the Better Auth endpoints, and the start of the Google sign-in. */

const toWeb = (request: HttpServerRequest.HttpServerRequest) =>
  HttpServerRequest.toWeb(request).pipe(Effect.orDie);

/** The signed-in person, or 401: the SPA then shows the sign-in page. */
const session = Effect.gen(function* () {
  const auth = yield* Auth;
  const settings = yield* Settings;
  const web = yield* toWeb(yield* HttpServerRequest.HttpServerRequest);
  const user = yield* auth.currentUser(web.headers);
  if (user === null) {
    return HttpServerResponse.jsonUnsafe(
      {
        error:
          auth.mode === "local"
            ? localError(web.headers)
            : { code: "unauthorized", message: "Sign in first." },
        mode: auth.mode,
        workspaceDomain:
          settings.auth._tag === "Some"
            ? settings.auth.value.workspaceDomain
            : null,
      },
      { status: 401 }
    );
  }
  return HttpServerResponse.jsonUnsafe({ mode: auth.mode, user });
});

/** Why local mode has no session: a foreign host name, or no sign-in yet in this browser. */
const localError = (headers: Headers) =>
  isLocalHost(headers.get("host"))
    ? {
        code: "local_sign_in",
        message:
          "Factory runs in local mode. Open the sign-in link that Factory wrote in its log when it started.",
      }
    : {
        code: "local_only",
        message:
          "Factory runs in local mode. Open it on this computer (localhost).",
      };

const LOCAL_COOKIE_AGE_SECONDS = 400 * 24 * 60 * 60;
const ESCAPE = /[.*+?^${}()|[\]\\]/gu;

/** True when the address is a preview of a sandbox: `{task}-{port}` in the preview template. */
const isPreview = (settings: SettingsShape, address: URL) =>
  Option.isSome(settings.preview) &&
  new RegExp(
    `^${settings.preview.value.url
      .replace(ESCAPE, "\\$&")
      .replace("\\{task\\}", "[a-z0-9]+")
      .replace("\\{port\\}", "\\d{1,5}")}$`,
    "u"
  ).test(address.origin);

/**
 * Local mode: the sign-in link sets the token cookie. With `next` it goes on to that page of Factory, or to
 * a preview, which then keeps the token in a cookie of its own host. A signed-in browser needs no token in
 * the link: the preview sends it here.
 */
const localSignIn = Effect.gen(function* () {
  const auth = yield* Auth;
  const settings = yield* Settings;
  const web = yield* toWeb(yield* HttpServerRequest.HttpServerRequest);
  if (auth.mode !== "local") {
    return HttpServerResponse.text("Not found.", { status: 404 });
  }
  const url = new URL(web.url);
  const given = url.searchParams.get("token");
  const token = auth.isLocalToken(given)
    ? given
    : cookieOf(web.headers, LOCAL_COOKIE);
  const headers = new Headers({ "referrer-policy": "no-referrer" });
  if (token === null || !auth.isLocalToken(token)) {
    headers.set("location", "/login");
    return HttpServerResponse.fromWeb(
      new Response(null, { headers, status: 303 })
    );
  }
  if (given !== null) {
    const secure = url.protocol === "https:" ? "; Secure" : "";
    headers.append(
      "set-cookie",
      `${LOCAL_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${LOCAL_COOKIE_AGE_SECONDS}${secure}`
    );
  }
  const next = URL.parse(url.searchParams.get("next") ?? "/", settings.baseUrl);
  const back = new URL(settings.baseUrl);
  if (next !== null && isPreview(settings, next)) {
    const there = new URL(PREVIEW_SIGN_IN, next.origin);
    there.searchParams.set("token", token);
    there.searchParams.set("next", `${next.pathname}${next.search}`);
    headers.set("location", there.href);
  } else {
    // Only a page of Factory itself: never an address of a different host.
    headers.set(
      "location",
      next !== null && next.origin === back.origin
        ? `${next.pathname}${next.search}`
        : "/"
    );
  }
  return HttpServerResponse.fromWeb(
    new Response(null, { headers, status: 303 })
  );
});

const betterAuth = Effect.gen(function* () {
  const auth = yield* Auth;
  const web = yield* toWeb(yield* HttpServerRequest.HttpServerRequest);
  return HttpServerResponse.fromWeb(yield* auth.handler(web));
});

/**
 * Start the Google sign-in: Better Auth answers the Google URL and sets its state cookie. `next` is where the
 * sign-in comes back to (a preview); Better Auth refuses an address that is not trusted. `oauth_query` is the
 * signed query of an MCP client's authorization: after the sign-in, Better Auth goes on with it.
 */
const googleSignIn = Effect.gen(function* () {
  const auth = yield* Auth;
  const settings = yield* Settings;
  const web = yield* toWeb(yield* HttpServerRequest.HttpServerRequest);
  const params = new URL(web.url).searchParams;
  const next = params.get("next");
  const oauthQuery = params.get("oauth_query");
  // Better Auth limits the sign-ins of each address: without it, all people share one limit.
  const address = web.headers.get("x-forwarded-for");
  const response = yield* auth.handler(
    new Request(`${settings.baseUrl}/api/auth/sign-in/social`, {
      body: JSON.stringify({
        callbackURL: next ?? "/",
        errorCallbackURL: "/login",
        ...(oauthQuery === null ? {} : { oauth_query: oauthQuery }),
        provider: "google",
      }),
      headers: {
        "content-type": "application/json",
        origin: new URL(settings.baseUrl).origin,
        ...(address === null ? {} : { "x-forwarded-for": address }),
      },
      method: "POST",
    })
  );
  const body = (yield* Effect.promise(() => response.json())) as {
    url?: string;
  };
  const headers = new Headers({
    location: body.url ?? "/login?error=google_unavailable",
  });
  for (const cookie of response.headers.getSetCookie()) {
    headers.append("set-cookie", cookie);
  }
  return HttpServerResponse.fromWeb(
    new Response(null, { headers, status: 303 })
  );
});

export const IdentityRoutes = Layer.mergeAll(
  HttpRouter.add("GET", "/api/session", session),
  HttpRouter.add("*", "/api/auth/*", betterAuth),
  // The OAuth discovery of MCP clients.
  HttpRouter.add("GET", "/.well-known/*", betterAuth),
  HttpRouter.add("GET", "/login/google", googleSignIn),
  HttpRouter.add("GET", "/login/local", localSignIn)
);
