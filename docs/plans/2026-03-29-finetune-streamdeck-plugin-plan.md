# FineTune Stream Deck+ Plugin - Implementation Plan

> **For Claude:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Build a Stream Deck+ plugin that controls FineTune's per-app audio mixer via dials with real-time visual feedback.

**Architecture:** WebSocket server inside FineTune (Swift, Network.framework) + Node.js Stream Deck SDK v2 plugin. Server broadcasts state and accepts commands. Plugin provides three encoder actions: App Volume, Master Volume, Audio Level Meter.

**Tech Stack:** Swift (FineTune WS server), TypeScript/Node.js (SD plugin), Stream Deck SDK v2, Network.framework

**Design doc:** `docs/plans/2026-03-29-finetune-streamdeck-plugin-design.md`

---

## Phase 1: WebSocket Server in FineTune

### Task 1: Add Network Server Entitlement

**Files:**
- Modify: `/Users/lvcasx1/Work/personal/FineTune/FineTune/FineTune.entitlements`

**Step 1: Add the server entitlement**

Add `com.apple.security.network.server` to the entitlements plist:

```xml
<key>com.apple.security.network.server</key>
<true/>
```

The file currently has `com.apple.security.network.client` (line ~8). Add the server key right after it.

**Step 2: Verify the file is valid plist**

Run: `plutil -lint /Users/lvcasx1/Work/personal/FineTune/FineTune/FineTune.entitlements`
Expected: `OK`

**Step 3: Commit**

```bash
git add FineTune/FineTune.entitlements
git commit -m "feat: add network server entitlement for WebSocket server"
```

---

### Task 2: WebSocket Server (Network.framework)

**Files:**
- Create: `/Users/lvcasx1/Work/personal/FineTune/FineTune/WebSocket/WebSocketServer.swift`

**Step 1: Create the WebSocket server class**

This uses Network.framework's NWListener with WebSocket protocol options. It listens on `127.0.0.1:17320` and manages connected clients.

```swift
import Foundation
import Network

/// A lightweight WebSocket server bound to localhost for Stream Deck plugin communication.
@MainActor
final class WebSocketServer {
    private var listener: NWListener?
    private var connections: [NWConnection] = []
    private var levelsSubscribers: Set<ObjectIdentifier> = []
    
    let port: UInt16 = 17320
    
    /// Called when a client sends a command message
    var onCommand: ((WebSocketCommand) -> Void)?
    
    /// Called when a client subscribes/unsubscribes to audio levels
    var onLevelsSubscriptionChanged: ((Bool) -> Void)?
    
    func start() {
        let parameters = NWParameters(tls: nil)
        let wsOptions = NWProtocolWebSocket.Options()
        wsOptions.autoReplyPing = true
        parameters.defaultProtocolStack.applicationProtocols.insert(wsOptions, at: 0)
        
        do {
            listener = try NWListener(using: parameters, on: NWEndpoint.Port(rawValue: port)!)
        } catch {
            print("[WebSocketServer] Failed to create listener: \(error)")
            return
        }
        
        // Bind to localhost only
        listener?.parameters.requiredLocalEndpoint = NWEndpoint.hostPort(
            host: .ipv4(.loopback),
            port: NWEndpoint.Port(rawValue: port)!
        )
        
        listener?.stateUpdateHandler = { [weak self] state in
            switch state {
            case .ready:
                print("[WebSocketServer] Listening on localhost:\(self?.port ?? 0)")
            case .failed(let error):
                print("[WebSocketServer] Listener failed: \(error)")
                self?.listener?.cancel()
            default:
                break
            }
        }
        
        listener?.newConnectionHandler = { [weak self] connection in
            Task { @MainActor in
                self?.handleNewConnection(connection)
            }
        }
        
        listener?.start(queue: .main)
    }
    
    func stop() {
        listener?.cancel()
        listener = nil
        for connection in connections {
            connection.cancel()
        }
        connections.removeAll()
        levelsSubscribers.removeAll()
    }
    
    /// Send a message to all connected clients
    func broadcast(_ message: WebSocketMessage) {
        guard let data = try? JSONEncoder().encode(message) else { return }
        let metadata = NWProtocolWebSocket.Metadata(opcode: .text)
        let context = NWConnection.ContentContext(identifier: "ws", metadata: [metadata])
        
        for connection in connections {
            connection.send(content: data, contentContext: context, isComplete: true, completion: .contentProcessed({ error in
                if let error = error {
                    print("[WebSocketServer] Send error: \(error)")
                }
            }))
        }
    }
    
    /// Send a message to clients subscribed to audio levels only
    func broadcastLevels(_ message: WebSocketMessage) {
        guard !levelsSubscribers.isEmpty else { return }
        guard let data = try? JSONEncoder().encode(message) else { return }
        let metadata = NWProtocolWebSocket.Metadata(opcode: .text)
        let context = NWConnection.ContentContext(identifier: "ws-levels", metadata: [metadata])
        
        for connection in connections {
            let id = ObjectIdentifier(connection)
            guard levelsSubscribers.contains(id) else { continue }
            connection.send(content: data, contentContext: context, isComplete: true, completion: .contentProcessed({ _ in }))
        }
    }
    
    var hasLevelsSubscribers: Bool {
        !levelsSubscribers.isEmpty
    }
    
    // MARK: - Private
    
    private func handleNewConnection(_ connection: NWConnection) {
        connections.append(connection)
        
        connection.stateUpdateHandler = { [weak self, weak connection] state in
            Task { @MainActor in
                guard let self, let connection else { return }
                switch state {
                case .ready:
                    print("[WebSocketServer] Client connected")
                    self.receiveMessage(from: connection)
                case .failed, .cancelled:
                    print("[WebSocketServer] Client disconnected")
                    self.removeConnection(connection)
                default:
                    break
                }
            }
        }
        
        connection.start(queue: .main)
    }
    
    private func receiveMessage(from connection: NWConnection) {
        connection.receiveMessage { [weak self, weak connection] content, context, isComplete, error in
            Task { @MainActor in
                guard let self, let connection else { return }
                
                if let error = error {
                    print("[WebSocketServer] Receive error: \(error)")
                    self.removeConnection(connection)
                    return
                }
                
                if let data = content {
                    self.handleMessage(data, from: connection)
                }
                
                // Continue receiving
                self.receiveMessage(from: connection)
            }
        }
    }
    
    private func handleMessage(_ data: Data, from connection: NWConnection) {
        guard let command = try? JSONDecoder().decode(WebSocketCommand.self, from: data) else {
            print("[WebSocketServer] Failed to decode command: \(String(data: data, encoding: .utf8) ?? "?")")
            return
        }
        
        let connId = ObjectIdentifier(connection)
        
        switch command {
        case .subscribeLevels:
            let wasEmpty = levelsSubscribers.isEmpty
            levelsSubscribers.insert(connId)
            if wasEmpty {
                onLevelsSubscriptionChanged?(true)
            }
        case .unsubscribeLevels:
            levelsSubscribers.remove(connId)
            if levelsSubscribers.isEmpty {
                onLevelsSubscriptionChanged?(false)
            }
        default:
            onCommand?(command)
        }
    }
    
    private func removeConnection(_ connection: NWConnection) {
        let id = ObjectIdentifier(connection)
        connections.removeAll { $0 === connection }
        let hadSubscribers = !levelsSubscribers.isEmpty
        levelsSubscribers.remove(id)
        if hadSubscribers && levelsSubscribers.isEmpty {
            onLevelsSubscriptionChanged?(false)
        }
        connection.cancel()
    }
}
```

