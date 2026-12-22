import { decodeProtectedHeader, importX509, jwtVerify } from "jose";

export interface FirebaseEnv {
  DB: D1Database;
  FIREBASE_PROJECT_ID: string;
  FIREBASE_API_KEY: string;
  FIREBASE_CONTINUE_URL?: string;
}

export class AuthError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

class ProviderError extends Error {
  constructor(
    public readonly code: string,
    public readonly status: number,
  ) {
    super("Firebase request failed");
  }
}

type Data = Record<string, unknown>;

interface Identity {
  uid: string;
  email: string;
  emailVerified: boolean;
  authTime: number;
}

interface Account {
  id: string;
  email: string;
  email_key: string;
  email_confirmed_at: string | null;
  banned_until: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
  raw_user_meta_data: string;
  raw_app_meta_data: string;
  auth_valid_after: number;
}

type JsonResponse = (
  data: unknown,
  status?: number,
) => Response;

const CERTIFICATE_URL =
  "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";

let certificates: Record<string, string> = {};
let certificateExpiry = 0;
let certificateFetchedAt = 0;

const signingKeys = new Map<
  string,
  Awaited<ReturnType<typeof importX509>>
>();

function object(value: unknown): Data {
  return value &&
    typeof value === "object" &&
    !Array.isArray(value)
    ? (value as Data)
    : {};
}

function now(): string {
  return new Date().toISOString().replace(/Z$/, "000Z");
}

function parseMetadata(value: string): Data {
  try {
    return object(JSON.parse(value));
  } catch {
    return {};
  }
}

function settings(env: FirebaseEnv): void {
  if (!env.FIREBASE_PROJECT_ID || !env.FIREBASE_API_KEY) {
    throw new AuthError(503, "Authentication is unavailable");
  }
}

async function providerResponse(
  response: Response,
): Promise<Data> {
  const data = object(await response.json());

  if (!response.ok) {
    const error = object(data.error);
    const message = String(error.message ?? "UNKNOWN_ERROR");
    const code = message.split(" : ")[0];

    throw new ProviderError(code, response.status);
  }

  return data;
}

async function firebasePost(
  env: FirebaseEnv,
  operation: string,
  data: Data,
): Promise<Data> {
  settings(env);

  const endpoint =
    `https://identitytoolkit.googleapis.com/v1/${operation}` +
    `?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`;

  let response: Response;

  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(data),
    });
  } catch {
    throw new AuthError(503, "Authentication service unavailable");
  }

  return providerResponse(response);
}

async function refreshFirebase(
  env: FirebaseEnv,
  token: string,
): Promise<Data> {
  settings(env);

  const endpoint =
    "https://securetoken.googleapis.com/v1/token" +
    `?key=${encodeURIComponent(env.FIREBASE_API_KEY)}`;

  let response: Response;

  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: token,
      }),
    });
  } catch {
    throw new AuthError(503, "Authentication service unavailable");
  }

  return providerResponse(response);
}

async function getSigningKey(kid: string) {
  const time = Date.now();

  const known = Object.prototype.hasOwnProperty.call(
    certificates,
    kid,
  );

  if (
    time >= certificateExpiry ||
    (!known && time - certificateFetchedAt > 30000)
  ) {
    let response: Response;

    try {
      response = await fetch(CERTIFICATE_URL);
    } catch {
      throw new AuthError(503, "Token verification unavailable");
    }

    if (!response.ok) {
      throw new AuthError(503, "Token verification unavailable");
    }

    certificates = (await response.json()) as Record<string, string>;

    const cacheControl = response.headers.get("Cache-Control") ?? "";
    const maxAge = Number(
      cacheControl.match(/max-age=(\d+)/i)?.[1] ?? 300,
    );

    certificateFetchedAt = Date.now();

    certificateExpiry =
      certificateFetchedAt + Math.min(maxAge, 3600) * 1000;

    signingKeys.clear();
  }

  if (
    !Object.prototype.hasOwnProperty.call(certificates, kid) ||
    typeof certificates[kid] !== "string"
  ) {
    throw new AuthError(401, "Invalid authentication token");
  }

  let key = signingKeys.get(kid);

  if (!key) {
    key = await importX509(certificates[kid], "RS256");
    signingKeys.set(kid, key);
  }

  return key;
}

