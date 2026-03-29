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

/** Master volume encoder icon (72x72 speaker+star, white on transparent). */
const MASTER_ICON = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEgAAABICAYAAABV7bNHAAAAAXNSR0IArs4c6QAAADhlWElmTU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAAqACAAQAAAABAAAASKADAAQAAAABAAAASAAAAACz+WTVAAADHUlEQVR4Ae2aMWsUQRTHc6JpUtjYxCCIiE0KIQpioYg2KQSxE4s0aqzFxq8QUAgIgoWNiApi5XcQm7QpxAgW0UIr0UJF19+L+5JJvNk7d2d2ZvA9+GfmZnbfvPfL3Lu93ZuYMDMCRsAIGAEjYASMgBEwAkbACBgBI2AEjIARMAI9EKiqahLd72Gp8pYAzDR6iaryoo8cMUxOovcCRyzycmW5h8ci+iZg1MrKIFK0wNioNwrFbSMtWY5bYGzWGxeM9svJJEKkQNhWbxSK20ZYtgyXQPir3rhgtJ97NrvbBigJtj23pPN2lRRsilhb76BQwbIRp/G1Hw3Q+mAw+BDKdwg/ElQri/gWe0tAz9AdYH1sFVwOJwmgyPYZ/9dS55rDDroJhNdIiv4RdBGdQmpL7KRb+qKYNtTuGZYwvs+hdWeNq8OOy3rMCb5T15ckTg8ghbTiOy7b8U5UnJObEuSwo+g5Ot90XMy55DWI+tI6hphg1LddKCoJT2uAPGB02AApCU9rgDxgdNgAKQlPmzWgHD7mPdxGDxN8EPOthHO5UNSnH8kuFLPcQYA5C7hXSG6FiN370/T/N4f7QTdIW76sygWjfFm9gE4jNfmy+kBfFNMGeX81O/nC9JUmIMwfbJqXuXGOafKR41tsjYCX0KExds48AB6ivTuTlDGZY3x+51wvr1k8lMlzs+PoGNKaM1YOHD+DxN6hM3qS9OsxmmpGx3ttZeUQ1jVoYlip4/hJe7vWr3qs86df8iLdFRDnv0BzSMqF3J10TebyNP6DvTw4ZJ25ercMawRcvkbEUR89438KPRpGph6Tual8CREZAUb58QJ+Z9EqGmVyzGzukIL+/IWEF9DXUWSceTl2oQ2kXm93EuQiQd5Fkxrsv95yxcdhzr1c+9hDq7pEfx8S+4Seoh+OvtN/zHpvaPM1EtxWl0JFit9lpLYcym8SP2SxWZdCBYDPE0pH+qH8JvNDEht1KWQA+FwThfSZ7EKRWiA14XrIZPAldSeoJQMUNIstZ0+2utYzAkbACBgBI2AEjIARMAJGwAgYASNgBP5PAr8BO0qBeEVD+moAAAAASUVORK5CYII=";

/**
 * Master (output device) volume control dial for Stream Deck+.
 *
 * Architecture: same patterns as AppVolumeDial —
 * synchronous update loop, field-level dedup, fire-and-forget setFeedback.
 * No settings cache needed since master volume has no per-action config.
 */
@action({ UUID: "com.lvcasx.finetune.master-volume" })
export class MasterVolumeDial extends SingletonAction<JsonObject> {
  private stateHandler = (state: StateMessage) => { this.updateAllInstances(state); };
  private connectHandler = () => { /* State push will trigger update */ };
  private disconnectHandler = () => { this.showAllDisconnected(); };

  /** Last feedback values per action ID for cheap dedup. */
  private lastValue = new Map<string, string>();
  private lastIndicator = new Map<string, number>();
  /** Track whether icon has been sent per action ID (only needs to be sent once). */
  private iconSent = new Set<string>();

  override onWillAppear(ev: WillAppearEvent<JsonObject>): void {
    if (!fineTuneClient.isConnected) {
      fineTuneClient.connect();
    }

    fineTuneClient.on("state", this.stateHandler);
    fineTuneClient.on("connected", this.connectHandler);
    fineTuneClient.on("disconnected", this.disconnectHandler);

    if (ev.action.isDial()) {
      ev.action.setFeedbackLayout("layouts/volume-layout.json").catch(() => {});
      // Send the master icon to the touchscreen once
      ev.action.setFeedback({ icon: MASTER_ICON }).catch(() => {});
      this.iconSent.add(ev.action.id);
    }

    if (fineTuneClient.lastState) {
      this.updateSingleAction(ev.action, fineTuneClient.lastState);
    } else {
      this.showDisconnected(ev.action);
    }
  }

  override onWillDisappear(ev: WillDisappearEvent<JsonObject>): void {
    this.lastValue.delete(ev.action.id);
    this.lastIndicator.delete(ev.action.id);
    this.iconSent.delete(ev.action.id);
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

    // Optimistic UI update
    if (ev.action.isDial()) {
      const value = `${Math.round(newVolume * 100)}%`;
      const indicatorVal = Math.round(newVolume * 100);
      this.lastValue.set(ev.action.id, value);
      this.lastIndicator.set(ev.action.id, indicatorVal);
      ev.action.setFeedback({
        value,
        indicator: { value: indicatorVal },
      }).catch(() => {});
    }
  }

  override onDialDown(_ev: DialDownEvent<JsonObject>): void {
    if (!fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMasterMute" });
  }

  override onTouchTap(_ev: TouchTapEvent<JsonObject>): void {
    if (!fineTuneClient.isConnected) return;
    fineTuneClient.send({ type: "toggleMasterMute" });
  }

  private updateAllInstances(state: StateMessage): void {
    for (const act of this.actions) {
      this.updateSingleAction(act, state);
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private updateSingleAction(act: any, state: StateMessage): void {
    if (!act.isDial()) return;

    const value = state.masterMuted ? "MUTED" : `${Math.round(state.masterVolume * 100)}%`;
    const indicatorVal = state.masterMuted ? 0 : Math.round(state.masterVolume * 100);

    const valueChanged = this.lastValue.get(act.id) !== value;
    const indicatorChanged = this.lastIndicator.get(act.id) !== indicatorVal;

    if (!valueChanged && !indicatorChanged) return;

    this.lastValue.set(act.id, value);
    this.lastIndicator.set(act.id, indicatorVal);

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const feedback: any = { title: "Master" };
    if (valueChanged) feedback.value = value;
    if (indicatorChanged) feedback.indicator = { value: indicatorVal };

    act.setFeedback(feedback).catch(() => {});
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private showDisconnected(act: any): void {
    if (!act.isDial()) return;
    this.lastValue.set(act.id, "--");
    this.lastIndicator.set(act.id, 0);
    act.setFeedback({ title: "Master", value: "--", indicator: { value: 0 } }).catch(() => {});
  }

  private showAllDisconnected(): void {
    for (const act of this.actions) {
      this.showDisconnected(act);
    }
  }
}
