// Two bundles: the extension (Node, CommonJS, vscode external) and the webview script (browser, noVNC included)
import * as esbuild from "esbuild";
const watch = process.argv.includes("--watch");
const common = { bundle: true, minify: !watch, sourcemap: watch, logLevel: "info" };
const ctxs = await Promise.all([
  esbuild.context({ ...common, entryPoints: ["src/extension.ts"], outfile: "dist/extension.js", platform: "node", format: "cjs", target: "node18", external: ["vscode"] }),
  esbuild.context({ ...common, entryPoints: ["webview/main.ts"], outfile: "dist/webview.js", platform: "browser", format: "esm", target: "es2022" }),
]);
if (watch) { await Promise.all(ctxs.map(c => c.watch())); } else { await Promise.all(ctxs.map(c => c.rebuild())); await Promise.all(ctxs.map(c => c.dispose())); }
