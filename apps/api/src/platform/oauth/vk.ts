import { z } from "zod";
import { avatarSource } from "./avatar.ts";
import { type Provider, ProviderUnavailable } from "./index.ts";

export type VkConfig = {
  clientId: string;
  cookieSecret: string;
  origin: string;
  callbackPath?: string;
  request?: typeof fetch;
};
const host = "https://id.vk.ru";
const userId = z.union([z.int().positive(), z.string().regex(/^[1-9]\d*$/)]).transform(String);
const tokenSchema = z.object({
  access_token: z.string().min(1),
  state: z.string(),
  user_id: userId,
});
const profileSchema = z.object({
  user: z.object({
    user_id: userId,
    avatar: z.string().nullish(),
    first_name: z.string().nullish(),
    last_name: z.string().nullish(),
    email: z.email().or(z.literal("")).nullish(),
    email_verified: z.boolean().optional(),
  }),
});

export function vk(config: VkConfig): Provider {
  const request = config.request ?? fetch;
  const redirectUri = new URL(config.callbackPath ?? "/api/v1/auth/vk/callback", config.origin).href;
  async function post(path: string, params: Record<string, string>, body: Record<string, string>) {
    const query = new URLSearchParams({ client_id: config.clientId, ...params });
    const signal = AbortSignal.timeout(8000);
    const response = await request(`${host}/oauth2/${path}?${query}`, {
      method: "POST",
      body: new URLSearchParams(body),
      signal,
      redirect: "error",
    }).catch(() => {
      throw new ProviderUnavailable();
    });
    if (response.status >= 500 || response.status === 429) throw new ProviderUnavailable();
    if (!response.ok) throw Error("VK ID отклонил запрос");
    try {
      return await response.json();
    } catch {
      if (signal.aborted) throw new ProviderUnavailable();
      throw Error("Некорректный ответ VK ID");
    }
  }

  return {
    name: "vk",
    authorize(state, challenge) {
      const params = new URLSearchParams({
        response_type: "code",
        client_id: config.clientId,
        redirect_uri: redirectUri,
        state,
        code_challenge: challenge,
        code_challenge_method: "s256",
        scope: "email",
      });
      return `${host}/authorize?${params}`;
    },
    async exchange(code, verifier, { state, deviceId }) {
      if (!deviceId) throw Error("Нет device_id VK ID");
      const token = tokenSchema.parse(
        await post(
          "auth",
          {
            grant_type: "authorization_code",
            redirect_uri: redirectUri,
            code_verifier: verifier,
            state,
            device_id: deviceId,
          },
          { code },
        ),
      );
      if (token.state !== state) throw Error("Неверный state VK ID");
      const { user } = profileSchema.parse(await post("user_info", {}, { access_token: token.access_token }));
      if (user.user_id !== token.user_id) throw Error("Идентификаторы VK ID не совпали");
      return {
        provider: "vk",
        providerUserId: user.user_id,
        avatarUrl: avatarSource(user.avatar, "vk"),
        displayName: [user.first_name?.trim(), user.last_name?.trim()].filter(Boolean).join(" ") || "Преподаватель",
        email: user.email || null,
        // Наличие email в профиле VK ID само по себе не подтверждает адрес.
        emailVerified: Boolean(user.email && user.email_verified === true),
      };
    },
  };
}
