/**
 * ts-loader.mjs - minimal Node module-hooks loader so one-shot scripts can
 * import the cockpit's TypeScript chokepoints DIRECTLY (t-245 S2 / t-253).
 *
 * Why this exists: fallback-spawn-config.mjs must call the EXISTING fence
 * chokepoints (resolveGodRoute / buildFallbackAtlasSettings /
 * resolveGodMcpConfigPath) rather than re-assemble fences - but the cockpit
 * has no tsx/ts-node/esbuild (only `typescript` itself, a devDependency), and
 * Node 20 cannot import .ts files natively. This loader transpiles .ts on the
 * fly with the ALREADY-INSTALLED `typescript` compiler and resolves the
 * tsconfig "@/*" alias - no new dependency, fully auditable, ~80 lines.
 *
 * Registered via module.register() from the entry script. Scope is deliberate:
 * "@/..." alias, extensionless relative imports from .ts files, and .ts
 * transpilation. Anything else falls through to Node's default resolution.
 * Any failure here throws → the entry script exits nonzero → the supervisor
 * aborts the spawn (fail-closed, the whole point).
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";

// loader lives in cockpit/scripts/ → cockpit root is one level up
const COCKPIT_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function resolveFile(base) {
  const candidates = [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")];
  for (const c of candidates) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  throw new Error(`ts-loader: cannot resolve "${base}" (tried .ts/.tsx/index.ts)`);
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const file = resolveFile(path.join(COCKPIT_ROOT, specifier.slice(2)));
    return { url: pathToFileURL(file).href, shortCircuit: true };
  }
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    // extensionless relative import from a .ts module (TS convention)
    if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL) {
      const base = fileURLToPath(new URL(specifier, context.parentURL));
      const file = resolveFile(base);
      return { url: pathToFileURL(file).href, shortCircuit: true };
    }
    throw err;
  }
}

export async function load(url, context, nextLoad) {
  if (url.endsWith(".ts") || url.endsWith(".tsx")) {
    const source = fs.readFileSync(fileURLToPath(url), "utf8");
    const out = ts.transpileModule(source, {
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        jsx: ts.JsxEmit.ReactJSX,
        verbatimModuleSyntax: false,
      },
      fileName: fileURLToPath(url),
    });
    return { format: "module", source: out.outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
}
