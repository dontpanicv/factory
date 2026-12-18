import { useCallback, useEffect, useState } from "preact/hooks";
import { del, errorText, get, post } from "../../shared/client/api.ts";
import type { Overview } from "../../shared/client/overview.ts";
import { FACTORY } from "../../shared/client/overview.ts";
import { shortAge, useNow } from "../../shared/client/time.ts";

/**
 * The Model accounts tab of Setup: the ChatGPT accounts that the agents use, with their limits.
 * A person adds one with a device login.
 */

const ACCOUNTS = `${FACTORY}/accounts`;
const POLL_MS = 3000;
/** A meter is red from this part used. */
const HIGH_PERCENT = 75;
const FULL_PERCENT = 100;
const MINUTE_MS = 60_000;

interface LimitWindow {
  readonly minutes: number | null;
  readonly resetsAt: number | null;
  readonly usedPercent: number;
}

interface LimitReset {
  readonly expiresAt: number | null;
  readonly id: string;
  readonly title: string | null;
}

interface Account {
  readonly active: boolean;
  readonly email: string | null;
  readonly error: string | null;
  readonly id: string;
  readonly left: number | null;
  readonly plan: string | null;
  readonly resets: readonly LimitReset[];
  readonly resetsUsableNow: number | null;
  readonly status: "error" | "ok" | "unknown";
  readonly updatedAt: number | null;
  readonly windows: readonly LimitWindow[];
}

interface Login {
  readonly expiresAt: number;
  readonly startedAt: number;
  readonly userCode: string;
  readonly verificationUrl: string;
}

interface Accounts {
  readonly accounts: readonly Account[];
  readonly computerLogin: boolean;
  readonly error: string | null;
  readonly lastSwitch: {
    readonly at: number;
    readonly from: string | null;
    readonly reason: string;
    readonly to: string;
  } | null;
  readonly login: Login | null;
  readonly switchBelow: number;
}

const WINDOW_NAMES: Record<number, string> = {
  300: "5-hour limit",
  10080: "Weekly limit",
};

const windowName = (window: LimitWindow) =>
  window.minutes === null
    ? "Limit"
    : (WINDOW_NAMES[window.minutes] ?? `${window.minutes}-minute limit`);

const dateOf = (at: number) =>
  new Date(at).toLocaleString("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
  });

const resets = (window: LimitWindow) =>
  window.resetsAt === null
    ? "Reset time not known"
    : `Resets ${dateOf(window.resetsAt)}`;

const Meter = (props: { readonly window: LimitWindow }) => {
  const used = Math.max(0, Math.min(FULL_PERCENT, props.window.usedPercent));
  return (
    <div class="meter">
      <div class="row">
        <span class="label">{windowName(props.window)}</span>
        <span class="spacer" />
        <span class="mono small">{`${used}% used`}</span>
      </div>
      <div class="meter__bar">
        <div
          class={
            used >= HIGH_PERCENT
              ? "meter__fill meter__fill--high"
              : "meter__fill"
          }
          style={{ width: `${used}%` }}
        />
      </div>
      <span class="hint">{resets(props.window)}</span>
    </div>
  );
};

/** The usage limit resets of an account. A person confirms before Factory uses one. */
const Resets = (props: {
  readonly account: Account;
  readonly onUse: (accountId: string, resetId: string) => Promise<void>;
}) => {
  const { account } = props;
  const [confirming, setConfirming] = useState<string | null>(null);
  const [using, setUsing] = useState(false);
  if (account.resets.length === 0) {
    return null;
  }
  const use = async () => {
    if (confirming === null) {
      return;
    }
    setUsing(true);
    await props.onUse(account.id, confirming);
    setUsing(false);
    setConfirming(null);
  };
  const ask = (event: MouseEvent) =>
    setConfirming((event.currentTarget as HTMLButtonElement).value);
  const cancel = () => setConfirming(null);
  return (
    <div class="stack--sm">
      <span class="label">{`Usage limit resets: ${account.resets.length}`}</span>
      {account.resetsUsableNow === 0 ? (
        <span class="hint">
          ChatGPT does not let this account use a reset now.
        </span>
      ) : null}
      {account.resets.map((reset) => (
        <div class="row" key={reset.id}>
          <span class="small">{reset.title ?? "Reset"}</span>
          <span class="hint">
            {reset.expiresAt === null
              ? "Expiry not known"
              : `Expires ${dateOf(reset.expiresAt)}`}
          </span>
          <span class="spacer" />
          {confirming === reset.id ? (
            <>
              <span class="small">Use this reset? You cannot undo it.</span>
              <button
                class="button button--small button--primary"
                disabled={using}
                onClick={use}
                type="button"
              >
                {using ? "Resetting…" : "Yes, use reset"}
              </button>
              <button
                class="button button--small button--secondary"
                disabled={using}
                onClick={cancel}
                type="button"
              >
                No
              </button>
            </>
          ) : (
            <button
              class="button button--small button--secondary"
              disabled={confirming !== null}
              onClick={ask}
              type="button"
              value={reset.id}
            >
              Use reset
            </button>
          )}
        </div>
      ))}
    </div>
  );
};

