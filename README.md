# FineTune Stream Deck Plugin

Control [FineTune](https://github.com/lvcasx/FineTune) per-app audio mixer with Stream Deck+ dials — per-app volume, master volume, and real-time audio level meters.

> **macOS only** — requires [FineTune](https://github.com/lvcasx/FineTune) and a [Stream Deck+](https://www.elgato.com/stream-deck-plus) (or any Stream Deck with dials/encoders).

## Features

- **App Volume Dial** — Rotate to adjust per-app volume. Push or touch to mute/unmute. Long-touch to reset to 100%.
- **Master Volume Dial** — Control the system default output device volume. Push or touch to mute/unmute.
- **Audio Levels Dial** — Real-time VU meter (~20fps) for any app. Rotate to adjust volume, push to mute.
- **Inactive App Support** — Apps that stop playing audio remain visible with their last known volume/mute state. Changes are persisted and restored when the app plays again.
- **Bidirectional Sync** — Changes made in FineTune's UI are instantly reflected on the Stream Deck and vice versa.

## Requirements

| Requirement       | Version     |
|-------------------|-------------|
| macOS             | 13.0+       |
| Stream Deck app   | 6.6+        |
| Node.js           | 20+         |
| FineTune          | Latest with Stream Deck integration |

## Installation

### From Release (Recommended)

1. Download the latest `.streamDeckPlugin` file from [Releases](../../releases).
2. Double-click the file — Stream Deck will install it automatically.
3. Open FineTune (the plugin connects automatically via WebSocket on `localhost:17320`).

### From Source

1. **Clone the repository:**

   ```bash
   git clone https://github.com/lvcasx/FineTuneStreamDeckPlugin.git
   cd FineTuneStreamDeckPlugin
   ```

2. **Install dependencies:**

   ```bash
   npm install
   ```

3. **Enable Stream Deck developer mode:**

   ```bash
   streamdeck dev
   ```

4. **Link the plugin for development:**

   ```bash
   streamdeck link com.lvcasx.finetune.sdPlugin
   ```

5. **Build:**

   ```bash
   npm run build
   ```

   Or use watch mode for development (auto-rebuilds and restarts the plugin):

   ```bash
   npm run watch
   ```

6. **Open FineTune** — the plugin will connect automatically.

### Uninstall

Remove the plugin from the Stream Deck app via **Preferences > Plugins**, or delete it manually:

```bash
rm -rf ~/Library/Application\ Support/com.elgato.StreamDeck/Plugins/com.lvcasx.finetune.sdPlugin
```

## Usage

### Adding Actions

1. Open the Stream Deck app.
2. Find **FineTune** in the action list on the right sidebar.
3. Drag any of the three actions onto a **dial slot** (bottom row on Stream Deck+):
   - **App Volume** — per-app volume control
   - **Master Volume** — system volume control
   - **Audio Levels** — real-time VU meter

### Configuring App Volume / Audio Levels

1. Click the dial in the Stream Deck app to open its settings.
2. Select an application from the **Application** dropdown.
3. The dropdown is populated live from FineTune — any app that has played audio will appear.

### Controls

| Action         | Rotate         | Push           | Touch          | Long Touch     |
|----------------|----------------|----------------|----------------|----------------|
| App Volume     | Adjust volume  | Toggle mute    | Toggle mute    | Reset to 100%  |
| Master Volume  | Adjust volume  | Toggle mute    | Toggle mute    | —              |
| Audio Levels   | Adjust volume  | Toggle mute    | Toggle mute    | —              |

## Architecture

The plugin uses a two-component architecture:

```
┌─────────────────────┐         WebSocket          ┌──────────────────────┐
│    FineTune.app      │◄──── localhost:17320 ────►│  Stream Deck Plugin  │
│  (Swift / SwiftUI)   │         (JSON)             │  (Node.js / TS)      │
│                      │                            │                      │
│  WebSocketServer     │  state broadcasts ──────►  │  fineTuneClient      │
│  StreamDeckBridge    │  ◄────── commands          │  AppVolumeDial       │
│                      │  levels (30fps) ────────►  │  MasterVolumeDial    │
│                      │                            │  AudioLevelsDial     │
└─────────────────────┘                            └──────────────────────┘
```

- **FineTune** runs a WebSocket server on `localhost:17320` using `Network.framework`.
- The **plugin** connects as a client and receives full state snapshots (app list, volumes, mute states, output devices) and real-time audio levels.
- Commands (set volume, toggle mute, etc.) are sent from the plugin to FineTune.
- Audio levels use a subscription model — only streamed when at least one Audio Levels dial is active.

### Protocol

**Server to Client:**

| Message Type | Description |
|-------------|-------------|
| `state`     | Full state snapshot (apps, master volume, output devices). Sent on connect and on any change. |
| `levels`    | Per-app audio peak levels at ~30fps. Only sent when subscribed. |

**Client to Server:**

| Command               | Description |
|-----------------------|-------------|
| `setVolume`           | Set per-app volume (0.0 – 1.0) |
| `toggleMute`          | Toggle per-app mute |
| `setMasterVolume`     | Set system master volume (0.0 – 1.0) |
| `toggleMasterMute`    | Toggle system master mute |
| `subscribeLevels`     | Start receiving audio level updates |
| `unsubscribeLevels`   | Stop receiving audio level updates |

## Development

### Project Structure

```
FineTuneStreamDeckPlugin/
├── src/
│   ├── plugin.ts                 # Entry point
│   ├── types.ts                  # Protocol type definitions
│   ├── services/
│   │   └── finetune-client.ts    # WebSocket client with auto-reconnect
│   └── actions/
│       ├── app-volume.ts         # App Volume dial action
│       ├── master-volume.ts      # Master Volume dial action
│       └── audio-levels.ts       # Audio Levels dial action
├── com.lvcasx.finetune.sdPlugin/
│   ├── manifest.json             # Plugin manifest
│   ├── bin/                      # Build output (gitignored)
│   ├── imgs/                     # Plugin and action icons
│   ├── layouts/                  # Touch strip layout definitions
│   │   ├── volume-layout.json
│   │   └── levels-layout.json
│   └── ui/
│       └── app-selector.html     # Property inspector
├── package.json
├── tsconfig.json
└── rollup.config.mjs
```

### Build Commands

```bash
npm run build    # One-time production build
npm run watch    # Dev mode with auto-rebuild and plugin restart
```

### Debugging

Plugin logs are written to:

```
~/Library/Application Support/com.elgato.StreamDeck/Plugins/com.lvcasx.finetune.sdPlugin/logs/
```

Enable Stream Deck developer mode for the debug console:

```bash
streamdeck dev
```

### Validation

Before packaging, validate the plugin structure:

```bash
streamdeck validate com.lvcasx.finetune.sdPlugin
```

## Packaging & Distribution

### Building a `.streamDeckPlugin` Package

```bash
npm run build
streamdeck pack com.lvcasx.finetune.sdPlugin -o dist/
```

This creates `dist/com.lvcasx.finetune.streamDeckPlugin` which can be distributed directly — double-clicking it installs the plugin.

### Publishing to the Elgato Marketplace

To publish on the [Elgato Marketplace](https://marketplace.elgato.com):

1. **Register as a Maker** at [maker.elgato.com](https://maker.elgato.com) and sign the Maker Agreement.

2. **Prepare listing assets:**

   | Asset | Size | Format |
   |-------|------|--------|
   | App icon | 288x288 px | PNG |
   | Thumbnail | 1920x960 px | PNG |
   | Gallery images (3+ required) | 1920x960 px | PNG |
   | Description | 250–1,500 chars | Text |

3. **Validate and package:**

   ```bash
   streamdeck validate com.lvcasx.finetune.sdPlugin
   streamdeck pack com.lvcasx.finetune.sdPlugin -o dist/
   ```

4. **Submit** via [Maker Console](https://maker.elgato.com): Create product > Upload `.streamDeckPlugin` > Fill details > Submit.

5. **Review** takes 4–10 business days. Communication via `maker@elgato.com`.

See the [Elgato distribution docs](https://docs.elgato.com/streamdeck/sdk/introduction/distribution) and [plugin guidelines](https://docs.elgato.com/guidelines/stream-deck/plugins) for full requirements.

## License

MIT