**Step 2: Commit**

```bash
git add FineTune/WebSocket/WebSocketServer.swift
git commit -m "feat: add WebSocket server using Network.framework"
```

---

### Task 3: WebSocket Protocol Models

**Files:**
- Create: `/Users/lvcasx1/Work/personal/FineTune/FineTune/WebSocket/WebSocketModels.swift`

**Step 1: Create the protocol message types**

```swift
import Foundation

// MARK: - Server → Client Messages

/// Messages sent from FineTune to the Stream Deck plugin
enum WebSocketMessage: Encodable {
    case state(StateMessage)
    case levels(LevelsMessage)
    
    func encode(to encoder: Encoder) throws {
        switch self {
        case .state(let msg): try msg.encode(to: encoder)
        case .levels(let msg): try msg.encode(to: encoder)
        }
    }
}

struct StateMessage: Codable {
    let type = "state"
    let apps: [AppState]
    let masterVolume: Float
    let masterMuted: Bool
    let outputDevices: [DeviceState]
}

struct AppState: Codable {
    let bundleId: String
    let name: String
    let icon: String  // base64-encoded PNG
    let volume: Float
    let isMuted: Bool
    let boost: Float
    let outputDeviceUID: String?
}

struct DeviceState: Codable {
    let id: String  // device UID
    let name: String
}

struct LevelsMessage: Codable {
    let type = "levels"
    let apps: [String: AudioLevel]  // keyed by bundleId/persistenceIdentifier
}

struct AudioLevel: Codable {
    let peak: Float
}

// MARK: - Client → Server Commands

/// Commands sent from the Stream Deck plugin to FineTune
enum WebSocketCommand: Decodable {
    case setVolume(bundleId: String, volume: Float)
    case toggleMute(bundleId: String)
    case setMasterVolume(volume: Float)
    case toggleMasterMute
    case subscribeLevels
    case unsubscribeLevels
    
    private enum CodingKeys: String, CodingKey {
        case type, bundleId, volume
    }
    
    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let type = try container.decode(String.self, forKey: .type)
        
        switch type {
        case "setVolume":
            let bundleId = try container.decode(String.self, forKey: .bundleId)
            let volume = try container.decode(Float.self, forKey: .volume)
            self = .setVolume(bundleId: bundleId, volume: volume)
        case "toggleMute":
            let bundleId = try container.decode(String.self, forKey: .bundleId)
            self = .toggleMute(bundleId: bundleId)
        case "setMasterVolume":
            let volume = try container.decode(Float.self, forKey: .volume)
            self = .setMasterVolume(volume: volume)
        case "toggleMasterMute":
            self = .toggleMasterMute
        case "subscribeLevels":
            self = .subscribeLevels
        case "unsubscribeLevels":
            self = .unsubscribeLevels
        default:
            throw DecodingError.dataCorruptedError(
                forKey: .type, in: container,
                debugDescription: "Unknown command type: \(type)"
            )
        }
    }
}
```

**Step 2: Commit**

```bash
git add FineTune/WebSocket/WebSocketModels.swift
git commit -m "feat: add WebSocket protocol models (state, levels, commands)"
```

---

### Task 4: Stream Deck Bridge (connects AudioEngine to WebSocket)

**Files:**
- Create: `/Users/lvcasx1/Work/personal/FineTune/FineTune/WebSocket/StreamDeckBridge.swift`

**Context:**
- `AudioEngine` (at `FineTune/Audio/Engine/AudioEngine.swift`) is `@Observable @MainActor`
- Key properties: `apps: [AudioApp]`, `outputDevices: [AudioDevice]`
- Key methods: `getVolume(for:)`, `setVolume(for:to:)`, `getMute(for:)`, `setMute(for:to:)`, `getAudioLevel(for:)`, `audioLevels: [pid_t: Float]`
- App lookup by persistenceIdentifier: `app.bundleID ?? "name:\(app.name)"`
- Callbacks on AudioEngine: `processMonitor.onAppsChanged`, `deviceVolumeMonitor.onVolumeChanged`, etc.
- Device volume: `deviceVolumeMonitor.volumes[deviceID]`, `deviceVolumeMonitor.muteStates[deviceID]`
- Default output: `deviceVolumeMonitor.defaultDeviceUID`
- `VolumeState` at `FineTune/Models/VolumeState.swift` stores `AppAudioState` per pid

**Step 1: Create the bridge**

