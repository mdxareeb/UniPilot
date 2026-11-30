# UniPilot Desk Companion firmware (bare ESP32)

Bare-ESP32 firmware for the Desk Companion: BLE setup, Wi-Fi, the device-token
API, a focus/break timer, DND preference mirroring, and the onboard LED/BOOT
button as the only physical UI. There is no OLED and no encoder.

The wire contract is `../../mobile-app/src/features/deskCompanion/PROTOCOL.md`;
the app and this firmware must change together.

## Build

```powershell
# one-time
python -m venv C:\dev\pio-venv
C:\dev\pio-venv\Scripts\python.exe -m pip install platformio

# from this directory
C:\dev\pio-venv\Scripts\pio.exe run
C:\dev\pio-venv\Scripts\pio.exe run -t upload --upload-port COMx
C:\dev\pio-venv\Scripts\pio.exe device monitor --baud 115200
```

Pinned by `platformio.ini`:

- `espressif32@6.9.0` (Arduino core 2.x)
- `h2zero/NimBLE-Arduino@1.4.3`
- `bblanchon/ArduinoJson@7.4.3`
- `huge_app.csv` (3 MB application partition for BLE + TLS)

The last local verification compiled cleanly:

```
RAM:   17.5% (57,224 / 327,680 bytes)
Flash: 38.2% (1,202,913 / 3,145,728 bytes)
```

No physical board was attached, so Wi-Fi, BLE pairing, button and LED
behaviour are compile-verified, not hardware-verified.

## Wiring

| Function | GPIO | Notes |
| --- | --- | --- |
| Onboard LED | 2 | `LED_ACTIVE_HIGH` in `src/board_io.h`; change if your board inverts it |
| BOOT button | 0 | `INPUT_PULLUP`; short press acts, 5 s hold wipes NVS + BLE bonds |

Power from USB. The board does not use deep sleep; Wi-Fi stays associated and
BLE advertises while idle.

## Behaviour

- **Unprovisioned**: BLE advertises as `UniPilot-XXXXXX`, LED fast-blinks.
- **Setup**: the phone reads the info characteristic (encrypted → Android
  Just Works prompt), pairs on the server, then writes Wi-Fi + API credentials
  and a one-time device token over BLE. The board joins the network, verifies
  `GET /api/device/summary`, stores NVS, replies `saved`, and reboots.
- **Idle**: LED breathes; BOOT starts the configured focus block.
- **Hotspot auto-focus**: when Auto-focus is enabled and the board joins its
  stored Wi-Fi (the phone hotspot), it starts one focus block with the
  `wifi_hotspot` trigger. It starts at most once per connection: finishing a
  block does not immediately start another, while leaving and re-entering range
  does. It waits for the API summary and a valid clock before starting.
- **Focus**: LED solid; BOOT pauses; short press again resumes; completion is
  written to `/api/device/sessions` as a completed session.
- **Break**: LED double-blinks; BOOT ends it.
- **Paused**: LED slow-blinks.
- **Identify** command: fast blink for 10 s.
- **Factory reset**: hold BOOT for 5 s. NVS and all BLE bonds are erased
  immediately, then the board restarts into setup mode. A server-side session
  that was active may remain; the app's recovery path settles it.

## Time, sessions and offline behaviour

- SNTP (`pool.ntp.org`, `time.cloudflare.com`) is started after Wi-Fi connects.
- Until SNTP answers, the API's `serverTime` plus uptime supplies the clock.
- A session is written `active` first when time and Wi-Fi are available. If
  that write fails, the timer still runs and the completion is written with the
  same idempotency UUID; the API accepts a completed-only session.
- If the completion cannot be written (offline or no clock), one pending
  session is kept in NVS and retried every 30 s after connectivity/time return.
  A second offline completion replaces the pending one — a deliberate one-slot
  trade-off for NVS simplicity; do not rely on long offline queues.
- The summary is polled every 60 s while idle and during a session (well above
  the server's 10-second guard), keeping the board inside the server's
  2-minute connected window.

## Security and limits

- Sensitive characteristics require an encrypted link; the board enables LE
  Secure Connections with Just Works bonding (`mitm=false`). Bond keys and BLE
  bonds live in NVS. Just Works has no MITM protection, so provision in a
  private place and unpair if a duplicate `UniPilot-XXXXXX` appears.
- The device token is stored in NVS in plaintext (bare ESP32, no NVS-encryption
  partition). Physical access to the board equals token access; unpairing on
  the phone revokes it server-side.
- HTTPS verifies a curated Mozilla root bundle (`include/ca_bundle.h`, 13
  roots). Refresh it when the production API's CA changes. Plain HTTP is
  accepted for LAN/hotspot development only; the mobile setup sheet enforces
  private-host HTTP.
- No OTA in this phase: flash over USB.

## Layout

| File | Purpose |
| --- | --- |
| `src/main.cpp` | wiring, BLE command/control dispatch, LED ownership |
| `src/ble_service.*` | GATT server, encrypted characteristics, notifications |
| `src/provisioning.*` | frame reassembly, SHA-256/JSON validation, Wi-Fi + API verification, NVS commit |
| `src/focus_engine.*` | timer state machine, sessions, pending retry, daily counter |
| `src/api_client.*` | `X-Device-Token` summary/session routes, HTTPS CA bundle |
| `src/wifi_manager.*` | non-blocking station mode + blocking setup join |
| `src/time_keeper.*` | SNTP + server-time fallback and ISO-8601 |
| `src/storage.*` | NVS settings, pending session, daily minutes |
| `src/board_io.*` | LED patterns, debounced button, 5-second factory hold |
