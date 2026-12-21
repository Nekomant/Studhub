const maxBytes = 1024 * 1024;
export function avatarSource(value: string | null | undefined, provider?: "vk" | "yandex") {
  if (!value || value.length > 4096 || !URL.canParse(value)) return null;
  const url = new URL(value);
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash) return null;
  if (
    provider !== "vk" &&
    url.hostname === "avatars.yandex.net" &&
    /^\/get-yapic\/[\w-]+(?:\/[\w-]+)?\/islands-200$/.test(url.pathname) &&
    !url.search
  )
    return url.href;
  if (provider !== "yandex" && /^(?:sun\d+(?:-\d+)?|psv\d+|pp)\.(?:userapi\.com|vkuserphoto\.ru)$/.test(url.hostname))
    return url.href;
  return null;
}
export function yandexAvatar(id: string | null | undefined) {
  return id && /^[\w-]+(?:\/[\w-]+)?$/.test(id)
    ? avatarSource(`https://avatars.yandex.net/get-yapic/${id}/islands-200`, "yandex")
    : null;
}
function matches(bytes: Buffer, type: string) {
  if (type === "image/png") return bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
  if (type === "image/jpeg") return bytes.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
  return (
    type === "image/webp" && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP"
  );
}

export async function loadAvatar(source: string | null, request: typeof fetch = fetch) {
  const url = avatarSource(source);
  if (!url) return null;
  try {
    const response = await request(url, { redirect: "error", credentials: "omit", signal: AbortSignal.timeout(4000) });
    const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    if (
      response.status !== 200 ||
      !response.body ||
      !type ||
      !["image/png", "image/jpeg", "image/webp"].includes(type) ||
      Number(response.headers.get("content-length")) > maxBytes
    ) {
      await response.body?.cancel();
      return null;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxBytes) return null;
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    return matches(bytes, type) ? { bytes, type } : null;
  } catch {
    // Не передаём URL провайдера в журнал исключений.
    return null;
  }
}
