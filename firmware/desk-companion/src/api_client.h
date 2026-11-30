#pragma once

#include <Arduino.h>

struct DeviceSummary {
  bool reachable = false;
  int status = 0;
  uint16_t focusMinutes = 25;
  uint16_t breakMinutes = 5;
  bool autoFocus = true;
  bool dnd = false;
  bool hasUrgentDeadline = false;
  bool hasNextDue = false;
  uint32_t nextDueMinutes = 0;
  uint16_t todayPendingCount = 0;
  String serverTime;
};

struct SessionWriteResult {
  bool ok = false;
  int status = 0;
  bool activeConflict = false;
  String message;
};

/**
 * The board's only outbound HTTP surface: the two `X-Device-Token` routes.
 * HTTPS uses the embedded CA bundle; plain HTTP is accepted only because the
 * setup sheet permits a LAN/hotspot development address. No payload, token or
 * Wi-Fi password is ever logged.
 */
class ApiClient {
 public:
  void configure(const char* baseUrl, const char* deviceToken);
  bool configured() const;

  DeviceSummary fetchSummary();
  SessionWriteResult postSession(const char* clientUuid, uint16_t plannedMinutes,
                                 const char* status, const char* startedAt,
                                 const char* endedAt, int actualMinutes,
                                 const char* triggerSource);

  const String& baseUrl() const { return baseUrl_; }

 private:
  bool buildUrl(const char* path, String& url) const;
  int request(const String& url, const char* method, const String& body,
              String& responseBody);

  String baseUrl_;
  String token_;
};
