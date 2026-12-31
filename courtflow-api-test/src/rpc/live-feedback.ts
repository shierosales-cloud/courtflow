import { AuthError, requireOrganizer, type FirebaseEnv } from "../auth/firebase";

type JsonResponse = (data: unknown, status?: number) => Response;
type Data = Record<string, unknown>;

const LIVE = new Set(["get_live", "get_live_v2", "get_live_hist", "get_live_px"]);
const FEEDBACK = new Set([
  "cf_submit_feedback", "cf_feedback_list", "cf_feedback_delete",
  "cf_feedback_is_admin", "cf_feedback_dashboard", "cf_delete_feedback",
]);
const FEEDBACK_ADMINS = new Set([
  "pikapikagang06@gmail.com", "paddlefizzers.pc@gmail.com",
]);
const LEGACY_ADMIN = "pikapikagang06@gmail.com";
const RATINGS = new Set([
  "5 - Excellent", "4 - Very good", "3 - Good", "2 - Fair", "1 - Needs improvement",
]);
const LIVE_JOIN = `FROM cf_live l
  JOIN cf_state s ON s.user_id = l.user_id
  WHERE l.code = ?1 AND (json_extract(s.data, '$.sess.share') = l.code
    OR EXISTS (SELECT 1 FROM json_each(s.data, '$.clubEvents') ce
      WHERE json_type(s.data, '$.clubEvents') = 'array'
        AND CASE WHEN ce.type = 'object' THEN json_extract(ce.value, '$.share') END = l.code
        AND CASE WHEN ce.type = 'object' THEN json_extract(ce.value, '$.phase') END = 'play'
        AND COALESCE(CASE WHEN ce.type = 'object' THEN json_extract(ce.value, '$.end') END, 0) = 0))`;
const OWN_FEEDBACK = `EXISTS (
  SELECT 1 FROM cf_state s
  JOIN json_each(s.data, '$.sessions') j
  WHERE s.user_id = ?1 AND json_type(s.data, '$.sessions') = 'array'
    AND ('cf' || CASE WHEN j.type = 'object' THEN json_extract(j.value, '$.end') END) = json_extract(cf_feedback.data, '$.session_id')
)`;

function object(value: unknown): Data {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Data;
  }
  throw new AuthError(400, "Invalid request");
}

async function body(request: Request): Promise<Data> {
  // RPCs in this module take only small metadata inputs, never photos or snapshots.
  const maxBytes = 65536;
  if (Number(request.headers.get("Content-Length") ?? 0) > maxBytes) {
    throw new AuthError(413, "Request too large");
  }
  const reader = request.body?.getReader();
  if (!reader) return {};
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const chunks: string[] = [];
  let length = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      length += chunk.value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new AuthError(413, "Request too large");
      }
      chunks.push(decoder.decode(chunk.value, { stream: true }));
    }
    chunks.push(decoder.decode());
    const text = chunks.join("");
    return text.trim() ? object(JSON.parse(text)) : {};
  } catch (error) {
    if (error instanceof AuthError) throw error;
    throw new AuthError(400, "Invalid request");
  }
}

function text(value: unknown, fallback = ""): string {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") return value;
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

function clip(value: unknown, max: number, fallback = ""): string {
  return Array.from(text(value, fallback)).slice(0, max).join("");
}

function rawJson(value: string, json: JsonResponse): Response {
  return new Response(value, { status: 200, headers: json(null).headers });
}

function normalizedTimestamp(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new AuthError(400, "Invalid timestamp");
  const m = value.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/);
  if (!m) throw new AuthError(400, "Invalid timestamp");
  let zone = m[4];
  if (/^[+-]\d{2}$/.test(zone)) zone += ":00";
  if (/^[+-]\d{4}$/.test(zone)) zone = zone.slice(0, 3) + ":" + zone.slice(3);
  const date = new Date(`${m[1]}T${m[2]}${zone}`);
  if (Number.isNaN(date.getTime())) throw new AuthError(400, "Invalid timestamp");
  return date.toISOString().slice(0, 19) + "." + (m[3] ?? "").padEnd(6, "0") + "Z";
}

