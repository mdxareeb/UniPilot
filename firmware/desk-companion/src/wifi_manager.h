#pragma once

#include <Arduino.h>

/** Non-blocking station mode plus the one blocking join used during setup. */
class WifiManager {
 public:
  void begin(const char* ssid, const char* password);
  void loop();
  bool connected() const;

  /** Setup-time join with a bounded wait; returns false and disconnects. */
  bool connectBlocking(const char* ssid, const char* password, uint32_t timeoutMs);
  String ip() const;

 private:
  bool started_ = false;
  char ssid_[33] = {};
  char password_[65] = {};
  uint32_t lastAttemptAt_ = 0;
};
