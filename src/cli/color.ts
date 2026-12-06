export type ColorMode = "auto" | "always" | "never";

export interface Colors {
  red(text: string): string;
  yellow(text: string): string;
  green(text: string): string;
}

function paint(open: number): (text: string) => string {
  return (text) => `\u001b[${open}m${text}\u001b[39m`;
}

const identity = (text: string): string => text;

/** ANSI foreground colors, or plain text when `enabled` is false. */
export function colors(enabled: boolean): Colors {
  if (!enabled) return { red: identity, yellow: identity, green: identity };
  return { red: paint(31), yellow: paint(33), green: paint(32) };
}

/** `auto` colors only a terminal, and never when `NO_COLOR` is set to a non-empty value. */
export function useColor(
  mode: ColorMode,
  isTTY: boolean | undefined,
  env: Record<string, string | undefined>,
): boolean {
  if (mode === "always") return true;
  if (mode === "never") return false;
  return isTTY === true && !env.NO_COLOR;
}
