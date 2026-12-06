import { getWhatsAppAccessToken } from "@/features/whatsappGroups/client";

import { createAiProviderApi } from "./api";

const apiBaseUrl = (process.env.EXPO_PUBLIC_API_BASE_URL ?? "").trim();

export const isAiProviderApiConfigured = apiBaseUrl !== "";

export const aiProviderApi = createAiProviderApi({
  baseUrl: apiBaseUrl,
  getToken: getWhatsAppAccessToken,
});
