import {
  AuthError,
  requireOrganizer,
  type FirebaseEnv,
} from "../auth/firebase";

type JsonResponse = (
  data: unknown,
  status?: number,
) => Response;

interface Payload {
  raw: string;
  userId: unknown;
  code: unknown;
  updatedAt: unknown;
}

interface TimestampRow {
  updated_at: string;
}

interface StateRow extends TimestampRow {
  data: string;
}

const MAX_BODY_BYTES = 1950000;

const supportedPaths = new Set([
  "/rest/v1/cf_state",
  "/rest/v1/cf_live",
  "/rest/v1/cf_player_profiles",
]);

function checkParams(
  url: URL,
  allowed: string[],
): void {
  for (const key of url.searchParams.keys()) {
    if (
      !allowed.includes(key) ||
      url.searchParams.getAll(key).length !== 1
    ) {
      throw new AuthError(400, "Unsupported query parameter");
    }
  }
}

function sameOwner(url: URL, uid: string): boolean {
  const filter = url.searchParams.get("user_id");

  if (!filter || !filter.startsWith("eq.")) {
    throw new AuthError(400, "Account filter required");
  }

  return filter.slice(3) === uid;
}

function timestamp(value: unknown): string {
  if (typeof value !== "string") {
    throw new AuthError(400, "Invalid timestamp");
  }

  const match = value.match(
    /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}(?::?\d{2})?)$/,
  );

  if (!match) {
    throw new AuthError(400, "Invalid timestamp");
  }

  let zone = match[4];

  if (/^[+-]\d{2}$/.test(zone)) {
    zone += ":00";
  }

  if (/^[+-]\d{4}$/.test(zone)) {
    zone = zone.slice(0, 3) + ":" + zone.slice(3);
  }

  const date = new Date(`${match[1]}T${match[2]}${zone}`);

  if (Number.isNaN(date.getTime())) {
    throw new AuthError(400, "Invalid timestamp");
  }

  return (
    date.toISOString().slice(0, 19) +
    "." +
    (match[3] ?? "").padEnd(6, "0") +
    "Z"
  );
}

function liveCode(value: unknown): string {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9]{8,32}$/.test(value)
  ) {
    throw new AuthError(400, "Invalid live session code");
  }

  return value;
}

async function readPayload(
  request: Request,
  env: FirebaseEnv,
): Promise<Payload> {
  const declared = Number(
    request.headers.get("Content-Length") ?? 0,
  );

  if (declared > MAX_BODY_BYTES) {
    throw new AuthError(413, "Application data is too large");
  }

  if (!request.body) {
    throw new AuthError(400, "Request body required");
  }

  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const parts: string[] = [];

  let size = 0;

  while (true) {
    const chunk = await reader.read();

    if (chunk.done) break;

    size += chunk.value.byteLength;

    if (size > MAX_BODY_BYTES) {
      await reader.cancel();

      throw new AuthError(413, "Application data is too large");
    }

    try {
      parts.push(
        decoder.decode(chunk.value, { stream: true }),
      );
    } catch {
      await reader.cancel();

      throw new AuthError(400, "Invalid request encoding");
    }
  }

  try {
    parts.push(decoder.decode());
  } catch {
    throw new AuthError(400, "Invalid request encoding");
  }

  const raw = parts.join("");

  const info = await env.DB.prepare(
    `SELECT
       CASE WHEN json_valid(?1)
         THEN json_type(?1) END AS root_type,
       CASE WHEN json_valid(?1)
         THEN json_type(?1, '$.data') END AS data_type,
       CASE WHEN json_valid(?1)
         THEN json_extract(?1, '$.user_id') END AS user_id,
       CASE WHEN json_valid(?1)
         THEN json_extract(?1, '$.code') END AS code,
       CASE WHEN json_valid(?1)
         THEN json_extract(?1, '$.updated_at') END AS updated_at`,
  )
    .bind(raw)
    .first<{
      root_type: string | null;
      data_type: string | null;
      user_id: unknown;
      code: unknown;
      updated_at: unknown;
    }>();

  if (
    !info ||
    info.root_type !== "object" ||
    info.data_type !== "object"
  ) {
    throw new AuthError(400, "Invalid application data");
  }

  return {
    raw,
    userId: info.user_id,
    code: info.code,
    updatedAt: info.updated_at,
  };
}

