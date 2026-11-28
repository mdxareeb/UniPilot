#pragma once

#include <Arduino.h>
#include <time.h>

/**
 * Board time.
 *
 * SNTP is the primary source. Until it answers (or when the network is
 * offline at boot), the server's `serverTime` plus the monotonic uptime gives
 * an honest wall clock. Sessions are only written once one of the two exists;
 * otherwise the board waits and stamps the completed session when time is
 * known.
 */
class TimeKeeper {
 public:
  void begin();
  void startSntp();
  void loop();

  bool now(time_t& out) const;
  bool valid() const;
  String isoNow() const;
  String isoDate() const;

  /** Apply the API's ISO-8601 UTC serverTime without stepping the clock back. */
  void setFromServerTime(const char* iso);

  static String isoFromEpoch(time_t epoch);
  static bool parseIsoUtc(const char* iso, time_t& out);

 private:
  bool sntpStarted_ = false;
  bool sntpSynced_ = false;
  bool offsetValid_ = false;
  int64_t offsetSeconds_ = 0;
};
