import { expect, test } from "@playwright/test";
import { api, FACTORY } from "./factory.ts";

/**
 * The ChatGPT accounts of the models. A test cannot finish a device login (a person signs in at
 * OpenAI), so it starts one, reads its code and stops it.
 */

test.describe.configure({ mode: "serial" });

const ACCOUNTS = `${FACTORY}/accounts`;
const OPENAI_LOGIN = /^https:\/\/auth\.openai\.com\//u;
const USER_CODE = /\w{4}/u;

test("the accounts show the rule of switching and if this computer has a ChatGPT login", async ({
  request,
}) => {
  const { body, status } = await api(request).get(ACCOUNTS);
  expect(status).toBe(200);
  expect(Array.isArray(body.accounts)).toBe(true);
  expect(body.switchBelow).toBe(25);
  expect(typeof body.computerLogin).toBe("boolean");
});

test("a person starts a ChatGPT device login, sees its code, and stops it", async ({
  request,
}) => {
  const factory = api(request);
  const started = await factory.post(`${ACCOUNTS}/login`);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  const { login } = started.body;
  expect(login.verificationUrl).toMatch(OPENAI_LOGIN);
  expect(login.userCode).toMatch(USER_CODE);
  expect(login.expiresAt).toBeGreaterThan(Date.now());

  // A second start gives the login that is open.
  expect((await factory.post(`${ACCOUNTS}/login`)).body.login).toEqual(login);
  expect((await factory.get(ACCOUNTS)).body.login).toEqual(login);

  expect((await factory.del(`${ACCOUNTS}/login`)).status).toBe(200);
  const after = (await factory.get(ACCOUNTS)).body;
  expect(after.login).toBeNull();
  expect(after.error).toBeNull();
});

test("an account that Factory does not have cannot be used, reset or removed", async ({
  request,
}) => {
  const factory = api(request);
  const reset = await factory.post(
    `${ACCOUNTS}/no-such-account/resets/RateLimitResetCredit_none`
  );
  expect(reset.status).toBe(404);
  expect(reset.body.error.code).toBe("not_found");
  const used = await factory.post(`${ACCOUNTS}/no-such-account/activate`);
  expect(used.status).toBe(404);
  expect(used.body.error.code).toBe("not_found");
  expect((await factory.del(`${ACCOUNTS}/no-such-account`)).status).toBe(404);
});
