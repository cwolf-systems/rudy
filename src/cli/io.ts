/** Where a command writes. The executable passes the process's streams; tests pass buffers. */
export interface Io {
  out(text: string): void;
  err(text: string): void;
  /** Whether progress may be drawn on the error stream. */
  interactive: boolean;
}
