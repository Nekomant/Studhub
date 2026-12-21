import { createDecipheriv, createHmac, timingSafeEqual } from "node:crypto";

// RFC 6238. Принимаем только текущий интервал в 30 секунд.
export function matchesCode(key: string, userId: string, encrypted: string, step: number, code: string) {
  if (!/^\d{6}$/.test(code)) return false;
  const data = Buffer.from(encrypted, "base64");
  if (data.length < 12 + 16 + 16) return false;
  const cipher = createDecipheriv("aes-256-gcm", Buffer.from(key, "hex"), data.subarray(0, 12));
  cipher.setAAD(Buffer.from(userId));
  cipher.setAuthTag(data.subarray(-16));
  let secret: Buffer;
  try {
    secret = Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
  } catch {
    return false;
  }
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac.readUInt8(19) & 15;
  const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1000000;
  return timingSafeEqual(Buffer.from(String(value).padStart(6, "0")), Buffer.from(code));
}
