import {
  action,
  SingletonAction,
  type WillAppearEvent,
  type WillDisappearEvent,
  type DialRotateEvent,
  type DialDownEvent,
  type TouchTapEvent,
} from "@elgato/streamdeck";
import type { JsonObject } from "@elgato/utils";
import { fineTuneClient } from "../services/finetune-client";
import type { StateMessage } from "../types";

@action({ UUID: "com.lvcasx.finetune.master-volume" })
export class MasterVolumeDial extends SingletonAction<JsonObject> {
  private stateHandler = (state: StateMessage) => this.updateAllInstances(state);
  private connectHandler = () => this.onConnected();
  private disconnectHandler = () => this.onDisconnected();

  override onWillAppear(ev: WillAppearEvent<JsonObject>): void {
    if (!fineTuneClient.isConnected) {
      fineTuneClient.connect();
    }

    fineTuneClient.on("state", this.stateHandler);
    fineTuneClient.on("connected", this.connectHandler);
    fineTuneClient.on("disconnected", this.disconnectHandler);

    const { action: act } = ev;

    if (act.isDial()) {
      act.setFeedbackLayout("layouts/volume-layout.json");
    }

    if (fineTuneClient.lastState) {
      this.updateFeedback(act, fineTuneClient.lastState);
    } else {
      this.showDisconnected(act);
    }
  }

  override onWillDisappear(_ev: WillDisappearEvent<JsonObject>): void {
    fineTuneClient.off("state", this.stateHandler);
    fineTuneClient.off("connected", this.connectHandler);
    fineTuneClient.off("disconnected", this.disconnectHandler);
  }

  override onDialRotate(ev: DialRotateEvent<JsonObject>): void {
    if (!fineTuneClient.isConnected || !fineTuneClient.lastState) return;
    const step = 0.02;
    const current = fineTuneClient.lastState.masterVolume;
    const newVolume = Math.max(0, Math.min(1, current + ev.payload.ticks * step));
    fineTuneClient.send({ type: "setMasterVolume", volume: newVolume });
  }

  override onDialDown(_ev: DialDownEvent<JsonObject>): void {
    if (!fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMasterMute" });
  }

  override onTouchTap(_ev: TouchTapEvent<JsonObject>): void {
    if (!fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMasterMute" });
  }

  private async updateAllInstances(state: StateMessage): Promise<void> {
    for (const act of this.actions) {
      await this.updateFeedback(act, state);
    }
  }

  private async updateFeedback(
    act: { isDial(): boolean; setFeedback?(feedback: Record<string, unknown>): Promise<void> },
    state: StateMessage,
  ): Promise<void> {
    if (act.isDial() && act.setFeedback) {
      await act.setFeedback({
        title: "Master",
        value: state.masterMuted ? "MUTED" : `${Math.round(state.masterVolume * 100)}%`,
        indicator: { value: state.masterMuted ? 0 : Math.round(state.masterVolume * 100) },
      });
    }
  }

  private async showDisconnected(
    act: { isDial(): boolean; setFeedback?(feedback: Record<string, unknown>): Promise<void> },
  ): Promise<void> {
    if (act.isDial() && act.setFeedback) {
      await act.setFeedback({
        title: "Master",
        value: "--",
        indicator: { value: 0 },
      });
    }
  }

  private async onConnected(): Promise<void> {
    // State push from server will trigger updateAllInstances via stateHandler
  }

  private async onDisconnected(): Promise<void> {
    for (const act of this.actions) {
      if (act.isDial()) {
        await act.setFeedback({
          title: "Master",
          value: "--",
          indicator: { value: 0 },
        });
      }
    }
  }
}
