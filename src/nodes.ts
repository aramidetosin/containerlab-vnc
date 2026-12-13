// Containerlab nodes on this host and the VNC servers inside them.
//
// Nodes are found through the labels containerlab puts on every node container (containerlab, clab-node-name,
// clab-node-kind). A node's VNC servers are the listening TCP sockets in its configured port range, read from the
// container's /proc/net/tcp and /proc/net/tcp6. A socket bound to every address is reached on the node's management
// address; one bound to the container's loopback is reached through `docker exec` (see bridge.ts).

import { execFile } from "child_process";
import { promisify } from "util";

const run = promisify(execFile);

export interface VncEndpoint {
    port: number;
    /** "address": a TCP connection to the node's management address; "loopback": a relay through docker exec */
    via: "address" | "loopback";
}

export interface ClabNode {
    id: string;          // container ID
    container: string;   // container name, for example clab-mylab-r1
    lab: string;
    name: string;        // node name in the topology
    kind: string;
    image: string;
    state: string;       // docker state: running, exited, ...
    ipv4?: string;
    ipv6?: string;
    endpoints: VncEndpoint[];
}

export async function docker(args: string[], timeoutMs = 15000): Promise<string> {
    const { stdout } = await run("docker", args, { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 });
    return stdout;
}

/** Every containerlab node container on this host, running or not, with its VNC endpoints when it runs. */
export async function listNodes(portMin: number, portMax: number): Promise<ClabNode[]> {
    const fmt = [
        "{{.ID}}", "{{.Names}}", '{{.Label "containerlab"}}', '{{.Label "clab-node-name"}}',
        '{{.Label "clab-node-kind"}}', "{{.Image}}", "{{.State}}",
    ].join("\t");
    const out = await docker(["ps", "-a", "--filter", "label=containerlab", "--format", fmt]);
    const nodes: ClabNode[] = [];
    for (const line of out.split("\n")) {
        if (!line.trim()) { continue; }
        const [id, container, lab, name, kind, image, state] = line.split("\t");
        nodes.push({ id, container, lab, name: name || container, kind, image, state, endpoints: [] });
    }
    await Promise.all(nodes.filter(n => n.state === "running").map(async n => {
        try {
            await addAddresses(n);
            n.endpoints = await findVncListeners(n.id, portMin, portMax);
        } catch {
            n.endpoints = [];
        }
    }));
    nodes.sort((a, b) => a.lab.localeCompare(b.lab) || a.name.localeCompare(b.name));
    return nodes;
}

/** Keep only the endpoints that greet as VNC servers: a node can listen on other services in the range (WinRM on 5985) */
export async function verifiedNodes(nodes: ClabNode[], isVnc: (n: ClabNode, e: VncEndpoint) => Promise<boolean>): Promise<ClabNode[]> {
    await Promise.all(nodes.map(async n => {
        const ok = await Promise.all(n.endpoints.map(e => isVnc(n, e)));
        n.endpoints = n.endpoints.filter((_, i) => ok[i]);
    }));
    return nodes;
}

/** The node behind a container name as it is now: a redeployed node is a new container with a new ID */
export async function findNode(container: string, portMin: number, portMax: number,
                               isVnc: (n: ClabNode, e: VncEndpoint) => Promise<boolean>): Promise<ClabNode | undefined> {
    const all = await listNodes(portMin, portMax);
    const n = all.find(x => x.container === container);
    return n ? (await verifiedNodes([n], isVnc))[0] : undefined;
}

async function addAddresses(n: ClabNode): Promise<void> {
    const out = await docker(["inspect", "-f",
        "{{range .NetworkSettings.Networks}}{{.IPAddress}} {{.GlobalIPv6Address}}\n{{end}}", n.id]);
    const first = out.split("\n").map(l => l.trim()).find(l => l.length > 0);
    if (!first) { return; }
    const [v4, v6] = first.split(" ");
    n.ipv4 = v4 || undefined;
    n.ipv6 = v6 || undefined;
}

/** LISTEN sockets (state 0A) in the port range; loopback-only ones are marked for the docker exec relay */
async function findVncListeners(id: string, portMin: number, portMax: number): Promise<VncEndpoint[]> {
    const out = await docker(["exec", id, "cat", "/proc/net/tcp", "/proc/net/tcp6"]);
    const found = new Map<number, VncEndpoint>();
    for (const line of out.split("\n")) {
        const f = line.trim().split(/\s+/);
        if (f.length < 4 || f[3] !== "0A" || !f[1].includes(":")) { continue; }
        const [addrHex, portHex] = f[1].split(":");
        const port = parseInt(portHex, 16);
        if (port < portMin || port > portMax) { continue; }
        const via = isLoopback(addrHex) ? "loopback" : "address";
        // a port bound to every address wins over the same port bound to loopback only
        if (!found.has(port) || via === "address") { found.set(port, { port, via }); }
    }
    return [...found.values()].sort((a, b) => a.port - b.port);
}

/** /proc/net/tcp writes IPv4 addresses as little-endian hex (127.0.0.1 = 0100007F); tcp6 as four little-endian words */
function isLoopback(hex: string): boolean {
    if (hex.length === 8) { return hex.toUpperCase().endsWith("7F"); }
    const up = hex.toUpperCase();
    return up === "00000000000000000000000001000000" || up.endsWith("0100007F") && up.includes("FFFF");
}
