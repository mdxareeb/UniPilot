#include "focus_engine.h"

#include <ArduinoJson.h>
#include <esp_system.h>

#include "config.h"
namespace {
constexpr uint32_t SUMMARY_IDLE_MS = 60000;
constexpr uint32_t SUMMARY_ACTIVE_MS = 60000;
constexpr uint32_t PENDING_RETRY_MS = 30000;
constexpr uint32_t DAILY_CHECK_MS = 60000;

uint16_t clampFocus(uint16_t minutes) {
  if (minutes < 5) return 5;
  if (minutes > 180) return 180;
  return minutes;
}

uint16_t clampBreak(uint16_t minutes) {
  if (minutes < 1) return 1;
  if (minutes > 60) return 60;
  return minutes;
}

uint16_t roundMinutes(uint32_t elapsedMs) {
  if (elapsedMs == 0) return 0;
  uint32_t minutes = (elapsedMs + 30000) / 60000;
  if (minutes > 240) minutes = 240;
  return static_cast<uint16_t>(minutes);
}

void makeUuid(char out[37]) {
  uint8_t bytes[16];
  esp_fill_random(bytes, sizeof(bytes));
  bytes[6] = (bytes[6] & 0x0F) | 0x40;
  bytes[8] = (bytes[8] & 0x3F) | 0x80;
  snprintf(out, 37,
           "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-"
           "%02x%02x%02x%02x%02x%02x",
           bytes[0], bytes[1], bytes[2], bytes[3], bytes[4], bytes[5], bytes[6],
           bytes[7], bytes[8], bytes[9], bytes[10], bytes[11], bytes[12],
           bytes[13], bytes[14], bytes[15]);
}

const char* phaseName(FocusPhase phase) {
  switch (phase) {
    case FocusPhase::Focus:
      return "focus";
    case FocusPhase::Break:
      return "break";
    case FocusPhase::Paused:
      return "paused";
    default:
      return "idle";
  }
}
}  // namespace

void FocusEngine::begin(Storage* storage, TimeKeeper* time, ApiClient* api,
                        WifiManager* wifi) {
  storage_ = storage;
  time_ = time;
  api_ = api;
  wifi_ = wifi;

  DeskSettings settings;
  storage_->load(settings);
  focusMinutes_ = clampFocus(settings.focusMinutes);
  breakMinutes_ = clampBreak(settings.breakMinutes);
  autoFocus_ = settings.autoFocus;
  dnd_ = settings.dnd;
  strlcpy(name_, settings.name, sizeof(name_));
  summary_.focusMinutes = focusMinutes_;
  summary_.breakMinutes = breakMinutes_;
  refreshDaily();
}

uint32_t FocusEngine::remainingMs(uint32_t now) const {
  if (phase_ == FocusPhase::Paused) return pausedRemainingMs_;
  if (phase_ == FocusPhase::Focus || phase_ == FocusPhase::Break) {
    return deadlineMs_ > now ? deadlineMs_ - now : 0;
  }
  return static_cast<uint32_t>(focusMinutes_) * 60000UL;
}

void FocusEngine::loop() {
  const uint32_t now = millis();

  if (error_.length() > 0 && now > errorUntil_) {
    error_.clear();
  }

  if ((phase_ == FocusPhase::Focus || phase_ == FocusPhase::Break) &&
      remainingMs(now) == 0) {
    if (phase_ == FocusPhase::Focus) {
      finishFocus();
    } else {
      transitionToIdle();
    }
    return;
  }

  if (now - lastDailyCheckAt_ >= DAILY_CHECK_MS) {
    lastDailyCheckAt_ = now;
    refreshDaily();
  }

  if (wifi_ == nullptr) return;
  const bool wifiConnected = wifi_->connected();
  if (wifiConnected != lastWifiConnected_) {
    lastWifiConnected_ = wifiConnected;
    if (!wifiConnected) {
      autoFocusPending_ = false;
      // A reconnect must prove the API is reachable again before auto-start.
      summary_.reachable = false;
    } else {
      // Get the clock/settings fresh instead of waiting for the idle interval.
      forceSummary_ = true;
      if (autoFocus_ && provisioned_ && phase_ == FocusPhase::Idle) {
        autoFocusPending_ = true;
      }
    }
  }

  if (!provisioned_ || !wifiConnected) return;

  const uint32_t interval =
      phase_ == FocusPhase::Idle ? SUMMARY_IDLE_MS : SUMMARY_ACTIVE_MS;
  if (forceSummary_ || now - lastSummaryAttemptAt_ >= interval) {
    if (api_->configured()) pollSummary();
  }

  if (autoFocusPending_) {
    if (phase_ != FocusPhase::Idle) {
      // A session was started by another path while we waited; do not start
      // a second one when it finishes on this connection.
      autoFocusPending_ = false;
    } else if (autoFocus_ && api_->configured() && time_->valid() &&
               summary_.reachable) {
      autoFocusPending_ = false;
      Serial.println("[focus] auto-start on hotspot");
      startFocus(focusMinutes_, "wifi_hotspot");
    }
  }

  if (now - lastPendingAttemptAt_ >= PENDING_RETRY_MS) {
    lastPendingAttemptAt_ = now;
    retryPending();
  }
}