```swift
import Foundation
import AppKit

/// Bridges AudioEngine state to the WebSocket server.
/// Observes state changes and broadcasts to connected Stream Deck plugins.
@MainActor
final class StreamDeckBridge {
    private let audioEngine: AudioEngine
    private let server: WebSocketServer
    private var levelsTimer: Timer?
    private var isRunning = false
    
    init(audioEngine: AudioEngine) {
        self.audioEngine = audioEngine
        self.server = WebSocketServer()
    }
    
    func start() {
        guard !isRunning else { return }
        isRunning = true
        
        server.onCommand = { [weak self] command in
            Task { @MainActor in
                self?.handleCommand(command)
            }
        }
        
        server.onLevelsSubscriptionChanged = { [weak self] hasSubscribers in
            Task { @MainActor in
                if hasSubscribers {
                    self?.startLevelsTimer()
                } else {
                    self?.stopLevelsTimer()
                }
            }
        }
        
        server.start()
        setupStateObservation()
    }
    
    func stop() {
        isRunning = false
        stopLevelsTimer()
        server.stop()
    }
    
    // MARK: - State Broadcasting
    
    /// Builds and broadcasts the full state snapshot
    func broadcastState() {
        let stateMessage = buildStateMessage()
        server.broadcast(.state(stateMessage))
    }
    
    private func buildStateMessage() -> StateMessage {
        let apps = audioEngine.apps.map { app -> AppState in
            let volumeState = audioEngine.volumeState
            let volume = audioEngine.getVolume(for: app)
            let isMuted = audioEngine.getMute(for: app)
            let boost = audioEngine.getBoost(for: app)
            let iconBase64 = iconToBase64(app.icon, size: 32)
            
            return AppState(
                bundleId: app.persistenceIdentifier,
                name: app.name,
                icon: iconBase64,
                volume: volume,
                isMuted: isMuted,
                boost: boost.rawValue,
                outputDeviceUID: nil // TODO: get per-app device UID if available
            )
        }
        
        // Master volume = default output device volume
        let masterVolume: Float
        let masterMuted: Bool
        if let defaultUID = audioEngine.deviceVolumeMonitor.defaultDeviceUID,
           let device = audioEngine.outputDevices.first(where: { $0.uid == defaultUID }) {
            masterVolume = audioEngine.deviceVolumeMonitor.volumes[device.id] ?? 1.0
            masterMuted = audioEngine.deviceVolumeMonitor.muteStates[device.id] ?? false
        } else {
            masterVolume = 1.0
            masterMuted = false
        }
        
        let devices = audioEngine.outputDevices.map { device in
            DeviceState(id: device.uid, name: device.name)
        }
        
        return StateMessage(
            apps: apps,
            masterVolume: masterVolume,
            masterMuted: masterMuted,
            outputDevices: devices
        )
    }
    
    // MARK: - State Observation
    
    private func setupStateObservation() {
        // Hook into existing AudioEngine callbacks to detect state changes
        // We wrap the existing callbacks to also broadcast state
        
        let originalOnAppsChanged = audioEngine.processMonitor.onAppsChanged
        audioEngine.processMonitor.onAppsChanged = { [weak self] apps in
            originalOnAppsChanged?(apps)
            Task { @MainActor in
                // Small delay to let AudioEngine process the change first
                try? await Task.sleep(for: .milliseconds(50))
                self?.broadcastState()
            }
        }
        
        let originalOnVolumeChanged = audioEngine.deviceVolumeMonitor.onVolumeChanged
        audioEngine.deviceVolumeMonitor.onVolumeChanged = { [weak self] deviceID, volume in
            originalOnVolumeChanged?(deviceID, volume)
            Task { @MainActor in
                self?.broadcastState()
            }
        }
        
        let originalOnMuteChanged = audioEngine.deviceVolumeMonitor.onMuteChanged
        audioEngine.deviceVolumeMonitor.onMuteChanged = { [weak self] deviceID, muted in
            originalOnMuteChanged?(deviceID, muted)
            Task { @MainActor in
                self?.broadcastState()
            }
        }
        
        let originalOnDefaultChanged = audioEngine.deviceVolumeMonitor.onDefaultDeviceChanged
        audioEngine.deviceVolumeMonitor.onDefaultDeviceChanged = { [weak self] uid in
            originalOnDefaultChanged?(uid)
            Task { @MainActor in
                self?.broadcastState()
            }
        }
        
        // Periodic state broadcast for per-app volume/mute changes
        // (these don't have callbacks, they're set directly on VolumeState)
        Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.broadcastState()
            }
        }
    }
    
    // MARK: - Audio Levels
    
    private func startLevelsTimer() {
        guard levelsTimer == nil else { return }
        // ~10fps for audio level updates
        levelsTimer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
            Task { @MainActor in
                self?.broadcastLevels()
            }
        }
    }
    
    private func stopLevelsTimer() {
        levelsTimer?.invalidate()
        levelsTimer = nil
    }
    
    private func broadcastLevels() {
        var levels: [String: AudioLevel] = [:]
        for app in audioEngine.apps {
            let peak = audioEngine.getAudioLevel(for: app)
            levels[app.persistenceIdentifier] = AudioLevel(peak: peak)
        }
        server.broadcastLevels(.levels(LevelsMessage(apps: levels)))
    }
    
    // MARK: - Command Handling
    
    private func handleCommand(_ command: WebSocketCommand) {
        switch command {
        case .setVolume(let bundleId, let volume):
            guard let app = findApp(bundleId) else { return }
            audioEngine.setVolume(for: app, to: volume.clamped(to: 0...1))
            broadcastState()
            
        case .toggleMute(let bundleId):
            guard let app = findApp(bundleId) else { return }
            let current = audioEngine.getMute(for: app)
            audioEngine.setMute(for: app, to: !current)
            broadcastState()
            
        case .setMasterVolume(let volume):
            if let defaultUID = audioEngine.deviceVolumeMonitor.defaultDeviceUID,
               let device = audioEngine.outputDevices.first(where: { $0.uid == defaultUID }) {
                audioEngine.deviceVolumeMonitor.setVolume(for: device.id, to: volume.clamped(to: 0...1))
            }
            broadcastState()
            
        case .toggleMasterMute:
            if let defaultUID = audioEngine.deviceVolumeMonitor.defaultDeviceUID,
               let device = audioEngine.outputDevices.first(where: { $0.uid == defaultUID }) {
                let current = audioEngine.deviceVolumeMonitor.muteStates[device.id] ?? false
                audioEngine.deviceVolumeMonitor.setMute(for: device.id, to: !current)
            }
            broadcastState()
            
        case .subscribeLevels, .unsubscribeLevels:
            break // Handled by WebSocketServer directly
        }
    }
    
    private func findApp(_ identifier: String) -> AudioApp? {
        audioEngine.apps.first { $0.persistenceIdentifier == identifier }
    }
    
    // MARK: - Helpers
    
    private func iconToBase64(_ image: NSImage, size: Int) -> String {
        let targetSize = NSSize(width: size, height: size)
        let resized = NSImage(size: targetSize)
        resized.lockFocus()
        image.draw(in: NSRect(origin: .zero, size: targetSize),
                   from: NSRect(origin: .zero, size: image.size),
                   operation: .copy,
                   fraction: 1.0)
        resized.unlockFocus()
        
        guard let tiffData = resized.tiffRepresentation,
              let bitmap = NSBitmapImageRep(data: tiffData),
              let pngData = bitmap.representation(using: .png, properties: [:]) else {
            return ""
        }
        return pngData.base64EncodedString()
    }
}

extension Comparable {
    func clamped(to range: ClosedRange<Self>) -> Self {
        min(max(self, range.lowerBound), range.upperBound)
    }
}
```

**Step 2: Commit**

```bash
git add FineTune/WebSocket/StreamDeckBridge.swift
git commit -m "feat: add StreamDeckBridge connecting AudioEngine to WebSocket"
```

---

### Task 5: Initialize Bridge in FineTuneApp

**Files:**
- Modify: `/Users/lvcasx1/Work/personal/FineTune/FineTune/FineTuneApp.swift`

**Context:** The `AudioEngine` is created in `FineTuneApp.init()` around line 102. The `AppDelegate` holds `var audioEngine: AudioEngine?` at line 12.

**Step 1: Add StreamDeckBridge to AppDelegate**

In `FineTuneApp.swift`, the `AppDelegate` class starts around line 11. Add a bridge property and start it when the engine is assigned.

Add to `AppDelegate` (around line 12):
```swift
var streamDeckBridge: StreamDeckBridge?
```

In `FineTuneApp.init()`, after `_appDelegate.wrappedValue.audioEngine = engine` (around line 106), add:
```swift
let bridge = StreamDeckBridge(audioEngine: engine)
bridge.start()
_appDelegate.wrappedValue.streamDeckBridge = bridge
```

**Step 2: Build and verify**

Run: `xcodebuild -project FineTune.xcodeproj -scheme FineTune build` (or build in Xcode)
Expected: Build succeeds

**Step 3: Commit**

```bash
git add FineTune/FineTuneApp.swift
git commit -m "feat: initialize StreamDeckBridge on app startup"
```

