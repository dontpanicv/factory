import type { Database } from "bun:sqlite";
import type { Credential, OAuthCredential } from "@earendil-works/pi-ai";
import { registerBunOAuthFlows } from "@earendil-works/pi-ai/bun-oauth";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import { Schema } from "effect";
import type { Sealer } from "../../secrets/server/secrets.ts";

/**
 * ChatGPT accounts for the models of the agents (`openai-codex/*`). A person adds an account with a
 * device login. Factory keeps its tokens sealed in the database, and reads its limits each minute.
 * The agents use the active account. Factory keeps it while at least 25% of each of its limit
 * windows is left, and then switches to the next account in the list with 25% left. Without an
 * account, the agents use the Codex CLI login of this computer (`models.ts`).
 */

export const ACCOUNTS_TABLE = `CREATE TABLE model_accounts (
    id TEXT PRIMARY KEY,
    credential TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL
  )`;

/** Switch when less than this part (percent) of a limit window is left. */
export const SWITCH_BELOW_LEFT_PERCENT = 25;
const FULL_PERCENT = 100;
const SECOND_MS = 1000;
const MINUTE_S = 60;
const READ_EVERY_MS = 60_000;
const REQUEST_TIMEOUT_MS = 30_000;
/** Renew a token that ends in less than this. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** OpenAI's device codes are valid for 15 minutes. */
const DEVICE_CODE_SECONDS = 15 * 60;
/** Where the Codex CLI reads the limits of a ChatGPT login. */
const USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";
/** The usage limit resets of a ChatGPT login (`GET`), and `/consume` uses one. The Codex CLI uses the same. */
const RESETS_URL =
  "https://chatgpt.com/backend-api/wham/rate-limit-reset-credits";
const DEVICE_CODE = "device_code";
const AUTH_CLAIM = "https://api.openai.com/auth";
const PROFILE_CLAIM = "https://api.openai.com/profile";

export interface LimitWindow {
  /** The length of the window. Null: not known. */
  readonly minutes: number | null;
  readonly resetsAt: number | null;
  readonly usedPercent: number;
}

/** A usage limit reset: it sets the limits of the account to zero used. */
export interface LimitReset {
  /** When ChatGPT removes the reset if nobody uses it. Null: not known. */
  readonly expiresAt: number | null;
  readonly id: string;
  readonly title: string | null;
}

/** `ok`: Factory read the limits. `error`: the last read failed (`error` says why). */
export type AccountStatus = "error" | "ok" | "unknown";

export interface AccountView {
  readonly active: boolean;
  readonly addedAt: number;
  readonly email: string | null;
  readonly error: string | null;
  readonly id: string;
  /** The smallest part (percent) left of the limit windows; 0 at a limit. Null: not known. */
  readonly left: number | null;
  readonly plan: string | null;
  /** The resets that are available, the first to expire first. */
  readonly resets: readonly LimitReset[];
  /** How many of the resets ChatGPT lets the account use now. Null: not known. */
  readonly resetsUsableNow: number | null;
  readonly status: AccountStatus;
  readonly updatedAt: number | null;
  readonly windows: readonly LimitWindow[];
}

export interface LoginView {
  readonly expiresAt: number;
  readonly startedAt: number;
  readonly userCode: string;
  readonly verificationUrl: string;
}

export interface AccountSwitch {
  readonly at: number;
  readonly from: string | null;
  readonly reason: string;
  readonly to: string;
}

export interface AccountsView {
  /** In the order of switching: the order in which they were added. */
  readonly accounts: readonly AccountView[];
  /** Why the last login did not add an account. */
  readonly error: string | null;
  readonly lastSwitch: AccountSwitch | null;
  readonly login: LoginView | null;
  readonly switchBelow: number;
}