function rawJson(
  body: string,
  json: JsonResponse,
): Response {
  return new Response(body, {
    status: 200,
    headers: json(null).headers,
  });
}

function emptyResponse(json: JsonResponse): Response {
  return new Response(null, {
    status: 204,
    headers: json(null).headers,
  });
}

async function stateEndpoint(
  request: Request,
  env: FirebaseEnv,
  url: URL,
  uid: string,
  json: JsonResponse,
): Promise<Response> {
  const method = request.method;

  if (method === "GET") {
    checkParams(url, ["select", "user_id"]);

    if (!sameOwner(url, uid)) {
      return json([]);
    }

    const select = url.searchParams.get("select");

    if (select === "updated_at") {
      const row = await env.DB.prepare(
        "SELECT updated_at FROM cf_state WHERE user_id = ?",
      )
        .bind(uid)
        .first<TimestampRow>();

      return json(row ? [row] : []);
    }

    if (select === "data,updated_at") {
      const row = await env.DB.prepare(
        "SELECT data, updated_at FROM cf_state WHERE user_id = ?",
      )
        .bind(uid)
        .first<StateRow>();

      if (!row) {
        return json([]);
      }

      return rawJson(
        `[{"data":${row.data},"updated_at":${JSON.stringify(row.updated_at)}}]`,
        json,
      );
    }

    throw new AuthError(400, "Unsupported state selection");
  }

  if (method === "POST") {
    checkParams(url, ["on_conflict", "select"]);

    if (
      url.searchParams.get("on_conflict") !== "user_id" ||
      url.searchParams.get("select") !== "updated_at" ||
      !(request.headers.get("Prefer") ?? "").includes(
        "resolution=ignore-duplicates",
      )
    ) {
      throw new AuthError(400, "Unsupported state insertion");
    }

    const payload = await readPayload(request, env);

    if (payload.userId !== uid) {
      throw new AuthError(403, "Account access denied");
    }

    const updatedAt = timestamp(payload.updatedAt);

    const row = await env.DB.prepare(
      `INSERT INTO cf_state (user_id, data, updated_at)
       VALUES (?1, json_extract(?2, '$.data'), ?3)
       ON CONFLICT(user_id) DO NOTHING
       RETURNING updated_at`,
    )
      .bind(uid, payload.raw, updatedAt)
      .first<TimestampRow>();

    return json(row ? [row] : [], 201);
  }

  if (method === "PATCH") {
    checkParams(url, [
      "user_id",
      "updated_at",
      "select",
    ]);

    if (!sameOwner(url, uid)) {
      return json([]);
    }

    if (url.searchParams.get("select") !== "updated_at") {
      throw new AuthError(400, "Unsupported state selection");
    }

    const seen = url.searchParams.get("updated_at");

    if (!seen || !seen.startsWith("eq.")) {
      throw new AuthError(400, "Missing state version");
    }

    const expected = timestamp(seen.slice(3));
    const payload = await readPayload(request, env);

    if (
      payload.userId !== null &&
      payload.userId !== undefined &&
      payload.userId !== uid
    ) {
      throw new AuthError(403, "Account access denied");
    }

    const updatedAt = timestamp(payload.updatedAt);

    const row = await env.DB.prepare(
      `UPDATE cf_state
       SET data = json_extract(?1, '$.data'),
           updated_at = ?2
       WHERE user_id = ?3 AND updated_at = ?4
       RETURNING updated_at`,
    )
      .bind(payload.raw, updatedAt, uid, expected)
      .first<TimestampRow>();

    return json(row ? [row] : []);
  }

  throw new AuthError(405, "Method not allowed");
}

