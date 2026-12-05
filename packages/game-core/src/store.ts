export type Persistence<State> = { load: () => Promise<State | null>; save: (state: State) => Promise<void> };
export type StoreOptions<State, Command> = {
  reduce: (state: State, command: Command) => State;
  validate: (state: State) => State | null;
  initialReady?: boolean;
  persistence?: Persistence<State>;
  createNew?: () => State;
  prepareLoaded?: (state: State) => State;
  messages: { load: string; save: string; replace: string; busy: string; invalid: string };
};

/** One state owner, one serialized persistence writer, one hydration decision. */
export function createStateStore<State extends object, Command>(initialState: State, options: StoreOptions<State, Command>) {
  let state = initialState;
  let ready = options.initialReady ?? true;
  let saveStatus: "ready" | "saving" | "saved" | "error" = "ready";
  let error = "";
  let bootPromise: Promise<void> | null = null;
  let writes = Promise.resolve();
  let revision = 0;
  let replacing = false;
  const listeners = new Set<() => void>();
  const emit = () => { listeners.forEach(listener => listener()); };
  return {
    getSnapshot: () => state,
    isReady: () => ready,
    getSaveStatus: () => saveStatus,
    getError: () => error,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: (): Promise<void> => {
      if (bootPromise) return bootPromise;
      if (ready) return Promise.resolve();
      if (!options.persistence) throw new Error("No persistence configured");
      bootPromise = (async () => {
        try {
          const loaded = await options.persistence!.load();
          if (loaded) state = options.prepareLoaded?.(loaded) ?? loaded;
          if (!loaded) {
            state = options.createNew?.() ?? state;
            saveStatus = "saving"; emit();
            // Never expose a writable new game until its initial snapshot is
            // committed. Initialization and all later revisions use the SAME
            // write queue; a slow initial save cannot overwrite player actions.
            const initialSnapshot = structuredClone(state);
            writes = writes.then(() => options.persistence!.save(initialSnapshot));
            await writes;
          }
          saveStatus = "saved";
          ready = true; emit();
        } catch (cause) {
          error = `${options.messages.load}${String(cause)}`;
          saveStatus = "error";
          // Do not initialize/persist a new world over an unreadable save.
          ready = false; emit();
          throw cause;
        }
      })();
      return bootPromise;
    },
    dispatch: (command: Command): void => {
      if (!ready || replacing) return;
      const next = options.reduce(state, command);
      if (next === state) return;
      state = next;
      revision++;
      saveStatus = options.persistence ? "saving" : "saved";
      emit();
      if (!options.persistence) return;
      const currentRevision = revision;
      const snapshot = structuredClone(next);
      writes = writes.catch(() => {}).then(async () => {
        await options.persistence!.save(snapshot);
        if (revision === currentRevision) { saveStatus = "saved"; emit(); }
      }).catch(cause => {
        if (revision === currentRevision) {
          error = `${options.messages.save}${String(cause)}`;
          saveStatus = "error"; emit();
        }
      });
    },
    /** Switch worlds only after the single persistence writer commits.
     * On failure, both the live world and previous persisted save remain intact.
     * Dispatch is suspended during the switch to prevent stale queued writes.
     */
    replaceGame: async (candidate: State): Promise<void> => {
      if (!ready || replacing) throw new Error(options.messages.busy);
      const validated = options.validate(options.prepareLoaded?.(candidate) ?? candidate);
      if (!validated) throw new Error(options.messages.invalid);
      replacing = true;
      saveStatus = "saving"; error = ""; emit();
      const snapshot = structuredClone(validated);
      const task = writes.catch(() => {}).then(async () => {
        if (options.persistence) await options.persistence.save(snapshot);
      });
      writes = task;
      try {
        await task;
        state = validated;
        revision++;
        saveStatus = "saved";
        emit();
      } catch (cause) {
        saveStatus = "error";
        error = `${options.messages.replace}${String(cause)}`;
        emit();
        throw cause;
      } finally {
        replacing = false;
      }
    },
    whenSaved: (): Promise<void> => writes,
  };
}

