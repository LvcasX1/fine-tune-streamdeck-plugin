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

/**
 * Per-app volume control dial for Stream Deck+.
 *
 * Architecture notes (based on Wave Link analysis):
 * - Settings (bundleId) cached in memory — never read async in update loops
 * - Feedback dedup uses cheap field comparison, not JSON.stringify
 * - All setFeedback calls are fire-and-forget (.catch(() => {}))
 * - Throttling is handled at the client layer (finetune-client.ts)
 * - Inactive apps show last-known state dimmed; dial rotation persists changes for next launch
 */
@action({ UUID: "com.lvcasx.finetune.app-volume" })
export class AppVolumeDial extends SingletonAction<AppVolumeSettings> {
  private stateHandler = (state: StateMessage) => { this.updateAllInstances(state); };
  private connectHandler = () => { /* State push will trigger update */ };
  private disconnectHandler = () => { this.showAllDisconnected(); };

  /** Cached bundleId per action ID — avoids async getSettings() in update loops. */
  private settingsCache = new Map<string, string | undefined>();

  /** Last known app state per bundleId — survives app going inactive. */
  private appStateCache = new Map<string, AppState>();

  /** Last feedback values per action ID for cheap dedup. */
  private lastTitle = new Map<string, string>();
  private lastValue = new Map<string, string>();
  private lastIndicator = new Map<string, number>();
  private lastIcon = new Map<string, string>();

  override onWillAppear(ev: WillAppearEvent<AppVolumeSettings>): void {
    // Cache settings synchronously from the event payload
    this.settingsCache.set(ev.action.id, ev.payload.settings.bundleId as string | undefined);

    if (!fineTuneClient.isConnected) {
      fineTuneClient.connect();
    }

    fineTuneClient.on("state", this.stateHandler);
    fineTuneClient.on("connected", this.connectHandler);
    fineTuneClient.on("disconnected", this.disconnectHandler);

    if (ev.action.isDial()) {
      ev.action.setFeedbackLayout("layouts/volume-layout.json").catch(() => {});
    }

    if (fineTuneClient.lastState) {
      this.updateSingleAction(ev.action, fineTuneClient.lastState);
    } else {
      this.showDisconnected(ev.action);
    }
  }

  override onWillDisappear(ev: WillDisappearEvent<AppVolumeSettings>): void {
    this.settingsCache.delete(ev.action.id);
    this.lastTitle.delete(ev.action.id);
    this.lastValue.delete(ev.action.id);
    this.lastIndicator.delete(ev.action.id);
    this.lastIcon.delete(ev.action.id);
    fineTuneClient.off("state", this.stateHandler);
    fineTuneClient.off("connected", this.connectHandler);
    fineTuneClient.off("disconnected", this.disconnectHandler);
  }

  override onDialRotate(ev: DialRotateEvent<AppVolumeSettings>): void {
    const bundleId = this.settingsCache.get(ev.action.id);
    if (!bundleId || !fineTuneClient.isConnected) return;

    // Use live app state or cached state (for inactive apps)
    const app = this.getAppState(bundleId);
    if (!app) return;

    const step = 0.02; // 2% per tick
    const newVolume = Math.max(0, Math.min(1, app.volume + ev.payload.ticks * step));
    fineTuneClient.send({ type: "setVolume", bundleId, volume: newVolume });

    // Update the cache with new volume for immediate feedback
    this.appStateCache.set(bundleId, { ...app, volume: newVolume });

    // Optimistic UI update — show the new volume immediately without waiting for server echo
    if (ev.action.isDial()) {
      const value = app.isActive
        ? `${Math.round(newVolume * 100)}%`
        : `${Math.round(newVolume * 100)}% (Off)`;
      const indicatorVal = Math.round(newVolume * 100);
      this.lastValue.set(ev.action.id, value);
      this.lastIndicator.set(ev.action.id, indicatorVal);
      ev.action.setFeedback({
        value,
        indicator: { value: indicatorVal },
      }).catch(() => {});
    }
  }

