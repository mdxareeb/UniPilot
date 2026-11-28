#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <vector>

#include "api_client.h"
#include "ble_service.h"
#include "storage.h"
#include "time_keeper.h"
#include "wifi_manager.h"

/**
 * The provisioning state machine.
 *
 * BLE writes only collect bytes; `commit` runs from the main loop so Wi-Fi
 * association and the first API check cannot stall the NimBLE host task. Only
 * a verified document is written to NVS, then the board reboots into normal
 * operation.
 */
class Provisioning {
 public:
  void begin(Storage* storage, TimeKeeper* time, ApiClient* api,
             WifiManager* wifi, BleService* ble);

  void handleControl(JsonObjectConst control);
  void handleData(const uint8_t* data, size_t length);
  void loop();

  /** The phone's unpair path uses the command characteristic for this. */
  void requestWipe() { wipeRequested_ = true; }

  bool active() const { return receiving_ || commitRequested_ || committing_; }

 private:
  void resetBuffer();
  void notifyStatus(const char* state, const char* code = nullptr,
                    int received = -1);
  void fail(const char* code);
  bool commit();
  void factoryWipe();
  void restoreStoredWifi();

  Storage* storage_ = nullptr;
  TimeKeeper* time_ = nullptr;
  ApiClient* api_ = nullptr;
  WifiManager* wifi_ = nullptr;
  BleService* ble_ = nullptr;

  std::vector<uint8_t> buffer_;
  uint16_t expectedTotal_ = 0;
  uint8_t nextSequence_ = 0;
  String expectedSha_;
  bool receiving_ = false;
  bool commitRequested_ = false;
  bool committing_ = false;
  bool wipeRequested_ = false;
  uint16_t lastProgress_ = 0;
};
