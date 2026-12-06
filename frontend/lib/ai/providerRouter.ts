/**
 * Ask AI's provider resolver.
 *
 * One enabled BYOK credential routes the turn through its adapter; otherwise
 * the built-in Gemini client stays in charge. The decrypted key exists only in
 * this server-side call and is never returned to a client.
 */
import {
  getActiveAiCredential,
  type ActiveAiCredential,
} from "./byok/credentials";

export type ChatProviderResolution =
  | { kind: "builtin" }
  | {
      kind: "byok";
      adapter: ActiveAiCredential["adapter"];
      config: ActiveAiCredential["config"];
    };

export async function resolveChatProvider(
  userId: string,
): Promise<ChatProviderResolution> {
  const credential = await getActiveAiCredential(userId);
  if (credential === null) return { kind: "builtin" };
  return {
    kind: "byok",
    adapter: credential.adapter,
    config: credential.config,
  };
}
