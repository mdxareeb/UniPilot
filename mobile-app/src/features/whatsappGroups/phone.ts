/**
 * The phone number for the pairing-code link.
 *
 * A copy of `sanitizePhone` / `PHONE_REJECTION_COPY` in
 * `frontend/lib/data/groupSyncValues.ts`, so the form can answer instantly. The
 * server (API, database and bridge) validates again with the same rules and is
 * the authority; `__tests__/phone.test.ts` pins the two together on the same
 * cases. Digits only, no `+`, spaces or dashes: `919876543210`.
 */
export type PhoneRejection = "empty" | "characters" | "country_code" | "length";

export type PhoneResult =
  | { ok: true; digits: string }
  | { ok: false; reason: PhoneRejection };

export function sanitizePhone(input: unknown): PhoneResult {
  if (typeof input !== "string") return { ok: false, reason: "empty" };
  let value = input.trim();
  if (value === "") return { ok: false, reason: "empty" };
  value = value.replace(/[\s\-.()]/g, "");
  if (value.startsWith("+")) value = value.slice(1);
  else if (value.startsWith("00")) value = value.slice(2);
  if (!/^\d+$/.test(value)) return { ok: false, reason: "characters" };
  if (value.startsWith("0")) return { ok: false, reason: "country_code" };
  if (value.length < 8 || value.length > 15) return { ok: false, reason: "length" };
  return { ok: true, digits: value };
}

/** Plain-language reasons; they never echo what was typed. */
export const PHONE_REJECTION_COPY: Record<PhoneRejection, string> = {
  empty: "Enter the phone number linked to your WhatsApp.",
  characters: "Use digits only, with the country code (for example 919876543210).",
  country_code:
    "Start with the country code, not a leading 0 (for example 91 for India).",
  length:
    "That number is the wrong length. Include the country code and the full number.",
};

/** Copy for the split country + local-number form. */
export const LOCAL_PHONE_REJECTION_COPY: Record<PhoneRejection, string> = {
  empty: "Enter the number linked to your WhatsApp.",
  characters: "Use digits only. Spaces, dashes and brackets are fine.",
  country_code:
    "Enter the number without the country code. Choose the country above instead.",
  length:
    "That number doesn't look complete. Check the local number and try again.",
};

/**
 * Combine a selected country's dialling code with the local number.
 *
 * The form owns the country, so a pasted international prefix is accepted only
 * when it matches that choice; this prevents the old `+91…` and `…` double-code
 * mismatch. A national trunk zero (the `0` some countries put in front of
 * local numbers) is dropped before the dial code is added.
 */
export function assemblePhone(dial: string, localNumber: unknown): PhoneResult {
  if (typeof localNumber !== "string") return { ok: false, reason: "empty" };
  const dialDigits = dial.replace(/\D/g, "");
  if (!/^\d{1,4}$/.test(dialDigits)) {
    return { ok: false, reason: "country_code" };
  }

  let value = localNumber.trim();
  if (value === "") return { ok: false, reason: "empty" };
  value = value.replace(/[\s\-.()]/g, "");
  if (!/^\+?\d+$/.test(value) && !/^00\d+$/.test(value)) {
    return { ok: false, reason: "characters" };
  }

  const explicitInternational =
    value.startsWith("+") || value.startsWith("00");
  let digits = value.replace(/^\+/, "").replace(/^00/, "");
  if (!/^\d+$/.test(digits)) return { ok: false, reason: "characters" };

  if (explicitInternational) {
    if (!digits.startsWith(dialDigits)) {
      return { ok: false, reason: "country_code" };
    }
    digits = digits.slice(dialDigits.length);
  } else if (
    digits.startsWith(dialDigits) &&
    digits.length >= dialDigits.length + 7
  ) {
    // A full number pasted without +/00. Strip one copy of the selected code
    // so it cannot be added twice.
    digits = digits.slice(dialDigits.length);
  }

  digits = digits.replace(/^0+/, "");
  if (digits === "") return { ok: false, reason: "length" };
  return sanitizePhone(dialDigits + digits);
}
