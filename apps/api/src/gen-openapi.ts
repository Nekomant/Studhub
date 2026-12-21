import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildAdminOpenApiDocument, buildOpenApiDocument } from "./openapi.ts";

for (const [file, build] of [
  ["openapi.json", buildOpenApiDocument],
  ["admin-openapi.json", buildAdminOpenApiDocument],
] as const) {
  const outPath = resolve(import.meta.dirname, "..", file);
  writeFileSync(outPath, `${JSON.stringify(build(), null, 2)}\n`);
  console.log(`OpenAPI записан: ${outPath}`);
}