void FocusEngine::pollSummary() {
  lastSummaryAttemptAt_ = millis();
  forceSummary_ = false;
  DeviceSummary summary = api_->fetchSummary();
  if (!summary.reachable) {
    summary_.reachable = false;
    return;
  }
  summary_.reachable = summary.status == 200 || summary.status == 429;
  if (summary.status == 200) {
    applySummary(summary);
  } else if (summary.status == 401) {
    error_ = "auth";
    errorUntil_ = millis() + 4000;
  }
}

void FocusEngine::applySummary(const DeviceSummary& summary) {
  summary_ = summary;
  summary_.reachable = true;
  if (summary.serverTime.length() > 0) {
    time_->setFromServerTime(summary.serverTime.c_str());
  }

  const bool autoChanged = autoFocus_ != summary.autoFocus;
  const bool dndChanged = dnd_ != summary.dnd;
  autoFocus_ = summary.autoFocus;
  dnd_ = summary.dnd;
  if (!autoFocus_) {
    autoFocusPending_ = false;
  } else if (autoChanged && phase_ == FocusPhase::Idle && wifi_ != nullptr &&
             wifi_->connected()) {
    // Enabling the switch while already on the hotspot starts the next block
    // on this connection, without waiting for a disconnect.
    autoFocusPending_ = true;
  }

  const uint16_t nextFocus = clampFocus(summary.focusMinutes);
  const uint16_t nextBreak = clampBreak(summary.breakMinutes);
  bool settingsChanged = autoChanged || dndChanged;
  if (phase_ == FocusPhase::Idle) {
    settingsChanged =
        settingsChanged || focusMinutes_ != nextFocus || breakMinutes_ != nextBreak;
    focusMinutes_ = nextFocus;
    breakMinutes_ = nextBreak;
  }
  if (settingsChanged && storage_ != nullptr) {
    storage_->updateSettings(focusMinutes_, breakMinutes_, autoFocus_, dnd_);
  }
}

void FocusEngine::onButton() {
  if (!provisioned_) return;
  error_.clear();
  switch (phase_) {
    case FocusPhase::Idle:
      startFocus(focusMinutes_, "hardware_button");
      break;
    case FocusPhase::Focus:
      pause();
      break;
    case FocusPhase::Paused:
      resume();
      break;
    case FocusPhase::Break:
      transitionToIdle();
      break;
  }
}

void FocusEngine::startFocus(uint16_t minutes, const char* trigger) {
  if (phase_ != FocusPhase::Idle) return;
  autoFocusPending_ = false;
  const uint16_t planned = clampFocus(minutes == 0 ? focusMinutes_ : minutes);
  focusMinutes_ = planned;
  plannedMs_ = static_cast<uint32_t>(planned) * 60000UL;
  deadlineMs_ = millis() + plannedMs_;
  phase_ = FocusPhase::Focus;
  pausedRemainingMs_ = 0;
  error_.clear();

  const char* source = trigger;
  if (source == nullptr ||
      (strcmp(source, "hardware_button") != 0 &&
       strcmp(source, "ble_proximity") != 0 &&
       strcmp(source, "wifi_hotspot") != 0)) {
    source = "hardware_button";
  }
  strlcpy(trigger_, source, sizeof(trigger_));
  makeUuid(sessionUuid_);
  const String startedAt = time_->isoNow();
  strlcpy(sessionStartedAt_, startedAt.c_str(), sizeof(sessionStartedAt_));

  if (!api_->configured() || !wifi_->connected() || sessionStartedAt_[0] == '\0') {
    return;
  }

  const SessionWriteResult result =
      api_->postSession(sessionUuid_, planned, "active", sessionStartedAt_, "", 0,
                        trigger_);
  if (result.ok) {
    return;
  }
  if (result.activeConflict) {
    error_ = "active_conflict";
    errorUntil_ = millis() + 5000;
    sessionUuid_[0] = '\0';
    transitionToIdle();
    return;
  }
  if (result.status == 401) {
    error_ = "auth";
    errorUntil_ = millis() + 5000;
  }
  // Otherwise the timer runs locally; the completion-only write below is
  // accepted by the idempotent session route.
}

