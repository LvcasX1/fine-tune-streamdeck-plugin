import WebSocket from "ws";
import { EventEmitter } from "events";
import type { ServerMessage, ClientCommand, StateMessage, LevelsMessage } from "../types";

export class FineTuneClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 1000;
  private maxReconnectDelay = 15000;
  private url = "ws://127.0.0.1:17320";
  private _isConnected = false;
  private _lastState: StateMessage | null = null;

  get isConnected(): boolean {
    return this._isConnected;
  }

  get lastState(): StateMessage | null {
    return this._lastState;
  }

  connect(): void {
    if (this.ws) return;

    try {
      this.ws = new WebSocket(this.url);

      this.ws.on("open", () => {
        this._isConnected = true;
        this.reconnectDelay = 1000;
        this.emit("connected");
      });

      this.ws.on("message", (data: WebSocket.Data) => {
        try {
          const message: ServerMessage = JSON.parse(data.toString());
          if (message.type === "state") {
            this._lastState = message;
            this.emit("state", message);
          } else if (message.type === "levels") {
            this.emit("levels", message as LevelsMessage);
          }
        } catch (e) {
          // ignore malformed messages
        }
      });

      this.ws.on("close", () => {
        this._isConnected = false;
        this._lastState = null;
        this.ws = null;
        this.emit("disconnected");
        this.scheduleReconnect();
      });

      this.ws.on("error", () => {
        // Error will be followed by close event
        this.ws?.close();
        this.ws = null;
      });
    } catch {
      this.scheduleReconnect();
    }
  }

  disconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this._isConnected = false;
    this._lastState = null;
  }

  send(command: ClientCommand): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(command));
    }
  }

  subscribeLevels(): void {
    this.send({ type: "subscribeLevels" });
  }

  unsubscribeLevels(): void {
    this.send({ type: "unsubscribeLevels" });
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.reconnectDelay);
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.maxReconnectDelay);
  }
}

// Singleton instance shared across all actions
export const fineTuneClient = new FineTuneClient();
