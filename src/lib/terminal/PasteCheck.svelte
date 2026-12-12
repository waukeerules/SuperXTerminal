<!--
  The Paste window, as SuperXPuTTY's dlgPasteCheck: "Paste n lines into session?", the text in an editor with
  line numbers (Monaco, ScriptBox.svelte), and Paste (Enter, or Cmd+Enter from the text) and Cancel (Esc). What's in the editor when Paste is pressed
  is what's typed. Under it, this paste's lines can be slowed down, and the window told not to ask again.

  The editor takes a moment to load, which showed as a flicker each time, so the window is made ahead of the first
  paste and kept, hidden, for the next.
-->
<script lang="ts">
  import { onMount, tick, untrack } from "svelte";
  import { MOD } from "../platform";
  import ScriptBox from "../scripting/ScriptBox.svelte";
  import { lineDelay, MAX_LINE_DELAY, pasteLineCount, pasting, pasteThreshold } from "./pasting.svelte";
  import { setPrefs } from "./prefs";

  /** The wait offered when Settings > Terminal has none, in milliseconds */
  const USUAL_DELAY = 5;
  /** How long after the app starts the window is made ready, in milliseconds: not while its tabs are opening */
  const READY_AFTER = 1500;

  let text = $state("");
  let box: ScriptBox | undefined = $state();
  let pasteButton: HTMLButtonElement | undefined = $state();
  let cancelButton: HTMLButtonElement | undefined = $state();
  /** Don't ask again: Settings > Terminal's Check pastes is turned off with this paste */
  let never = $state(false);
  /** Whether this paste has a wait of its own between its lines, and how long; null while the field is empty */
  let ownDelay = $state(false);
  let delay: number | null = $state(USUAL_DELAY);

  /** Whether the window has been made: ahead of the first paste, or with it when that comes sooner */
  let made = $state(false);
  // no editor is loaded for someone who has the check turned off
  onMount(() => {
    const timer = setTimeout(() => (made ||= pasteThreshold() > 0), READY_AFTER);
    return () => clearTimeout(timer);
  });

  // a new paste: its text, the choices as they come, and the keyboard on Paste, so Enter pastes
  $effect(() => {
    const current = pasting.current;
    if (!current) return;
    made = true;
    text = current.text.replace(/\r\n?/g, "\n");
    untrack(() => box?.start(text));
    never = ownDelay = false;
    // untracked: the settings changing mustn't start the window again over text changed in it
    delay = untrack(lineDelay) || USUAL_DELAY;
    // once the window is drawn with the text: until then Paste is greyed and can't take the keyboard
    void tick().then(() => {
      pasteButton?.focus();
    });
  });

  /** How many lines the paste has now, for the question */
  const lines = $derived(pasteLineCount(text));

  /** The wait between this paste's lines: its own when it has one, else Settings > Terminal's */
  function chosenDelay(): number {
    return ownDelay ? Math.min(MAX_LINE_DELAY, Math.max(0, Math.round(delay ?? 0))) : lineDelay();
  }

  /** Close the window, giving back the paste to type (with CR LF line breaks) or null for Cancel */
  function finish(paste: boolean): void {
    const current = pasting.current;
    if (!current) return;
    pasting.current = null;
    // the hidden editor mustn't keep the keyboard: what's typed next is the terminal's
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    // CR LF line breaks, as the window gives them back on Windows; the page types them as Enter. Monaco can have
    // CR LF of its own there, which mustn't become two
    current.resolve(paste && text ? { text: text.replace(/\r\n?|\n/g, "\r\n"), lineDelay: chosenDelay() } : null);
    // nothing of the paste stays in the hidden window
    text = "";
    box?.start("");
    // not on Cancel: a paste thought better of is no reason to stop checking them
    if (paste && never) void setPrefs({ pasteLines: "0" });
  }

  /**
   * Escape cancels; Enter pastes, except in the text, where it's a new line unless Cmd (Ctrl on Windows) is held.
   * Keys pressed in Monaco don't come here: it has Enter, and gives back the other two (onSubmit, onCancel)
   */
  function keydown(e: KeyboardEvent): void {
    if (!pasting.current) return;
    if (e.key === "Escape") finish(false);
    else if (e.key === "Enter" && (e.metaKey || e.ctrlKey || (!(e.target instanceof HTMLTextAreaElement) && e.target !== cancelButton))) {
      e.preventDefault();
      finish(true);
    }
  }
</script>

<svelte:window onkeydown={keydown} />

{#if made || pasting.current}
  <!-- hidden, not undrawn: Monaco measures its font and size while it waits -->
  <div class="backdrop" role="presentation" style:visibility={pasting.current ? "visible" : "hidden"}>
    <div class="dialog" role="dialog" aria-modal="true" aria-label="Paste">
      <header>Paste {lines} line{lines === 1 ? "" : "s"} into {pasting.current?.session}? Check the text, and change it here if needed.</header>
      <ScriptBox bind:this={box} bind:value={text} language="plain" label="Text to paste" ownWrap={false} wrapLines={false}
        onSubmit={() => finish(true)} onCancel={() => finish(false)} />
      <footer>
        <div class="choices">
          <span class="slow" title="For devices that drop text sent too fast; for this paste only (Settings > Terminal has it for every paste)">
            <label><input type="checkbox" bind:checked={ownDelay} /> Slow down: wait</label>
            <input type="number" aria-label="Milliseconds between lines" min="0" max={MAX_LINE_DELAY} disabled={!ownDelay} bind:value={delay} />
            ms between lines
          </span>
          <label title="Paste at once from now on; Settings > Terminal > Check pastes of turns this window on again"><input type="checkbox" bind:checked={never} /> Don't ask again</label>
        </div>
        <button bind:this={pasteButton} class="primary" disabled={!text} title="Type the text as it is above (Return, or {MOD}+Return from the text)" onclick={() => finish(true)}>Paste</button>
        <button bind:this={cancelButton} onclick={() => finish(false)}>Cancel</button>
      </footer>
    </div>
  </div>
{/if}

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    z-index: 150;
    background: rgb(0 0 0 / 0.35);
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .dialog {
    width: min(760px, 94vw);
    height: min(460px, 90vh);
    min-height: 220px;
    display: grid;
    grid-template-rows: auto 1fr auto;
    gap: 10px;
    padding: 14px 16px;
    background: var(--bg-window);
    border: 1px solid var(--border);
    border-radius: 10px;
    box-shadow: 0 12px 40px rgb(0 0 0 / 0.4);
  }

  header {
    color: var(--text-muted);
  }

  footer {
    display: flex;
    align-items: center;
    justify-content: flex-end;
    gap: 8px;
  }

  .choices {
    flex: 1;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 18px;
  }

  .choices label,
  .slow {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  .choices input[type="number"] {
    width: 60px;
  }

  button {
    min-width: 80px;
    background: var(--bg-input);
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 4px 10px;
  }

  /* :focus, not the browser's own ring, which it leaves out after a click (Paste on Right-Click) */
  button.primary:focus {
    outline: 2px solid var(--accent);
    outline-offset: 1px;
  }

  button:disabled {
    opacity: 0.5;
  }
</style>
