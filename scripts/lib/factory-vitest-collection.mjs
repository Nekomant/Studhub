// Отдельный процесс собирает тесты в снимке Git. Тела тестов и инфраструктура полного прогона здесь не нужны.
import { readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import ts from "typescript";
import { createVitest } from "vitest/node";
import { functionResolver } from "./factory-test-source.mjs";

const [output, ...files] = process.argv.slice(2);
const root = process.cwd();
const paths = new Set(files.map((file) => resolve(root, file)));
const runner = await createVitest(
  { root, run: true, watch: false, includeTaskLocation: true },
  { cacheDir: join(root, ".vitest-cache"), envDir: false },
);

// Регистрацию определяет Vitest. По месту регистрации исключаем тест с явно пустой функцией.
function registeredTitle(file) {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  const localFunction = functionResolver(source);
  function enclosingCall(node, offset) {
    if (ts.isCallExpression(node) && node.expression.getStart(source) <= offset && offset < node.expression.end)
      return node;
    return ts.forEachChild(node, (child) =>
      child.pos <= offset && offset < child.end ? enclosingCall(child, offset) : undefined,
    );
  }
  return (location, name) => {
    if (!location) return false;
    const offset = source.getPositionOfLineAndCharacter(location.line - 1, location.column - 1);
    const call = enclosingCall(source, offset);
    const fn = call?.arguments.slice(1).map(localFunction).find(Boolean);
    if (fn?.body && ts.isBlock(fn.body) && fn.body.statements.length === 0) return false;
    const title = call?.arguments[0];
    if (!title) return false;
    const prefix = /^\[SH-\d+\s+AC-\d+(?:\s*,\s*AC-\d+)*\]/i.exec(name)?.[0];
    if (!prefix) return false;
    const literal = ts.isTemplateExpression(title) ? title.head : title;
    return (
      (ts.isStringLiteralLike(literal) || ts.isTemplateHead(literal)) &&
      literal.text.startsWith(prefix) &&
      literal.getText(source).slice(1).startsWith(prefix)
    );
  };
}

try {
  for (const project of [runner.getRootProject(), ...runner.projects]) project.config.globalSetup = [];
  const specs = (await runner.getRelevantTestSpecifications([...paths])).filter((spec) => paths.has(spec.moduleId));
  const names = [];
  if (specs.length) {
    const { testModules, unhandledErrors } = await runner.collectTests(specs);
    const errors = [...unhandledErrors];
    for (const mod of testModules) {
      for (const suite of [mod, ...mod.children.allSuites()]) {
        for (const error of suite.errors()) errors.push(new Error(relative(root, mod.moduleId) + ": " + error.message));
      }
      const hasTitle = registeredTitle(mod.moduleId);
      for (const test of mod.children.allTests()) {
        if (test.result().state !== "skipped" && hasTitle(test.location, test.name)) names.push(test.name);
      }
    }
    if (errors.length) throw new Error(errors.map((error) => error.message).join("\n"));
  }
  writeFileSync(output, JSON.stringify(names));
} finally {
  await runner.close();
}
