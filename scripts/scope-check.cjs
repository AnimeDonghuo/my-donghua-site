#!/usr/bin/env node
/**
 * SCOPE CHECK — catches the class of bug that builds cleanly but crashes at
 * runtime: a reference to a variable that does not exist in that scope.
 *
 * `npm run build` happily compiled `blockLabel` being used inside the page
 * component while it was only declared inside `generateMetadata`, so the live
 * site answered every watch page with: ReferenceError: blockLabel is not defined
 *
 * This walks the real Babel scope graph and reports every reference that
 * resolves to no binding, so that class of bug can never ship again.
 *
 *   node scripts/scope-check.cjs            (app/, components/, lib/)
 *   node scripts/scope-check.cjs file.jsx   (specific files)
 */
const fs = require("fs");
const path = require("path");
const parser = require("next/dist/compiled/babel/parser");
const traverse = require("@babel/traverse").default;

const ROOT = path.resolve(__dirname, "..");
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "dist", "build", "coverage", ".tmp"]);

/** Names that legitimately exist without a local declaration. */
const PLATFORM_GLOBALS = new Set([
  "undefined","globalThis","NaN","Infinity","arguments","require","module","exports",
  "__dirname","__filename","process","console","Buffer","URL","URLSearchParams",
  "TextEncoder","TextDecoder","AbortController","AbortSignal","fetch","Request",
  "Response","Headers","FormData","Blob","File","atob","btoa","setTimeout",
  "clearTimeout","setInterval","clearInterval","queueMicrotask","structuredClone",
  "crypto","performance","caches","localStorage","sessionStorage","navigator",
  "document","window","screen","location","history","alert","confirm","prompt",
  "self","top","parent","frames","requestAnimationFrame","cancelAnimationFrame",
  "requestIdleCallback","cancelIdleCallback","IntersectionObserver","ResizeObserver",
  "MutationObserver","matchMedia","getComputedStyle","scrollTo","scrollBy","open",
  "close","postMessage","addEventListener","removeEventListener","dispatchEvent",
  "Event","CustomEvent","EventSource","WebSocket","Audio","Image","Option","Worker",
  "Notification","ReadableStream","WritableStream","TransformStream","Intl","Reflect",
  "Proxy","Symbol","BigInt","WeakMap","WeakSet","WeakRef","FinalizationRegistry",
  "AggregateError","SharedArrayBuffer","Atomics","DataView","ArrayBuffer","Uint8Array",
  "Uint16Array","Uint32Array","Int8Array","Int16Array","Int32Array","Float32Array",
  "Float64Array","BigInt64Array","BigUint64Array","Error","TypeError","RangeError",
  "SyntaxError","ReferenceError","EvalError","URIError","Map","Set","Date","RegExp",
  "JSON","Math","Number","String","Boolean","Array","Object","Function","Promise",
  "parseInt","parseFloat","isNaN","isFinite","encodeURIComponent","decodeURIComponent",
  "encodeURI","decodeURI","escape","unescape","eval","customElements","CSS",
  "CSSStyleSheet","ImageData","Path2D","OffscreenCanvas","DOMParser","XMLSerializer",
  "Node","NodeList","NodeFilter","Range","Selection","ClipboardItem","reportError",
  "speechSynthesis","visualViewport","React","JSX",
]);

function collectFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collectFiles(full, out);
    } else if (/\.(js|jsx|mjs|cjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function checkFile(file) {
  let ast;
  try {
    ast = parser.parse(fs.readFileSync(file, "utf8"), {
      sourceType: "module",
      plugins: ["jsx"],
      errorRecovery: false,
    });
  } catch (err) {
    return [{ file: path.relative(ROOT, file), line: 0, message: `parse error: ${err.message}` }];
  }

  const problems = [];
  traverse(ast, {
    Program(programPath) {
      programPath.scope.crawl();
      programPath.traverse({
        ReferencedIdentifier(idPath) {
          const name = idPath.node.name;
          if (PLATFORM_GLOBALS.has(name)) return;
          if (idPath.parentPath.isJSXIdentifier() || idPath.isJSXIdentifier()) return;
          if (idPath.scope.hasBinding(name, true)) return;

          const parent = idPath.parentPath;
          if (parent.isObjectProperty() && parent.node.key === idPath.node && !parent.node.computed) return;
          if (parent.isMemberExpression() && parent.node.property === idPath.node && !parent.node.computed) return;

          problems.push({
            file: path.relative(ROOT, file),
            line: idPath.node.loc ? idPath.node.loc.start.line : 0,
            message: `'${name}' is used but never defined in this scope`,
          });
        },
      });
    },
  });
  return problems;
}

const args = process.argv.slice(2);
const files = args.length
  ? args.map((a) => path.resolve(a))
  : [
      ...collectFiles(path.join(ROOT, "app")),
      ...collectFiles(path.join(ROOT, "components")),
      ...collectFiles(path.join(ROOT, "lib")),
    ];

const all = files.filter((f) => fs.existsSync(f)).flatMap(checkFile);

if (!all.length) {
  console.log(`scope-check: ${files.length} file(s) clean — no undefined references.`);
  process.exit(0);
}
console.error(`scope-check: ${all.length} undefined reference(s):`);
for (const p of all) console.error(`  ${p.file}:${p.line}  ${p.message}`);
process.exit(1);
