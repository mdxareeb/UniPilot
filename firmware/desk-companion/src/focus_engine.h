#pragma once

#include <Arduino.h>

#include "api_client.h"
#include "board_io.h"
#include "storage.h"
#include "time_keeper.h"
#include "wifi_manager.h"

enum class FocusPhase { Idle, Focus, Break, Paused };

/** The one state machine behind the LED, button and BLE state notifications. */
class FocusEngine {
 public:
  void begin(Storage* storage, TimeKeeper* time, ApiClient* api,
             WifiManager* wifi);
  void loop();

  void onButton();
  void startFocus(uint16_t minutes, const char* trigger);
  void startBreak();
  void pause();
  void resume();
  void stop();

  void applySummary(const DeviceSummary& summary);
  void requestSync() { forceSummary_ = true; }
  void setSettings(uint16_t focusMinutes, uint16_t breakMinutes, bool autoFocus,
                   bool dnd);
  void identify(uint16_t seconds);
  void setProvisioned(bool provisioned) { provisioned_ = provisioned; }

  FocusPhase phase() const { return phase_; }
  bool sessionActive() const;
  LedPattern pattern() const;
  String infoJson(const char* uid) const;
  String stateJson() const;

 private:
  void transitionToIdle();
  void finishFocus();
  void pollSummary();
  void retryPending();
  void addDailyMinutes(uint16_t minutes);
  void refreshDaily();
  uint32_t remainingMs(uint32_t now) const;

  Storage* storage_ = nullptr;
  TimeKeeper* time_ = nullptr;
  ApiClient* api_ = nullptr;
  WifiManager* wifi_ = nullptr;

  FocusPhase phase_ = FocusPhase::Idle;
  uint16_t focusMinutes_ = 25;
  uint16_t breakMinutes_ = 5;
  uint32_t plannedMs_ = 0;
  uint32_t deadlineMs_ = 0;
  uint32_t pausedRemainingMs_ = 0;
  char sessionUuid_[37] = {};
  char sessionStartedAt_[21] = {};
  char trigger_[20] = {};
  char name_[61] = {};
  bool autoFocus_ = true;
  bool dnd_ = false;
  bool provisioned_ = false;
  bool lastWifiConnected_ = false;
  bool autoFocusPending_ = false;

  DeviceSummary summary_;
  uint32_t lastSummaryAttemptAt_ = 0;
  uint32_t lastPendingAttemptAt_ = 0;
  uint32_t lastDailyCheckAt_ = 0;
  bool forceSummary_ = true;

  uint16_t todayMinutes_ = 0;
  uint32_t identifyUntil_ = 0;
  uint32_t errorUntil_ = 0;
  String error_;
};
