import { expect, it } from "vitest";
import { avatarSource, loadAvatar, yandexAvatar } from "./avatar.ts";

it("[SH-022 AC-2] сервер ограничивает источник и содержимое фото", async () => {
  for (const url of [
    "https://evil.example.org/x",
    "https://sun9-10.userapi.com.evil.example.org",
    "http://sun1.userapi.com",
    "https://user@sun1.userapi.com",
    "https://sun1.userapi.com:9000/",
  ])
    expect(avatarSource(url)).toBeNull();
  const src = yandexAvatar("123/a");
  expect(src).toBeTruthy();
  const options: RequestInit[] = [];
  for (const response of [
    new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } }),
    new Response("<svg/>", { headers: { "content-type": "image/png" } }),
    new Response(new Uint8Array(1024 * 1024 + 1), { headers: { "content-type": "image/png" } }),
    Response.redirect("https://example.org"),
  ]) {
    expect(
      await loadAvatar(src, async (_, init) => {
        options.push(init ?? {});
        return response;
      }),
    ).toBeNull();
  }
  expect(options).toHaveLength(4);
  for (const init of options)
    expect(init).toEqual({ credentials: "omit", redirect: "error", signal: expect.any(AbortSignal) });
});