---

### Task 6: Verify WebSocket Server Works

**Step 1: Build and run FineTune**

Launch FineTune from Xcode.

**Step 2: Test WebSocket connection**

Run from terminal:
```bash
# Using websocat (install: brew install websocat)
websocat ws://127.0.0.1:17320
```

Expected: Connection succeeds and you receive a JSON `state` message with the current app list.

**Step 3: Test sending a command**

In the websocat session, type:
```json
{"type":"subscribeLevels"}
```

Expected: Start receiving `levels` messages at ~10fps.

---

## Phase 2: Stream Deck Plugin (Node.js SDK v2)

### Task 7: Scaffold Stream Deck Plugin

**Files:**
- Create: `/Users/lvcasx1/Work/personal/FineTuneStreamDeckPlugin/` (entire project)

**Step 1: Install Stream Deck CLI**

```bash
npm install -g @elgato/cli
```

**Step 2: Create plugin scaffold**

```bash
cd /Users/lvcasx1/Work/personal/FineTuneStreamDeckPlugin
streamdeck create
```

When prompted:
- **Name**: FineTune
- **UUID**: com.lvcasx.finetune
- **Description**: Control FineTune audio mixer with Stream Deck+ dials
- **Author**: lvcasx
- **Category**: FineTune

**Step 3: Verify scaffold**

```bash
ls -la com.lvcasx.finetune.sdPlugin/
ls -la src/
```

Expected: Standard SD plugin structure with `manifest.json`, `src/plugin.ts`, etc.

**Step 4: Install ws dependency**

```bash
npm install ws
npm install --save-dev @types/ws
```

**Step 5: Commit**

```bash
git init
git add .
git commit -m "feat: scaffold Stream Deck plugin with CLI"
```

---

### Task 8: TypeScript Types

**Files:**
- Create: `src/types.ts`

**Step 1: Create shared types**

```typescript
// Types matching the FineTune WebSocket protocol

export interface AppState {
  bundleId: string;
  name: string;
  icon: string; // base64-encoded PNG
  volume: number; // 0.0-1.0
  isMuted: boolean;
  boost: number;
  outputDeviceUID: string | null;
}

export interface DeviceState {
  id: string;
  name: string;
}

export interface StateMessage {
  type: "state";
  apps: AppState[];
  masterVolume: number;
  masterMuted: boolean;
  outputDevices: DeviceState[];
}

export interface AudioLevel {
  peak: number;
}

export interface LevelsMessage {
  type: "levels";
  apps: Record<string, AudioLevel>;
}

export type ServerMessage = StateMessage | LevelsMessage;

// Client -> Server commands
export interface SetVolumeCommand {
  type: "setVolume";
  bundleId: string;
  volume: number;
}

export interface ToggleMuteCommand {
  type: "toggleMute";
  bundleId: string;
}

export interface SetMasterVolumeCommand {
  type: "setMasterVolume";
  volume: number;
}

export interface ToggleMasterMuteCommand {
  type: "toggleMasterMute";
}

export interface SubscribeLevelsCommand {
  type: "subscribeLevels";
}

export interface UnsubscribeLevelsCommand {
  type: "unsubscribeLevels";
}

export type ClientCommand =
  | SetVolumeCommand
  | ToggleMuteCommand
  | SetMasterVolumeCommand
  | ToggleMasterMuteCommand
  | SubscribeLevelsCommand
  | UnsubscribeLevelsCommand;

// Action settings
export interface AppVolumeSettings {
  bundleId?: string;
}

export interface AudioLevelsSettings {
  bundleId?: string;
}
```

**Step 2: Commit**

```bash
git add src/types.ts
git commit -m "feat: add TypeScript types for WebSocket protocol"
```

---

### Task 9: FineTune WebSocket Client Service

**Files:**
- Create: `src/services/finetune-client.ts`

**Step 1: Create the WebSocket client with auto-reconnect**

```typescript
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
```

**Step 2: Commit**

```bash
git add src/services/finetune-client.ts
git commit -m "feat: add FineTune WebSocket client with auto-reconnect"
```

---

### Task 10: Custom Touch Strip Layouts

**Files:**
- Create: `com.lvcasx.finetune.sdPlugin/layouts/volume-layout.json`
- Create: `com.lvcasx.finetune.sdPlugin/layouts/levels-layout.json`

**Step 1: Create volume layout (used by App Volume + Master Volume)**

Based on `$B1` but with app icon support. Canvas is 200x100px.

```json
{
  "$schema": "https://schemas.elgato.com/streamdeck/plugins/layout.json",
  "id": "finetune-volume",
  "items": [
    {
      "key": "title",
      "type": "text",
      "rect": [16, 10, 136, 24],
      "font": { "size": 16, "weight": 600 },
      "alignment": "left"
    },
    {
      "key": "icon",
      "type": "pixmap",
      "rect": [16, 40, 32, 32]
    },
    {
      "key": "value",
      "type": "text",
      "rect": [56, 40, 128, 28],
      "font": { "size": 22, "weight": 600 },
      "alignment": "right"
    },
    {
      "key": "indicator",
      "type": "bar",
      "rect": [56, 74, 128, 14],
      "value": 0,
      "subtype": 4,
      "border_w": 0
    }
  ]
}
```

**Step 2: Create levels layout (used by Audio Level Meter)**

```json
{
  "$schema": "https://schemas.elgato.com/streamdeck/plugins/layout.json",
  "id": "finetune-levels",
  "items": [
    {
      "key": "title",
      "type": "text",
      "rect": [16, 10, 136, 24],
      "font": { "size": 16, "weight": 600 },
      "alignment": "left"
    },
    {
      "key": "icon",
      "type": "pixmap",
      "rect": [16, 40, 32, 32]
    },
    {
      "key": "value",
      "type": "text",
      "rect": [56, 40, 128, 28],
      "font": { "size": 22, "weight": 600 },
      "alignment": "right"
    },
    {
      "key": "indicator",
      "type": "bar",
      "rect": [56, 74, 128, 14],
      "value": 0,
      "subtype": 4,
      "border_w": 0
    }
  ]
}
```

**Step 3: Commit**

```bash
git add com.lvcasx.finetune.sdPlugin/layouts/
git commit -m "feat: add custom touch strip layouts for volume and levels"
```

---

### Task 11: App Volume Dial Action

**Files:**
- Create: `src/actions/app-volume.ts`

**Step 1: Implement the App Volume action**

