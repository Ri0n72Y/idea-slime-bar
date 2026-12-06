import { createStateStore, type Persistence } from "../../../game-core/src/index.ts";
import { applyCommand, newGame, newOpeningGame, enableCurrentProcessing, type Command, type GameState } from "./game.ts";
import { loadGame, saveGame, validateSave, CONTENT_ID } from "./save.ts";
import { createWorldSeed } from "./worldSeed.ts";
import { enableSpatialWorld } from "./spatial.ts";

export function createGameStore(initialState: GameState = newGame(), options: {
  initialReady?: boolean; persistence?: Persistence<GameState>; createNew?: () => GameState;
  prepareLoaded?: (state: GameState) => GameState;
} = {}) {
  return createStateStore<GameState, Command>(initialState, {
    ...options,
    reduce: applyCommand,
    validate: game => validateSave({ contentId: CONTENT_ID, version: game.schemaVersion, game }),
    messages: {
      load: "存档读取失败：", save: "存档写入失败：", replace: "存档切换失败：",
      busy: "存档正在处理，请稍后再试", invalid: "新存档未通过校验",
    },
  });
}

export const gameStore = createGameStore(enableSpatialWorld(newOpeningGame()), {
  createNew: () => enableSpatialWorld(newOpeningGame(createWorldSeed())),
  prepareLoaded: state => enableSpatialWorld(enableCurrentProcessing(state)),
  initialReady: false,
  persistence: { load: loadGame, save: saveGame },
});