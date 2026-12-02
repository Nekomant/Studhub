import { z } from "zod";

export type OAuthPrototypeCredentials = {
  yandex: { clientId: string; clientSecret: string };
  vk: { clientId: string };
};

export type OAuthProvider = keyof OAuthPrototypeCredentials;

type OAuthCallback = {
  code: string;
  verifier: string;
  redirectUri: string;
  state: string;
  deviceId?: string | undefined;
};

const yandexHost = "https://oauth.yandex.ru";
const vkHost = "https://id.vk.ru";
const accessTokenSchema = z.object({ access_token: z.string().min(1) });
const vkTokenSchema = accessTokenSchema.extend({ state: z.string() });
const name = z.string().trim().min(1).max(120);

export function authorizationUrl(
  provider: OAuthProvider,
  clientId: string,
  redirectUri: string,
  state: string,
  challenge: string,
): string {
  const url = new URL("/authorize", provider === "yandex" ? yandexHost : vkHost);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: challenge,
    code_challenge_method: provider === "yandex" ? "S256" : "s256",
  }).toString();
  return url.href;
}

export async function fetchProfileName(
  request: typeof fetch,
  credentials: OAuthPrototypeCredentials,
  provider: OAuthProvider,
  callback: OAuthCallback,
): Promise<string> {
  const policy = { redirect: "error", signal: AbortSignal.timeout(8_000) } satisfies RequestInit;
  async function json(url: string | URL, options: RequestInit) {
    const response = await request(url, { ...options, ...policy });
    if (!response.ok) throw new Error("OAuth-провайдер отклонил запрос");
    return response.json();
  }

  if (provider === "yandex") {
    const token = accessTokenSchema.parse(
      await json(`${yandexHost}/token`, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code: callback.code,
          code_verifier: callback.verifier,
          client_id: credentials.yandex.clientId,
          client_secret: credentials.yandex.clientSecret,
        }),
      }),
    );
    const profile = z
      .object({
        real_name: z.string().optional(),
        display_name: z.string().optional(),
        first_name: z.string().optional(),
      })
      .parse(
        await json("https://login.yandex.ru/info?format=json", {
          headers: { Authorization: `OAuth ${token.access_token}` },
        }),
      );
    for (const candidate of [profile.real_name, profile.display_name, profile.first_name]) {
      const parsed = name.safeParse(candidate);
      if (parsed.success) return parsed.data;
    }
    throw new Error("Яндекс ID не вернул имя");
  }

  if (!callback.deviceId) throw new Error("VK ID не передал device_id");
  const tokenUrl = new URL("/oauth2/auth", vkHost);
  tokenUrl.search = new URLSearchParams({
    grant_type: "authorization_code",
    redirect_uri: callback.redirectUri,
    client_id: credentials.vk.clientId,
    code_verifier: callback.verifier,
    state: callback.state,
    device_id: callback.deviceId,
  }).toString();
  const token = vkTokenSchema.parse(
    await json(tokenUrl, { method: "POST", body: new URLSearchParams({ code: callback.code }) }),
  );
  if (token.state !== callback.state) throw new Error("VK ID вернул другой state");

  const profileUrl = new URL("/oauth2/user_info", vkHost);
  profileUrl.searchParams.set("client_id", credentials.vk.clientId);
  const { user } = z
    .object({ user: z.object({ first_name: name, last_name: z.string().trim().max(120).optional() }) })
    .parse(
      await json(profileUrl, {
        method: "POST",
        body: new URLSearchParams({ access_token: token.access_token }),
      }),
    );
  return [user.first_name, user.last_name].filter(Boolean).join(" ");
}