```typescript
import {
  action,
  SingletonAction,
  WillAppearEvent,
  WillDisappearEvent,
  DialRotateEvent,
  DialDownEvent,
  DialUpEvent,
  TouchTapEvent,
  DidReceiveSettingsEvent,
  SendToPluginEvent,
} from "@elgato/streamdeck";
import { fineTuneClient } from "../services/finetune-client";
import type { AppVolumeSettings, StateMessage, AppState } from "../types";

@action({ UUID: "com.lvcasx.finetune.app-volume" })
export class AppVolumeDial extends SingletonAction<AppVolumeSettings> {
  private stateHandler = (state: StateMessage) => this.updateAllInstances(state);
  private connectHandler = () => this.onConnected();
  private disconnectHandler = () => this.onDisconnected();

  override async onWillAppear(ev: WillAppearEvent<AppVolumeSettings>): Promise<void> {
    if (!fineTuneClient.isConnected) {
      fineTuneClient.connect();
    }

    fineTuneClient.on("state", this.stateHandler);
    fineTuneClient.on("connected", this.connectHandler);
    fineTuneClient.on("disconnected", this.disconnectHandler);

    if (ev.action.isDial()) {
      await ev.action.setFeedbackLayout("layouts/volume-layout.json");
    }

    // Show current state if we already have it
    if (fineTuneClient.lastState) {
      await this.updateFeedback(ev, fineTuneClient.lastState);
    } else {
      await this.showDisconnected(ev);
    }
  }

  override async onWillDisappear(ev: WillDisappearEvent<AppVolumeSettings>): Promise<void> {
    fineTuneClient.off("state", this.stateHandler);
    fineTuneClient.off("connected", this.connectHandler);
    fineTuneClient.off("disconnected", this.disconnectHandler);
  }

  override async onDialRotate(ev: DialRotateEvent<AppVolumeSettings>): Promise<void> {
    const settings = ev.payload.settings;
    if (!settings.bundleId || !fineTuneClient.isConnected) return;

    const app = this.findApp(settings.bundleId);
    if (!app) return;

    const step = 0.02; // 2% per tick
    const newVolume = Math.max(0, Math.min(1, app.volume + ev.payload.ticks * step));
    fineTuneClient.send({ type: "setVolume", bundleId: settings.bundleId, volume: newVolume });
  }

  override async onDialDown(ev: DialDownEvent<AppVolumeSettings>): Promise<void> {
    // Mute toggle on push
    const settings = ev.payload.settings;
    if (!settings.bundleId || !fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMute", bundleId: settings.bundleId });
  }

  override async onTouchTap(ev: TouchTapEvent<AppVolumeSettings>): Promise<void> {
    const settings = ev.payload.settings;
    if (!settings.bundleId || !fineTuneClient.isConnected) return;

    if (ev.payload.hold) {
      // Long touch: reset volume to 100%
      fineTuneClient.send({ type: "setVolume", bundleId: settings.bundleId, volume: 1.0 });
    } else {
      // Short touch: toggle mute
      fineTuneClient.send({ type: "toggleMute", bundleId: settings.bundleId });
    }
  }

  override async onDidReceiveSettings(ev: DidReceiveSettingsEvent<AppVolumeSettings>): Promise<void> {
    if (fineTuneClient.lastState) {
      await this.updateFeedback(ev, fineTuneClient.lastState);
    }
  }

  override async onSendToPlugin(ev: SendToPluginEvent<Record<string, unknown>, AppVolumeSettings>): Promise<void> {
    // Property inspector requests the app list
    if (ev.payload["requestAppList"]) {
      const state = fineTuneClient.lastState;
      const apps = state?.apps.map((a) => ({ bundleId: a.bundleId, name: a.name })) ?? [];
      await ev.action.sendToPropertyInspector({ appList: apps });
    }
  }

  private findApp(bundleId: string): AppState | undefined {
    return fineTuneClient.lastState?.apps.find((a) => a.bundleId === bundleId);
  }

  private async updateAllInstances(state: StateMessage): Promise<void> {
    for (const action of this.actions) {
      const settings = await action.getSettings<AppVolumeSettings>();
      if (!settings.bundleId) continue;

      const app = state.apps.find((a) => a.bundleId === settings.bundleId);
      if (action.isDial()) {
        if (app) {
          await action.setFeedback({
            title: app.name,
            value: app.isMuted ? "MUTED" : `${Math.round(app.volume * 100)}%`,
            indicator: { value: app.isMuted ? 0 : Math.round(app.volume * 100) },
            icon: `data:image/png;base64,${app.icon}`,
          });
        } else {
          await action.setFeedback({
            title: settings.bundleId,
            value: "N/A",
            indicator: { value: 0 },
          });
        }
      }
    }
  }

  private async updateFeedback(ev: { action: any }, state: StateMessage): Promise<void> {
    const settings = await ev.action.getSettings<AppVolumeSettings>();
    if (!settings.bundleId) {
      if (ev.action.isDial()) {
        await ev.action.setFeedback({
          title: "No App",
          value: "--",
          indicator: { value: 0 },
        });
      }
      return;
    }

    const app = state.apps.find((a: AppState) => a.bundleId === settings.bundleId);
    if (ev.action.isDial()) {
      if (app) {
        await ev.action.setFeedback({
          title: app.name,
          value: app.isMuted ? "MUTED" : `${Math.round(app.volume * 100)}%`,
          indicator: { value: app.isMuted ? 0 : Math.round(app.volume * 100) },
          icon: `data:image/png;base64,${app.icon}`,
        });
      } else {
        await ev.action.setFeedback({
          title: "Not Running",
          value: "--",
          indicator: { value: 0 },
        });
      }
    }
  }

  private async showDisconnected(ev: { action: any }): Promise<void> {
    if (ev.action.isDial()) {
      await ev.action.setFeedback({
        title: "Disconnected",
        value: "--",
        indicator: { value: 0 },
      });
    }
  }

  private async onConnected(): Promise<void> {
    // State will be pushed automatically
  }

  private async onDisconnected(): Promise<void> {
    for (const action of this.actions) {
      if (action.isDial()) {
        await action.setFeedback({
          title: "Disconnected",
          value: "--",
          indicator: { value: 0 },
        });
      }
    }
  }
}
```

**Step 2: Commit**

```bash
git add src/actions/app-volume.ts
git commit -m "feat: add App Volume dial action"
```

---

### Task 12: Master Volume Dial Action

**Files:**
- Create: `src/actions/master-volume.ts`

**Step 1: Implement the Master Volume action**

