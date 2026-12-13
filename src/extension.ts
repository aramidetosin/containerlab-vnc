// Containerlab VNC: a "VNC" view in the Containerlab sidebar listing each lab's nodes; a node with a VNC server opens its
// screen in an editor tab, as the Containerlab extension's SSH action opens a terminal.

import * as vscode from "vscode";
import { spawn, ChildProcess } from "child_process";
import { ClabNode, listNodes, verifiedNodes } from "./nodes";
import { isRfb } from "./bridge";
import { showNode } from "./panel";

type Item = { kind: "lab"; lab: string } | { kind: "node"; node: ClabNode };

class NodesProvider implements vscode.TreeDataProvider<Item> {
    private emitter = new vscode.EventEmitter<Item | undefined>();
    readonly onDidChangeTreeData = this.emitter.event;
    nodes: ClabNode[] = [];
    error?: string;

    async refresh(): Promise<void> {
        const cfg = vscode.workspace.getConfiguration("containerlabVnc");
        const [min, max] = parseRange(cfg.get<string>("portRange", "5900-5999"));
        try {
            this.nodes = await verifiedNodes(await listNodes(min, max), isRfb);
            this.error = undefined;
        } catch (e) {
            this.nodes = [];
            this.error = (e as Error).message;
        }
        this.emitter.fire(undefined);
    }

    getChildren(el?: Item): Item[] {
        const showAll = vscode.workspace.getConfiguration("containerlabVnc").get<boolean>("showNodesWithoutVnc", true);
        const visible = this.nodes.filter(n => showAll || n.endpoints.length > 0);
        if (!el) {
            return [...new Set(visible.map(n => n.lab))].map(lab => ({ kind: "lab", lab }) as Item);
        }
        if (el.kind === "lab") {
            return visible.filter(n => n.lab === el.lab).map(node => ({ kind: "node", node }) as Item);
        }
        return [];
    }

    getTreeItem(el: Item): vscode.TreeItem {
        if (el.kind === "lab") {
            const anyVnc = this.nodes.some(n => n.lab === el.lab && n.endpoints.length > 0);
            const t = new vscode.TreeItem(el.lab, anyVnc ? vscode.TreeItemCollapsibleState.Expanded : vscode.TreeItemCollapsibleState.Collapsed);
            t.iconPath = new vscode.ThemeIcon("symbol-namespace");
            t.contextValue = "lab";
            return t;
        }
        const n = el.node;
        const t = new vscode.TreeItem(n.name, vscode.TreeItemCollapsibleState.None);
        const has = n.endpoints.length > 0;
        t.description = n.state !== "running" ? n.state : has ? `VNC :${n.endpoints.map(e => e.port).join(", :")}` : "no VNC";
        t.iconPath = new vscode.ThemeIcon(has ? "device-desktop" : "circle-slash",
            has ? new vscode.ThemeColor("charts.green") : undefined);
        t.tooltip = new vscode.MarkdownString([
            `**${n.name}** (${n.kind})`, `${n.image}`, `${n.ipv4 ?? ""} ${n.ipv6 ?? ""}`.trim(),
            has ? n.endpoints.map(e => `VNC on port ${e.port} (${e.via === "address" ? "management address" : "container loopback"})`).join("  \n")
                : "No VNC server listening. For a vrnetlab VM, add `QEMU_ADDITIONAL_ARGS: \"-vnc 127.0.0.1:0\"` to the node's `env` in the topology and redeploy the node.",
        ].join("  \n"));
        t.contextValue = has ? "node-vnc" : "node";
        if (has) { t.command = { command: "containerlabVnc.connect", title: "Connect (VNC)", arguments: [el] }; }
        return t;
    }
}

function parseRange(s: string): [number, number] {
    const m = /^\s*(\d+)\s*-\s*(\d+)\s*$/.exec(s);
    return m ? [Number(m[1]), Number(m[2])] : [5900, 5999];
}