async function verifyIdentity(
  token: string,
  env: FirebaseEnv,
): Promise<Identity> {
  settings(env);

  if (!token || token.length > 16384) {
    throw new AuthError(401, "Invalid authentication token");
  }

  let header;

  try {
    header = decodeProtectedHeader(token);
  } catch {
    throw new AuthError(401, "Invalid authentication token");
  }

  if (
    header.alg !== "RS256" ||
    typeof header.kid !== "string" ||
    header.kid.length > 256
  ) {
    throw new AuthError(401, "Invalid authentication token");
  }

  const key = await getSigningKey(header.kid);

  const result = await jwtVerify(token, key, {
    algorithms: ["RS256"],
    issuer: `https://securetoken.google.com/${env.FIREBASE_PROJECT_ID}`,
    audience: env.FIREBASE_PROJECT_ID,
    requiredClaims: ["sub", "iat", "exp", "auth_time"],
    clockTolerance: 5,
  }).catch(() => {
    throw new AuthError(401, "Invalid or expired authentication token");
  });

  const payload = result.payload;
  const time = Math.floor(Date.now() / 1000);
  const provider = object(payload.firebase);

  if (
    payload.aud !== env.FIREBASE_PROJECT_ID ||
    typeof payload.sub !== "string" ||
    !payload.sub ||
    payload.sub.length > 128 ||
    typeof payload.iat !== "number" ||
    payload.iat > time + 5 ||
    typeof payload.auth_time !== "number" ||
    payload.auth_time > time + 5 ||
    typeof payload.email !== "string" ||
    provider.sign_in_provider !== "password"
  ) {
    throw new AuthError(401, "Invalid account identity");
  }

  let lookup: Data;

  try {
    lookup = await firebasePost(env, "accounts:lookup", {
      idToken: token,
    });
  } catch (error) {
    if (error instanceof ProviderError) {
      if (error.status >= 500 || error.status === 429) {
        throw new AuthError(503, "Account verification unavailable");
      }

      throw new AuthError(401, "Account verification failed");
    }

    throw error;
  }

  const users = Array.isArray(lookup.users) ? lookup.users : [];
  const user = object(users[0]);

  if (
    users.length !== 1 ||
    user.localId !== payload.sub ||
    user.disabled === true ||
    typeof user.email !== "string" ||
    user.email.toLowerCase() !== payload.email.toLowerCase()
  ) {
    throw new AuthError(403, "Account access denied");
  }

  const validSince = Number(user.validSince ?? 0);

  if (
    !Number.isFinite(validSince) ||
    payload.auth_time < validSince
  ) {
    throw new AuthError(401, "Session expired. Please sign in again");
  }

  return {
    uid: payload.sub,
    email: payload.email,
    emailVerified:
      payload.email_verified === true &&
      user.emailVerified === true,
    authTime: payload.auth_time,
  };
}

function bearer(request: Request): string {
  const header = request.headers.get("Authorization") ?? "";
  const match = header.match(/^Bearer ([^\s]+)$/i);

  if (!match) {
    throw new AuthError(401, "Sign in first");
  }

  return match[1];
}

async function readAccount(
  env: FirebaseEnv,
  uid: string,
): Promise<Account | null> {
  return env.DB.prepare(
    `SELECT id, email, email_key, email_confirmed_at,
            banned_until, deleted_at, created_at, updated_at,
            raw_user_meta_data, raw_app_meta_data, auth_valid_after
     FROM cf_accounts
     WHERE firebase_uid = ? OR (firebase_uid IS NULL AND id = ?)`,
  )
    .bind(uid, uid)
    .first<Account>();
}

async function activeAccount(
  env: FirebaseEnv,
  identity: Identity,
): Promise<Account> {
  const account = await readAccount(env, identity.uid);

  if (
    !account ||
    account.deleted_at ||
    account.email_key !== identity.email.trim().toLowerCase()
  ) {
    throw new AuthError(403, "Account access denied");
  }

  if (
    account.banned_until &&
    Date.parse(account.banned_until) > Date.now()
  ) {
    throw new AuthError(403, "Account access denied");
  }

  if (!identity.emailVerified) {
    throw new AuthError(403, "Please confirm your email first");
  }

  if (identity.authTime < account.auth_valid_after) {
    throw new AuthError(401, "Session expired. Please sign in again");
  }

  if (!account.email_confirmed_at) {
    const timestamp = now();

    await env.DB.prepare(
      `UPDATE cf_accounts
       SET email_confirmed_at = COALESCE(email_confirmed_at, ?),
           updated_at = ?
       WHERE id = ?`,
    )
      .bind(timestamp, timestamp, account.id)
      .run();

    account.email_confirmed_at = timestamp;
    account.updated_at = timestamp;
  }

  return account;
}

export async function requireOrganizer(
  request: Request,
  env: FirebaseEnv,
): Promise<Account> {
  const identity = await verifyIdentity(bearer(request), env);
  return activeAccount(env, identity);
}

