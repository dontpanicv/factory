import { expect, test } from "@playwright/test";
import {
  api,
  BOARD,
  channel,
  LOCAL_TOKEN,
  NOT_SIGNED_IN,
  previewOf,
  task,
  unique,
} from "./factory.ts";

/** The preview of the sandboxes. A preview of a sandbox that runs is in `work.spec.ts`. */

test("the preview of a task that has no sandbox says so", async ({
  request,
}) => {
  const factory = api(request);
  const desk = await channel(factory, unique("e2e-preview"));
  const id = await task(factory, desk, "Nobody takes this task");
  const answer = await request.get(await previewOf(factory, id, 8080));
  expect(answer.status()).toBe(404);
  expect(await answer.text()).toContain(`Task ${id} has no sandbox`);
  await factory.post(`${BOARD}/tasks/${id}/cancel`, { reason: "Cleanup" });
});

test("a preview without the sign-in token sends the browser to sign in, and comes back signed in", async ({
  baseURL,
  playwright,
  request,
}) => {
  const factory = api(request);
  const desk = await channel(factory, unique("e2e-preview"));
  const id = await task(factory, desk, "Nobody takes this task either");
  const page = `${await previewOf(factory, id, 8080)}/some/page?x=1`;
  // A sandbox can reach the preview port of this computer: without the token it gets nothing of a box.
  const browser = await playwright.request.newContext({
    extraHTTPHeaders: NOT_SIGNED_IN,
  });
  const asked = await browser.get(page, { maxRedirects: 0 });
  expect(asked.status()).toBe(302);
  const signIn = new URL(asked.headers().location ?? "");
  expect(`${signIn.origin}${signIn.pathname}`).toBe(`${baseURL}/login/local`);
  expect(signIn.searchParams.get("next")).toBe(page);
  // Factory knows the browser (its cookie), and sends it on to the preview with the token.
  const back = await request.get(`${signIn.pathname}${signIn.search}`, {
    maxRedirects: 0,
  });
  expect(back.status()).toBe(303);
  const there = new URL(back.headers().location ?? "");
  expect(there.origin).toBe(new URL(page).origin);
  expect(there.pathname).toBe("/.factory/sign-in");
  expect(there.searchParams.get("next")).toBe("/some/page?x=1");
  const kept = await browser.get(there.href, { maxRedirects: 0 });
  expect(kept.status()).toBe(303);
  expect(kept.headers().location).toBe("/some/page?x=1");
  const cookie = kept.headers()["set-cookie"] ?? "";
  expect(cookie).toContain(`factory_local=${LOCAL_TOKEN}`);
  // Signed in: the preview now looks for the sandbox of the task.
  const signedIn = await browser.get(page, {
    headers: { cookie: cookie.split(";")[0] ?? "" },
    maxRedirects: 0,
  });
  expect(signedIn.status()).toBe(404);
  expect(await signedIn.text()).toContain(`Task ${id} has no sandbox`);
  const forged = await browser.get(
    `${new URL(page).origin}/.factory/sign-in?token=wrong&next=/`,
    { maxRedirects: 0 }
  );
  expect(forged.status()).toBe(401);
  await browser.dispose();
  await factory.post(`${BOARD}/tasks/${id}/cancel`, { reason: "Cleanup" });
});
