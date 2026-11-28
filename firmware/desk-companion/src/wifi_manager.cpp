#include "wifi_manager.h"

#include <WiFi.h>

namespace {
constexpr uint32_t RECONNECT_INTERVAL_MS = 15000;
}

void WifiManager::begin(const char* ssid, const char* password) {
  if (ssid == nullptr || ssid[0] == '\0') return;
  strlcpy(ssid_, ssid, sizeof(ssid_));
  strlcpy(password_, password == nullptr ? "" : password, sizeof(password_));

  WiFi.mode(WIFI_STA);
  WiFi.setHostname("unipilot-desk");
  WiFi.setAutoReconnect(true);
  WiFi.setSleep(false);
  WiFi.begin(ssid_, password_);
  started_ = true;
  lastAttemptAt_ = millis();
}

void WifiManager::loop() {
  if (!started_) return;
  if (WiFi.status() == WL_CONNECTED) return;
  const uint32_t now = millis();
  if (now - lastAttemptAt_ < RECONNECT_INTERVAL_MS) return;
  lastAttemptAt_ = now;
  WiFi.reconnect();
}

bool WifiManager::connected() const {
  return started_ && WiFi.status() == WL_CONNECTED;
}

bool WifiManager::connectBlocking(const char* ssid, const char* password,
                                  uint32_t timeoutMs) {
  if (ssid == nullptr || ssid[0] == '\0') return false;
  WiFi.mode(WIFI_STA);
  WiFi.setHostname("unipilot-desk");
  WiFi.disconnect();
  delay(100);
  WiFi.begin(ssid, password == nullptr ? "" : password);

  const uint32_t startedAt = millis();
  while (millis() - startedAt < timeoutMs) {
    if (WiFi.status() == WL_CONNECTED) {
      strlcpy(ssid_, ssid, sizeof(ssid_));
      strlcpy(password_, password == nullptr ? "" : password, sizeof(password_));
      started_ = true;
      lastAttemptAt_ = millis();
      WiFi.setAutoReconnect(true);
      WiFi.setSleep(false);
      return true;
    }
    delay(100);
  }
  WiFi.disconnect();
  return false;
}

String WifiManager::ip() const {
  return WiFi.localIP().toString();
}
