#include "time_keeper.h"

#include <esp_sntp.h>

namespace {
constexpr time_t MIN_VALID_EPOCH = 1700000000;  // 2023-11-14
}

void TimeKeeper::begin() {
  setenv("TZ", "UTC0", 1);
  tzset();
}

void TimeKeeper::startSntp() {
  if (sntpStarted_) return;
  configTime(0, 0, "pool.ntp.org", "time.cloudflare.com");
  sntpStarted_ = true;
}

void TimeKeeper::loop() {
  if (!sntpStarted_ || sntpSynced_) return;
  const time_t now = time(nullptr);
  if (now >= MIN_VALID_EPOCH) {
    sntpSynced_ = true;
  }
}

bool TimeKeeper::valid() const {
  time_t ignored = 0;
  return now(ignored);
}

bool TimeKeeper::now(time_t& out) const {
  const time_t systemNow = time(nullptr);
  if (systemNow >= MIN_VALID_EPOCH) {
    out = systemNow;
    return true;
  }
  if (offsetValid_) {
    out = static_cast<time_t>(offsetSeconds_ + static_cast<int64_t>(millis() / 1000));
    return true;
  }
  return false;
}

String TimeKeeper::isoNow() const {
  time_t epoch = 0;
  if (!now(epoch)) return String();
  return isoFromEpoch(epoch);
}

String TimeKeeper::isoDate() const {
  time_t epoch = 0;
  if (!now(epoch)) return String();
  struct tm parts;
  gmtime_r(&epoch, &parts);
  char buffer[11];
  snprintf(buffer, sizeof(buffer), "%04d-%02d-%02d", parts.tm_year + 1900,
           parts.tm_mon + 1, parts.tm_mday);
  return String(buffer);
}

void TimeKeeper::setFromServerTime(const char* iso) {
  time_t epoch = 0;
  if (!parseIsoUtc(iso, epoch)) return;
  const int64_t uptime = static_cast<int64_t>(millis() / 1000);
  offsetSeconds_ = static_cast<int64_t>(epoch) - uptime;
  offsetValid_ = true;
}

String TimeKeeper::isoFromEpoch(time_t epoch) {
  struct tm parts;
  gmtime_r(&epoch, &parts);
  char buffer[21];
  snprintf(buffer, sizeof(buffer), "%04d-%02d-%02dT%02d:%02d:%02dZ",
           parts.tm_year + 1900, parts.tm_mon + 1, parts.tm_mday,
           parts.tm_hour, parts.tm_min, parts.tm_sec);
  return String(buffer);
}

bool TimeKeeper::parseIsoUtc(const char* iso, time_t& out) {
  if (iso == nullptr) return false;
  int year = 0;
  int month = 0;
  int day = 0;
  int hour = 0;
  int minute = 0;
  int second = 0;
  if (sscanf(iso, "%4d-%2d-%2dT%2d:%2d:%2d", &year, &month, &day, &hour, &minute,
             &second) != 6) {
    return false;
  }
  if (year < 2023 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 ||
      second > 60) {
    return false;
  }
  struct tm parts = {};
  parts.tm_year = year - 1900;
  parts.tm_mon = month - 1;
  parts.tm_mday = day;
  parts.tm_hour = hour;
  parts.tm_min = minute;
  parts.tm_sec = second;
  parts.tm_isdst = 0;
  out = mktime(&parts);  // TZ is UTC0
  return out >= MIN_VALID_EPOCH;
}
