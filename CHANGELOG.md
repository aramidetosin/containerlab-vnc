# Changelog

## 0.1.0

- **VNC** in the Access menu of each node in the Containerlab Explorer, next to SSH and Telnet.
- VNC view in the Containerlab sidebar: each lab and its nodes, with the ports inside each node container that answer as VNC servers.
- Screen tabs with noVNC over the webview's message channel: Ctrl+Alt+Del, scale to fit, view only, reconnect, password prompt.
- VNC servers on a node's management address are reached directly; servers on the container's loopback through a
  `docker exec` relay (socat, python3 or bash).
- The view refreshes when a containerlab container starts or stops.
