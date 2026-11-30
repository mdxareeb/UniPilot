# Desk Companion BLE protocol

The phone (`src/features/deskCompanion/protocol.ts`) and the ESP32 firmware
(Phase 3) implement the same contract. UUIDs are lowercase here; Android
delivers them uppercase, so the firmware compares case-insensitively.

## Service

Service `7d9f0001-2c4a-4b8e-9f1a-6a2f0c3b5d10`.

| Characteristic | UUID suffix | Direction | Properties | Purpose |
| --- | --- | --- | --- | --- |
| Control | `0002` | phone → board | write | Provision begin/commit/abort, wipe, identify |
| Data | `0003` | phone → board | write | Binary provisioning frames |
| Provision status | `0004` | board → phone | notify, read | Receiving/saved/error |
| Command | `0005` | phone → board | write | Focus commands |
| State | `0006` | board → phone | notify, read | Live phase/countdown/deadlines |
| Info | `0007` | board → phone | read | UID, name, firmware, provisioned/Wi-Fi flags |

All non-info writes/notifications require an encrypted link. The board's
characteristics are `WRITE_ENC` / `READ_ENC`, and state/provision notifications
are only sent after the peer link is encrypted, so the first access triggers
Android's Just Works bonding prompt. The app tells the person to accept it; it
never bypasses pairing.

Just Works has no man-in-the-middle protection. Set the board up somewhere
private, choose the expected `UniPilot-XXXXXX` signal, and unpair at once if a
second board ever appears with the same name.

The board advertises the service UUID and the local name `UniPilot-XXXXXX`,
where `XXXXXX` is the six uppercase hex characters after `UP-` in its UID.
Without the name, the app would have to connect to every board to learn its
UID.

## Provisioning

The document is compact JSON (UTF-8, ≤ 4096 bytes):

```json
{
  "v": 1,
  "name": "Study desk",
  "wifi": { "ssid": "Hostel-5G", "password": "…" },
  "api": {
    "baseUrl": "https://app.unipilot.example",
    "token": "<43-char base64url device token>",
    "deviceId": "<uuid>"
  },
  "settings": {
    "focusMinutes": 25,
    "breakMinutes": 5,
    "autoFocus": true,
    "dnd": false
  }
}
```

`dnd` is a preference only: the phone owns Do Not Disturb. The firmware never
tries to silence the phone.

### Frame layout (Data `0003`)

Every write-with-response is:

```
byte 0      0x01 (version)
byte 1      sequence (0..255)
byte 2..3   total document length, uint16 little-endian
byte 4..    chunk (≤ 180 bytes)
```

Chunks arrive in order because each write has a response. The board appends
until `received == total`, then validates on commit. `total` is repeated in
every frame so a reconnect can resume or reject cleanly.

### Flow

1. Phone connects, discovers services, requests MTU 512 (Android).
2. Phone subscribes to Provision status `0004`.
3. Phone writes Control `0002`:
   `{"op":"provision.begin","total":420,"sha256":"<lowercase hex>"}`
4. Phone writes the frames to Data `0003`.
5. Phone writes Control: `{"op":"provision.commit"}`.
6. Board replies on `0004`:
   - `{"state":"receiving","received":180,"total":420}` (optional progress)
   - `{"state":"saved"}` on success
   - `{"state":"error","code":"bad_sha"}` on failure
7. Phone shows the result and disconnects.

Board error codes and app copy:

| Code | Meaning |
| --- | --- |
| `bad_frame` | magic/sequence/size invalid |
| `bad_length` | received bytes ≠ total |
| `bad_sha` | SHA-256 mismatch |
| `bad_json` | JSON/schema invalid |
| `wifi_failed` | could not join the network |
| `server_unreachable` | joined Wi-Fi, first API check failed |
| `bad_token` | the API rejected the newly minted device token |
| `nvs_failed` | credentials could not be persisted |
| `aborted` | setup was cancelled before commit |

SHA-256 is computed by `expo-crypto` over the JS string, which is UTF-8; the
firmware hashes the received bytes. Both must use UTF-8, no BOM.

`provision.abort` clears the partial buffer. `wipe` clears NVS credentials and
BLE bonds (the same action as holding BOOT for 5 seconds); it is accepted on
Control during setup and on Command for the phone's unpair flow.

## Commands (Control/Command `0005`)

```json
{"op":"start_focus","minutes":25,"clientId":"<uuid>"}
{"op":"pause"}
{"op":"resume"}
{"op":"stop"}
{"op":"sync"}
{"op":"wipe"}
{"op":"set_settings","focusMinutes":25,"breakMinutes":5,"autoFocus":true,"dnd":false}
{"op":"identify","seconds":10}
```

When `autoFocus` is on, the board may also start a focus block itself after it
joins the provisioned hotspot. That session is written with
`trigger_source = "wifi_hotspot"`; it is not a BLE command.

`clientId` is the same idempotency key the phone uses with
`POST /api/mobile/focus/sessions` when a session starts on hardware.

## State (`0006`)

```json
{
  "state": "idle|focus|break|paused",
  "remaining": 1500,
  "sessionId": null,
  "today": 50,
  "urgent": false,
  "nextDue": 90,
  "pending": 2,
  "wifi": true,
  "server": true
}
```

`remaining` is seconds; `nextDue` is minutes or `null`; `today` is completed
focus minutes (capped at 1440 by the parser); `urgent` and `pending` come from
the last `GET /api/device/summary`.

## Info (`0007`)

```json
{"uid":"UP-A1B2C3","name":"Study desk","fw":"0.1.0","provisioned":true,"wifi":true}
```

The UID is generated once from the factory MAC (`UP-` + six uppercase hex) and
never changes. `uid` is globally unique on the server; moving a board to
another account requires unpairing it there first.

## Phone-side timing

- `GET /api/device/summary` is polled at most every 10 seconds (`429` inside).
- `POST /api/device/sessions` writes are idempotent by `client_session_uuid`.
- The board stays connected while focusing; it may drop the link on idle to
  save power and reconnect when the button is pressed.