export interface ModelAccounts {
  readonly activate: (id: string, by: string) => void;
  /** The credential of the active account. Undefined: no account is active. */
  readonly active: () => OAuthCredential | undefined;
  readonly cancelLogin: () => void;
  readonly close: () => void;
  readonly has: (id: string) => boolean;
  /**
   * Change the credential of the active account under the lock of that account: Pi renews a token
   * in it, and a renewed token makes the token before it invalid.
   */
  readonly modifyActive: (
    change: (current: Credential | undefined) => Promise<Credential | undefined>
  ) => Promise<Credential | undefined>;
  /** Use a usage limit reset of the account, and read its limits again. */
  readonly redeemReset: (
    id: string,
    resetId: string,
    by: string
  ) => Promise<void>;
  readonly remove: (id: string) => void;
  /** Start a device login, or answer the one that is open. */
  readonly startLogin: () => Promise<LoginView>;
  readonly view: () => AccountsView;
}

/** What ChatGPT answers about the limits. The Codex CLI reads the same. */
const UsageWindow = Schema.Struct({
  limit_window_seconds: Schema.optional(Schema.NullOr(Schema.Finite)),
  reset_at: Schema.optional(Schema.NullOr(Schema.Finite)),
  used_percent: Schema.Finite,
});

const Usage = Schema.Struct({
  plan_type: Schema.optional(Schema.NullOr(Schema.String)),
  rate_limit: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        allowed: Schema.optional(Schema.Boolean),
        limit_reached: Schema.optional(Schema.Boolean),
        primary_window: Schema.optional(Schema.NullOr(UsageWindow)),
        secondary_window: Schema.optional(Schema.NullOr(UsageWindow)),
      })
    )
  ),
  rate_limit_reset_credits: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        applicable_available_count: Schema.optional(Schema.Finite),
        available_count: Schema.optional(Schema.Finite),
      })
    )
  ),
});
const decodeUsage = Schema.decodeUnknownSync(Usage);

const Resets = Schema.Struct({
  credits: Schema.Array(
    Schema.Struct({
      expires_at: Schema.optional(Schema.NullOr(Schema.String)),
      id: Schema.String,
      status: Schema.String,
      title: Schema.optional(Schema.NullOr(Schema.String)),
    })
  ),
});
const decodeResets = Schema.decodeUnknownSync(Resets);

interface Limits {
  readonly error: string | null;
  readonly limitReached: boolean;
  readonly plan: string | null;
  readonly resets: readonly LimitReset[];
  readonly resetsUsableNow: number | null;
  readonly status: AccountStatus;
  readonly updatedAt: number | null;
  readonly windows: readonly LimitWindow[];
}

interface Row {
  readonly active: number;
  readonly added_at: number;
  readonly credential: string;
  readonly id: string;
}

interface PendingLogin {
  readonly abort: AbortController;
  readonly code: Promise<LoginView>;
  view: LoginView | null;
}

