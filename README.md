# Containerlab VNC

Open the screen of a [containerlab](https://containerlab.dev) node over VNC in a VS Code editor tab. The extension adds
**VNC** to the Access menu of each node in the Containerlab extension's Explorer, next to Attach Shell, SSH and Telnet.
Choose it and the node's screen opens in a tab, the way SSH opens a terminal. A **VNC** view in the same sidebar lists
the nodes that have a VNC server.

It is meant for nodes that run a virtual machine: vrnetlab network OS images, Windows and Linux desktop VMs, or any
container with a VNC server inside it.

## How it works

The extension lists the containers that carry containerlab's labels (`containerlab`, `clab-node-name`, `clab-node-kind`)
and groups them by lab. For each running node it reads the listening TCP sockets in the container's `/proc/net/tcp` and
`/proc/net/tcp6` within the port range, 5900-5999 by default, and keeps a port only if it greets with the VNC protocol banner. Other
services in the range, such as WinRM on 5985, are not listed.

A VNC server that listens on every address is reached on the node's management address. One that listens only on the
container's loopback is reached through `docker exec`: a relay inside the container joins the exec session to
`127.0.0.1:<port>`, using `socat`, `python3` or `bash`, whichever the container has first.

The tab runs [noVNC](https://github.com/novnc/noVNC). Its connection is the webview's own message channel to the
extension, not a WebSocket. No port is opened on the lab host or on your machine, and the same tab works on the lab host
and through Remote-SSH.

## Requirements

- The [Containerlab extension](https://marketplace.visualstudio.com/items?itemName=srl-labs.vscode-containerlab) (installed
  with this one).
- VS Code running where the lab runs: on the lab host itself, or connected to it with Remote-SSH. The extension runs on
  that host and needs the `docker` CLI there.

## Giving a vrnetlab node a VNC server

vrnetlab starts QEMU with `-display none`, so its VMs have no VNC server until you add one. vrnetlab appends the
`QEMU_ADDITIONAL_ARGS` environment variable to QEMU's command line, so one line in the topology is enough:

```yaml
topology:
  nodes:
    fw:
      kind: paloalto_panos
      image: vrnetlab/paloalto_pa-vm:12.1.2
      env:
        QEMU_ADDITIONAL_ARGS: "-vnc 127.0.0.1:0"
```

`127.0.0.1:0` keeps the server on the container's loopback, port 5900, where only the `docker exec` relay reaches it.
The node has to be deployed again for the change to apply.

QEMU's monitor cannot switch VNC on later. vrnetlab keeps the only connection that monitor accepts open for the whole
life of the VM.

What the screen shows depends on the VM:
- A network OS shows its boot and console output.
- A Windows VM shows its sign-in screen.
- A Linux VM shows a desktop only if it runs one on its own display. A desktop served only over RDP does not appear there.

For a Linux desktop VM, the X server needs a graphics driver for QEMU's display card and an input driver for the
keyboard and mouse. An Ubuntu 24.04 VM with the `linux-image-virtual` kernel and no `linux-modules-extra` package has a
driver for `virtio-gpu` but not `bochs`, the driver for QEMU's default VGA card. The `xserver-xorg-input-libinput`
package provides the input driver. A USB tablet keeps the VM's pointer on the
VNC pointer:

```yaml
      env:
        QEMU_ADDITIONAL_ARGS: "-vnc 127.0.0.1:0 -vga virtio -usb -device usb-tablet"
```

## Using it

In the Containerlab Explorer, open a node's menu and choose **Access > VNC**. A node without a VNC server gets a message
with the setting it needs.

The VNC view in the Containerlab sidebar lists each lab with its nodes. A node that has a VNC server shows its ports:
click it, or its screen icon, to open the screen. The command `Containerlab: Connect (VNC)` offers the same nodes from
the command palette. The view refreshes when a containerlab container starts or stops.

The screen tab's toolbar has `Ctrl+Alt+Del`, `Fit` (scale the screen to the tab), `View only` (watch without sending
keyboard or mouse input) and `Reconnect`. A VNC server that asks for a password gets a prompt.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `containerlabVnc.portRange` | `5900-5999` | Ports looked at for VNC servers inside each node container |
| `containerlabVnc.showNodesWithoutVnc` | `true` | List nodes without a VNC server, with a hint on how to add one |
| `containerlabVnc.scaleToFit` | `true` | Scale the remote screen to the tab |
| `containerlabVnc.viewOnly` | `false` | Open screens without sending input |

## Limits

- The Access menu entry needs a Containerlab extension whose Explorer reads the `containerlab/node/context` menu from
  other extensions (version 0.28.1 does). The VNC view and the command palette work without it.
- Labs that the Containerlab extension manages on another host through its own connection, rather than through
  Remote-SSH, are not covered. This extension only sees the containers on the host it runs on.
- The screen tab has no clipboard control. Copy and paste between your machine and the VM does not work.

## Licence

MIT. The screen tab bundles noVNC, which is licensed under the Mozilla Public License 2.0; see
`ThirdPartyNotices.txt`.
