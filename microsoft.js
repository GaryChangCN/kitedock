import { createRemoteJWKSet, jwtVerify } from "jose";

export const PERSONAL_TENANT = "9188040d-6c67-4c5b-b112-36a304b66dad";
export const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
export const scope = "openid profile";

// Pin discovery to the global Microsoft cloud and one explicitly trusted tenant.
export function microsoft(client, tenant = PERSONAL_TENANT) {
  if (!uuid.test(client) || !uuid.test(tenant))
    throw Error("Invalid Microsoft client or tenant ID");
  const root = "https://login.microsoftonline.com/";
  const authority = root + (tenant === PERSONAL_TENANT ? "consumers" : tenant);
  const base = authority + "/oauth2/v2.0/";
  return {
    client,
    tenant,
    base,
    issuer: root + tenant + "/v2.0",
    signingKeys: createRemoteJWKSet(
      new URL(authority + "/discovery/v2.0/keys"),
      {
        timeoutDuration: 12000,
      },
    ),
  };
}

export async function verifyIdentity(config, token, nonce) {
  const { payload } = await jwtVerify(token, config.signingKeys, {
    algorithms: ["RS256"],
    issuer: config.issuer,
    audience: config.client,
    requiredClaims: ["exp", "iat", "sub", "tid", "oid"],
    clockTolerance: 30,
  });
  if (
    payload.tid !== config.tenant ||
    payload.aud !== config.client ||
    typeof payload.sub !== "string" ||
    !payload.sub ||
    typeof payload.oid !== "string" ||
    !uuid.test(payload.oid.toLowerCase()) ||
    (nonce !== undefined && payload.nonce !== nonce)
  ) {
    throw Error("Invalid Microsoft identity");
  }
  // Display names and email aliases are mutable. Only authorize using the object ID.
  function label(value) {
    if (typeof value !== "string" || value.length > 256) return "";
    const text = value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, "").trim();
    return uuid.test(text.toLowerCase()) ? "" : text;
  }
  return {
    id: payload.oid.toLowerCase(),
    // Used only to match a privately delivered invitation, never on its own.
    ...(typeof payload.email === "string" ? { email: payload.email } : {}),
    name: label(payload.name),
    username: label(payload.preferred_username),
  };
}

async function exchange(config, path, fields) {
  const response = await fetch(config.base + path, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: { Accept: "application/json" },
    body: new URLSearchParams({ client_id: config.client, ...fields }),
  });
  const data = await response.json();
  if (!response.ok && !([400, 401].includes(response.status) && data.error))
    throw Error("Microsoft unavailable");
  return data;
}

export async function identifyMicrosoft(config, code, verifier, nonce) {
  const result = await exchange(config, "token", {
    client_secret: config.secret,
    grant_type: "authorization_code",
    code,
    code_verifier: verifier,
    redirect_uri: config.origin + "/auth/callback",
  });
  if (!result.id_token) throw Error("Microsoft code exchange failed");
  return verifyIdentity(config, result.id_token, nonce);
}

export const deviceProvider = {
  begin: (config) => exchange(config, "devicecode", { scope }),
  poll: (config, device_code) =>
    exchange(config, "token", {
      device_code,
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    }),
  profile: verifyIdentity,
  now: Date.now,
};
