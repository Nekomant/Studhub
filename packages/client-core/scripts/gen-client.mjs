#!/usr/bin/env node
// Генератор типов клиента API из спецификаций apps/api (ТД §3: openapi-typescript + openapi-fetch).
//   node gen-client.mjs                  обновляет схемы преподавателя и админки
//   node gen-client.mjs --check          генерирует заново и сравнивает с закоммиченным файлом; код выхода 1 при расхождении
//   --spec <файл>, --out <файл>          другие пути (нужны тестам)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import openapiTS, { astToString } from "openapi-typescript";

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const defaultSpec = join(packageRoot, "../../apps/api/openapi.json");
const defaultOut = join(packageRoot, "src/api/schema.ts");

const header = (
  spec,
) => `// Файл создан командой \`pnpm gen:client\` из apps/api/${basename(spec)}. Не правьте его руками.
`;

function option(args, name) {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
}

export async function generateSchema(specPath) {
  const ast = await openapiTS(pathToFileURL(resolve(specPath)));
  return `${header(specPath)}${astToString(ast)}`;
}

async function main(args) {
  const spec = option(args, "--spec") ?? defaultSpec;
  const out = option(args, "--out") ?? defaultOut;
  await generate(spec, out, args.includes("--check"));
  if (!args.includes("--spec") && !args.includes("--out")) {
    await generate(
      join(packageRoot, "../../apps/api/admin-openapi.json"),
      join(packageRoot, "src/api/admin-schema.ts"),
      args.includes("--check"),
    );
  }
  if (args.includes("--check")) console.log("Клиент OpenAPI актуален");
}

async function generate(spec, out, check) {
  const generated = await generateSchema(spec);

  if (check) {
    const committed = existsSync(out) ? readFileSync(out, "utf8") : undefined;
    if (committed !== generated) {
      console.error(
        `Клиент OpenAPI устарел: ${out} не совпадает с ${spec}. Выполните pnpm gen:client и закоммитьте результат.`,
      );
      process.exit(1);
    }
    return;
  }

  writeFileSync(out, generated);
  console.log(`Клиент OpenAPI записан: ${out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
