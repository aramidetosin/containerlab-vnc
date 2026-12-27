// One editor tab per node screen: a webview running noVNC, fed through the webview's message channel.
//
// The webview never opens a socket. Bytes from the VNC server go to the webview as ArrayBuffers in "data" messages; bytes
// from noVNC come back the same way. That works the same whether VS Code runs on the lab host or through Remote-SSH.

import * as vscode from "vscode";
import { ClabNode, VncEndpoint, findNode } from "./nodes";
import { openStream, isRfb, VncStream } from "./bridge";

const panels = new Map<string, VncPanel>();

export function showNode(ctx: vscode.ExtensionContext, node: ClabNode, ep: VncEndpoint): void {
    const key = node.container;
    const open = panels.get(key);
    if (open) {
        // reveal() throws "Webview is disposed" on a closed panel; such an entry is dropped and the node opens in a new tab
        try { open.panel.reveal(); return; } catch { panels.delete(key); }
    }
    panels.set(key, new VncPanel(ctx, node, ep));
}

class VncPanel {
    readonly panel: vscode.WebviewPanel;
    private stream?: VncStream;
    private disposed = false;
    private readonly key: string;

    constructor(private ctx: vscode.ExtensionContext, private node: ClabNode, private ep: VncEndpoint) {
        this.key = node.container;
        const cfg = vscode.workspace.getConfiguration("containerlabVnc");
        this.panel = vscode.window.createWebviewPanel("containerlabVnc.screen", `${node.name} (VNC)`, vscode.ViewColumn.Active, {
            enableScripts: true,
            retainContextWhenHidden: true,
            localResourceRoots: [vscode.Uri.joinPath(ctx.extensionUri, "dist")],
        });
        this.panel.webview.html = this.html({
            title: `${node.lab} / ${node.name}`,
            detail: `${node.kind} · ${ep.via === "address" ? `${node.ipv4 ?? node.ipv6}:${ep.port}` : `127.0.0.1:${ep.port} in the container`}`,
            viewOnly: cfg.get<boolean>("viewOnly", false),
            scale: cfg.get<boolean>("scaleToFit", true),
        });
        this.panel.webview.onDidReceiveMessage(m => this.onMessage(m), undefined, ctx.subscriptions);
        this.panel.onDidDispose(() => this.onDispose(), undefined, ctx.subscriptions);
    }

    // The map entry goes first. Closing the stream runs its onClose callback, and anything that throws there would
    // otherwise leave a disposed panel in the map for the next showNode() to reveal.
    private onDispose(): void {
        this.disposed = true;
        if (panels.get(this.key) === this) { panels.delete(this.key); }
        const s = this.stream;
        this.stream = undefined;
        s?.close();
    }

    /** Send to the webview; a closed tab has none, and reading panel.webview then throws "Webview is disposed" */
    private post(msg: object): void {
        if (this.disposed) { return; }
        try { void this.panel.webview.postMessage(msg); } catch { /* disposed between the check and the call */ }
    }

    // every message names the webview's connection; a reconnect opens a new one while the old one is still closing
    private onMessage(m: { type: string; id: number; data?: ArrayBuffer | Uint8Array }): void {
        switch (m.type) {
            case "open": void this.connect(m.id); break;
            case "data": if (m.data && m.id === this.connId) { this.stream?.write(m.data instanceof Uint8Array ? m.data : new Uint8Array(m.data)); } break;
            case "close": if (m.id === this.connId) { this.stream?.close(); this.stream = undefined; } break;
        }
    }

    private connId = 0;
    private opened = false;

    private async connect(id: number): Promise<void> {
        const old = this.stream;
        this.stream = undefined;
        old?.close();
        this.connId = id;
        const post = (msg: object) => this.post({ ...msg, id });
        if (this.opened) {
            // a reconnect: look the node up again, it may have been redeployed (new container, new address)
            const cfg = vscode.workspace.getConfiguration("containerlabVnc");
            const m = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(cfg.get<string>("portRange", "5900-5999"));
            const fresh = await findNode(this.node.container, m ? Number(m[1]) : 5900, m ? Number(m[2]) : 5999, isRfb).catch(() => undefined);
            if (id !== this.connId || this.disposed) { return; }
            if (!fresh || fresh.endpoints.length === 0) {
                post({ type: "closed", reason: fresh ? "no VNC server answers on the node now" : "the node's container is gone" });
                return;
            }
            this.node = fresh;
            this.ep = fresh.endpoints.find(e => e.port === this.ep.port) ?? fresh.endpoints[0];
        }
        this.opened = true;
        try {
            const s = openStream(this.node, this.ep);
            this.stream = s;
            s.onData(d => {
                // a copy: the Buffer may be a view into a pooled ArrayBuffer
                post({ type: "data", data: d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength) });
            });
            s.onClose(reason => { if (this.stream === s) { this.stream = undefined; } post({ type: "closed", reason }); });
            post({ type: "opened" });
        } catch (e) {
            post({ type: "closed", reason: (e as Error).message });
        }
    }

    private html(opts: { title: string; detail: string; viewOnly: boolean; scale: boolean }): string {
        const w = this.panel.webview;
        const script = w.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, "dist", "webview.js"));
        const nonce = [...Array(32)].map(() => Math.floor(Math.random() * 36).toString(36)).join("");
        const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
        return `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${w.cspSource} data: blob:; style-src ${w.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
  html, body { height: 100%; margin: 0; padding: 0; overflow: hidden; background: var(--vscode-editor-background); color: var(--vscode-foreground); font-family: var(--vscode-font-family); font-size: var(--vscode-font-size); }
  #bar { display: flex; align-items: center; gap: 6px; padding: 4px 8px; border-bottom: 1px solid var(--vscode-panel-border); }
  #bar .t { font-weight: 600; } #bar .d { opacity: .7; } #bar .s { margin-left: auto; opacity: .8; }
  button { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); border: none; padding: 3px 8px; cursor: pointer; border-radius: 2px; }
  button:hover { background: var(--vscode-button-secondaryHoverBackground); } button.on { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
  #screen { position: absolute; top: 33px; left: 0; right: 0; bottom: 0; }
</style></head>
<body data-view-only="${opts.viewOnly}" data-scale="${opts.scale}">
<div id="bar"><span class="t">${esc(opts.title)}</span><span class="d">${esc(opts.detail)}</span>
  <button id="cad" title="Send Ctrl+Alt+Del">Ctrl+Alt+Del</button>
  <button id="fit" title="Scale the screen to the tab">Fit</button>
  <button id="ro" title="Watch without sending keyboard or mouse">View only</button>
  <button id="re" title="Connect again">Reconnect</button>
  <span class="s" id="status">connecting</span></div>
<div id="screen"></div>
<script type="module" nonce="${nonce}" src="${script}"></script>
</body></html>`;
    }
}