```typescript
import {
  action,
  SingletonAction,
  WillAppearEvent,
  WillDisappearEvent,
  DialRotateEvent,
  DialDownEvent,
  TouchTapEvent,
} from "@elgato/streamdeck";
import { fineTuneClient } from "../services/finetune-client";
import type { StateMessage } from "../types";

@action({ UUID: "com.lvcasx.finetune.master-volume" })
export class MasterVolumeDial extends SingletonAction {
  private stateHandler = (state: StateMessage) => this.updateAllInstances(state);
  private connectHandler = () => this.onConnected();
  private disconnectHandler = () => this.onDisconnected();

  override async onWillAppear(ev: WillAppearEvent): Promise<void> {
    if (!fineTuneClient.isConnected) {
      fineTuneClient.connect();
    }

    fineTuneClient.on("state", this.stateHandler);
    fineTuneClient.on("connected", this.connectHandler);
    fineTuneClient.on("disconnected", this.disconnectHandler);

    if (ev.action.isDial()) {
      await ev.action.setFeedbackLayout("layouts/volume-layout.json");
    }

    if (fineTuneClient.lastState) {
      await this.updateFeedbackSingle(ev.action, fineTuneClient.lastState);
    } else {
      await this.showDisconnected(ev.action);
    }
  }

  override async onWillDisappear(ev: WillDisappearEvent): Promise<void> {
    fineTuneClient.off("state", this.stateHandler);
    fineTuneClient.off("connected", this.connectHandler);
    fineTuneClient.off("disconnected", this.disconnectHandler);
  }

  override async onDialRotate(ev: DialRotateEvent): Promise<void> {
    if (!fineTuneClient.isConnected || !fineTuneClient.lastState) return;
    const step = 0.02;
    const current = fineTuneClient.lastState.masterVolume;
    const newVolume = Math.max(0, Math.min(1, current + ev.payload.ticks * step));
    fineTuneClient.send({ type: "setMasterVolume", volume: newVolume });
  }

  override async onDialDown(ev: DialDownEvent): Promise<void> {
    if (!fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMasterMute" });
  }

  override async onTouchTap(ev: TouchTapEvent): Promise<void> {
    if (!fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMasterMute" });
  }

  private async updateAllInstances(state: StateMessage): Promise<void> {
    for (const act of this.actions) {
      await this.updateFeedbackSingle(act, state);
    }
  }

  private async updateFeedbackSingle(act: any, state: StateMessage): Promise<void> {
    if (act.isDial()) {
      await act.setFeedback({
        title: "Master",
        value: state.masterMuted ? "MUTED" : `${Math.round(state.masterVolume * 100)}%`,
        indicator: { value: state.masterMuted ? 0 : Math.round(state.masterVolume * 100) },
      });
    }
  }

  private async showDisconnected(act: any): Promise<void> {
    if (act.isDial()) {
      await act.setFeedback({
        title: "Master",
        value: "--",
        indicator: { value: 0 },
      });
    }
  }

  private async onConnected(): Promise<void> {
    // State push will trigger updateAllInstances
  }

  private async onDisconnected(): Promise<void> {
    for (const act of this.actions) {
      await this.showDisconnected(act);
    }
  }
}
```

**Step 2: Commit**

```bash
git add src/actions/master-volume.ts
git commit -m "feat: add Master Volume dial action"
```

---

### Task 13: Audio Level Meter Action

**Files:**
- Create: `src/actions/audio-levels.ts`

**Step 1: Implement the Audio Level Meter action**

```typescript
import {
  action,
  SingletonAction,
  WillAppearEvent,
  WillDisappearEvent,
  DialRotateEvent,
  DialDownEvent,
  TouchTapEvent,
  SendToPluginEvent,
} from "@elgato/streamdeck";
import { fineTuneClient } from "../services/finetune-client";
import type { AudioLevelsSettings, StateMessage, LevelsMessage } from "../types";

@action({ UUID: "com.lvcasx.finetune.audio-levels" })
export class AudioLevelsDial extends SingletonAction<AudioLevelsSettings> {
  private stateHandler = (state: StateMessage) => this.updateStateForAll(state);
  private levelsHandler = (levels: LevelsMessage) => this.updateLevelsForAll(levels);
  private connectHandler = () => this.onConnected();
  private disconnectHandler = () => this.onDisconnected();
  private activeCount = 0;

  override async onWillAppear(ev: WillAppearEvent<AudioLevelsSettings>): Promise<void> {
    if (!fineTuneClient.isConnected) {
      fineTuneClient.connect();
    }

    this.activeCount++;
    if (this.activeCount === 1) {
      fineTuneClient.on("state", this.stateHandler);
      fineTuneClient.on("levels", this.levelsHandler);
      fineTuneClient.on("connected", this.connectHandler);
      fineTuneClient.on("disconnected", this.disconnectHandler);
      if (fineTuneClient.isConnected) {
        fineTuneClient.subscribeLevels();
      }
    }

    if (ev.action.isDial()) {
      await ev.action.setFeedbackLayout("layouts/levels-layout.json");
    }

    if (fineTuneClient.lastState) {
      const settings = ev.payload.settings;
      const app = settings.bundleId
        ? fineTuneClient.lastState.apps.find((a) => a.bundleId === settings.bundleId)
        : undefined;
      if (ev.action.isDial()) {
        await ev.action.setFeedback({
          title: app?.name ?? "No App",
          value: "0%",
          indicator: { value: 0 },
          icon: app ? `data:image/png;base64,${app.icon}` : undefined,
        });
      }
    }
  }

  override async onWillDisappear(ev: WillDisappearEvent<AudioLevelsSettings>): Promise<void> {
    this.activeCount--;
    if (this.activeCount <= 0) {
      this.activeCount = 0;
      fineTuneClient.off("state", this.stateHandler);
      fineTuneClient.off("levels", this.levelsHandler);
      fineTuneClient.off("connected", this.connectHandler);
      fineTuneClient.off("disconnected", this.disconnectHandler);
      if (fineTuneClient.isConnected) {
        fineTuneClient.unsubscribeLevels();
      }
    }
  }

  override async onDialRotate(ev: DialRotateEvent<AudioLevelsSettings>): Promise<void> {
    const settings = ev.payload.settings;
    if (!settings.bundleId || !fineTuneClient.isConnected) return;

    const app = fineTuneClient.lastState?.apps.find((a) => a.bundleId === settings.bundleId);
    if (!app) return;

    const step = 0.02;
    const newVolume = Math.max(0, Math.min(1, app.volume + ev.payload.ticks * step));
    fineTuneClient.send({ type: "setVolume", bundleId: settings.bundleId, volume: newVolume });
  }

  override async onDialDown(ev: DialDownEvent<AudioLevelsSettings>): Promise<void> {
    const settings = ev.payload.settings;
    if (!settings.bundleId || !fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMute", bundleId: settings.bundleId });
  }

  override async onTouchTap(ev: TouchTapEvent<AudioLevelsSettings>): Promise<void> {
    const settings = ev.payload.settings;
    if (!settings.bundleId || !fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMute", bundleId: settings.bundleId });
  }

  override async onSendToPlugin(ev: SendToPluginEvent<Record<string, unknown>, AudioLevelsSettings>): Promise<void> {
    if (ev.payload["requestAppList"]) {
      const state = fineTuneClient.lastState;
      const apps = state?.apps.map((a) => ({ bundleId: a.bundleId, name: a.name })) ?? [];
      await ev.action.sendToPropertyInspector({ appList: apps });
    }
  }

  private async updateStateForAll(state: StateMessage): Promise<void> {
    for (const act of this.actions) {
      const settings = await act.getSettings<AudioLevelsSettings>();
      if (!settings.bundleId) continue;
      const app = state.apps.find((a) => a.bundleId === settings.bundleId);
      if (act.isDial() && app) {
        await act.setFeedback({
          title: app.name,
          icon: `data:image/png;base64,${app.icon}`,
        });
      }
    }
  }

  private async updateLevelsForAll(levels: LevelsMessage): Promise<void> {
    for (const act of this.actions) {
      const settings = await act.getSettings<AudioLevelsSettings>();
      if (!settings.bundleId) continue;
      const level = levels.apps[settings.bundleId];
      if (act.isDial() && level) {
        const peakPercent = Math.round(level.peak * 100);
        await act.setFeedback({
          value: `${peakPercent}%`,
          indicator: { value: peakPercent },
        });
      }
    }
  }

  private async onConnected(): Promise<void> {
    if (this.activeCount > 0) {
      fineTuneClient.subscribeLevels();
    }
  }

  private async onDisconnected(): Promise<void> {
    for (const act of this.actions) {
      if (act.isDial()) {
        await act.setFeedback({
          title: "Disconnected",
          value: "--",
          indicator: { value: 0 },
        });
      }
    }
  }
}
```

