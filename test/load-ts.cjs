'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const shared = new Map();

function resolveTs(fromDir, request) {
  const base = request.startsWith('@shared/')
    ? path.resolve(__dirname, '..', 'src/shared', request.slice('@shared/'.length))
    : path.resolve(fromDir, request);
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** TypeScript to JavaScript. Throws on a syntax error. */
function compile(filename, source) {
  const ts = require('typescript'); // slow to load, and not needed when everything was compiled before
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      strict: true,
      // Match tsconfig.node/tsconfig.web. Without it a default import of a CJS
      // builtin (`import path from 'node:path'`) compiles to `path_1.default`,
      // which is undefined at run time — the module loads fine and then explodes
      // on first use. Test harness only; no shipped code compiles through here.
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX
    },
    fileName: filename,
    reportDiagnostics: true
  });
  if (output.diagnostics?.length) {
    throw new Error(ts.formatDiagnosticsWithColorAndContext(output.diagnostics, {
      getCurrentDirectory: () => process.cwd(),
      getCanonicalFileName: (name) => name,
      getNewLine: () => '\n'
    }));
  }
  return output.outputText;
}

/**
 * The same, kept in the folder LOAD_TS_CACHE when that is set. For a test that starts many processes which
 * load the same modules: compiling is most of what such a start takes.
 */
function compiled(filename, source) {
  const dir = process.env.LOAD_TS_CACHE;
  if (!dir) return compile(filename, source);
  const kept = path.join(dir, `${crypto.createHash('sha256').update(`${filename}\0${source}`).digest('hex')}.js`);
  try { return fs.readFileSync(kept, 'utf8'); } catch { /* not compiled yet */ }
  const code = compile(filename, source);
  // Renamed into place, so that another process never reads half a file.
  fs.writeFileSync(`${kept}.${process.pid}`, code);
  fs.renameSync(`${kept}.${process.pid}`, kept);
  return code;
}

function loadFile(filename, cache = shared, stubs = {}) {
  const cached = cache.get(filename);
  if (cached) return cached.exports;
  // A `.json` import is data, not TypeScript. The bundler parses it (the app
  // compiles with resolveJsonModule); handing it to transpileModule instead
  // fails output generation outright, so parse it the same way here.
  if (filename.endsWith('.json')) {
    const json = { exports: JSON.parse(fs.readFileSync(filename, 'utf8')) };
    cache.set(filename, json);
    return json.exports;
  }
  const source = fs.readFileSync(filename, 'utf8');
  const code = compiled(filename, source);
  const mod = { exports: {} };
  cache.set(filename, mod);
  const localRequire = (request) => {
    if (Object.hasOwn(stubs, request)) return stubs[request];
    // A stylesheet is the bundler's business.
    if (request.endsWith('.css')) return {};
    if (request.startsWith('.') || request.startsWith('@shared/')) {
      const resolved = resolveTs(path.dirname(filename), request);
      if (resolved) return loadFile(resolved, cache, stubs);
    }
    return require(request);
  };
  const run = new Function('module', 'exports', 'require', '__filename', '__dirname', code);
  run(mod, mod.exports, localRequire, filename, path.dirname(filename));
  return mod.exports;
}

/**
 * Load a TypeScript module and its local TypeScript imports for node:test.
 * `stubs` stands in for imports, by the words of the import, and shares nothing
 * with other loads.
 */
module.exports = function loadTs(relativePath, stubs) {
  return loadFile(path.resolve(__dirname, '..', relativePath), stubs ? new Map() : shared, stubs);
};
