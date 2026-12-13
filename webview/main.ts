// The screen tab: noVNC's RFB client over a channel that tunnels through the webview's message port.

import RFB from "@novnc/novnc";

declare function acquireVsCodeApi(): { postMessage(msg: unknown): void };
const vscode = acquireVsCodeApi();

/** The socket-like object noVNC accepts instead of a WebSocket URL (see Websock.attach in noVNC's core/websock.js) */
let nextId = 0;

class MessageChannelSocket {
    /** messages carry this id, so replies for an earlier connection (a reconnect races its close) are ignored */
    readonly id = ++nextId;
    binaryType = "arraybuffer";
    protocol = "";
    readyState: "connecting" | "open" | "closing" | "closed" = "connecting";
    onopen: ((e: Event) => void) | null = null;
    onmessage: ((e: { data: ArrayBuffer }) => void) | null = null;
    onerror: ((e: Event) => void) | null = null;
    onclose: ((e: { code: number; reason: string; wasClean: boolean }) => void) | null = null;

    constructor() { vscode.postMessage({ type: "open", id: this.id }); }

    send(data: Uint8Array): void {
        if (this.readyState !== "open") { return; }
        // a copy: noVNC hands over a view into its reusable send buffer
        vscode.postMessage({ type: "data", id: this.id, data: data.slice().buffer });
    }

    close(): void {
        if (this.readyState === "closed") { return; }
        this.readyState = "closed";
        vscode.postMessage({ type: "close", id: this.id });
        this.onclose?.({ code: 1000, reason: "closed", wasClean: true });
    }

    opened(): void { this.readyState = "open"; this.onopen?.(new Event("open")); }
    received(data: ArrayBuffer | Uint8Array): void {
        const ab = data instanceof ArrayBuffer ? data : data.slice().buffer;
        this.onmessage?.({ data: ab });
    }
    ended(reason: string): void {
        if (this.readyState === "closed") { return; }
        this.readyState = "closed";
        this.onclose?.({ code: 1006, reason, wasClean: false });
    }
}

const screen = document.getElementById("screen")!;
const status = document.getElementById("status")!;
const fitBtn = document.getElementById("fit")!;
const roBtn = document.getElementById("ro")!;
let scale = document.body.dataset.scale === "true";
let viewOnly = document.body.dataset.viewOnly === "true";
let sock: MessageChannelSocket | null = null;
let rfb: RFB | null = null;

function setStatus(s: string): void { status.textContent = s; }
function paintButtons(): void { fitBtn.classList.toggle("on", scale); roBtn.classList.toggle("on", viewOnly); }

function connect(): void {
    if (rfb) { rfb.disconnect(); }
    screen.replaceChildren();
    setStatus("connecting");
    sock = new MessageChannelSocket();
    rfb = new RFB(screen, sock as unknown as WebSocket, { shared: true });
    rfb.scaleViewport = scale;
    rfb.resizeSession = false;
    rfb.viewOnly = viewOnly;
    rfb.focusOnClick = true;
    rfb.addEventListener("connect", () => { setStatus("connected"); rfb?.focus(); });
    rfb.addEventListener("disconnect", (e: Event) => {
        const clean = (e as CustomEvent<{ clean: boolean }>).detail?.clean;
        setStatus(clean ? "disconnected" : "connection lost");
    });
    rfb.addEventListener("credentialsrequired", () => {
        const password = window.prompt("VNC password") ?? "";
        rfb?.sendCredentials({ password });
    });
    rfb.addEventListener("securityfailure", (e: Event) => {
        setStatus(`refused: ${(e as CustomEvent<{ reason?: string }>).detail?.reason ?? "security failure"}`);
    });
}

window.addEventListener("message", (ev: MessageEvent) => {
    const m = ev.data as { type: string; id?: number; data?: ArrayBuffer | Uint8Array; reason?: string };
    if (!sock || m.id !== sock.id) { return; }
    if (m.type === "opened") { sock.opened(); }
    else if (m.type === "data" && m.data) { sock.received(m.data); }
    else if (m.type === "closed") { sock.ended(m.reason ?? "closed"); setStatus(m.reason ?? "closed"); }
});

document.getElementById("cad")!.addEventListener("click", () => { rfb?.sendCtrlAltDel(); rfb?.focus(); });
fitBtn.addEventListener("click", () => { scale = !scale; if (rfb) { rfb.scaleViewport = scale; } paintButtons(); });
roBtn.addEventListener("click", () => { viewOnly = !viewOnly; if (rfb) { rfb.viewOnly = viewOnly; } paintButtons(); });
document.getElementById("re")!.addEventListener("click", connect);

paintButtons();
connect();