async function connect(ctx: vscode.ExtensionContext, node: ClabNode): Promise<void> {
    if (node.endpoints.length === 0) {
        void vscode.window.showWarningMessage(`${node.name} has no VNC server listening.`);
        return;
    }
    showNode(ctx, node, node.endpoints[0]);
}

export function activate(ctx: vscode.ExtensionContext): void {
    const provider = new NodesProvider();
    const view = vscode.window.createTreeView("containerlabVnc.nodes", { treeDataProvider: provider, showCollapseAll: true });
    ctx.subscriptions.push(view);

    ctx.subscriptions.push(
        vscode.commands.registerCommand("containerlabVnc.refresh", () => provider.refresh()),
        vscode.commands.registerCommand("containerlabVnc.connect", (item?: Item | ExplorerNode) => connectCommand(item)),
        // the same action under an ID the Containerlab Explorer files in its Access submenu, next to SSH and Telnet
        vscode.commands.registerCommand("containerlabVnc.graphicalShell", (item?: Item | ExplorerNode) => connectCommand(item)),
    );

    async function connectCommand(item?: Item | ExplorerNode): Promise<void> {
        if (item && "kind" in item && item.kind === "node" && "node" in item) { await connect(ctx, item.node); return; }
        await provider.refresh();
        // the Containerlab extension's Explorer passes its own tree node: the container name and ID
        const ext = item as ExplorerNode | undefined;
        if (ext && (typeof ext.name === "string" || typeof ext.cID === "string")) {
            const node = provider.nodes.find(n => n.container === ext.name || (!!ext.cID && n.id.startsWith(ext.cID)));
            if (!node) { void vscode.window.showWarningMessage(`${ext.name ?? ext.cID} is not running on this host.`); return; }
            if (node.endpoints.length === 0) {
                void vscode.window.showWarningMessage(`${node.name} has no VNC server listening. For a vrnetlab node, add QEMU_ADDITIONAL_ARGS: "-vnc 127.0.0.1:0" to its env in the topology and deploy it again.`);
                return;
            }
            await connect(ctx, node);
            return;
        }
        const picks = provider.nodes.filter(n => n.endpoints.length > 0)
            .map(n => ({ label: n.name, description: `${n.lab} · ${n.kind}`, node: n }));
        if (picks.length === 0) { void vscode.window.showInformationMessage("No containerlab node on this host has a VNC server."); return; }
        const pick = await vscode.window.showQuickPick(picks, { placeHolder: "Node to open over VNC" });
        if (pick) { await connect(ctx, pick.node); }
    }

    void provider.refresh();
    ctx.subscriptions.push(watchDocker(() => provider.refresh()));
    ctx.subscriptions.push(vscode.workspace.onDidChangeConfiguration(e => {
        if (e.affectsConfiguration("containerlabVnc")) { void provider.refresh(); }
    }));
}

/** The fields this extension reads from the node object the Containerlab extension's Explorer passes to a command */
interface ExplorerNode { name?: string; cID?: string; kind?: string }

/** Refresh when a containerlab container starts or stops (debounced); VNC servers come up a little after the container */
function watchDocker(refresh: () => void): vscode.Disposable {
    let child: ChildProcess | undefined;
    let timer: NodeJS.Timeout | undefined;
    let stopped = false;
    const later = (ms: number) => { if (timer) { clearTimeout(timer); } timer = setTimeout(refresh, ms); };
    const start = () => {
        if (stopped) { return; }
        child = spawn("docker", ["events", "--filter", "type=container", "--filter", "label=containerlab",
            "--filter", "event=start", "--filter", "event=die", "--format", "{{.Status}}"]);
        child.stdout?.on("data", () => { later(2000); setTimeout(() => later(0), 30000); });
        child.on("exit", () => { if (!stopped) { setTimeout(start, 10000); } });
        child.on("error", () => undefined);
    };
    start();
    return { dispose: () => { stopped = true; child?.kill(); if (timer) { clearTimeout(timer); } } };
}

export function deactivate(): void { /* panels and the docker events watcher are disposed through the subscriptions */ }
