// Regression test for "Webview is disposed" on reopening a node's tab after closing it.
//   npm test      or      node test/reopen.test.mjs [path to panel.ts]      (default: src/panel.ts)
//
// Bundles panel.ts against a stand-in for the vscode module whose WebviewPanel behaves as VS Code's does once
// disposed: the flag is set, onDidDispose fires, and from then on the `webview` getter and reveal() throw
// "Webview is disposed". A listener that throws is caught and reported, as VS Code's event emitter does.
// A local TCP server plays the VNC server, so the tab is closed while its stream is open.
import * as esbuild from "esbuild";
import * as net from "node:net";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { createRequire } from "node:module";

const entry = path.resolve(process.argv[2] ?? "src/panel.ts");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "clab-vnc-test-"));
const mock = path.join(tmp, "vscode.js");
fs.writeFileSync(mock, `
// on globalThis: esbuild inlines this file into the bundle, so the test reads the state from there
const state = globalThis.__vscodeMock = { panels: [], listenerErrors: [] };
class Emitter {
    constructor() { this.listeners = []; }
    get event() { return (fn) => { this.listeners.push(fn); return { dispose() {} }; }; }
    fire(arg) { for (const fn of this.listeners) { try { fn(arg); } catch (e) { state.listenerErrors.push(e.message); } } }
}
class Webview {
    constructor() { this.messages = new Emitter(); this.posted = []; this.disposed = false; this.html = ""; this.cspSource = "mock:"; }
    get onDidReceiveMessage() { return this.messages.event; }
    asWebviewUri(u) { return u; }
    async postMessage(m) { if (this.disposed) { return false; } this.posted.push(m); return true; }
}
class WebviewPanel {
    constructor(title) { this.title = title; this.isDisposed = false; this.disposeEmitter = new Emitter(); this.view = new Webview(); this.reveals = 0; }
    assertNotDisposed() { if (this.isDisposed) { throw new Error("Webview is disposed"); } }
    get webview() { this.assertNotDisposed(); return this.view; }
    get onDidDispose() { return this.disposeEmitter.event; }
    reveal() { this.assertNotDisposed(); this.reveals++; }
    dispose() { if (this.isDisposed) { return; } this.isDisposed = true; this.disposeEmitter.fire(); this.view.disposed = true; }
}
module.exports = {
    ViewColumn: { Active: -1 },
    Uri: { joinPath: (base, ...parts) => [base, ...parts].join("/") },
    workspace: { getConfiguration: () => ({ get: (_k, d) => d }) },
    window: { createWebviewPanel: (_type, title) => { const p = new WebviewPanel(title); state.panels.push(p); return p; } },
};
`);

const out = path.join(tmp, "panel.cjs");
await esbuild.build({ entryPoints: [entry], outfile: out, bundle: true, platform: "node", format: "cjs", alias: { vscode: mock }, logLevel: "silent" });
const require = createRequire(import.meta.url);
const { showNode } = require(out);
const state = globalThis.__vscodeMock;

const sockets = new Set();
const server = net.createServer(s => { sockets.add(s); s.on("close", () => sockets.delete(s)); s.on("error", () => undefined); });
await new Promise(r => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const waitFor = async (cond, what) => {
    for (let i = 0; i < 200; i++) { if (cond()) { return; } await new Promise(r => setTimeout(r, 10)); }
    throw new Error(`timed out waiting for ${what}`);
};

const ctx = { extensionUri: "ext", subscriptions: [] };
const node = { lab: "lab", name: "win11", container: "clab-lab-win11", id: "abc", kind: "linux", image: "img", state: "running", ipv4: "127.0.0.1", endpoints: [{ port, via: "address" }] };
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"}  ${what}`); if (!ok) { failures.push(what); } };

// open the tab; its webview asks for a connection, as webview/main.ts does on load
showNode(ctx, node, node.endpoints[0]);
const first = state.panels[0];
first.view.messages.fire({ type: "open", id: 1 });
await waitFor(() => sockets.size === 1, "the stream to connect");
check(first.view.posted.some(m => m.type === "opened" && m.id === 1), "first tab: stream opened");

// showing the node again while the tab is open brings the same tab forward
showNode(ctx, node, node.endpoints[0]);
check(state.panels.length === 1 && first.reveals === 1, "open tab: revealed, no second tab");

// close the tab with the connection live
first.dispose();
check(state.listenerErrors.length === 0, `closing the tab: no error in the dispose listener${state.listenerErrors.length ? ` (got: ${state.listenerErrors.join("; ")})` : ""}`);
await waitFor(() => sockets.size === 0, "the stream to close");
check(true, "closing the tab: stream closed");

// open the same node again
let reopenError;
try { showNode(ctx, node, node.endpoints[0]); } catch (e) { reopenError = e.message; }
check(!reopenError, `reopen: showNode does not throw${reopenError ? ` (got: ${reopenError})` : ""}`);
check(state.panels.length === 2, "reopen: a new tab is created");
if (state.panels.length === 2) {
    state.panels[1].view.messages.fire({ type: "open", id: 1 });
    await waitFor(() => sockets.size === 1, "the second stream to connect");
    check(state.panels[1].view.posted.some(m => m.type === "opened"), "reopen: stream opened in the new tab");
    state.panels[1].dispose();
}

server.close();
for (const s of sockets) { s.destroy(); }
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures.length ? `\n${failures.length} failed` : "\nall passed");
process.exit(failures.length ? 1 : 0);