  override onDialDown(ev: DialDownEvent<AppVolumeSettings>): void {
    const bundleId = this.settingsCache.get(ev.action.id);
    if (!bundleId || !fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMute", bundleId });
  }

  override onTouchTap(ev: TouchTapEvent<AppVolumeSettings>): void {
    const bundleId = this.settingsCache.get(ev.action.id);
    if (!bundleId || !fineTuneClient.isConnected) return;

    if (ev.payload.hold) {
      fineTuneClient.send({ type: "setVolume", bundleId, volume: 1.0 });
    } else {
      fineTuneClient.send({ type: "toggleMute", bundleId });
    }
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<AppVolumeSettings>): void {
    // Update cached settings
    this.settingsCache.set(ev.action.id, ev.payload.settings.bundleId as string | undefined);

    if (fineTuneClient.lastState) {
      this.updateSingleAction(ev.action, fineTuneClient.lastState);
    }
  }

  override onSendToPlugin(ev: SendToPluginEvent<JsonValue, AppVolumeSettings>): void {
    const payload = ev.payload as Record<string, unknown>;
    if (payload["requestAppList"]) {
      const state = fineTuneClient.lastState;
      const apps = state?.apps.map((a) => ({ bundleId: a.bundleId, name: a.name })) ?? [];
      streamDeck.ui.sendToPropertyInspector({ appList: apps });
    }
  }

  /** Get app state from current broadcast or cached state. */
  private getAppState(bundleId: string): AppState | undefined {
    // Prefer live state from current broadcast
    const live = fineTuneClient.lastState?.apps.find((a) => a.bundleId === bundleId);
    if (live) return live;
    // Fall back to cached state (app went inactive)
    return this.appStateCache.get(bundleId);
  }

  /** Synchronous update of all visible action instances. No async calls. */
  private updateAllInstances(state: StateMessage): void {
    // Update app state cache for all apps in the broadcast
    for (const app of state.apps) {
      this.appStateCache.set(app.bundleId, app);
    }

    for (const act of this.actions) {
      this.updateSingleAction(act, state);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private updateSingleAction(act: any, state: StateMessage): void {
    if (!act.isDial()) return;

    const bundleId = this.settingsCache.get(act.id);
    if (!bundleId) {
      // No app selected — show placeholder only if not already showing it
      if (this.lastTitle.get(act.id) !== "__no_app__") {
        this.lastTitle.set(act.id, "__no_app__");
        act.setFeedback({ title: "No App", value: "--", indicator: { value: 0 } }).catch(() => {});
      }
      return;
    }

    // Try live state first, then cached state
    const liveApp = state.apps.find((a) => a.bundleId === bundleId);
    const app = liveApp ?? this.appStateCache.get(bundleId);

    if (!app) {
      if (this.lastTitle.get(act.id) !== "__not_running__") {
        this.lastTitle.set(act.id, "__not_running__");
        act.setFeedback({ title: "Not Running", value: "--", indicator: { value: 0 } }).catch(() => {});
      }
      return;
    }

    // If live app is missing but cached exists, mark as inactive
    const isActive = liveApp?.isActive ?? false;

    // Cheap field-level dedup — compare individual values, not JSON.stringify
    const title = app.name;
    const value = app.isMuted
      ? "MUTED"
      : isActive
        ? `${Math.round(app.volume * 100)}%`
        : `${Math.round(app.volume * 100)}% (Off)`;
    const indicatorVal = app.isMuted ? 0 : Math.round(app.volume * 100);

    const titleChanged = this.lastTitle.get(act.id) !== title;
    const valueChanged = this.lastValue.get(act.id) !== value;
    const indicatorChanged = this.lastIndicator.get(act.id) !== indicatorVal;

    if (!titleChanged && !valueChanged && !indicatorChanged) return;

    this.lastTitle.set(act.id, title);
    this.lastValue.set(act.id, value);
    this.lastIndicator.set(act.id, indicatorVal);

    // Build partial feedback — only include fields that changed (plus icon on first/title change)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const feedback: any = {};
    if (titleChanged) {
      feedback.title = title;
      feedback.icon = `data:image/png;base64,${app.icon}`;
    }
    if (valueChanged) feedback.value = value;
    if (indicatorChanged) feedback.indicator = { value: indicatorVal };

    act.setFeedback(feedback).catch(() => {});
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private showDisconnected(act: any): void {
    if (!act.isDial()) return;
    this.lastTitle.set(act.id, "__disconnected__");
    this.lastValue.set(act.id, "--");
    this.lastIndicator.set(act.id, 0);
    act.setFeedback({ title: "Disconnected", value: "--", indicator: { value: 0 } }).catch(() => {});
  }

  private showAllDisconnected(): void {
    for (const act of this.actions) {
      this.showDisconnected(act);
    }
  }
}
