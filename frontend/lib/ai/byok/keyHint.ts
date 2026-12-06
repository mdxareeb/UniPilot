/** The only API-key representation the UI ever receives after saving. */
export function maskApiKey(apiKey: string): string {
  const trimmed = apiKey.trim();
  return `••••${trimmed.slice(-4)}`;
}