async function live(
  name: string, input: Data, env: FirebaseEnv, json: JsonResponse,
): Promise<Response> {
  const code = input.p_code;
  if (typeof code !== "string" || !/^[A-Za-z0-9]{8,32}$/.test(code)) {
    return json(name === "get_live_px" ? {} : null);
  }
  if (name === "get_live") {
    const row = await env.DB.prepare(
      `SELECT json_object('data', json(l.data), 'updated_at', l.updated_at) AS result ${LIVE_JOIN}`,
    ).bind(code).first<{result: string}>();
    return rawJson(row?.result ?? "null", json);
  }
  if (name === "get_live_v2") {
    const since = normalizedTimestamp(input.p_since);
    const row = await env.DB.prepare(
      `SELECT CASE WHEN ?2 IS NOT NULL AND l.updated_at = ?2
        THEN json_object('same', json('true'))
        ELSE json_object('data', json_remove(l.data, '$.hx', '$.px'), 'updated_at', l.updated_at)
       END AS result ${LIVE_JOIN}`,
    ).bind(code, since).first<{result: string}>();
    return rawJson(row?.result ?? "null", json);
  }
  if (name === "get_live_hist") {
    const player = input.p_name;
    if (typeof player !== "string") throw new AuthError(400, "Invalid player name");
    const row = await env.DB.prepare(
      `SELECT CASE WHEN e.key IS NULL THEN '[]'
              WHEN e.type = 'null' THEN 'null'
              WHEN e.type IN ('array','object') THEN e.value
              WHEN e.type = 'true' THEN 'true'
              WHEN e.type = 'false' THEN 'false'
              ELSE json_quote(e.value) END AS result
       FROM cf_live l JOIN cf_state s ON s.user_id = l.user_id
       LEFT JOIN json_each(l.data, '$.hx') e ON e.key = ?2
       WHERE l.code = ?1 AND json_extract(s.data, '$.sess.share') = l.code`,
    ).bind(code, player).first<{result: string}>();
    return rawJson(row?.result ?? "null", json);
  }
  const have = input.p_have ?? [];
  if (!Array.isArray(have) || have.some(key => typeof key !== "string")) {
    throw new AuthError(400, "Invalid photo cache list");
  }
  const row = await env.DB.prepare(
    `SELECT json_group_object(e.key, CASE
          WHEN e.type IN ('array','object') THEN json(e.value)
          WHEN e.type = 'true' THEN json('true')
          WHEN e.type = 'false' THEN json('false')
          ELSE e.value END) AS result
     FROM cf_live l JOIN cf_state s ON s.user_id = l.user_id
     JOIN json_each(l.data, '$.px') e
     WHERE l.code = ?1 AND json_extract(s.data, '$.sess.share') = l.code
       AND json_type(l.data, '$.px') = 'object'
       AND NOT EXISTS (SELECT 1 FROM json_each(?2) h WHERE h.value = e.key)`,
  ).bind(code, JSON.stringify(have)).first<{result: string}>();
  return rawJson(row?.result ?? "{}", json);
}

