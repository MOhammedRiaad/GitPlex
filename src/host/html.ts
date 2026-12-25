/** Makes text safe between the double quotes of an HTML attribute. File names can contain anything. */
export function escapeAttribute(text: string): string {
  const entities: Record<string, string> = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' };
  return text.replace(/[&"<>]/g, (character) => entities[character]!);
}
