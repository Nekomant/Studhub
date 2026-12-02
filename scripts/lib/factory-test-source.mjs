import ts from "typescript";

export function addTestLabels(name, id, labels) {
  const match = /^\[(SH-\d+)\s+(AC-\d+(?:\s*,\s*AC-\d+)*)\]/i.exec(name);
  if (match?.[1].toUpperCase() === id) {
    for (const criterion of match[2].matchAll(/AC-(\d+)/gi)) labels.add(Number(criterion[1]));
  }
}

export function functionResolver(source) {
  let checker;
  function localFunction(expr) {
    if (!expr) return;
    if (ts.isParenthesizedExpression(expr)) return localFunction(expr.expression);
    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) return expr;
    if (!ts.isIdentifier(expr)) return;
    if (!checker) {
      const options = { noResolve: true, noLib: true };
      const host = ts.createCompilerHost(options);
      host.getSourceFile = (name) => (name === source.fileName ? source : undefined);
      checker = ts.createProgram([source.fileName], options, host).getTypeChecker();
    }
    const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration;
    if (decl && ts.isFunctionDeclaration(decl)) return decl;
    if (decl && ts.isVariableDeclaration(decl)) {
      const init = decl.initializer;
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) return init;
    }
  }
  return localFunction;
}

export function playwrightTestLabels(file, text, id, labels) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  // При сборе тестов выполняются модуль, вызванные им помощники и функции describe.
  // Тела самих тестов, хуков и объявленных про запас функций к регистрации не относятся.
  const visited = new Set();
  const localFunction = functionResolver(source);
  function visitCallback(fn) {
    if (!fn?.body || visited.has(fn)) return;
    visited.add(fn);
    visit(fn.body);
  }
  function visit(node) {
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node)) {
      let callee = node.expression;
      if (ts.isCallExpression(callee)) callee = callee.expression;
      let enabled = true;
      let suite = false;
      while (ts.isPropertyAccessExpression(callee)) {
        if (callee.name.text === "describe") suite = true;
        if (["skip", "fixme", "todo", "skipIf", "runIf"].includes(callee.name.text)) enabled = false;
        callee = callee.expression;
      }
      if (ts.isIdentifier(callee)) {
        if (callee.text === "describe" || (suite && callee.text === "test")) {
          if (enabled) visitCallback(node.arguments.map(localFunction).find(Boolean));
          return;
        }
        if (["it", "test"].includes(callee.text) && !suite) {
          const [name, body] = node.arguments;
          if (!enabled || !name || !ts.isStringLiteralLike(name) || !body) return;
          const fn = localFunction(body) ?? localFunction(node.arguments[2]);
          if (fn?.body && ts.isBlock(fn.body) && fn.body.statements.length === 0) return;
          addTestLabels(name.text, id, labels);
          return;
        }
      }
      // forEach вызывает переданную функцию при регистрации набора тестов.
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "forEach") {
        const receiver = node.expression.expression;
        if (!ts.isArrayLiteralExpression(receiver) || receiver.elements.length > 0) {
          visitCallback(localFunction(node.arguments[0]));
        }
      }
      visitCallback(localFunction(node.expression));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