async function submitFeedback(input: Data, env: FirebaseEnv): Promise<Data> {
  const d = object(input.p_data);
  if (text(d["bot-field"]) !== "") throw new AuthError(400, "Invalid feedback submission");
  for (const [field, label] of [
    ["overall", "overall experience"], ["organization", "organization"], ["rotation", "rotation"],
  ]) {
    if (!RATINGS.has(text(d[field]))) {
      throw new AuthError(400, `Please provide an ${label} rating`);
    }
  }
  for (const [field, max] of [["player", 100], ["session", 200], ["session_id", 200], ["comments", 1500]] as const) {
    if (Array.from(text(d[field])).length > max) {
      throw new AuthError(400, "One or more feedback fields are too long");
    }
  }
  const stored = {
    player: clip(d.player, 100, "Player"),
    session: clip(d.session, 200),
    session_id: clip(d.session_id, 200),
    rating_before: clip(d.rating_before, 20),
    rating_after: clip(d.rating_after, 20),
    leaderboard_rank: clip(d.leaderboard_rank, 20),
    leaderboard_total: clip(d.leaderboard_total, 20),
    leaderboard_tied: clip(d.leaderboard_tied, 10),
    leaderboard_placement: clip(d.leaderboard_placement, 100),
    overall: text(d.overall),
    organization: text(d.organization),
    rotation: text(d.rotation),
    comments: text(d.comments),
  };
  const id = crypto.randomUUID();
  await env.DB.prepare("INSERT INTO cf_feedback (id, data) VALUES (?, ?)")
    .bind(id, JSON.stringify(stored)).run();
  return { success: true, id };
}

async function feedback(
  name: string, input: Data, request: Request, env: FirebaseEnv, json: JsonResponse,
): Promise<Response> {
  if (name === "cf_submit_feedback") return json(await submitFeedback(input, env));

  let account: Awaited<ReturnType<typeof requireOrganizer>>;
  try {
    account = await requireOrganizer(request, env);
  } catch (error) {
    if (name === "cf_feedback_is_admin" && error instanceof AuthError && [401, 403].includes(error.status)) {
      return json(false);
    }
    throw error;
  }

  const email = account.email_key;
  const admin = FEEDBACK_ADMINS.has(email);
  if (name === "cf_feedback_is_admin") return json(admin);
  const legacy = name === "cf_feedback_dashboard" || name === "cf_delete_feedback";
  if (!admin || (legacy && email !== LEGACY_ADMIN)) {
    throw new AuthError(403, "This account is not authorized to manage feedback");
  }

  // Scope both current and legacy routes to feedback belonging to this organizer's sessions.
  // The original current list already used this scope. Legacy global access and cross-owner
  // deletion are intentionally not reproduced.
  if (name === "cf_feedback_list" || name === "cf_feedback_dashboard") {
    const result = await env.DB.prepare(
      `SELECT id, created_at, data FROM cf_feedback WHERE ${OWN_FEEDBACK} ORDER BY created_at DESC`,
    ).bind(account.id).all<{id: string; created_at: string; data: string}>();
    const submissions = result.results.map(row => ({
      id: row.id, created_at: row.created_at, data: JSON.parse(row.data),
    }));
    return json(name === "cf_feedback_list" ? { formFound: true, submissions } : { submissions });
  }
  if (typeof input.p_id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.p_id)) {
    throw new AuthError(400, "Invalid feedback ID");
  }
  const row = await env.DB.prepare(
    `DELETE FROM cf_feedback WHERE id = ?2 AND ${OWN_FEEDBACK} RETURNING id`,
  ).bind(account.id, input.p_id.toLowerCase()).first<{id: string}>();
  if (!row) throw new AuthError(404, "Feedback submission not found or already deleted");
  return json({ deleted: true, id: row.id });
}

export async function handleLiveFeedback(
  request: Request, env: FirebaseEnv, json: JsonResponse,
): Promise<Response | null> {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/rest\/v1\/rpc\/([a-z_0-9]+)$/);
  const name = match?.[1];
  if (!name || (!LIVE.has(name) && !FEEDBACK.has(name))) return null;
  if (request.method !== "POST") return json({message: "Method not allowed"}, 405);
  try {
    const input = await body(request);
    return LIVE.has(name)
      ? await live(name, input, env, json)
      : await feedback(name, input, request, env, json);
  } catch (error) {
    if (error instanceof AuthError) return json({message: error.message}, error.status);
    return json({message: "Database request failed"}, 503);
  }
}