**Step 2: Commit**

```bash
git add src/actions/audio-levels.ts
git commit -m "feat: add Audio Level Meter dial action"
```

---

### Task 14: Plugin Entry Point

**Files:**
- Modify: `src/plugin.ts` (replace scaffold content)

**Step 1: Register all actions and start client**

```typescript
import streamDeck, { LogLevel } from "@elgato/streamdeck";
import { AppVolumeDial } from "./actions/app-volume";
import { MasterVolumeDial } from "./actions/master-volume";
import { AudioLevelsDial } from "./actions/audio-levels";
import { fineTuneClient } from "./services/finetune-client";

// Set up logging
streamDeck.logger.setLevel(LogLevel.DEBUG);

// Register actions
streamDeck.actions.registerAction(new AppVolumeDial());
streamDeck.actions.registerAction(new MasterVolumeDial());
streamDeck.actions.registerAction(new AudioLevelsDial());

// Start FineTune connection
fineTuneClient.connect();

fineTuneClient.on("connected", () => {
  streamDeck.logger.info("Connected to FineTune");
});

fineTuneClient.on("disconnected", () => {
  streamDeck.logger.warn("Disconnected from FineTune, will retry...");
});

// Connect to Stream Deck
streamDeck.connect();
```

**Step 2: Commit**

```bash
git add src/plugin.ts
git commit -m "feat: register all actions and connect to FineTune on startup"
```

---

### Task 15: Manifest Configuration

**Files:**
- Modify: `com.lvcasx.finetune.sdPlugin/manifest.json`

**Step 1: Update manifest with all three actions and encoder configs**

```json
{
  "$schema": "https://schemas.elgato.com/streamdeck/plugins/manifest.json",
  "Actions": [
    {
      "Icon": "imgs/actions/app-volume",
      "Name": "App Volume",
      "Controllers": ["Encoder"],
      "Encoder": {
        "layout": "layouts/volume-layout.json",
        "TriggerDescription": {
          "Push": "Mute / Unmute",
          "Rotate": "Adjust Volume",
          "Touch": "Mute / Unmute",
          "LongTouch": "Reset Volume"
        }
      },
      "PropertyInspectorPath": "ui/app-selector.html",
      "States": [
        {
          "Image": "imgs/actions/app-volume"
        }
      ],
      "UUID": "com.lvcasx.finetune.app-volume",
      "Tooltip": "Control per-app volume via FineTune"
    },
    {
      "Icon": "imgs/actions/master-volume",
      "Name": "Master Volume",
      "Controllers": ["Encoder"],
      "Encoder": {
        "layout": "layouts/volume-layout.json",
        "TriggerDescription": {
          "Push": "Mute / Unmute",
          "Rotate": "Adjust Volume",
          "Touch": "Mute / Unmute"
        }
      },
      "States": [
        {
          "Image": "imgs/actions/master-volume"
        }
      ],
      "UUID": "com.lvcasx.finetune.master-volume",
      "Tooltip": "Control system master volume"
    },
    {
      "Icon": "imgs/actions/audio-levels",
      "Name": "Audio Levels",
      "Controllers": ["Encoder"],
      "Encoder": {
        "layout": "layouts/levels-layout.json",
        "TriggerDescription": {
          "Push": "Mute / Unmute",
          "Rotate": "Adjust Volume",
          "Touch": "Mute / Unmute"
        }
      },
      "PropertyInspectorPath": "ui/app-selector.html",
      "States": [
        {
          "Image": "imgs/actions/audio-levels"
        }
      ],
      "UUID": "com.lvcasx.finetune.audio-levels",
      "Tooltip": "Real-time audio level meter for an app"
    }
  ],
  "Author": "lvcasx",
  "Category": "FineTune",
  "CategoryIcon": "imgs/category-icon",
  "CodePath": "bin/plugin.js",
  "Description": "Control FineTune audio mixer with Stream Deck+ dials - per-app volume, master volume, and real-time audio levels.",
  "Icon": "imgs/plugin-icon",
  "Name": "FineTune",
  "Nodejs": {
    "Version": "20",
    "Debug": "enabled"
  },
  "OS": [
    {
      "Platform": "mac",
      "MinimumVersion": "13"
    }
  ],
  "SDKVersion": 2,
  "Software": {
    "MinimumVersion": "6.6"
  },
  "UUID": "com.lvcasx.finetune",
  "Version": "0.1.0.0",
  "ApplicationsToMonitor": {
    "mac": ["com.lvcasx.FineTune"]
  }
}
```

**Step 2: Commit**

```bash
git add com.lvcasx.finetune.sdPlugin/manifest.json
git commit -m "feat: configure manifest with all three encoder actions"
```

---

### Task 16: Property Inspector (App Selector)

**Files:**
- Create: `com.lvcasx.finetune.sdPlugin/ui/app-selector.html`

**Step 1: Create the property inspector HTML**

```html
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>FineTune App Selector</title>
  <link rel="stylesheet" href="https://sdpi-components.dev/releases/v3/sdpi-components.css" />
  <style>
    .sdpi-wrapper { padding: 0 16px; }
    select { width: 100%; }
    .status { font-size: 11px; color: #999; padding: 4px 0; }
  </style>
</head>
<body>
  <div class="sdpi-wrapper">
    <div type="field">
      <label for="app-select">Application</label>
      <select id="app-select">
        <option value="">-- Select App --</option>
      </select>
    </div>
    <div class="status" id="status">Waiting for FineTune...</div>
  </div>

  <script src="https://sdpi-components.dev/releases/v3/sdpi-components.js"></script>
  <script>
    let websocket = null;
    let uuid = "";
    let actionInfo = {};
    let settings = {};

    function connectElgatoStreamDeckSocket(inPort, inPropertyInspectorUUID, inRegisterEvent, inInfo, inActionInfo) {
      uuid = inPropertyInspectorUUID;
      actionInfo = JSON.parse(inActionInfo);
      settings = actionInfo.payload.settings || {};

      websocket = new WebSocket("ws://127.0.0.1:" + inPort);

      websocket.onopen = function () {
        websocket.send(JSON.stringify({
          event: inRegisterEvent,
          uuid: uuid,
        }));

        // Request app list from plugin
        websocket.send(JSON.stringify({
          event: "sendToPlugin",
          action: actionInfo.action,
          context: uuid,
          payload: { requestAppList: true },
        }));
      };

      websocket.onmessage = function (evt) {
        const data = JSON.parse(evt.data);

        if (data.event === "sendToPropertyInspector") {
          if (data.payload.appList) {
            populateAppList(data.payload.appList);
          }
        }

        if (data.event === "didReceiveSettings") {
          settings = data.payload.settings || {};
          updateSelection();
        }
      };

      // Set initial selection
      updateSelection();
    }

    function populateAppList(apps) {
      const select = document.getElementById("app-select");
      // Keep the default option
      select.innerHTML = '<option value="">-- Select App --</option>';

      apps.forEach(function (app) {
        const option = document.createElement("option");
        option.value = app.bundleId;
        option.textContent = app.name;
        select.appendChild(option);
      });

      updateSelection();
      document.getElementById("status").textContent =
        apps.length > 0 ? apps.length + " apps available" : "No apps detected in FineTune";
    }

    function updateSelection() {
      const select = document.getElementById("app-select");
      if (settings.bundleId) {
        select.value = settings.bundleId;
      }
    }

    document.getElementById("app-select").addEventListener("change", function () {
      const bundleId = this.value;
      settings.bundleId = bundleId || undefined;

      if (websocket && websocket.readyState === WebSocket.OPEN) {
        websocket.send(JSON.stringify({
          event: "setSettings",
          context: uuid,
          payload: settings,
        }));
      }
    });
  </script>
</body>
</html>
```