async function liveEndpoint(
  request: Request,
  env: FirebaseEnv,
  url: URL,
  uid: string,
  json: JsonResponse,
): Promise<Response> {
  if (request.method === "POST") {
    checkParams(url, ["on_conflict"]);

    if (
      url.searchParams.get("on_conflict") !== "code" ||
      !(request.headers.get("Prefer") ?? "").includes(
        "resolution=merge-duplicates",
      )
    ) {
      throw new AuthError(400, "Unsupported live session operation");
    }

    const payload = await readPayload(request, env);

    if (payload.userId !== uid) {
      throw new AuthError(403, "Account access denied");
    }

    const code = liveCode(payload.code);

    const row = await env.DB.prepare(
      `INSERT INTO cf_live (code, user_id, data)
       VALUES (?1, ?2, json_extract(?3, '$.data'))
       ON CONFLICT(code) DO UPDATE SET
         data = excluded.data,
         updated_at = strftime('%Y-%m-%dT%H:%M:%f', 'now') || '000Z'
       WHERE cf_live.user_id = excluded.user_id
       RETURNING code`,
    )
      .bind(code, uid, payload.raw)
      .first<{ code: string }>();

    if (!row) {
      throw new AuthError(409, "Live session code is unavailable");
    }

    return emptyResponse(json);
  }

  if (request.method === "DELETE") {
    checkParams(url, ["user_id", "code"]);

    if (!sameOwner(url, uid)) {
      return emptyResponse(json);
    }

    const code = url.searchParams.get("code");

    if (code !== null) {
      if (!code.startsWith("neq.")) {
        throw new AuthError(400, "Unsupported live session filter");
      }

      const keep = liveCode(code.slice(4));

      await env.DB.prepare(
        "DELETE FROM cf_live WHERE user_id = ? AND code <> ?",
      )
        .bind(uid, keep)
        .run();
    } else {
      await env.DB.prepare(
        "DELETE FROM cf_live WHERE user_id = ?",
      )
        .bind(uid)
        .run();
    }

    return emptyResponse(json);
  }

  throw new AuthError(405, "Method not allowed");
}

async function profilesEndpoint(
  request: Request,
  env: FirebaseEnv,
  url: URL,
  uid: string,
  json: JsonResponse,
): Promise<Response> {
  if (request.method !== "GET") {
    throw new AuthError(405, "Method not allowed");
  }

  checkParams(url, ["select", "id", "order"]);

  const select = url.searchParams.get("select");

  if (select === "id,whatsapp") {
    const filter = url.searchParams.get("id");

    if (!filter || !filter.startsWith("in.(") || !filter.endsWith(")")) {
      throw new AuthError(400, "Invalid player filter");
    }

    const ids = filter
      .slice(4, -1)
      .split(",")
      .filter(Boolean);

    if (
      ids.some(id => !/^[A-Za-z0-9_-]{1,128}$/.test(id))
    ) {
      throw new AuthError(400, "Invalid player identifier");
    }

    if (ids.length === 0) {
      return json([]);
    }

    const result = await env.DB.prepare(
      `SELECT id, whatsapp
       FROM cf_player_profiles
       WHERE owner_id = ?1
       AND id IN (SELECT value FROM json_each(?2))`,
    )
      .bind(uid, JSON.stringify(ids))
      .all();

    return json(result.results);
  }

  if (
    select ===
      "id,display_name,full_name,level,gender,whatsapp,photo,birthday,created_at" &&
    url.searchParams.get("order") === "display_name.asc" &&
    !url.searchParams.has("id")
  ) {
    const result = await env.DB.prepare(
      `SELECT id, display_name, full_name, level, gender,
              whatsapp, photo, birthday, created_at
       FROM cf_player_profiles
       WHERE owner_id = ?
       ORDER BY display_name ASC`,
    )
      .bind(uid)
      .all();

    return json(result.results);
  }

  throw new AuthError(400, "Unsupported player selection");
}

export async function handleRest(
  request: Request,
  env: FirebaseEnv,
  json: JsonResponse,
): Promise<Response | null> {
  const url = new URL(request.url);

  if (!supportedPaths.has(url.pathname)) {
    return null;
  }

  try {
    const account = await requireOrganizer(request, env);

    switch (url.pathname) {
      case "/rest/v1/cf_state":
        return await stateEndpoint(
          request,
          env,
          url,
          account.id,
          json,
        );

      case "/rest/v1/cf_live":
        return await liveEndpoint(
          request,
          env,
          url,
          account.id,
          json,
        );

      case "/rest/v1/cf_player_profiles":
        return await profilesEndpoint(
          request,
          env,
          url,
          account.id,
          json,
        );

      default:
        return null;
    }
  } catch (error) {
    if (error instanceof AuthError) {
      return json({ message: error.message }, error.status);
    }

    return json({ message: "Database request failed" }, 503);
  }
}