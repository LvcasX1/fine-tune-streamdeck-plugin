import streamDeck, {
  action,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
  type DialRotateEvent,
  type DialDownEvent,
  type TouchTapEvent,
  type SendToPluginEvent,
} from "@elgato/streamdeck";
import type { JsonValue } from "@elgato/utils";
import { fineTuneClient } from "../services/finetune-client";
import type { AudioLevelsSettings, StateMessage, LevelsMessage } from "../types";

@action({ UUID: "com.lvcasx.finetune.audio-levels" })
export class AudioLevelsDial extends SingletonAction<AudioLevelsSettings> {
  private stateHandler = (state: StateMessage) => this.updateStateForAll(state);
  private levelsHandler = (levels: LevelsMessage) => this.updateLevelsForAll(levels);
  private connectHandler = () => this.onConnected();
  private disconnectHandler = () => this.onDisconnected();
  private activeCount = 0;

  override onWillAppear(ev: WillAppearEvent<AudioLevelsSettings>): void {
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
      ev.action.setFeedbackLayout("layouts/levels-layout.json");
    }

    if (fineTuneClient.lastState) {
      const settings = ev.payload.settings;
      const app = settings.bundleId
        ? fineTuneClient.lastState.apps.find((a) => a.bundleId === settings.bundleId)
        : undefined;
      if (ev.action.isDial()) {
        ev.action.setFeedback({
          title: app?.name ?? "No App",
          value: "0%",
          indicator: { value: 0 },
          ...(app ? { icon: `data:image/png;base64,${app.icon}` } : {}),
        });
      }
    }
  }

  override onWillDisappear(_ev: WillDisappearEvent<AudioLevelsSettings>): void {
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

  override onDialDown(ev: DialDownEvent<AudioLevelsSettings>): void {
    const settings = ev.payload.settings;
    if (!settings.bundleId || !fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMute", bundleId: settings.bundleId });
  }

  override onTouchTap(ev: TouchTapEvent<AudioLevelsSettings>): void {
    const settings = ev.payload.settings;
    if (!settings.bundleId || !fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMute", bundleId: settings.bundleId });
  }

  override onSendToPlugin(ev: SendToPluginEvent<JsonValue, AudioLevelsSettings>): void {
    const payload = ev.payload as Record<string, unknown>;
    if (payload["requestAppList"]) {
      const state = fineTuneClient.lastState;
      const apps = state?.apps.map((a) => ({ bundleId: a.bundleId, name: a.name })) ?? [];
      streamDeck.ui.sendToPropertyInspector({ appList: apps });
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
