import ts from "typescript";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, relative, resolve, sep } from "node:path";

// tsc validates module types. This check protects the runtime boundary, including
// dynamically imported code and resource/worker paths not resolved by tsc.
const layers = {
  shared: ["shared"],
  src: ["src", "shared"],
  electron: ["electron", "shared"],
};
const issues = [];
let checked = 0;
for (const [layer, allowed] of Object.entries(layers)) {
  for (const entry of readdirSync(layer, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !/\.(cts|ts|tsx)$/.test(entry.name)) continue;
    const path = resolve(entry.parentPath, entry.name);
    const name = relative(process.cwd(), path).split(sep).join("/");
    const source = ts.createSourceFile(
      name,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    checked++;
    function fail(node, reason) {
      const { line } = source.getLineAndCharacterOfPosition(
        node.getStart(source),
      );
      issues.push(name + ":" + (line + 1) + " " + reason);
    }
    function checkPath(node) {
      if (!node || !ts.isStringLiteralLike(node)) return;
      const value = node.text;
      if (!value.startsWith(".")) {
        if (
          layer !== "electron" &&
          (isBuiltin(value) ||
            value === "electron" ||
            value.startsWith("electron/"))
        )
          fail(node, "界面和共享层不能直接依赖桌面环境 " + value);
        return;
      }
      const target = resolve(dirname(path), value);
      const folder = relative(process.cwd(), target).split(sep)[0];
      if (!allowed.includes(folder)) fail(node, "跨层依赖 " + value);
      const candidates = [
        target,
        target + ".ts",
        target + ".tsx",
        target.replace(/\.js$/, ".ts"),
        target.replace(/\.cjs$/, ".cts"),
      ];
      if (!candidates.some((file) => existsSync(file)))
        fail(node, "找不到文件 " + value);
    }
    function visit(node) {
      if (node.kind === ts.SyntaxKind.AnyKeyword)
        fail(node, "请给出具体类型或对 unknown 做收窄");
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
        checkPath(node.moduleSpecifier);
      if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
        checkPath(node.argument.literal);
      if (
        ts.isCallExpression(node) &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          (ts.isIdentifier(node.expression) &&
            node.expression.text === "require"))
      )
        checkPath(node.arguments[0]);
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "URL" &&
        node.arguments?.[1]?.getText(source) === "import.meta.url"
      )
        checkPath(node.arguments[0]);
      if (
        layer === "src" &&
        name !== "src/bridge.ts" &&
        ts.isPropertyAccessExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "window" &&
        node.name.text === "intelmail"
      )
        fail(node, "请通过 src/bridge.ts 使用桌面接口");
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
}
if (issues.length) throw new Error("结构检查未通过\n" + issues.join("\n"));
console.log("检查 " + checked + " 个生产源码文件，类型与模块边界通过");