**Step 2: Commit**

```bash
git add com.lvcasx.finetune.sdPlugin/ui/app-selector.html
git commit -m "feat: add property inspector for app selection"
```

---

### Task 17: Placeholder Icons

**Files:**
- Create: `com.lvcasx.finetune.sdPlugin/imgs/plugin-icon.png` (256x256 + @2x 512x512)
- Create: `com.lvcasx.finetune.sdPlugin/imgs/plugin-icon@2x.png`
- Create: `com.lvcasx.finetune.sdPlugin/imgs/category-icon.png` (28x28 + @2x 56x56)
- Create: `com.lvcasx.finetune.sdPlugin/imgs/category-icon@2x.png`
- Create: `com.lvcasx.finetune.sdPlugin/imgs/actions/app-volume.png` (20x20 + @2x 40x40)
- Create: `com.lvcasx.finetune.sdPlugin/imgs/actions/app-volume@2x.png`
- Create: `com.lvcasx.finetune.sdPlugin/imgs/actions/master-volume.png` (20x20 + @2x 40x40)
- Create: `com.lvcasx.finetune.sdPlugin/imgs/actions/master-volume@2x.png`
- Create: `com.lvcasx.finetune.sdPlugin/imgs/actions/audio-levels.png` (20x20 + @2x 40x40)
- Create: `com.lvcasx.finetune.sdPlugin/imgs/actions/audio-levels@2x.png`

**Step 1: Generate placeholder SVG-based icons**

Use simple SVG strings converted to PNG via `sips` or generate minimal placeholder PNGs. For now, create solid-color placeholders. Real icons to be designed later.

```bash
# Create directories
mkdir -p com.lvcasx.finetune.sdPlugin/imgs/actions

# Generate placeholder PNGs using sips (macOS built-in)
# Plugin icon (256x256 and 512x512)
python3 -c "
import struct, zlib
def create_png(w, h, r, g, b):
    def chunk(ctype, data):
        c = ctype + data
        return struct.pack('>I', len(data)) + c + struct.pack('>I', zlib.crc32(c) & 0xffffffff)
    sig = b'\\x89PNG\\r\\n\\x1a\\n'
    ihdr = chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
    raw = b''.join(b'\\x00' + bytes([r,g,b]*w) for _ in range(h))
    idat = chunk(b'IDAT', zlib.compress(raw))
    iend = chunk(b'IEND', b'')
    return sig + ihdr + idat + iend
open('com.lvcasx.finetune.sdPlugin/imgs/plugin-icon.png','wb').write(create_png(256,256,100,100,200))
open('com.lvcasx.finetune.sdPlugin/imgs/plugin-icon@2x.png','wb').write(create_png(512,512,100,100,200))
open('com.lvcasx.finetune.sdPlugin/imgs/category-icon.png','wb').write(create_png(28,28,200,200,200))
open('com.lvcasx.finetune.sdPlugin/imgs/category-icon@2x.png','wb').write(create_png(56,56,200,200,200))
open('com.lvcasx.finetune.sdPlugin/imgs/actions/app-volume.png','wb').write(create_png(20,20,100,200,100))
open('com.lvcasx.finetune.sdPlugin/imgs/actions/app-volume@2x.png','wb').write(create_png(40,40,100,200,100))
open('com.lvcasx.finetune.sdPlugin/imgs/actions/master-volume.png','wb').write(create_png(20,20,200,100,100))
open('com.lvcasx.finetune.sdPlugin/imgs/actions/master-volume@2x.png','wb').write(create_png(40,40,200,100,100))
open('com.lvcasx.finetune.sdPlugin/imgs/actions/audio-levels.png','wb').write(create_png(20,20,100,100,200))
open('com.lvcasx.finetune.sdPlugin/imgs/actions/audio-levels@2x.png','wb').write(create_png(40,40,100,100,200))
"
```

**Step 2: Commit**

```bash
git add com.lvcasx.finetune.sdPlugin/imgs/
git commit -m "feat: add placeholder icons for all actions"
```

---

### Task 18: Build and Test Plugin

**Step 1: Build the plugin**

```bash
npm run build
```

Expected: Compiles successfully, output in `com.lvcasx.finetune.sdPlugin/bin/plugin.js`

**Step 2: Validate with CLI**

```bash
streamdeck validate com.lvcasx.finetune.sdPlugin
```

Expected: No errors

**Step 3: Start in dev mode**

```bash
npm run watch
```

Expected: Plugin loads in Stream Deck app, three actions visible in the FineTune category.

**Step 4: Test with FineTune running**

1. Open FineTune
2. Assign "App Volume" to a dial on Stream Deck+
3. Open Property Inspector, select an app from the dropdown
4. Rotate dial -- volume should change in FineTune
5. Push dial -- app should mute/unmute
6. Touch strip should show app name, icon, volume bar

**Step 5: Commit any fixes**

```bash
git add .
git commit -m "fix: address build/integration issues"
```

---

## Phase 3: Polish (post-MVP)

### Task 19: Debounce state broadcasts
- The 0.5s periodic timer in StreamDeckBridge is wasteful. Replace with proper change detection using `withObservationTracking` on VolumeState.

### Task 20: Design proper icons
- Replace placeholder PNGs with monochromatic white-on-transparent SVGs matching Elgato guidelines.

### Task 21: Handle ApplicationsToMonitor
- Use `streamDeck.system.onApplicationDidLaunch/Terminate` to show/hide FineTune connection status.

### Task 22: Volume mapping
- Use square-law volume mapping (`VolumeMapping.sliderToGain`/`gainToSlider`) for perceptually linear dial rotation.
