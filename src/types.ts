import type { JsonValue } from "@elgato/utils";

// Types matching the FineTune WebSocket protocol

export interface AppState {
  bundleId: string;
  name: string;
  icon: string; // base64-encoded PNG
  volume: number; // 0.0-1.0
  isMuted: boolean;
  boost: number;
  outputDeviceUID: string | null;
  isActive: boolean;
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
  [key: string]: JsonValue;
}

export interface AudioLevelsSettings {
  bundleId?: string;
  [key: string]: JsonValue;
}
