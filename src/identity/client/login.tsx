import { useEffect, useState } from "preact/hooks";

/** The sign-in page, and who is signed in. */

export interface User {
  readonly email: string;
  readonly local: boolean;
  readonly name: string;
}

export interface Session {
  readonly error?: { readonly code: string; readonly message: string };
  readonly mode: "google" | "local";
  readonly user?: User;
  readonly workspaceDomain?: string | null;
}

const LOGIN_ERRORS: Record<string, string> = {
  not_in_group:
    "Your account is not in the Factory access group. Ask an administrator to add you.",
  wrong_domain: "Use your Google Workspace account.",
};

/** The signed query of an MCP client's authorization: the sign-in goes on with it (`/login?…&sig=…`). */
const googleHref = () => {
  const query = new URLSearchParams(location.search);
  return query.has("sig")
    ? `/login/google?${new URLSearchParams({ oauth_query: location.search.slice(1) })}`
    : "/login/google";
};

export const LoginPage = (props: {
  readonly error: string | null;
  readonly session: Session;
}) => (
  <div class="login">
    <div class="card card--feature login__card">
      <div class="stack">
        <span class="brand">
          <span class="brand__mark">F</span>
          Factory
        </span>
        <h1 class="title">
          Software <em>Factory</em>
        </h1>
        {props.session.mode === "local" ? (
          <div class="notice notice--bad">{props.session.error?.message}</div>
        ) : (
          <>
            <p class="lede">
              {`Sign in with your ${props.session.workspaceDomain ?? "Google"} account.`}
            </p>
            {props.error === null ? null : (
              <div class="notice notice--bad">
                {LOGIN_ERRORS[props.error] ??
                  `The sign-in failed (${props.error}).`}
              </div>
            )}
            <a class="button button--primary" href={googleHref()}>
              Sign in with Google
            </a>
          </>
        )}
      </div>
    </div>
  </div>
);

interface Client {
  readonly client_name?: string;
}

/**
 * An MCP client (Claude Code, Codex) asks to use Factory as the signed-in person. The query is the signed
 * authorization from Better Auth: the answer goes back with it.
 */
export const ConsentPage = () => {
  const [client, setClient] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const clientId = new URLSearchParams(location.search).get("client_id") ?? "";
  useEffect(() => {
    fetch(
      `/api/auth/oauth2/public-client?${new URLSearchParams({ client_id: clientId })}`
    )
      .then((response) => response.json() as Promise<Client>)
      .then((answer) => setClient(answer.client_name ?? "An application"))
      .catch(() => setClient("An application"));
  }, [clientId]);
  const reply = async (event: MouseEvent) => {
    const accept = (event.currentTarget as HTMLButtonElement).value === "allow";
    const response = await fetch("/api/auth/oauth2/consent", {
      body: JSON.stringify({ accept, oauth_query: location.search.slice(1) }),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    const body = (await response.json()) as {
      error_description?: string;
      message?: string;
      url?: string;
    };
    if (body.url === undefined) {
      setError(body.error_description ?? body.message ?? "The answer failed.");
    } else {
      location.assign(body.url);
    }
  };
  return (
    <div class="login">
      <div class="card card--feature login__card">
        <div class="stack">
          <span class="brand">
            <span class="brand__mark">F</span>
            Factory
          </span>
          <h1 class="title">Connect an agent</h1>
          <p class="lede">
            {`${client ?? "An application"} asks to use Factory as you. It can read the board, and write to it in your name: threads, replies, tasks, labels and the states of tasks.`}
          </p>
          {error === null ? null : (
            <div class="notice notice--bad">{error}</div>
          )}
          <button
            class="button button--primary"
            disabled={client === null}
            onClick={reply}
            type="button"
            value="allow"
          >
            Allow
          </button>
          <button
            class="button button--secondary"
            onClick={reply}
            type="button"
            value="deny"
          >
            Deny
          </button>
        </div>
      </div>
    </div>
  );
};

export const signOut = async () => {
  await fetch("/api/auth/sign-out", {
    body: "{}",
    headers: { "content-type": "application/json" },
    method: "POST",
  });
  location.assign("/login");
};
