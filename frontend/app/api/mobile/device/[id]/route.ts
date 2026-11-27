/**
 * PATCH  /api/mobile/device/{id} - owner settings update (column-granted)
 * DELETE /api/mobile/device/{id} - unpair: cascade-revoke the board's tokens
 *
 * A malformed, missing or foreign id is the same 404. Only the five mutable
 * settings columns can be updated; board identity, liveness and token state
 * remain service-owned.
 */
import { authenticateBearer, noStoreJson } from "@/lib/auth/apiAuth";
import {
  deleteDeskDevice,
  updateDeskDevice,
} from "@/lib/data/deskDevices";
import {
  DESK_BODY_MAX_BYTES,
  DESK_DEVICE_COPY,
  UUID_PATTERN,
  parseDeskDevicePatch,
} from "@/lib/data/deskDeviceValues";
import { readJsonBody } from "@/lib/api/readJsonBody";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    return noStoreJson({ error: DESK_DEVICE_COPY.INVALID_DEVICE }, 404);
  }

  const parsedBody = await readJsonBody(request, DESK_BODY_MAX_BYTES, {
    invalid: DESK_DEVICE_COPY.INVALID,
    tooLarge: DESK_DEVICE_COPY.INVALID,
  });
  if (!parsedBody.ok) {
    return noStoreJson({ error: parsedBody.error }, parsedBody.status);
  }

  const patch = parseDeskDevicePatch(parsedBody.body);
  if (!patch.ok) return noStoreJson({ error: patch.error }, 400);

  try {
    const updated = await updateDeskDevice(
      auth.user.client,
      auth.user.id,
      id,
      patch.value,
    );
    if (updated === null) {
      return noStoreJson({ error: DESK_DEVICE_COPY.INVALID_DEVICE }, 404);
    }
    return noStoreJson({ device: updated });
  } catch {
    return noStoreJson({ error: DESK_DEVICE_COPY.UNAVAILABLE }, 503);
  }
}

export async function DELETE(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const auth = await authenticateBearer(request);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!UUID_PATTERN.test(id)) {
    return noStoreJson({ error: DESK_DEVICE_COPY.INVALID_DEVICE }, 404);
  }

  try {
    const deleted = await deleteDeskDevice(auth.user.client, auth.user.id, id);
    if (!deleted) {
      return noStoreJson({ error: DESK_DEVICE_COPY.INVALID_DEVICE }, 404);
    }
    return noStoreJson({ ok: true });
  } catch {
    return noStoreJson({ error: DESK_DEVICE_COPY.UNAVAILABLE }, 503);
  }
}
