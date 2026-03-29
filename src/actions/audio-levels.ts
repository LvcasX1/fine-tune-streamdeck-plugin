import streamDeck, {
  action,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
  type DialRotateEvent,
  type DialDownEvent,
  type TouchTapEvent,
  type SendToPluginEvent,
  type DidReceiveSettingsEvent,
} from "@elgato/streamdeck";
import type { JsonValue } from "@elgato/utils";
import { fineTuneClient } from "../services/finetune-client";
import type { AudioLevelsSettings, StateMessage, LevelsMessage } from "../types";

/**
 * Audio level meter dial for Stream Deck+.
 *
 * Architecture: same patterns as AppVolumeDial —
 * cached settings, synchronous update loops, field-level dedup.
 * Level meter updates are blocked during dial rotation (100ms block)
 * to prevent visual jitter.
 */
@action({ UUID: "com.lvcasx.finetune.audio-levels" })
export class AudioLevelsDial extends SingletonAction<AudioLevelsSettings> {
  private stateHandler = (state: StateMessage) => { this.updateStateForAll(state); };
  private levelsHandler = (levels: LevelsMessage) => { this.updateLevelsForAll(levels); };
  private connectHandler = () => { this.onConnected(); };
  private disconnectHandler = () => { this.showAllDisconnected(); };
  private activeCount = 0;

  /** Cached bundleId per action ID. */
  private settingsCache = new Map<string, string | undefined>();

  /** Last feedback values per action ID for cheap dedup. */
  private lastTitle = new Map<string, string>();
  private lastValue = new Map<string, string>();
  private lastIndicator = new Map<string, number>();

  /** Block level meter updates during dial rotation to prevent jitter. */
  private feedbackBlockedUntil = new Map<string, number>();
  private readonly ROTATION_BLOCK_MS = 150;

  override onWillAppear(ev: WillAppearEvent<AudioLevelsSettings>): void {
    this.settingsCache.set(ev.action.id, ev.payload.settings.bundleId as string | undefined);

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
      ev.action.setFeedbackLayout("layouts/levels-layout.json").catch(() => {});
    }

    if (fineTuneClient.lastState) {
      this.updateStateForSingle(ev.action, fineTuneClient.lastState);
    }
  }

  override onWillDisappear(ev: WillDisappearEvent<AudioLevelsSettings>): void {
    this.settingsCache.delete(ev.action.id);
    this.lastTitle.delete(ev.action.id);
    this.lastValue.delete(ev.action.id);
    this.lastIndicator.delete(ev.action.id);
    this.feedbackBlockedUntil.delete(ev.action.id);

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

  override onDialRotate(ev: DialRotateEvent<AudioLevelsSettings>): void {
    const bundleId = this.settingsCache.get(ev.action.id);
    if (!bundleId || !fineTuneClient.isConnected) return;

    const app = fineTuneClient.lastState?.apps.find((a) => a.bundleId === bundleId);
    if (!app) return;

    // Block level meter updates during rotation
    this.feedbackBlockedUntil.set(ev.action.id, Date.now() + this.ROTATION_BLOCK_MS);

    const step = 0.02;
    const newVolume = Math.max(0, Math.min(1, app.volume + ev.payload.ticks * step));
    fineTuneClient.send({ type: "setVolume", bundleId, volume: newVolume });
  }

  override onDialDown(ev: DialDownEvent<AudioLevelsSettings>): void {
    const bundleId = this.settingsCache.get(ev.action.id);
    if (!bundleId || !fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMute", bundleId });
  }

  override onTouchTap(ev: TouchTapEvent<AudioLevelsSettings>): void {
    const bundleId = this.settingsCache.get(ev.action.id);
    if (!bundleId || !fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMute", bundleId });
  }

  override onDidReceiveSettings(ev: DidReceiveSettingsEvent<AudioLevelsSettings>): void {
    this.settingsCache.set(ev.action.id, ev.payload.settings.bundleId as string | undefined);
    if (fineTuneClient.lastState) {
      this.updateStateForSingle(ev.action, fineTuneClient.lastState);
    }
  }

  override onSendToPlugin(ev: SendToPluginEvent<JsonValue, AudioLevelsSettings>): void {
    const payload = ev.payload as Record<string, unknown>;
    if (payload["requestAppList"]) {
      const state = fineTuneClient.lastState;
      const apps = state?.apps.map((a) => ({ bundleId: a.bundleId, name: a.name })) ?? [];
      streamDeck.ui.sendToPropertyInspector({ appList: apps });
    }
  }

  /** Update title/icon from state events (not levels). */
  private updateStateForAll(state: StateMessage): void {
    for (const act of this.actions) {
      this.updateStateForSingle(act, state);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private updateStateForSingle(act: any, state: StateMessage): void {
    if (!act.isDial()) return;

    const bundleId = this.settingsCache.get(act.id);
    if (!bundleId) {
      if (this.lastTitle.get(act.id) !== "__no_app__") {
        this.lastTitle.set(act.id, "__no_app__");
        act.setFeedback({ title: "No App", value: "0%", indicator: { value: 0 } }).catch(() => {});
      }
      return;
    }

    const app = state.apps.find((a) => a.bundleId === bundleId);
    if (!app) return;

    const title = app.name;
    if (this.lastTitle.get(act.id) === title) return;
    this.lastTitle.set(act.id, title);

    // Only send title + icon (levels update the value/indicator)
    act.setFeedback({
      title,
      icon: `data:image/png;base64,${app.icon}`,
    }).catch(() => {});
  }

  /** Update peak level values from levels events. */
  private updateLevelsForAll(levels: LevelsMessage): void {
    const now = Date.now();
    for (const act of this.actions) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      if (!(act as any).isDial()) continue;

      // Skip if feedback is blocked (during dial rotation)
      const blockedUntil = this.feedbackBlockedUntil.get(act.id);
      if (blockedUntil && now < blockedUntil) continue;

      const bundleId = this.settingsCache.get(act.id);
      if (!bundleId) continue;

      const level = levels.apps[bundleId];
      if (!level) continue;

      const peakPercent = Math.round(level.peak * 100);
      const value = `${peakPercent}%`;
      const indicatorVal = peakPercent;

      // Cheap dedup
      if (this.lastValue.get(act.id) === value && this.lastIndicator.get(act.id) === indicatorVal) continue;
      this.lastValue.set(act.id, value);
      this.lastIndicator.set(act.id, indicatorVal);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (act as any).setFeedback({ value, indicator: { value: indicatorVal } }).catch(() => {});
    }
  }

  private onConnected(): void {
    if (this.activeCount > 0) {
      fineTuneClient.subscribeLevels();
    }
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
