import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { exclusive, load, save } from "./store.ts";
import type { Credentials } from "./store.ts";

const issuer = "https://auth.openai.com";

const resource = "https://api.openai.com/v1";

const keys = createRemoteJWKSet(new URL("/.well-known/jwks.json", issuer));

const tokens = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1).optional(),
  id_token: z.string().optional(),
  scope: z.string().optional(),
  expires_in: z.number().positive(),
});

type Registration = Extract<Credentials, { type: "openai-codex" }>;

const scope =
  "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";

export function authorize(
  hostId: string,
  redirect: string,
  existing?: Registration,
) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");

  const params = new URLSearchParams({
    client_id: existing?.clientId ?? "dynamic_agent_client",
    ...(existing ? {} : { agent_name_hint: "Swarmfeed" }),
    ext_agent_host_id: hostId,
    response_type: "code",
    redirect_uri: redirect,
    scope,
    resource,
    nonce,
    state,
    code_challenge_method: "S256",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
  });

  return {
    state,
    verifier,
    nonce,
    redirect,
    existing,
    url: `${issuer}/api/accounts/authorize?${params.toString()}`,
  };
}

const revoked = z.object({
  error: z.enum([
    "invalid_grant",
    "invalid_refresh_token",
    "token_expired",
    "refresh_token_expired",
    "refresh_token_invalidated",
    "refresh_token_reused",
  ]),
});

async function exchange(
  form: Record<string, string>,
  onRevoked?: () => Promise<void>,
) {
  const response = await fetch(`${issuer}/api/accounts/oauth/token`, {
    method: "POST",
    redirect: "error",
    body: new URLSearchParams({ ...form, resource }),
    signal: AbortSignal.timeout(20_000),
  });

  if (!response.ok) {
    if (
      onRevoked &&
      response.status === 400 &&
      revoked.safeParse(await response.json()).success
    )
      await onRevoked();

    throw new Error(`ChatGPT authorization failed (${response.status}).`);
  }

  return tokens.parse(await response.json());
}

function granted(scopes: string) {
  return scopes.split(/\s+/u).includes("chatgpt.tokens.use.direct");
}

export async function complete(
  attempt: ReturnType<typeof authorize>,
  callback: URLSearchParams,
) {
  const code = callback.get("code");
  const clientId = callback.get("client_id") ?? attempt.existing?.clientId;

  if (
    callback.get("state") !== attempt.state ||
    callback.has("error") ||
    !code ||
    !clientId ||
    clientId === "dynamic_agent_client" ||
    (attempt.existing && clientId !== attempt.existing.clientId)
  )
    throw new Error("Invalid ChatGPT callback.");

  const result = await exchange({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    code_verifier: attempt.verifier,
    redirect_uri: attempt.redirect,
  });

  if (
    !result.id_token ||
    !result.refresh_token ||
    !result.scope ||
    !granted(result.scope)
  )
    throw new Error("ChatGPT plan permission required.");

  const { payload } = await jwtVerify(result.id_token, keys, {
    issuer,
    audience: clientId,
    algorithms: ["RS256"],
    requiredClaims: ["exp", "sub", "nonce"],
  });

  if (
    payload["nonce"] !== attempt.nonce ||
    !payload.sub ||
    (attempt.existing && payload.sub !== attempt.existing.subject)
  )
    throw new Error("ChatGPT account mismatch.");

  return {
    type: "openai-codex" as const,
    clientId,
    subject: payload.sub,
    tokens: {
      identity: result.id_token,
      access: result.access_token,
      refresh: result.refresh_token,
      scopes: result.scope,
      expires: Date.now() + result.expires_in * 1000,
    },
  };
}

export function accessToken(id: string) {
  return exclusive(id, async () => {
    const account = await load(id);

    if (account.type !== "openai-codex" || !account.tokens)
      throw new Error("Reconnect this ChatGPT account.");

    const current = account.tokens;

    if (current.expires > Date.now() + 60_000) return current.access;

    const result = await exchange(
      {
        grant_type: "refresh_token",
        client_id: account.clientId,
        refresh_token: current.refresh,
      },
      () =>
        save(id, {
          type: account.type,
          clientId: account.clientId,
          subject: account.subject,
        }),
    );

    const scopes = result.scope ?? current.scopes;

    if (!granted(scopes)) throw new Error("ChatGPT plan permission required.");

    await save(id, {
      ...account,
      tokens: {
        access: result.access_token,
        refresh: result.refresh_token ?? current.refresh,
        identity: result.id_token ?? current.identity,
        scopes,
        expires: Date.now() + result.expires_in * 1000,
      },
    });

    return result.access_token;
  });
}

export async function revoke(account: Registration) {
  if (!account.tokens) return true;

  const response = await fetch(`${issuer}/api/accounts/oauth/revoke`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
    body: new URLSearchParams({
      token: account.tokens.refresh,
      token_type_hint: "refresh_token",
      client_id: account.clientId,
    }),
  });

  return response.ok;
}
