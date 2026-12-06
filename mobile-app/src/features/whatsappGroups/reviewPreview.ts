/** The collapsed review list shows two suggestions; expanding reveals the rest. */
export function reviewPreview<T>(items: T[], expanded: boolean): T[] {
  return expanded ? items : items.slice(0, 2);
}