const State = (props: { readonly account: Account }) => {
  const { account } = props;
  if (account.active) {
    return <span class="chip chip--running">active</span>;
  }
  if (account.status === "error") {
    return <span class="chip chip--failed">error</span>;
  }
  return account.status === "ok" ? (
    <span class="chip chip--passed">ready</span>
  ) : (
    <span class="chip chip--queued">reading</span>
  );
};

const AccountRow = (props: {
  readonly account: Account;
  readonly now: number;
  readonly onActivate: (event: MouseEvent) => void;
  readonly onRemove: (event: MouseEvent) => void;
  readonly onUseReset: (accountId: string, resetId: string) => Promise<void>;
}) => {
  const { account } = props;
  return (
    <tr>
      <td class="nowrap">
        <div>{account.email ?? account.id}</div>
        <div class="small muted">
          {[
            account.plan === null ? null : `Plan: ${account.plan}`,
            account.updatedAt === null
              ? null
              : `read ${shortAge(account.updatedAt, props.now)}`,
          ]
            .filter((part) => part !== null)
            .join(" · ")}
        </div>
      </td>
      <td class="table__fill">
        <div class="stack--sm">
          {account.windows.length === 0 ? (
            <span class="muted small">
              {account.status === "ok" ? "No limits" : "—"}
            </span>
          ) : (
            account.windows.map((window) => (
              <Meter key={window.minutes} window={window} />
            ))
          )}
          <Resets account={account} onUse={props.onUseReset} />
          {account.error === null ? null : (
            <div class="notice notice--bad small">{account.error}</div>
          )}
        </div>
      </td>
      <td class="nowrap">
        <State account={account} />
      </td>
      <td class="nowrap row-actions">
        {account.active || account.status === "error" ? null : (
          <button
            class="button button--small button--secondary"
            onClick={props.onActivate}
            type="button"
            value={account.id}
          >
            Use now
          </button>
        )}
        <button
          class="button button--small button--secondary"
          onClick={props.onRemove}
          type="button"
          value={account.id}
        >
          Remove
        </button>
      </td>
    </tr>
  );
};

const LoginPanel = (props: {
  readonly login: Login | null;
  readonly now: number;
  readonly onCancel: () => void;
  readonly onStart: () => void;
  readonly starting: boolean;
}) => {
  const { login } = props;
  if (login === null) {
    return (
      <div class="row">
        <button
          class="button button--primary"
          disabled={props.starting}
          onClick={props.onStart}
          type="button"
        >
          {props.starting
            ? "Asking OpenAI for a code…"
            : "Add a ChatGPT account"}
        </button>
        <span class="hint">
          A device login: you sign in at OpenAI, in any browser.
        </span>
      </div>
    );
  }
  const minutes = Math.max(
    0,
    Math.ceil((login.expiresAt - props.now) / MINUTE_MS)
  );
  return (
    <div class="stack--sm">
      <span class="label">
        1. Open this page and sign in with the ChatGPT account to add
      </span>
      <a
        class="mono"
        href={login.verificationUrl}
        rel="noopener noreferrer"
        target="_blank"
      >
        {login.verificationUrl}
      </a>
      <span class="label">2. Enter this code</span>
      <span class="stat__value">{login.userCode}</span>
      <span class="hint">
        {`The code is valid for ${minutes} more minutes. This page shows the account when the login is complete.`}
      </span>
      <div class="row">
        <button
          class="button button--small button--secondary"
          onClick={props.onCancel}
          type="button"
        >
          Cancel
        </button>
      </div>
    </div>
  );
};

