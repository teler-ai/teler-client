/** A value safe to print in a terminal: control characters become `\x..` escapes. */
export function escapeHumanCell(value: string): string {
  let escaped = ''
  for (const character of value) {
    const codePoint = character.codePointAt(0)
    if (
      codePoint !== undefined &&
      (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f))
    ) {
      escaped += `\\x${codePoint.toString(16).padStart(2, '0')}`
    } else {
      escaped += character
    }
  }
  return escaped
}
