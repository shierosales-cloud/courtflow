import { handleStorage } from "./storage/index";
import { handleLoyalty } from "./rpc/loyalty";
import { handlePlayers } from "./rpc/players";
import { handleLiveFeedback } from "./rpc/live-feedback";
import { handleRest } from "./rest/index";
import { handleFirebaseAuth, type FirebaseEnv } from "./auth/firebase";


type Env = FirebaseEnv;

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers":
        "Authorization, Content-Type, apikey, Prefer, Range",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const storageResponse = await handleStorage(request, env);
    if (storageResponse) return storageResponse;

    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, {
        status: 204,
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods":
            "GET, POST, PATCH, PUT, DELETE, OPTIONS",
          "Access-Control-Allow-Headers":
            "Authorization, Content-Type, apikey, Prefer, Range",
          "Access-Control-Max-Age": "86400",
        },
      });
    }

    const authResponse = await handleFirebaseAuth(request, env, json);
    if (authResponse) return authResponse;

    const restResponse = await handleRest(request, env, json);
    if (restResponse) return restResponse;

    const liveFeedbackResponse = await handleLiveFeedback(request, env, json);
    if (liveFeedbackResponse) return liveFeedbackResponse;

    const playerResponse = await handlePlayers(request, env, json);
    if (playerResponse) return playerResponse;

    const loyaltyResponse = await handleLoyalty(request, env, json);
    if (loyaltyResponse) return loyaltyResponse;

    if (url.pathname === "/health" && request.method === "GET") {
      try {
        const result = await env.DB
          .prepare("SELECT 1 AS ok")
          .first<{ ok: number }>();

        if (result?.ok !== 1) {
          return json({ ok: false, error: "Database check failed" }, 503);
        }

        return json({
          ok: true,
          service: "courtflow-api",
          database: "connected",
        });
      } catch {
        return json({ ok: false, error: "Database unavailable" }, 503);
      }
    }

    if (url.pathname === "/" && request.method === "GET") {
      return json({
        service: "courtflow-api",
        status: "running",
      });
    }

    return json({ error: "Endpoint not found" }, 404);
  },
} satisfies ExportedHandler<Env>;
