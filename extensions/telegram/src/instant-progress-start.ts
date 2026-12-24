// Fork: shows the progress message, and with it the Stop button, once a run has really started
// instead of at its first tool. Core reports the start (onRunProgressStart); the short wait keeps
// quick replies from flashing a message that is deleted right away. Delete when upstream shows
// progress from the start of a run.
export const INSTANT_PROGRESS_DELAY_MS = 1_000;

/** The default label until the run reports any work. */
export const INSTANT_PROGRESS_LABEL = "Thinking…";

export function createInstantProgressStart(start: () => Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let starting = false;
  let startOnly = false;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    starting = false;
  };
  return {
    arm() {
      cancel();
      timer = setTimeout(() => {
        timer = undefined;
        starting = true;
        void start().finally(() => {
          starting = false;
        });
      }, INSTANT_PROGRESS_DELAY_MS);
      timer.unref?.();
    },
    cancel,
    /** For a new turn: its message has not been drawn yet. */
    reset() {
      cancel();
      startOnly = false;
    },
    /**
     * Called on every draw: whether this one only says that the run started. The caller then
     * reports it as not shown, so the first work draws again even when its text is hidden.
     */
    drawsStart(bare: boolean) {
      startOnly = starting && bare;
      starting = false;
      return startOnly;
    },
    /** The message never got past the start, so it records nothing worth keeping. */
    get startOnly() {
      return startOnly;
    },
  };
}
