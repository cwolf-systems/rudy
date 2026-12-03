/** Where a command writes, and the folder it keeps its work in. The executable passes the
 * process's streams and RUDY_HOME; tests pass buffers and a temporary folder. */
export interface Io {
  out(text: string): void;
  err(text: string): void;
  /** Whether progress may be drawn on the error stream. */
  interactive: boolean;
  /** rudy's home folder (RUDY_HOME); work folders live in its `work` subfolder. */
  home: string;
}

/** A command line that cannot be run as written: exit code 2, with a pointer to the help. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UsageError';
  }
}
