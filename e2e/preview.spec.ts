import { expect, test } from "@playwright/test";
import { api, BOARD, channel, previewOf, task, unique } from "./factory.ts";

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
