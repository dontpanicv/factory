import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { WEBHOOK_PATH, webhookAnswer } from "../../board/server/api.ts";
import { BoardMcp } from "../../board/server/mcp.ts";
import { BoardRoutes } from "../../board/server/routes.ts";
import { Auth } from "../../identity/server/auth.ts";
import { IdentityRoutes } from "../../identity/server/routes.ts";
import { Settings } from "../../shared/server/config.ts";
import {
  crossOrigin,
  FRAME_HEADERS,
  problem,
} from "../../shared/server/http.ts";
import { FACTORY_PATH, handle, routesOf } from "./api.ts";
import { Factory } from "./factory.ts";

/** The REST API: the endpoints of each slice, behind one router. */

/** The endpoints of the slices under `/api/factory`. Only for a signed-in person. */
const FactoryRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* Auth;
    const routes = routesOf(yield* Factory);
    const settings = yield* Settings;
    const handler = Effect.gen(function* () {
      const web = yield* HttpServerRequest.toWeb(
        yield* HttpServerRequest.HttpServerRequest
      ).pipe(Effect.orDie);
      if (crossOrigin(web, settings.baseUrl)) {
        return HttpServerResponse.fromWeb(
          problem(403, "forbidden", "Cross-origin requests are not allowed.")
        );
      }
      const user = yield* auth.currentUser(web.headers);
      if (user === null) {
        return HttpServerResponse.fromWeb(
          problem(401, "unauthorized", "Sign in first.")
        );
      }
      return HttpServerResponse.fromWeb(
        yield* Effect.promise(() => handle(routes, web, user.name))
      );
    });
    return Layer.mergeAll(
      HttpRouter.add("*", FACTORY_PATH, handler),
      HttpRouter.add("*", `${FACTORY_PATH}/*`, handler)
    );
  })
);

/** The webhooks of the channels, for other systems: the key of a webhook signs a request in, not a session. */
const WebhookRoutes = Layer.unwrap(
  Effect.gen(function* () {
    const factory = yield* Factory;
    return HttpRouter.add(
      "POST",
      `${WEBHOOK_PATH}/:id`,
      Effect.gen(function* () {
        const { id = "" } = yield* HttpRouter.params;
        const web = yield* HttpServerRequest.toWeb(
          yield* HttpServerRequest.HttpServerRequest
        ).pipe(Effect.orDie);
        return HttpServerResponse.fromWeb(
          yield* Effect.promise(() => webhookAnswer(factory, web, id))
        );
      })
    );
  })
);

/** Each answer of the router has the frame headers. The pages get them in `main.ts`. */
const FrameHeaders = HttpRouter.middleware(
  (effect) => Effect.map(effect, HttpServerResponse.setHeaders(FRAME_HEADERS)),
  { global: true }
);

export const Routes = Layer.mergeAll(
  BoardMcp,
  BoardRoutes,
  FactoryRoutes,
  IdentityRoutes,
  WebhookRoutes,
  FrameHeaders
);
