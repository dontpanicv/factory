import { expect, test } from "@playwright/test";
import {
  api,
  BOARD,
  FACTORY,
  GOOGLE_URL,
  LOCAL_TOKEN,
  NOT_SIGNED_IN,
} from "./factory.ts";

/** Who may use the API: the person at this computer, signed in with the token of local mode, with requests from Factory's own pages. */

const FOREIGN_HOST = { host: "factory.example.com" };
const FOREIGN_ORIGIN = { origin: "https://factory.example.com" };
const GOOGLE = /^https:\/\/accounts\.google\.com\//u;

test("the session is the person of this computer", async ({ request }) => {
  const session = await api(request).get("/api/session");
  expect(session.status).toBe(200);
  expect(session.body.mode).toBe("local");
  expect(session.body.user.local).toBe(true);
  expect(session.body.user.name).toContain("(this computer)");
});

test("a request for a foreign host name has no session", async ({
  request,
}) => {
  const session = await request.get("/api/session", { headers: FOREIGN_HOST });
  expect(session.status()).toBe(401);
  expect((await session.json()).error.code).toBe("local_only");
  const factory = await request.get(FACTORY, { headers: FOREIGN_HOST });
  expect(factory.status()).toBe(401);
  expect((await factory.json()).error.code).toBe("unauthorized");
  const runs = await request.get(`${FACTORY}/runs`, { headers: FOREIGN_HOST });
  expect(runs.status()).toBe(401);
  const board = await request.get(`${BOARD}/channels`, {
    headers: FOREIGN_HOST,
  });
  expect(board.status()).toBe(401);
});

test("a write from a foreign origin is refused, and a read is not", async ({
  request,
}) => {
  const factory = await request.post(`${FACTORY}/skills`, {
    data: { name: "from-elsewhere" },
    headers: FOREIGN_ORIGIN,
  });
  expect(factory.status()).toBe(403);
  expect((await factory.json()).error.code).toBe("forbidden");
  const board = await request.post(`${BOARD}/channels`, {
    data: { path: "from-elsewhere" },
    headers: FOREIGN_ORIGIN,
  });
  expect(board.status()).toBe(403);
  const overview = await api(request).get(FACTORY);
  expect(
    overview.body.skills.map((skill: { name: string }) => skill.name)
  ).not.toContain("from-elsewhere");
  expect(overview.body.channels).not.toContain("from-elsewhere");
  const read = await request.get(FACTORY, { headers: FOREIGN_ORIGIN });
  expect(read.status()).toBe(200);
});

test("an address that Factory does not have answers 404", async ({
  request,
}) => {
  const factory = api(request);
  for (const path of ["/nothing", "/agents/x/y/z", "/runs/no-such-run"]) {
    const answer = await factory.get(`${FACTORY}${path}`);
    expect(answer.status, path).toBe(404);
    expect(answer.body.error.code).toBe("not_found");
  }
  expect((await factory.del(`${FACTORY}/runs/x`)).status).toBe(404);
});

test("a request from this computer without the sign-in token has no session", async ({
  baseURL,
  playwright,
}) => {
  // A sandbox can reach this computer's localhost, so a local host name alone is not enough.
  const stranger = await playwright.request.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    // Not the cookie of the other tests.
    extraHTTPHeaders: NOT_SIGNED_IN,
  });
  const session = await stranger.get("/api/session");
  expect(session.status()).toBe(401);
  expect((await session.json()).error.code).toBe("local_sign_in");
  expect((await stranger.get(FACTORY)).status()).toBe(401);
  expect((await stranger.get(`${BOARD}/channels`)).status()).toBe(401);
  const wrong = await stranger.get(FACTORY, {
    headers: { cookie: "factory_local=not-the-token" },
  });
  expect(wrong.status()).toBe(401);
  await stranger.dispose();
});

test("the sign-in link of local mode signs the browser in, and a wrong token does not", async ({
  baseURL,
  playwright,
}) => {
  const browser = await playwright.request.newContext({
    ...(baseURL === undefined ? {} : { baseURL }),
    // Not the cookie of the other tests.
    extraHTTPHeaders: NOT_SIGNED_IN,
  });
  const wrong = await browser.get("/login/local?token=wrong", {
    maxRedirects: 0,
  });
  expect(wrong.status()).toBe(303);
  expect(wrong.headers().location).toBe("/login");
  expect(wrong.headers()["set-cookie"]).toBeUndefined();
  const link = await browser.get(
    `/login/local?token=${LOCAL_TOKEN}&next=${encodeURIComponent("/board")}`,
    { maxRedirects: 0 }
  );
  expect(link.status()).toBe(303);
  expect(link.headers().location).toBe("/board");
  const cookie = link.headers()["set-cookie"] ?? "";
  expect(cookie).toContain(`factory_local=${LOCAL_TOKEN}`);
  expect(cookie).toContain("HttpOnly");
  const session = await browser.get("/api/session", {
    headers: { cookie: cookie.split(";")[0] ?? "" },
  });
  expect(session.status()).toBe(200);
  expect((await session.json()).user.local).toBe(true);
  await browser.dispose();
});

test("the sign-in link goes only to a page of Factory", async ({ request }) => {
  for (const next of [
    "https://elsewhere.example.com/x",
    "//elsewhere.example.com/x",
  ]) {
    const link = await request.get(
      `/login/local?token=${LOCAL_TOKEN}&next=${encodeURIComponent(next)}`,
      { maxRedirects: 0 }
    );
    expect(link.status(), next).toBe(303);
    expect(link.headers().location, next).toBe("/");
  }
});

test("no other site can show Factory in a frame", async ({ request }) => {
  for (const path of ["/", "/board", "/login", FACTORY, "/api/session"]) {
    const answer = await request.get(path);
    expect(answer.headers()["x-frame-options"], path).toBe("DENY");
    expect(answer.headers()["content-security-policy"], path).toBe(
      "frame-ancestors 'none'"
    );
  }
});

test("too many sign-ins from one address do not stop a person at a different address", async ({
  request,
}) => {
  const signIn = async (address: string) => {
    const response = await request.get(`${GOOGLE_URL}/login/google`, {
      headers: { "x-forwarded-for": address },
      maxRedirects: 0,
    });
    expect(response.status()).toBe(303);
    return response.headers().location;
  };
  const refused = "/login?error=google_unavailable";
  // Better Auth permits three sign-ins in ten seconds.
  expect(await signIn("192.0.2.1")).toMatch(GOOGLE);
  expect(await signIn("192.0.2.1")).toMatch(GOOGLE);
  expect(await signIn("192.0.2.1")).toMatch(GOOGLE);
  expect(await signIn("192.0.2.1")).toBe(refused);
  expect(await signIn("192.0.2.2")).toMatch(GOOGLE);
});
