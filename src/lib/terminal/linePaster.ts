/**
 * Pastes typed into a tab a line at a time, with a wait between the lines, for devices that drop what comes faster
 * than they take it (a switch's console, a serial line). PageHost gives it each paste; with no wait, the paste goes in
 * one piece.
 *
 * A slow paste can outlive its session, and Enter in a tab whose session has ended connects it again: the lines left
 * would then be typed into the new one, its password prompt first. So a paste ends with the session it was made in.
 */

/** A paste's lines, each with its own line break (CR LF, CR or LF) */
export function pastedLines(text: string): string[] {
  return text.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+/g) ?? [];
}

export class LinePaster {
  /** The paste being typed and those waiting behind it, so that two are never mixed */
  private last: Promise<void> = Promise.resolve();
  /** Counts the stops: a paste from before the latest one goes no further */
  private stops = 0;

  /**
   * @param type types text into the terminal as a paste
   * @param session the session connected in the tab now, or null when there's none
   */
  constructor(
    private readonly type: (text: string) => void,
    private readonly session: () => number | null,
  ) {}

  /**
   * Type a paste, after any still being typed
   * @param lineDelay milliseconds to wait between its lines; 0 for none
   */
  paste(text: string, lineDelay: number): void {
    const session = this.session();
    const stops = this.stops;
    // with no session, it's for the tab itself (the username it asks for, Enter to reconnect), which takes it whole
    const pieces = lineDelay > 0 && session !== null ? pastedLines(text) : [text];
    this.last = this.last.then(async () => {
      for (const [i, piece] of pieces.entries()) {
        if (i > 0) await new Promise((resolve) => setTimeout(resolve, lineDelay));
        if (this.stops !== stops || this.session() !== session) return;
        this.type(piece);
      }
    });
  }

  /** Type no more of the pastes given so far: Ctrl+C in the terminal, or the tab closed */
  stop(): void {
    this.stops++;
  }
}