const nameOf = (data: Accounts, id: string | null) =>
  data.accounts.find((account) => account.id === id)?.email ?? id ?? "none";

/** What the agents use now, and how Factory changes it. */
const Rule = (props: { readonly data: Accounts; readonly now: number }) => {
  const { data } = props;
  const without = data.computerLogin
    ? "Without an active account, the agents use the ChatGPT login of the Codex CLI on the Factory computer."
    : "Without an active account, the agents have no ChatGPT models: the Factory computer has no Codex CLI login.";
  const last =
    data.lastSwitch === null
      ? ""
      : ` Last change ${shortAge(data.lastSwitch.at, props.now)} ago: ${nameOf(data, data.lastSwitch.from)} → ${nameOf(data, data.lastSwitch.to)} (${data.lastSwitch.reason}).`;
  return (
    <p class="hint">
      {`The agents use the active account for the openai-codex models. Factory reads the limits each minute. It keeps the active account until less than ${data.switchBelow}% of one of its limits is left, and then uses the next account in the list with at least ${data.switchBelow}% left. ${without}${last}`}
    </p>
  );
};

export const ModelAccounts = (props: {
  readonly overview: Overview;
  readonly reload: () => void;
}) => {
  const now = useNow();
  const [data, setData] = useState<Accounts | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const { reload } = props;
  const load = useCallback(() => {
    get<Accounts>(ACCOUNTS)
      .then((next) => {
        setData(next);
        setError(null);
      })
      .catch((failure) => setError(errorText(failure)));
  }, []);
  useEffect(() => {
    load();
    const timer = setInterval(load, POLL_MS);
    return () => clearInterval(timer);
  }, [load]);
  const act = async (work: () => Promise<unknown>) => {
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(errorText(failure));
    }
    load();
    // The models of the agents change with the accounts.
    reload();
  };
  const start = async () => {
    setStarting(true);
    await act(() => post(`${ACCOUNTS}/login`));
    setStarting(false);
  };
  const cancel = () => act(() => del(`${ACCOUNTS}/login`));
  const activate = (event: MouseEvent) => {
    const { value } = event.currentTarget as HTMLButtonElement;
    return act(() => post(`${ACCOUNTS}/${encodeURIComponent(value)}/activate`));
  };
  const remove = (event: MouseEvent) => {
    const { value } = event.currentTarget as HTMLButtonElement;
    return act(() => del(`${ACCOUNTS}/${encodeURIComponent(value)}`));
  };
  const applyReset = (accountId: string, resetId: string) =>
    act(() =>
      post(
        `${ACCOUNTS}/${encodeURIComponent(accountId)}/resets/${encodeURIComponent(resetId)}`
      )
    );
  if (data === null) {
    return <p class="empty">{error ?? "Loading…"}</p>;
  }
  return (
    <div class="stack">
      {error === null ? null : <div class="notice notice--bad">{error}</div>}
      {data.error === null ? null : (
        <div class="notice notice--bad">{`The last login did not add an account: ${data.error}`}</div>
      )}
      <section class="card">
        {data.accounts.length === 0 ? (
          <p class="empty">No ChatGPT account yet.</p>
        ) : (
          <div class="table-wrap">
            <table class="table">
              <tbody>
                {data.accounts.map((account) => (
                  <AccountRow
                    account={account}
                    key={account.id}
                    now={now}
                    onActivate={activate}
                    onRemove={remove}
                    onUseReset={applyReset}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section class="card">
        <header class="card__head">
          <h2 class="card__title">Add an account</h2>
        </header>
        <div class="card__body stack">
          <LoginPanel
            login={data.login}
            now={now}
            onCancel={cancel}
            onStart={start}
            starting={starting}
          />
        </div>
      </section>
      <Rule data={data} now={now} />
    </div>
  );
};