function publicUser(account: Account): Data {
  return {
    id: account.id,
    email: account.email,
    aud: "authenticated",
    role: "authenticated",
    email_confirmed_at: account.email_confirmed_at,
    created_at: account.created_at,
    updated_at: account.updated_at,
    user_metadata: parseMetadata(account.raw_user_meta_data),
    app_metadata: parseMetadata(account.raw_app_meta_data),
  };
}

async function session(
  env: FirebaseEnv,
  accessToken: string,
  refreshToken: string,
  expiresIn: number,
): Promise<Data> {
  if (
    !accessToken ||
    !refreshToken ||
    !Number.isFinite(expiresIn) ||
    expiresIn <= 0
  ) {
    throw new AuthError(502, "Invalid authentication response");
  }

  const identity = await verifyIdentity(accessToken, env);
  const account = await activeAccount(env, identity);

  return {
    access_token: accessToken,
    refresh_token: refreshToken,
    token_type: "bearer",
    expires_in: expiresIn,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    user: publicUser(account),
  };
}

async function readBody(request: Request): Promise<Data> {
  try {
    if (Number(request.headers.get("Content-Length") ?? 0) > 16384) {
      throw new AuthError(413, "Request too large");
    }

    const reader = request.body?.getReader();
    if (!reader) throw new AuthError(400, "Invalid request");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let size = 0;
    let text = "";
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 16384) {
        await reader.cancel();
        throw new AuthError(413, "Request too large");
      }
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
    return object(JSON.parse(text));
  } catch (error) {
    if (error instanceof AuthError) throw error;

    throw new AuthError(400, "Invalid request");
  }
}

function stringValue(
  value: unknown,
  label: string,
  max: number,
): string {
  if (
    typeof value !== "string" ||
    !value ||
    value.length > max
  ) {
    throw new AuthError(400, `Invalid ${label}`);
  }

  return value;
}

function emailValue(value: unknown): string {
  const email = stringValue(value, "email", 320).trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new AuthError(400, "Invalid email");
  }

  return email;
}

function emailContinuation(env: FirebaseEnv): Data {
  return env.FIREBASE_CONTINUE_URL
    ? { continueUrl: env.FIREBASE_CONTINUE_URL }
    : {};
}

function providerErrorResponse(
  error: ProviderError,
  json: JsonResponse,
): Response {
  if (
    error.status === 429 ||
    error.code === "TOO_MANY_ATTEMPTS_TRY_LATER"
  ) {
    return json({ message: "Too many requests. Please wait and try again." }, 429);
  }

  switch (error.code) {
    case "INVALID_PASSWORD":
    case "INVALID_LOGIN_CREDENTIALS":
    case "EMAIL_NOT_FOUND":
    case "INVALID_REFRESH_TOKEN":
    case "TOKEN_EXPIRED":
    case "INVALID_ID_TOKEN":
      return json({ message: "Invalid credentials or expired session" }, 401);

    case "USER_DISABLED":
      return json({ message: "Account access denied" }, 403);

    case "EMAIL_EXISTS":
      return json({ message: "An account already exists for this email" }, 409);

    case "WEAK_PASSWORD":
      return json({ message: "Choose a stronger password" }, 400);

    case "INVALID_EMAIL":
      return json({ message: "Invalid email" }, 400);

    default:
      return json(
        { message: "Authentication request failed" },
        error.status >= 500 ? 503 : 400,
      );
  }
}

