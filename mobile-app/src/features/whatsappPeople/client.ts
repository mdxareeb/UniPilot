import {
  getWhatsAppAccessToken,
  isApiConfigured,
  whatsappApiBaseUrl,
} from "../whatsappGroups/client";
import { createPeopleApi } from "./api";
import type { PeopleApi } from "./api";

/**
 * The app's wiring of the people/import Bearer client. The base URL and token
 * are the exact ones the group-sync screen already uses, so an environment
 * that can link WhatsApp can also read the dossier.
 */
export const peopleApi: PeopleApi = createPeopleApi({
  baseUrl: whatsappApiBaseUrl,
  getToken: getWhatsAppAccessToken,
});

export { isApiConfigured };