void FocusEngine::startBreak() {
  if (phase_ != FocusPhase::Idle) return;
  plannedMs_ = static_cast<uint32_t>(clampBreak(breakMinutes_)) * 60000UL;
  deadlineMs_ = millis() + plannedMs_;
  phase_ = FocusPhase::Break;
  pausedRemainingMs_ = 0;
}

void FocusEngine::pause() {
  if (phase_ != FocusPhase::Focus) return;
  const uint32_t now = millis();
  pausedRemainingMs_ = deadlineMs_ > now ? deadlineMs_ - now : 0;
  phase_ = FocusPhase::Paused;
}

void FocusEngine::resume() {
  if (phase_ != FocusPhase::Paused) return;
  deadlineMs_ = millis() + pausedRemainingMs_;
  phase_ = FocusPhase::Focus;
}

void FocusEngine::stop() {
  if (phase_ == FocusPhase::Focus || phase_ == FocusPhase::Paused) {
    finishFocus();
  } else if (phase_ == FocusPhase::Break) {
    transitionToIdle();
  }
}

void FocusEngine::finishFocus() {
  const uint32_t now = millis();
  const uint32_t remaining =
      phase_ == FocusPhase::Paused ? pausedRemainingMs_ : (deadlineMs_ > now ? deadlineMs_ - now : 0);
  const uint32_t elapsedMs = plannedMs_ > remaining ? plannedMs_ - remaining : 0;
  const uint16_t actualMinutes = roundMinutes(elapsedMs);
  const uint16_t plannedMinutes =
      static_cast<uint16_t>((plannedMs_ + 59999UL) / 60000UL);
  const String endedAt = time_->isoNow();

  String startedAt = sessionStartedAt_;
  if (startedAt.length() == 0 && endedAt.length() > 0) {
    time_t epoch = 0;
    if (time_->now(epoch)) {
      startedAt = TimeKeeper::isoFromEpoch(
          epoch - static_cast<time_t>(elapsedMs / 1000));
    }
  }

  bool written = false;
  if (sessionUuid_[0] != '\0' && startedAt.length() > 0 &&
      endedAt.length() > 0 && wifi_->connected() && api_->configured()) {
    const SessionWriteResult result = api_->postSession(
        sessionUuid_, plannedMinutes, "completed", startedAt.c_str(),
        endedAt.c_str(), actualMinutes, trigger_);
    written = result.ok;
    if (result.status == 401) {
      error_ = "auth";
      errorUntil_ = millis() + 5000;
    }
  }

  if (!written && sessionUuid_[0] != '\0') {
    PendingSession pending;
    pending.valid = true;
    strlcpy(pending.uuid, sessionUuid_, sizeof(pending.uuid));
    strlcpy(pending.startedAt, startedAt.c_str(), sizeof(pending.startedAt));
    strlcpy(pending.trigger, trigger_, sizeof(pending.trigger));
    pending.plannedMinutes = plannedMinutes;
    pending.actualMinutes = actualMinutes;
    pending.abandoned = false;
    storage_->savePending(pending);
  }

  addDailyMinutes(actualMinutes);
  transitionToIdle();
}

void FocusEngine::transitionToIdle() {
  phase_ = FocusPhase::Idle;
  plannedMs_ = 0;
  deadlineMs_ = 0;
  pausedRemainingMs_ = 0;
  sessionUuid_[0] = '\0';
  sessionStartedAt_[0] = '\0';
  trigger_[0] = '\0';
}

void FocusEngine::retryPending() {
  if (!provisioned_ || !wifi_->connected() || !api_->configured()) return;
  PendingSession pending = storage_->loadPending();
  if (!pending.valid) return;
  if (pending.uuid[0] == '\0' || pending.plannedMinutes < 1 ||
      pending.plannedMinutes > 240) {
    storage_->clearPending();
    return;
  }

  time_t nowEpoch = 0;
  if (!time_->now(nowEpoch)) return;
  String startedAt = pending.startedAt;
  if (startedAt.length() == 0) {
    startedAt = TimeKeeper::isoFromEpoch(
        nowEpoch - static_cast<time_t>(pending.actualMinutes) * 60);
  }
  const String endedAt =
      TimeKeeper::isoFromEpoch(nowEpoch);
  const SessionWriteResult result = api_->postSession(
      pending.uuid, pending.plannedMinutes,
      pending.abandoned ? "abandoned" : "completed", startedAt.c_str(),
      endedAt.c_str(), pending.actualMinutes, pending.trigger);
  if (result.ok) {
    storage_->clearPending();
  } else if (result.status == 401) {
    // The token was revoked; retrying forever only wastes power.
    storage_->clearPending();
    error_ = "auth";
    errorUntil_ = millis() + 5000;
  }
}

