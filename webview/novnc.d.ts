// The part of noVNC's RFB class this extension uses (noVNC ships no type declarations)
declare module "@novnc/novnc" {
    export default class RFB extends EventTarget {
        constructor(target: HTMLElement, urlOrChannel: string | WebSocket, options?: { shared?: boolean; credentials?: { password?: string } });
        scaleViewport: boolean;
        resizeSession: boolean;
        viewOnly: boolean;
        focusOnClick: boolean;
        disconnect(): void;
        focus(): void;
        sendCtrlAltDel(): void;
        sendCredentials(c: { password?: string; username?: string }): void;
    }
}
