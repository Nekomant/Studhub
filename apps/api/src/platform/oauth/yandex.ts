import { z } from "zod";
import { yandexAvatar } from "./avatar.ts";
import { type Provider, ProviderUnavailable } from "./index.ts";
export type YandexConfig = {
  clientId: string;
  clientSecret: string;
  origin: string;
  callbackPath?: string;
  request?: typeof fetch;
};
const profile = z.object({
  id: z.string().min(1),
  client_id: z.string(),
  default_avatar_id: z.string().nullish(),
  is_avatar_empty: z.boolean().optional(),
  default_email: z.email().nullish(),
  email_verified: z.boolean().optional(),
  display_name: z.string().nullish(),
  real_name: z.string().nullish(),
  first_name: z.string().nullish(),
});
export function yandex(config: YandexConfig): Provider {
  const redirectUri = new URL(config.callbackPath ?? "/api/v1/auth/yandex/callback", config.origin).href;
  const request = config.request ?? fetch;
  async function json(url: string, init: RequestInit) {
    const signal = AbortSignal.timeout(8000);
    const response = await request(url, { ...init, signal, redirect: "error" }).catch(() => {
      throw new ProviderUnavailable();
    });
    if (response.status >= 500 || response.status === 429) throw new ProviderUnavailable();
    if (!response.ok) throw Error("Запрос отклонён");
    try {
      return await response.json();
    } catch {
      if (signal.aborted) throw new ProviderUnavailable();
      throw Error("Некорректный ответ");
    }
  }
  return {
    name: "yandex",
    authorize(state, challenge) {
      const params = new URLSearchParams({
        response_type: "code",
        client_id: config.clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      return `https://oauth.yandex.ru/authorize?${params}`;
    },
    async exchange(code, verifier) {
      const data = await json("https://oauth.yandex.ru/token", {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          code_verifier: verifier,
          client_id: config.clientId,
          client_secret: config.clientSecret,
          redirect_uri: redirectUri,
        }),
      });
      const token = z.object({ access_token: z.string().min(1) }).parse(data);
      const user = profile.parse(
        await json("https://login.yandex.ru/info?format=json", {
          headers: { Authorization: `OAuth ${token.access_token}` },
        }),
      );
      if (user.client_id !== config.clientId) throw Error("Другой клиент OAuth");
      // default_email сам по себе не доказывает владение адресом.
      return {
        provider: "yandex",
        providerUserId: user.id,
        avatarUrl: user.is_avatar_empty ? null : yandexAvatar(user.default_avatar_id),
        displayName: user.display_name?.trim() || user.real_name?.trim() || user.first_name?.trim() || "Преподаватель",
        email: user.default_email ?? null,
        emailVerified: Boolean(user.default_email && user.email_verified === true),
      };
    },
  };
}
