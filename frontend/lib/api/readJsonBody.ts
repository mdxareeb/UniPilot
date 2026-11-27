/**
 * Small JSON-body reader shared by the desk routes.
 *
 * Reading text (rather than request.json()) lets us enforce the byte cap and
 * return a sanitized 413 before parsing. The result is only a JSON value; each
 * route owns its shape validation.
 */
export type JsonBodyResult =
  | { ok: true; body: unknown }
  | { ok: false; status: 400 | 413; error: string };

export async function readJsonBody(
  request: Request,
  maxBytes: number,
  copy: { invalid: string; tooLarge: string },
): Promise<JsonBodyResult> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, status: 413, error: copy.tooLarge };
  }

  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, status: 400, error: copy.invalid };
  }
  if (text.length > maxBytes) {
    return { ok: false, status: 413, error: copy.tooLarge };
  }
  if (text.trim() === "") {
    return { ok: false, status: 400, error: copy.invalid };
  }
  try {
    return { ok: true, body: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, error: copy.invalid };
  }
}