/** The claims of a token. Factory does not check the signature: it reads only tokens that it got from OpenAI. */
export const tokenClaims = (token: string): Record<string, unknown> => {
  try {
    const claims: unknown = JSON.parse(
      Buffer.from(token.split(".")[1] ?? "", "base64url").toString()
    );
    return typeof claims === "object" && claims !== null
      ? (claims as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
};

const textOf = (value: unknown) =>
  typeof value === "string" && value !== "" ? value : null;

/** Who a ChatGPT token is of. The limits are of one person in one ChatGPT workspace. */
const identity = (access: string) => {
  const claims = tokenClaims(access);
  const auth = (claims[AUTH_CLAIM] ?? {}) as Record<string, unknown>;
  const profile = (claims[PROFILE_CLAIM] ?? {}) as Record<string, unknown>;
  return {
    email: textOf(profile.email),
    id:
      textOf(auth.chatgpt_account_user_id) ??
      `${textOf(auth.chatgpt_user_id) ?? textOf(claims.sub)}__${textOf(auth.chatgpt_account_id)}`,
    plan: textOf(auth.chatgpt_plan_type),
  };
};

const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const windowOf = (
  window: typeof UsageWindow.Type | null | undefined
): LimitWindow[] =>
  window === null || window === undefined
    ? []
    : [
        {
          minutes:
            window.limit_window_seconds === null ||
            window.limit_window_seconds === undefined
              ? null
              : Math.round(window.limit_window_seconds / MINUTE_S),
          resetsAt:
            window.reset_at === null || window.reset_at === undefined
              ? null
              : window.reset_at * SECOND_MS,
          usedPercent: window.used_percent,
        },
      ];

/** The smallest part left of the limit windows. Null: not known. */
const leftOf = (limits: Limits | undefined) => {
  if (limits?.status !== "ok") {
    return null;
  }
  if (limits.limitReached) {
    return 0;
  }
  if (limits.windows.length === 0) {
    return null;
  }
  return (
    FULL_PERCENT -
    Math.max(...limits.windows.map((window) => window.usedPercent))
  );
};

export const accountsOf = (
  db: Database,
  sealer: Sealer,
  log: (message: string) => void
): ModelAccounts => {
  // The login flows are in the executable: `bun build --compile` cannot load them later.
  registerBunOAuthFlows();
  const { oauth } = openaiCodexProvider().auth;
  if (oauth === undefined) {
    throw new Error("Pi has no ChatGPT login.");
  }
  const limits = new Map<string, Limits>();
  let lastSwitch: AccountSwitch | null = null;
  let loginError: string | null = null;
  let login: PendingLogin | null = null;

  const rows = () =>
    db
      .query<Row, []>(
        "SELECT id, credential, active, added_at FROM model_accounts ORDER BY added_at, id"
      )
      .all();
  const credentialOf = (row: Row) =>
    JSON.parse(sealer.open(row.credential)) as OAuthCredential;
  const read = (id: string) => {
    const row = db
      .query<Row, [string]>(
        "SELECT id, credential, active, added_at FROM model_accounts WHERE id = ?"
      )
      .get(id);
    return row === null ? undefined : credentialOf(row);
  };
  const write = (id: string, credential: OAuthCredential) => {
    db.query("UPDATE model_accounts SET credential = ? WHERE id = ?").run(
      sealer.seal(JSON.stringify(credential)),
      id
    );
  };
  const activeId = () =>
    db
      .query<{ id: string }, []>(
        "SELECT id FROM model_accounts WHERE active = 1"
      )
      .get()?.id ?? null;
  const nameOf = (id: string | null) => {
    const credential = id === null ? undefined : read(id);
    return credential === undefined
      ? (id ?? "none")
      : (identity(credential.access).email ?? id ?? "none");
  };

  const queues = new Map<string, Promise<unknown>>();
  /** One change of an account's tokens at a time. */
  const locked = <A>(id: string, work: () => Promise<A>) => {
    const next = (queues.get(id) ?? Promise.resolve()).then(work);
    queues.set(
      id,
      next.catch(() => undefined)
    );
    return next;
  };

  /** The credential of an account, renewed when it ends soon. */
  const fresh = (id: string) =>
    locked(id, async () => {
      const current = read(id);
      if (current === undefined) {
        throw new Error("The account was removed.");
      }
      if (current.expires - RENEW_BEFORE_MS > Date.now()) {
        return current;
      }
      const next = await oauth.refresh(
        current,
        AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      );
      write(id, next);
      return next;
    });

  /** A request to ChatGPT with the tokens of an account. */
  const chatgpt = async (
    id: string,
    url: string,
    what: string,
    body?: Record<string, unknown>
  ): Promise<unknown> => {
    const credential = await fresh(id);
    const response = await fetch(url, {
      body: body === undefined ? null : JSON.stringify(body),
      headers: {
        authorization: `Bearer ${credential.access}`,
        "chatgpt-account-id": String(credential.accountId ?? ""),
        "content-type": "application/json",
      },
      method: body === undefined ? "GET" : "POST",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new Error(
        `ChatGPT answered ${response.status} to the request ${what}.${text === "" ? "" : ` ${text.slice(0, 300)}`}`
      );
    }
    return await response.json();
  };

  const readResets = async (id: string): Promise<LimitReset[]> =>
    decodeResets(await chatgpt(id, RESETS_URL, "for the usage limit resets"))
      .credits.filter((credit) => credit.status === "available")
      .map((credit) => ({
        expiresAt:
          credit.expires_at === null || credit.expires_at === undefined
            ? null
            : Date.parse(credit.expires_at),
        id: credit.id,
        title: credit.title ?? null,
      }))
      .sort(
        (a, b) =>
          (a.expiresAt ?? Number.POSITIVE_INFINITY) -
          (b.expiresAt ?? Number.POSITIVE_INFINITY)
      );

  const readLimits = async (id: string) => {
    try {
      const usage = decodeUsage(await chatgpt(id, USAGE_URL, "for the limits"));
      const rate = usage.rate_limit;
      const counts = usage.rate_limit_reset_credits;
      limits.set(id, {
        error: null,
        limitReached: rate?.limit_reached === true || rate?.allowed === false,
        plan: usage.plan_type ?? null,
        // Ask for the list only when the account has resets.
        resets: (counts?.available_count ?? 0) > 0 ? await readResets(id) : [],
        resetsUsableNow: counts?.applicable_available_count ?? null,
        status: "ok",
        updatedAt: Date.now(),
        windows: [
          ...windowOf(rate?.primary_window),
          ...windowOf(rate?.secondary_window),
        ].sort((a, b) => (a.minutes ?? 0) - (b.minutes ?? 0)),
      });
    } catch (error) {
      limits.set(id, {
        limitReached: false,
        plan: null,
        resets: [],
        resetsUsableNow: null,
        updatedAt: null,
        windows: [],
        ...limits.get(id),
        error: messageOf(error),
        status: "error",
      });
    }
  };

  /** Can the agents use the account now? An account without limit windows has no limit. */
  const usable = (id: string) => {
    const account = limits.get(id);
    return (
      account?.status === "ok" &&
      (leftOf(account) ?? FULL_PERCENT) >= SWITCH_BELOW_LEFT_PERCENT
    );
  };

  /**
   * The account to switch to, or null to keep the active one. The active account stays while it
   * can be used, or while Factory did not read it yet. Then the next account in the list (after the
   * active one, around to the start) that can be used. Without an active account: that account, or
   * the account that has the most left.
   */
  const choose = () => {
    const ids = rows().map((row) => row.id);
    const active = activeId();
    const index = active === null ? -1 : ids.indexOf(active);
    if (
      active !== null &&
      index >= 0 &&
      (limits.get(active) === undefined || usable(active))
    ) {
      return null;
    }
    const others = [
      ...ids.slice(index + 1),
      ...ids.slice(0, Math.max(index, 0)),
    ];
    const next =
      others.find(usable) ??
      (index < 0
        ? others
            .filter((id) => limits.get(id)?.status === "ok")
            .sort(
              (a, b) =>
                (leftOf(limits.get(b)) ?? FULL_PERCENT) -
                (leftOf(limits.get(a)) ?? FULL_PERCENT)
            )[0]
        : undefined);
    if (next === undefined) {
      return null;
    }
    const left = leftOf(limits.get(active ?? ""));
    let reason = "no account was active";
    if (active !== null && index >= 0) {
      reason =
        left === null
          ? `${nameOf(active)}: ${limits.get(active)?.error ?? "no limits"}`
          : `${nameOf(active)} has ${left}% left`;
    }
    return { id: next, reason };
  };

  const switchTo = (id: string, reason: string) => {
    const from = activeId();
    if (from === id) {
      return;
    }
    db.query("UPDATE model_accounts SET active = (id = ?)").run(id);
    lastSwitch = { at: Date.now(), from, reason, to: id };
    log(`Model account: ${nameOf(from)} → ${nameOf(id)} (${reason})`);
  };

  const refresh = async () => {
    await Promise.all(rows().map((row) => readLimits(row.id)));
    const next = choose();
    if (next !== null) {
      switchTo(next.id, next.reason);
    }
  };
  const refreshLogged = () =>
    refresh().catch((error) =>
      log(`The limits of the model accounts were not read: ${messageOf(error)}`)
    );

  const add = async (credential: OAuthCredential) => {
    const { email, id } = identity(credential.access);
    await locked(id, () => {
      db.query(
        `INSERT INTO model_accounts (id, credential, active, added_at) VALUES (?, ?, 0, ?)
         ON CONFLICT (id) DO UPDATE SET credential = excluded.credential`
      ).run(id, sealer.seal(JSON.stringify(credential)), Date.now());
      return Promise.resolve();
    });
    limits.delete(id);
    log(`Model account added: ${email ?? id}`);
    await refresh();
  };

  const startLogin = () => {
    if (login !== null) {
      return login.code;
    }
    const abort = new AbortController();
    const shown = Promise.withResolvers<LoginView>();
    const startedAt = Date.now();
    const pending: PendingLogin = { abort, code: shown.promise, view: null };
    login = pending;
    loginError = null;
    oauth
      .login({
        notify: (event) => {
          if (event.type !== "device_code") {
            return;
          }
          pending.view = {
            expiresAt:
              startedAt +
              (event.expiresInSeconds ?? DEVICE_CODE_SECONDS) * SECOND_MS,
            startedAt,
            userCode: event.userCode,
            verificationUrl: event.verificationUri,
          };
          shown.resolve(pending.view);
        },
        // The only question of the flow is the way to sign in.
        prompt: (question) =>
          question.type === "select" &&
          question.options.some((option) => option.id === DEVICE_CODE)
            ? Promise.resolve(DEVICE_CODE)
            : Promise.reject(
                new Error(
                  "Factory signs in to ChatGPT only with a device code."
                )
              ),
        signal: abort.signal,
      })
      .then(add)
      .catch((error: unknown) => {
        shown.reject(error);
        if (!abort.signal.aborted) {
          loginError = messageOf(error);
        }
      })
      .finally(() => {
        if (login === pending) {
          login = null;
        }
      });
    return shown.promise;
  };

  const redeemReset = async (id: string, resetId: string, by: string) => {
    if (!limits.get(id)?.resets.some((reset) => reset.id === resetId)) {
      throw new Error(
        "This reset is not available. It was used or it expired."
      );
    }
    await chatgpt(id, `${RESETS_URL}/consume`, "to use the reset", {
      credit_id: resetId,
      redeem_request_id: crypto.randomUUID(),
    });
    log(`Model account: ${by} used a usage limit reset of ${nameOf(id)}`);
    await refresh();
  };

  const timer = setInterval(refreshLogged, READ_EVERY_MS);
  refreshLogged();

  return {
    activate: (id, by) => {
      const account = limits.get(id);
      if (account?.status === "error") {
        throw new Error(`This account cannot be used now: ${account.error}`);
      }
      switchTo(id, `chosen by ${by}`);
    },
    active: () => {
      const id = activeId();
      return id === null ? undefined : read(id);
    },
    cancelLogin: () => {
      login?.abort.abort();
      login = null;
    },
    close: () => {
      clearInterval(timer);
      login?.abort.abort();
    },
    has: (id) => read(id) !== undefined,
    modifyActive: (change) => {
      const id = activeId();
      if (id === null) {
        return Promise.resolve(undefined);
      }
      return locked(id, async () => {
        const current = read(id);
        if (current === undefined) {
          return;
        }
        const next = await change(current);
        if (next?.type !== "oauth") {
          return current;
        }
        write(id, next);
        return next;
      });
    },
    redeemReset,
    remove: (id) => {
      const name = nameOf(id);
      const wasActive = activeId() === id;
      db.query("DELETE FROM model_accounts WHERE id = ?").run(id);
      limits.delete(id);
      log(`Model account removed: ${name}`);
      const next = wasActive ? choose() : null;
      if (next !== null) {
        switchTo(next.id, `${name} was removed`);
      }
    },
    startLogin,
    view: () => {
      const active = activeId();
      return {
        accounts: rows().map((row) => {
          const who = identity(credentialOf(row).access);
          const account = limits.get(row.id);
          return {
            active: row.id === active,
            addedAt: row.added_at,
            email: who.email,
            error: account?.error ?? null,
            id: row.id,
            left: leftOf(account),
            plan: account?.plan ?? who.plan,
            resets: account?.resets ?? [],
            resetsUsableNow: account?.resetsUsableNow ?? null,
            status: account?.status ?? "unknown",
            updatedAt: account?.updatedAt ?? null,
            windows: account?.windows ?? [],
          };
        }),
        error: loginError,
        lastSwitch,
        login: login?.view ?? null,
        switchBelow: SWITCH_BELOW_LEFT_PERCENT,
      };
    },
  };
};
