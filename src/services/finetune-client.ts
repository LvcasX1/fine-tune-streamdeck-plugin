import WebSocket from "ws";
import { EventEmitter } from "events";
import type { ServerMessage, ClientCommand, StateMessage, LevelsMessage } from "../types";

/**
 * WebSocket client for communicating with FineTune.
 *
 * Key design decisions (learned from Elgato Wave Link plugin):
 * - State updates are throttled: max 1 emission per 200ms
 * - Level updates are throttled: max 1 emission per 100ms
 * - Command echo suppression: after sending a command, state emissions
 *   are suppressed for 250ms to prevent feedback loops during dial rotation
 */
export class FineTuneClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectDelay = 1000;
  private maxReconnectDelay = 15000;
  private url = "ws://127.0.0.1:17320";
  private _isConnected = false;
  private _lastState: StateMessage | null = null;

  // Throttling: store pending updates, emit on timer
  private pendingState: StateMessage | null = null;
  private stateThrottleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly STATE_THROTTLE_MS = 200;

  private pendingLevels: LevelsMessage | null = null;
  private levelsThrottleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly LEVELS_THROTTLE_MS = 50;

  // Command echo suppression
  private commandSuppressUntil = 0;
  private readonly COMMAND_SUPPRESS_MS = 300;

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
            this.throttleState(message);
          } else if (message.type === "levels") {
            this.throttleLevels(message as LevelsMessage);
          }
        } catch {
          // ignore malformed messages
        }
      });

      this.ws.on("close", () => {
        this._isConnected = false;
        this._lastState = null;
        this.ws = null;
        this.clearThrottleTimers();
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
    this.clearThrottleTimers();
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
      // Suppress echoed state updates after sending a command
      this.commandSuppressUntil = Date.now() + this.COMMAND_SUPPRESS_MS;
    }
  }

  subscribeLevels(): void {
    // Don't suppress for subscribe/unsubscribe commands
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "subscribeLevels" }));
    }
  }

  unsubscribeLevels(): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "unsubscribeLevels" }));
    }
  }

  private throttleState(state: StateMessage): void {
    // During command suppression, just store but don't schedule emission
    if (Date.now() < this.commandSuppressUntil) {
      this.pendingState = state;
      return;
    }

    this.pendingState = state;
    if (!this.stateThrottleTimer) {
      // Emit immediately on first event, then throttle subsequent ones
      this.flushState();
      this.stateThrottleTimer = setTimeout(() => {
        this.stateThrottleTimer = null;
        if (this.pendingState) {
          this.flushState();
        }
      }, this.STATE_THROTTLE_MS);
    }
  }

  private flushState(): void {
    if (this.pendingState) {
      const state = this.pendingState;
      this.pendingState = null;
      this.emit("state", state);
    }
  }

  private throttleLevels(levels: LevelsMessage): void {
    this.pendingLevels = levels;
    if (!this.levelsThrottleTimer) {
      // Emit immediately on first event, then throttle subsequent ones
      this.flushLevels();
      this.levelsThrottleTimer = setTimeout(() => {
        this.levelsThrottleTimer = null;
        if (this.pendingLevels) {
          this.flushLevels();
        }
      }, this.LEVELS_THROTTLE_MS);
    }
  }

  private flushLevels(): void {
    if (this.pendingLevels) {
      const levels = this.pendingLevels;
      this.pendingLevels = null;
      this.emit("levels", levels);
    }
  }

  private clearThrottleTimers(): void {
    if (this.stateThrottleTimer) {
      clearTimeout(this.stateThrottleTimer);
      this.stateThrottleTimer = null;
    }
    if (this.levelsThrottleTimer) {
      clearTimeout(this.levelsThrottleTimer);
      this.levelsThrottleTimer = null;
    }
    this.pendingState = null;
    this.pendingLevels = null;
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
