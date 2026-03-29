import streamDeck from "@elgato/streamdeck";
import { AppVolumeDial } from "./actions/app-volume";
import { MasterVolumeDial } from "./actions/master-volume";
import { AudioLevelsDial } from "./actions/audio-levels";
import { fineTuneClient } from "./services/finetune-client";

// Set up logging
streamDeck.logger.setLevel("debug");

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
