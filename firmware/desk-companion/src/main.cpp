#include <Arduino.h>
#include <ArduinoJson.h>
#include <NimBLEDevice.h>

#include "api_client.h"
#include "ble_service.h"
#include "board_io.h"
#include "config.h"
#include "focus_engine.h"
#include "provisioning.h"
#include "storage.h"
#include "time_keeper.h"
#include "wifi_manager.h"

namespace {
BoardIo g_board;
Storage g_storage;
TimeKeeper g_time;
WifiManager g_wifi;
ApiClient g_api;
BleService g_ble;
FocusEngine g_focus;
Provisioning g_provisioning;
DeskSettings g_settings;
char g_uid[10] = {};
bool g_hasCredentials = false;

void makeUid(char out[10]) {
  const uint32_t macLow = static_cast<uint32_t>(ESP.getEfuseMac() & 0xFFFFFFULL);
  snprintf(out, 10, "UP-%06X", static_cast<unsigned>(macLow));
}

void onShortPress() {
  if (!g_hasCredentials || g_provisioning.active()) return;
  g_focus.onButton();
}

void onFactoryReset() {
  Serial.println("[app] factory reset");
  g_storage.clearAll();
  NimBLEDevice::deleteAllBonds();
  delay(200);
  ESP.restart();
}

void handleCommand(JsonObjectConst command) {
  const char* op = command["op"] | "";
  if (strcmp(op, "start_focus") == 0) {
    const uint16_t minutes = command["minutes"] | 0;
    const char* trigger = command["trigger"] | "ble_proximity";
    g_focus.startFocus(minutes, trigger);
    return;
  }
  if (strcmp(op, "pause") == 0) {
    g_focus.pause();
    return;
  }
  if (strcmp(op, "resume") == 0) {
    g_focus.resume();
    return;
  }
  if (strcmp(op, "stop") == 0) {
    g_focus.stop();
    return;
  }
  if (strcmp(op, "sync") == 0) {
    g_focus.requestSync();
    return;
  }
  if (strcmp(op, "wipe") == 0) {
    g_provisioning.requestWipe();
    return;
  }
  if (strcmp(op, "identify") == 0) {
    const uint16_t seconds = command["seconds"] | 10;
    g_focus.identify(seconds > 60 ? 60 : seconds);
    return;
  }
  if (strcmp(op, "set_settings") == 0) {
    const uint16_t focusMinutes = command["focusMinutes"] | g_settings.focusMinutes;
    const uint16_t breakMinutes = command["breakMinutes"] | g_settings.breakMinutes;
    const bool autoFocus = command["autoFocus"] | g_settings.autoFocus;
    const bool dnd = command["dnd"] | g_settings.dnd;
    g_focus.setSettings(focusMinutes, breakMinutes, autoFocus, dnd);
    g_settings.focusMinutes = focusMinutes;
    g_settings.breakMinutes = breakMinutes;
    g_settings.autoFocus = autoFocus;
    g_settings.dnd = dnd;
    return;
  }
  Serial.printf("[app] unknown command: %s\n", op);
}
}  // namespace

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.printf("\nUniPilot Desk %s\n", UNIPILOT_FW_VERSION);

  g_board.begin(onShortPress, onFactoryReset);
  g_board.setPattern(LedPattern::FastBlink);

  if (!g_storage.begin()) {
    Serial.println("[app] NVS unavailable");
  }
  g_storage.load(g_settings);
  g_hasCredentials = g_settings.provisioned && g_settings.wifiSsid[0] != '\0';

  makeUid(g_uid);
  Serial.printf("[app] uid %s\n", g_uid);

  g_time.begin();
  g_api.configure(g_settings.apiBase, g_settings.deviceToken);

  g_ble.begin(g_uid, g_settings.name);
  g_ble.setControlHandler([](JsonObjectConst control) {
    g_provisioning.handleControl(control);
  });
  g_ble.setDataHandler([](const uint8_t* data, size_t length) {
    g_provisioning.handleData(data, length);
  });
  g_ble.setCommandHandler(handleCommand);
  g_ble.setInfoProvider([]() { return g_focus.infoJson(g_uid); });
  g_ble.setStateProvider([]() { return g_focus.stateJson(); });

  g_focus.begin(&g_storage, &g_time, &g_api, &g_wifi);
  g_focus.setProvisioned(g_hasCredentials);
  g_provisioning.begin(&g_storage, &g_time, &g_api, &g_wifi, &g_ble);
  g_ble.startAdvertising();

  if (g_hasCredentials) {
    g_wifi.begin(g_settings.wifiSsid, g_settings.wifiPassword);
  } else {
    Serial.println("[app] setup mode: waiting for BLE provisioning");
  }
}

void loop() {
  g_board.loop();
  g_wifi.loop();

  if (g_wifi.connected()) {
    g_time.startSntp();
  }
  g_time.loop();
  g_provisioning.loop();
  g_focus.loop();
  g_ble.loop();

  if (!g_hasCredentials || g_provisioning.active()) {
    g_board.setPattern(LedPattern::FastBlink);
  } else {
    g_board.setPattern(g_focus.pattern());
  }

  delay(5);
}
