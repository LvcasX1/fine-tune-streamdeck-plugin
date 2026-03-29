import streamDeck, {
  action,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
  type DialRotateEvent,
  type DialDownEvent,
  type TouchTapEvent,
  type DidReceiveSettingsEvent,
  type SendToPluginEvent,
} from "@elgato/streamdeck";
import type { JsonValue } from "@elgato/utils";
import { fineTuneClient } from "../services/finetune-client";
import type { AppVolumeSettings, StateMessage, AppState } from "../types";

@action({ UUID: "com.lvcasx.finetune.app-volume" })
export class AppVolumeDial extends SingletonAction<AppVolumeSettings> {
  private stateHandler = (state: StateMessage) => this.updateAllInstances(state);
  private connectHandler = () => this.onConnected();
  private disconnectHandler = () => this.onDisconnected();

  override onWillAppear(ev: WillAppearEvent<AppVolumeSettings>): void {
    if (!fineTuneClient.isConnected) {
      fineTuneClient.connect();
    }

    fineTuneClient.on("state", this.stateHandler);
    fineTuneClient.on("connected", this.connectHandler);
    fineTuneClient.on("disconnected", this.disconnectHandler);

    if (ev.action.isDial()) {
      ev.action.setFeedbackLayout("layouts/volume-layout.json");
    }

    // Show current state if we already have it
    if (fineTuneClient.lastState) {
      this.updateSingleInstance(ev, fineTuneClient.lastState);
    } else {
      this.showDisconnected(ev);
    }
  }

  override onWillDisappear(_ev: WillDisappearEvent<AppVolumeSettings>): void {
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

  override onDialDown(ev: DialDownEvent<AppVolumeSettings>): void {
    const settings = ev.payload.settings;
    if (!settings.bundleId || !fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMute", bundleId: settings.bundleId });
  }

  override onTouchTap(ev: TouchTapEvent<AppVolumeSettings>): void {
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

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<AppVolumeSettings>): void {
    if (fineTuneClient.lastState) {
      this.updateSingleInstance(ev, fineTuneClient.lastState);
    }
  }

  override onSendToPlugin(ev: SendToPluginEvent<JsonValue, AppVolumeSettings>): void {
    // Property inspector requests the app list
    const payload = ev.payload as Record<string, unknown>;
    if (payload["requestAppList"]) {
      const state = fineTuneClient.lastState;
      const apps = state?.apps.map((a) => ({ bundleId: a.bundleId, name: a.name })) ?? [];
      streamDeck.ui.sendToPropertyInspector({ appList: apps });
    }
  }

  private findApp(bundleId: string): AppState | undefined {
    return fineTuneClient.lastState?.apps.find((a) => a.bundleId === bundleId);
  }

  private async updateAllInstances(state: StateMessage): Promise<void> {
    for (const act of this.actions) {
      const settings = await act.getSettings<AppVolumeSettings>();
      if (!settings.bundleId) continue;

      const app = state.apps.find((a) => a.bundleId === settings.bundleId);
      if (act.isDial()) {
        if (app) {
          await act.setFeedback({
            title: app.name,
            value: app.isMuted ? "MUTED" : `${Math.round(app.volume * 100)}%`,
            indicator: { value: app.isMuted ? 0 : Math.round(app.volume * 100) },
            icon: `data:image/png;base64,${app.icon}`,
          });
        } else {
          await act.setFeedback({
            title: settings.bundleId,
            value: "N/A",
            indicator: { value: 0 },
          });
        }
      }
    }
  }

  private async updateSingleInstance(
    ev: WillAppearEvent<AppVolumeSettings> | DidReceiveSettingsEvent<AppVolumeSettings>,
    state: StateMessage,
  ): Promise<void> {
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

  private async showDisconnected(ev: WillAppearEvent<AppVolumeSettings>): Promise<void> {
    if (ev.action.isDial()) {
      await ev.action.setFeedback({
        title: "Disconnected",
        value: "--",
        indicator: { value: 0 },
      });
    }
  }

  private async onConnected(): Promise<void> {
    // State will be pushed automatically after connection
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
