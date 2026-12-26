import type { StatusKind } from "./ui/tag.tsx";

/** The tag for each state: the kind sets the colour, the word says what it means. */
const STATES: Record<string, [StatusKind, string]> = {
  running: ["live", "running"],
  doing: ["live", "doing"],
  done: ["ok", "done"],
  failed: ["err", "failed"],
  cut: ["warn", "cut"],
  "to-do": ["draft", "to do"],
  installed: ["ok", "installed"],
  "not-here": ["draft", "not here"],
  paused: ["draft", "paused"],
  update: ["warn", "update"],
  available: ["ok", "available"],
  busy: ["live", "busy"],
  away: ["draft", "away"],
};

/** A state's tag; an unknown state shows its own name in a neutral tag. */
export function stateTag(state: string): { kind: StatusKind; word: string } {
  const [kind, word] = STATES[state] ?? ["draft", state];
  return { kind, word };
}

/** A skill's or a server's tag here: installed, an update waiting, or not installed. */
export const installTag = (state: "installed" | "update" | "available") =>
  stateTag(state === "available" ? "not-here" : state);
