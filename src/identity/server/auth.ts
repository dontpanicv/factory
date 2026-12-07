import { Database } from "bun:sqlite";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { Config, Context, Effect, Layer, Option, Redacted } from "effect";
import {
  type AuthSettings,
  databaseFile,
  Settings,
} from "../../shared/server/config.ts";
import { makeGroupAccess } from "./groups.ts";

export interface User {
  readonly email: string;
  readonly id: string;
  readonly image: string | null;
  /** Local mode: the user is the person at this computer. */
  readonly local: boolean;
  readonly name: string;
}

export type AuthMode = "google" | "local";

export interface AuthShape {
  /** The signed-in user. In Google mode the session must be valid and the user must still be in the access group. */
  readonly currentUser: (headers: Headers) => Effect.Effect<User | null>;
  /** The better-auth handler for `/api/auth/*`. Local mode has no auth endpoints. */
  readonly handler: (request: Request) => Effect.Effect<Response>;
  /** Local mode: true when the value is the sign-in token of this Factory. Google mode: always false. */
  readonly isLocalToken: (value: string | null) => boolean;
  readonly mode: AuthMode;
}

export class Auth extends Context.Service<Auth, AuthShape>()("factory/Auth") {}

const SESSION_DAYS = 7;
const DAY_SECONDS = 24 * 60 * 60;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** True when the Host header names this computer (localhost, 127.0.0.1, ::1 or a *.localhost name). */
export const isLocalHost = (host: string | null) => {
  if (host === null) {
    return false;
  }
  const name = host.startsWith("[")
    ? host.slice(0, host.indexOf("]") + 1)
    : (host.split(":")[0] ?? "");
  return LOCAL_HOSTS.has(name) || name.endsWith(".localhost");
};

/** The cookie that holds the sign-in token of local mode. */
export const LOCAL_COOKIE = "factory_local";
const TOKEN_BYTES = 32;

/** The value of a cookie of the request, or null. */
export const cookieOf = (headers: Headers, name: string) => {
  for (const part of (headers.get("cookie") ?? "").split(";")) {
    const at = part.indexOf("=");
    if (at > 0 && part.slice(0, at).trim() === name) {
      return part.slice(at + 1).trim();
    }
  }
  return null;
};

/**
 * The sign-in token of local mode: `FACTORY_LOCAL_TOKEN`, or a key file that Factory makes in its data
 * directory. A sandbox can reach this computer's localhost (OrbStack, Docker Desktop), so a local host name
 * alone does not prove that the person at this computer asks. The token does: only that person has it.
 */
const localToken = (dataDir: string) =>
  Effect.gen(function* () {
    const fromEnv = yield* Config.option(Config.String("FACTORY_LOCAL_TOKEN"));
    if (Option.isSome(fromEnv) && fromEnv.value.trim() !== "") {
      return fromEnv.value.trim();
    }
    const file = join(dataDir, "local.key");
    if (!existsSync(file)) {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(file, randomBytes(TOKEN_BYTES).toString("base64url"), {
        mode: 0o600,
      });
    }
    return readFileSync(file, "utf8").trim();
  });

/**
 * Local mode, when Google sign-in is not configured. The server listens on 127.0.0.1 only, and a request
 * must name a local host (this also stops DNS rebinding) and carry the sign-in token in its cookie. The
 * person signs in one time with the link that Factory logs at its start.
 */
const localAuth = (name: string, token: string): AuthShape => {
  const expected = Buffer.from(token);
  const isLocalToken = (value: string | null) => {
    const given = Buffer.from(value ?? "");
    return given.length === expected.length && timingSafeEqual(given, expected);
  };
  return {
    currentUser: (headers) =>
      Effect.succeed(
        isLocalHost(headers.get("host")) &&
          isLocalToken(cookieOf(headers, LOCAL_COOKIE))
          ? { email: name, id: "local", image: null, local: true, name }
          : null
      ),
    handler: () =>
      Effect.succeed(
        new Response("Local mode has no sign-in.", { status: 404 })
      ),
    isLocalToken,
    mode: "local",
  };
};

const googleAuth = (
  settings: AuthSettings,
  baseUrl: string,
  file: string,
  /** The previews of the sandboxes are one level below the host of Factory: they need the session too. */
  previews: boolean
) =>
  Effect.gen(function* () {
    const groups = yield* makeGroupAccess(settings);
    const domain = settings.workspaceDomain;
    // Better Auth calls back outside an Effect: the call runs with the services of this Effect.
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());

    const database = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const db = new Database(file);
        db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
        return db;
      }),
      (db) => Effect.sync(() => db.close())
    );

    const allowed = (email: string) =>
      groups
        .isAllowed(email)
        .pipe(
          Effect.catch((error) =>
            Effect.logError(
              "The group check failed. Access is denied.",
              error
            ).pipe(Effect.as(false))
          )
        );

    const auth = betterAuth({
      advanced: { crossSubDomainCookies: { enabled: previews } },
      appName: "Factory",
      baseURL: baseUrl,
      database,
      onAPIError: { errorURL: "/login" },
      secret: Redacted.value(settings.secret),
      session: {
        expiresIn: SESSION_DAYS * DAY_SECONDS,
        updateAge: DAY_SECONDS,
      },
      socialProviders: {
        google: {
          clientId: settings.googleClientId,
          clientSecret: Redacted.value(settings.googleClientSecret),
          hd: domain,
          prompt: "select_account",
        },
      },
      // The sign-in from a preview comes back to the preview.
      trustedOrigins: previews
        ? [baseUrl, `${new URL(baseUrl).protocol}//*.${new URL(baseUrl).host}`]
        : [baseUrl],
      user: {
        validateUserInfo: async ({ user }) => {
          const email = typeof user.email === "string" ? user.email : "";
          if (!email.endsWith(`@${domain}`)) {
            return { error: "wrong_domain" };
          }
          const ok = await runPromise(allowed(email));
          return ok ? undefined : { error: "not_in_group" };
        },
      },
    });

    const migrations = yield* Effect.promise(() => getMigrations(auth.options));
    yield* Effect.promise(() => migrations.runMigrations());

    const currentUser = (headers: Headers) =>
      Effect.gen(function* () {
        const session = yield* Effect.tryPromise(() =>
          auth.api.getSession({ headers })
        ).pipe(Effect.orElseSucceed(() => null));
        if (session === null) {
          return null;
        }
        const { user } = session;
        if (!(yield* allowed(user.email))) {
          return null;
        }
        return {
          email: user.email,
          id: user.id,
          image: user.image ?? null,
          local: false,
          name: user.name,
        } satisfies User;
      });

    return {
      currentUser,
      handler: (request: Request) =>
        Effect.promise(() => auth.handler(request)),
      isLocalToken: () => false,
      mode: "google",
    } satisfies AuthShape;
  });

export const AuthLive = Layer.effect(
  Auth,
  Effect.gen(function* () {
    const settings = yield* Settings;
    return Option.isSome(settings.auth)
      ? yield* googleAuth(
          settings.auth.value,
          settings.baseUrl,
          databaseFile(settings),
          Option.isSome(settings.preview)
        )
      : yield* Effect.gen(function* () {
          const token = yield* localToken(settings.dataDir);
          yield* Effect.logInfo(
            `Local mode: sign in with ${settings.baseUrl}/login/local?token=${token}`
          );
          return localAuth(settings.localUser, token);
        });
  })
);
