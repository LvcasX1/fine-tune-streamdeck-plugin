# FineTune Stream Deck+ Plugin - Design Document

**Date**: 2026-03-29
**Status**: Approved

## Overview

A Stream Deck+ plugin for the FineTune macOS per-app audio mixer. Users assign dials to specific apps and control volume/mute with physical knobs, with real-time visual feedback on the touch strip.

## Architecture

Two components:

1. **WebSocket Server** (added to FineTune, Swift) - Runs on `localhost:17320`, broadcasts audio state, accepts commands. Uses `Network.framework` (zero new dependencies).
2. **Stream Deck Plugin** (Node.js, SDK v2) - Connects to FineTune's WebSocket. Provides three encoder actions for Stream Deck+.

```
┌─────────────────┐     WebSocket      ┌──────────────────────┐
│  Stream Deck+   │◄──────────────────►│      FineTune        │
│  Plugin (Node)  │   localhost:17320  │  (macOS app + WS     │
│                 │                    │   server)             │
│  - App Volume   │  ◄── state pushes  │  - AudioMixerManager │
│  - Master Vol   │  ──► commands      │  - PerAppAudioCtrl   │
│  - VU Meters    │                    │  - CoreAudio engine   │
└─────────────────┘                    └──────────────────────┘
```

## WebSocket Protocol

JSON-based, message-oriented. All messages have a `type` field.

### Server → Client

**`state`** - Full state snapshot. Sent on connect + whenever app list, volume, mute, or device changes.

```json
{
  "type": "state",
  "apps": [
    {
      "bundleId": "com.spotify.client",
      "name": "Spotify",
      "icon": "<base64-encoded-32x32-png>",
      "volume": 0.75,
      "isMuted": false,
      "outputDeviceId": "BuiltInSpeakerDevice"
    }
  ],
  "masterVolume": 0.85,
  "masterMuted": false,
  "outputDevices": [
    { "id": "BuiltInSpeakerDevice", "name": "MacBook Pro Speakers" }
  ]
}
```

**`levels`** - Audio levels at ~10fps. Only sent when client has subscribed.

```json
{
  "type": "levels",
  "apps": {
    "com.spotify.client": { "peak": 0.82, "rms": 0.45 }
  }
}
```

### Client → Server

| Message | Fields | Description |
|---|---|---|
| `setVolume` | `bundleId`, `volume` (0.0-1.0) | Set app volume |
| `toggleMute` | `bundleId` | Toggle app mute |
| `setMasterVolume` | `volume` (0.0-1.0) | Set master volume |
| `toggleMasterMute` | _(none)_ | Toggle master mute |
| `subscribeLevels` | _(none)_ | Start receiving levels at ~10fps |
| `unsubscribeLevels` | _(none)_ | Stop receiving levels |

### Connection Flow

1. Plugin connects to `ws://localhost:17320`
2. Server sends `state` with full current state
3. Server pushes `state` on any change
4. Client optionally sends `subscribeLevels`
5. Client sends commands as needed

## Stream Deck+ Actions

### Action 1: App Volume Dial (`com.lvcasx.finetune.app-volume`)

- **Controller**: Encoder
- **Layout**: Custom (icon left, volume % right, volume bar bottom)
- **Dial rotate**: Volume +/- 2% steps
- **Dial push**: Toggle mute
- **Touch tap**: Toggle mute
- **Long touch**: Reset volume to 100%
- **Property Inspector**: Dropdown to select app (from FineTune's app list)

### Action 2: Master Volume Dial (`com.lvcasx.finetune.master-volume`)

- **Controller**: Encoder
- **Layout**: Custom (speaker icon, volume %, volume bar)
- **Dial rotate**: Master volume +/- 2% steps
- **Dial push**: Toggle master mute
- **Touch tap**: Toggle master mute
- **No property inspector** (always controls master)

### Action 3: Audio Level Meter (`com.lvcasx.finetune.audio-levels`)

- **Controller**: Encoder
- **Layout**: Custom (icon, real-time VU bar with peak + RMS)
- **Dial rotate**: Volume +/- 2% steps
- **Dial push**: Toggle mute
- **Touch tap**: Cycle peak/RMS display
- **Property Inspector**: Dropdown to select app
- **Update rate**: ~10fps

## Property Inspector

Shared HTML for App Volume + Audio Level Meter actions.

- Dropdown populated from FineTune's live app list
- Selected app stored as `{ "bundleId": "com.spotify.client" }`
- Communicates via `$SD.onDidReceiveSettings` / `$SD.sendToPlugin`

## Connection Management

- Single shared WebSocket connection (not per-action)
- Auto-reconnect with exponential backoff: 1s → 2s → 4s → 8s → max 15s
- On disconnect: all dials show "Disconnected" (greyed out)
- On reconnect: full state re-synced (server sends `state`)
- Levels subscription: subscribe when >=1 Audio Level Meter active, unsubscribe when 0

## Error States

| State | Display |
|---|---|
| FineTune not running | "Not Running" + grey bar |
| App not found | "App Not Running" + dimmed icon |
| WebSocket error | "Disconnected" + alert icon |
| Muted / volume 0 | Red bar + mute overlay |

## File Structure

### Plugin

```
com.lvcasx.finetune.sdPlugin/
├── bin/
├── imgs/
│   ├── plugin-icon.png
│   ├── category-icon.png
│   ├── actions/
│   │   ├── app-volume.png
│   │   ├── master-volume.png
│   │   └── audio-levels.png
│   └── encoder/
│       ├── volume-dial.png
│       └── levels-dial.png
├── layouts/
│   ├── volume-layout.json
│   └── levels-layout.json
├── ui/
│   └── app-selector.html
└── manifest.json

src/
├── plugin.ts
├── actions/
│   ├── app-volume.ts
│   ├── master-volume.ts
│   └── audio-levels.ts
├── services/
│   └── finetune-client.ts
└── types.ts
```

### FineTune Addition

New files inside the FineTune project:
- `WebSocketServer.swift` - Network.framework WebSocket server
- `StreamDeckBridge.swift` - Translates between audio state and WS protocol

## Technology Choices

| Component | Choice | Rationale |
|---|---|---|
| SD SDK | v2 (Node.js) | Official, best documented, most community support |
| WS Server | Network.framework | Zero dependencies, native macOS, already entitled |
| WS Port | 17320 (fixed) | Simple, deterministic, no port file needed |
| Protocol | JSON over WebSocket | Simple, debuggable, matches SD plugin's JS runtime |
| Auth | None (localhost only) | Bound to 127.0.0.1, not exposed to network |

## Platform

- **macOS only** (FineTune is macOS-only)
- Minimum macOS 13 (FineTune requirement)
- Node.js 20 (SD SDK v2 requirement)
- Stream Deck 6.6+ (encoder support)
