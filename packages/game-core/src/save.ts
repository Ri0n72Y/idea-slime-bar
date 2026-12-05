export type SaveEnvelope<State> = { contentId: string; version: number; game: State };

/** Untagged legacy records are accepted only by an explicit content adapter. */
export function readSaveHeader(value: unknown, contentId: string, acceptLegacy: boolean):
  { version: number; game: unknown } | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (Object.hasOwn(record, "contentId") ? record.contentId !== contentId : !acceptLegacy) return null;
  if (typeof record.version !== "number" || !Number.isSafeInteger(record.version) || record.version < 1 ||
      !Object.hasOwn(record, "game")) return null;
  return { version: record.version, game: record.game };
}

export function createSaveEnvelope<State>(contentId: string, version: number, game: State): SaveEnvelope<State> {
  return { contentId, version, game: structuredClone(game) };
}
