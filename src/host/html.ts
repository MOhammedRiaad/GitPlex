/** Makes text safe inside HTML attributes. File names can contain anything. */
export function escapeAttribute(text: string): string {
  const entities: Record<string, string> = { '&': '&amp;', '"': '&quot;', "'": '&#39;', '<': '&lt;', '>': '&gt;' };
  return text.replace(/[&"'<>]/g, (character) => entities[character]!);
}
