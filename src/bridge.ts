// A byte stream to a node's VNC server.
//
// "address" endpoints get a plain TCP connection to the node's management address. "loopback" endpoints get a relay
// inside the container: `docker exec -i` runs socat, python3 or bash (the first one the container has) with its stdin and
// stdout joined to 127.0.0.1:<port>. Either way the caller sees one duplex stream of raw RFB bytes.

import { spawn, ChildProcess } from "child_process";
import * as net from "net";
import { ClabNode, VncEndpoint } from "./nodes";

export interface VncStream {
    write(data: Uint8Array): void;
    close(): void;
    onData(cb: (data: Buffer) => void): void;
    onClose(cb: (reason: string) => void): void;
}

const PYTHON_RELAY = [
    "import os,socket,sys,threading",
    "s=socket.create_connection(('127.0.0.1',int(sys.argv[1])))",
    "def up():",
    "    while True:",
    "        d=os.read(0,65536)",
    "        if not d: break",
    "        s.sendall(d)",
    "    s.shutdown(socket.SHUT_WR)",
    "threading.Thread(target=up,daemon=True).start()",
    "while True:",
    "    d=s.recv(65536)",
    "    if not d: break",
    "    os.write(1,d)",
].join("\n");

function relayScript(port: number): string {
    return [
        `if command -v socat >/dev/null 2>&1; then exec socat - TCP:127.0.0.1:${port}; fi`,
        `if command -v python3 >/dev/null 2>&1; then exec python3 -c "$RELAY" ${port}; fi`,
        `exec bash -c 'exec 3<>/dev/tcp/127.0.0.1/${port}; cat <&3 & cat >&3'`,
    ].join("\n");
}

export function openStream(node: ClabNode, ep: VncEndpoint): VncStream {
    return ep.via === "address" ? tcpStream(node, ep.port) : execStream(node, ep.port);
}

function tcpStream(node: ClabNode, port: number): VncStream {
    const host = node.ipv4 || node.ipv6;
    if (!host) { throw new Error(`${node.name} has no management address`); }
    const sock = net.connect({ host, port });
    let closed = false;
    const closers: ((r: string) => void)[] = [];
    const finish = (r: string) => { if (!closed) { closed = true; closers.forEach(c => c(r)); } };
    sock.on("error", e => finish(e.message));
    sock.on("close", () => finish("connection closed"));
    return {
        write: d => { if (!closed) { sock.write(d); } },
        close: () => { sock.destroy(); finish("closed"); },
        onData: cb => { sock.on("data", cb); },
        onClose: cb => { closers.push(cb); },
    };
}

function execStream(node: ClabNode, port: number): VncStream {
    const child: ChildProcess = spawn("docker", ["exec", "-i", "-e", "RELAY", node.id, "sh", "-c", relayScript(port)], {
        env: { ...process.env, RELAY: PYTHON_RELAY },
        stdio: ["pipe", "pipe", "pipe"],
    });
    let closed = false;
    let stderr = "";
    const closers: ((r: string) => void)[] = [];
    const finish = (r: string) => { if (!closed) { closed = true; closers.forEach(c => c(r)); } };
    child.stderr?.on("data", d => { stderr = (stderr + d.toString()).slice(-400); });
    child.on("error", e => finish(e.message));
    child.on("exit", code => finish(code === 0 ? "connection closed" : `relay exited (${code}): ${stderr.trim()}`));
    return {
        write: d => { if (!closed) { child.stdin?.write(d); } },
        close: () => { child.kill(); finish("closed"); },
        onData: cb => { child.stdout?.on("data", cb); },
        onClose: cb => { closers.push(cb); },
    };
}

/** True when the endpoint greets like a VNC server ("RFB 003.008\n"); WinRM, xrdp and others on nearby ports do not */
export function isRfb(node: ClabNode, ep: VncEndpoint, timeoutMs = 4000): Promise<boolean> {
    return new Promise(resolve => {
        let s: VncStream;
        try { s = openStream(node, ep); } catch { resolve(false); return; }
        let buf = Buffer.alloc(0);
        let done = false;
        const end = (ok: boolean) => { if (!done) { done = true; clearTimeout(t); s.close(); resolve(ok); } };
        const t = setTimeout(() => end(false), timeoutMs);
        s.onData(d => {
            buf = Buffer.concat([buf, d]);
            if (buf.length >= 12) { end(/^RFB \d{3}\.\d{3}\n/.test(buf.subarray(0, 12).toString("latin1"))); }
        });
        s.onClose(() => end(false));
    });
}