export async function handleFirebaseAuth(
  request: Request,
  env: FirebaseEnv,
  json: JsonResponse,
): Promise<Response | null> {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = request.method;

  if (!path.startsWith("/auth/v1/")) {
    return null;
  }

  try {
    if (path === "/auth/v1/token" && method === "POST") {
      const body = await readBody(request);
      const grant = url.searchParams.get("grant_type");

      if (grant === "password") {
        const data = await firebasePost(
          env,
          "accounts:signInWithPassword",
          {
            email: emailValue(body.email),
            password: stringValue(body.password, "password", 4096),
            returnSecureToken: true,
          },
        );

        return json(
          await session(
            env,
            String(data.idToken ?? ""),
            String(data.refreshToken ?? ""),
            Number(data.expiresIn),
          ),
        );
      }

      if (grant === "refresh_token") {
        const data = await refreshFirebase(
          env,
          stringValue(body.refresh_token, "refresh token", 16384),
        );

        return json(
          await session(
            env,
            String(data.id_token ?? ""),
            String(data.refresh_token ?? ""),
            Number(data.expires_in),
          ),
        );
      }

      throw new AuthError(400, "Unsupported authentication grant");
    }

    if (path === "/auth/v1/user" && method === "GET") {
      return json(publicUser(await requireOrganizer(request, env)));
    }

    if (path === "/auth/v1/logout" && method === "POST") {
      const account = await requireOrganizer(request, env);
      const validAfter = Math.floor(Date.now() / 1000) + 1;

      await env.DB.prepare(
        `UPDATE cf_accounts
         SET auth_valid_after = MAX(auth_valid_after, ?)
         WHERE id = ?`,
      )
        .bind(validAfter, account.id)
        .run();

      return json({ success: true });
    }

    if (path === "/auth/v1/signup" && method === "POST") {
      const body = await readBody(request);
      const metadata = object(body.data);

      const email = emailValue(body.email);
      const password = stringValue(body.password, "password", 4096);

      const name = String(metadata.name ?? "").trim().slice(0, 100);
      const club = String(metadata.club ?? "").trim().slice(0, 100);
      if (!name || !club) throw new AuthError(400, "Enter your name and club name");
      if (password.length < 6) throw new AuthError(400, "Choose a stronger password");

      const data = await firebasePost(env, "accounts:signUp", {
        email,
        password,
        returnSecureToken: true,
      });

      const token = String(data.idToken ?? "");
      const identity = await verifyIdentity(token, env);
      const timestamp = now();

      try {
        await env.DB.prepare(
          `INSERT INTO cf_accounts
           (id, firebase_uid, email, email_key, created_at, updated_at,
            raw_user_meta_data, raw_app_meta_data)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
          .bind(
            crypto.randomUUID(),
            identity.uid,
            identity.email,
            identity.email.toLowerCase(),
            timestamp,
            timestamp,
            JSON.stringify({ name, club }),
            JSON.stringify({
              provider: "email",
              providers: ["email"],
            }),
          )
          .run();
      } catch {
        try {
          await firebasePost(env, "accounts:delete", {
            idToken: token,
          });
        } catch {
          // The newly created Firebase account may need recovery.
        }

        throw new AuthError(503, "Account setup failed. Please try again");
      }

      let verificationSent = false;
      try {
        await firebasePost(env, "accounts:sendOobCode", {
          requestType: "VERIFY_EMAIL",
          idToken: token,
          ...emailContinuation(env),
        });
        verificationSent = true;
      } catch {
        // Account already created. The user can request another confirmation
        // from the sign-in screen instead of retrying signup.
      }

      const account = await readAccount(env, identity.uid);

      if (!account) {
        throw new AuthError(503, "Account setup unavailable");
      }

      return json({
        user: publicUser(account),
        access_token: null,
        refresh_token: null,
        session: null,
        verification_sent: verificationSent,
      });
    }

    if (path === "/auth/v1/recover" && method === "POST") {
      const body = await readBody(request);

      try {
        await firebasePost(env, "accounts:sendOobCode", {
          requestType: "PASSWORD_RESET",
          email: emailValue(body.email),
          ...emailContinuation(env),
        });
      } catch (error) {
        if (
          !(error instanceof ProviderError) ||
          error.code !== "EMAIL_NOT_FOUND"
        ) {
          throw error;
        }
      }

      return json({ success: true });
    }

    if (path === "/auth/v1/resend" && method === "POST") {
      const body = await readBody(request);

      const data = await firebasePost(
        env,
        "accounts:signInWithPassword",
        {
          email: emailValue(body.email),
          password: stringValue(body.password, "password", 4096),
          returnSecureToken: true,
        },
      );

      const token = String(data.idToken ?? "");
      const identity = await verifyIdentity(token, env);
      const account = await readAccount(env, identity.uid);
      if (!account || account.deleted_at || account.email_key !== identity.email.trim().toLowerCase() ||
          (account.banned_until && Date.parse(account.banned_until) > Date.now())) {
        throw new AuthError(403, "Account access denied");
      }

      if (!identity.emailVerified) {
        await firebasePost(env, "accounts:sendOobCode", {
          requestType: "VERIFY_EMAIL",
          idToken: token,
          ...emailContinuation(env),
        });
      }

      return json({ success: true });
    }

    if (path === "/auth/v1/user" && method === "PUT") {
      return json(
        { message: "Please use the Firebase password reset email." },
        400,
      );
    }

    return json({ message: "Authentication endpoint not found" }, 404);

  } catch (error) {
    if (error instanceof AuthError) {
      return json({ message: error.message }, error.status);
    }

    if (error instanceof ProviderError) {
      return providerErrorResponse(error, json);
    }

    return json({ message: "Authentication service unavailable" }, 503);
  }
}