void FocusEngine::addDailyMinutes(uint16_t minutes) {
  if (minutes == 0) return;
  refreshDaily();
  uint32_t total = static_cast<uint32_t>(todayMinutes_) + minutes;
  if (total > 1440) total = 1440;
  todayMinutes_ = static_cast<uint16_t>(total);
  const String key = time_->isoDate();
  if (key.length() > 0 && storage_ != nullptr) {
    storage_->saveDaily(key.c_str(), todayMinutes_);
  }
}

void FocusEngine::refreshDaily() {
  if (storage_ == nullptr) return;
  const String key = time_->isoDate();
  if (key.length() == 0) return;
  char storedKey[11] = {};
  uint16_t storedMinutes = 0;
  storage_->loadDaily(storedKey, storedMinutes);
  if (strcmp(storedKey, key.c_str()) == 0) {
    todayMinutes_ = storedMinutes;
  } else {
    todayMinutes_ = 0;
    storage_->saveDaily(key.c_str(), 0);
  }
}

void FocusEngine::setSettings(uint16_t focusMinutes, uint16_t breakMinutes,
                              bool autoFocus, bool dnd) {
  const bool enablingAuto = autoFocus && !autoFocus_;
  focusMinutes_ = clampFocus(focusMinutes);
  breakMinutes_ = clampBreak(breakMinutes);
  autoFocus_ = autoFocus;
  dnd_ = dnd;
  if (!autoFocus_) {
    autoFocusPending_ = false;
  } else if (enablingAuto && provisioned_ && phase_ == FocusPhase::Idle &&
             wifi_ != nullptr && wifi_->connected()) {
    autoFocusPending_ = true;
  }
  if (storage_ != nullptr) {
    storage_->updateSettings(focusMinutes_, breakMinutes_, autoFocus_, dnd_);
  }
}

void FocusEngine::identify(uint16_t seconds) {
  identifyUntil_ = millis() + static_cast<uint32_t>(seconds) * 1000UL;
}

bool FocusEngine::sessionActive() const {
  return phase_ == FocusPhase::Focus || phase_ == FocusPhase::Paused;
}

LedPattern FocusEngine::pattern() const {
  const uint32_t now = millis();
  if (now < identifyUntil_) return LedPattern::FastBlink;
  if (now < errorUntil_) return LedPattern::TripleBlink;
  switch (phase_) {
    case FocusPhase::Focus:
      return LedPattern::Solid;
    case FocusPhase::Paused:
      return LedPattern::SlowBlink;
    case FocusPhase::Break:
      return LedPattern::DoubleBlink;
    default:
      return LedPattern::Breathe;
  }
}

String FocusEngine::infoJson(const char* uid) const {
  JsonDocument doc;
  doc["uid"] = uid == nullptr ? "" : uid;
  doc["name"] = name_;
  doc["fw"] = UNIPILOT_FW_VERSION;
  doc["provisioned"] = provisioned_;
  doc["wifi"] = wifi_ != nullptr && wifi_->connected();
  String out;
  serializeJson(doc, out);
  return out;
}

String FocusEngine::stateJson() const {
  const uint32_t now = millis();
  JsonDocument doc;
  doc["state"] = phaseName(phase_);
  doc["remaining"] = static_cast<uint32_t>((remainingMs(now) + 999) / 1000);
  if (sessionUuid_[0] == '\0') {
    doc["sessionId"] = nullptr;
  } else {
    doc["sessionId"] = sessionUuid_;
  }
  doc["today"] = todayMinutes_;
  doc["urgent"] = summary_.hasUrgentDeadline;
  if (summary_.hasNextDue) {
    doc["nextDue"] = summary_.nextDueMinutes;
  } else {
    doc["nextDue"] = nullptr;
  }
  doc["pending"] = summary_.todayPendingCount;
  doc["wifi"] = wifi_ != nullptr && wifi_->connected();
  doc["server"] = summary_.reachable && wifi_ != nullptr && wifi_->connected();
  if (error_.length() > 0) doc["error"] = error_;
  String out;
  serializeJson(doc, out);
  return out;
}
