// C0 controls, DEL and C1 controls (ESC, BEL, newline, CSI): none may reach a
// terminal or the journal through a message.
export function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}
