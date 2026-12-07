import { Effect, Layer, Option } from "effect";
import { Auth } from "../../identity/server/auth.ts";
import { startPreview } from "../../sandbox/server/preview.ts";
import { Settings } from "../../shared/server/config.ts";
import { Factory } from "./factory.ts";

/** The preview of the sandboxes, when FACTORY_PREVIEW_PORT is set: the proxy with the sign-in of Factory and the boxes of the runner. */
export const PreviewLive = Layer.effectDiscard(
  Effect.gen(function* () {
    const settings = yield* Settings;
    if (Option.isNone(settings.preview)) {
      return;
    }
    const { port, url } = settings.preview.value;
    const auth = yield* Auth;
    const { runner } = yield* Factory;
    const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        startPreview({
          address: runner.address,
          domain: new URL(settings.baseUrl).hostname,
          isLocalToken: auth.mode === "local" ? auth.isLocalToken : null,
          login: `${settings.baseUrl}/login/${auth.mode}`,
          port,
          signedIn: async (headers) =>
            (await runPromise(auth.currentUser(headers))) !== null,
        })
      ),
      (server) => Effect.promise(() => server.stop(true))
    );
    yield* Effect.logInfo(
      `The preview of the sandboxes listens on 127.0.0.1:${port} (${url})`
    );
  })
);
