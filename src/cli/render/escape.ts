/** C0 and C1 control characters (U+0000–U+001F, U+007F–U+009F), including CR, LF, ESC and DEL. */
const CONTROL = /\p{Cc}/gu;

/**
 * `text` with every control character written as `\uXXXX`. Repository content goes through this
 * before it reaches a terminal or CI log, so it can neither move the cursor, recolour or erase the
 * screen, nor start a line of its own (such as a GitHub workflow command).
 */
export function escapeControl(text: string): string {
  return text.replace(CONTROL, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
