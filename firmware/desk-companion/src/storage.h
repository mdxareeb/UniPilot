#pragma once

#include <Arduino.h>

/** The complete persistent state of one board (NVS namespace `unipilot`). */
struct DeskSettings {
  char wifiSsid[33] = {};
  char wifiPassword[65] = {};
  char apiBase[192] = {};
  char deviceId[37] = {};
  char deviceToken[129] = {};
  char name[61] = "UniPilot Desk";
  uint16_t focusMinutes = 25;
  uint16_t breakMinutes = 5;
  bool autoFocus = true;
  bool dnd = false;
  bool provisioned = false;
};

/** A finished session that could not reach the server yet. */
struct PendingSession {
  bool valid = false;
  char uuid[37] = {};
  char startedAt[21] = {};
  char trigger[20] = "hardware_button";
  uint16_t plannedMinutes = 25;
  uint16_t actualMinutes = 0;
  bool abandoned = false;
};

class Storage {
 public:
  bool begin();
  void load(DeskSettings& out) const;

  /** Persist provisioning only after Wi-Fi + API verification succeeded. */
  bool saveProvisioning(const DeskSettings& settings);
  void updateSettings(uint16_t focusMinutes, uint16_t breakMinutes, bool autoFocus,
                      bool dnd);
  void updateName(const char* name);

  PendingSession loadPending() const;
  void savePending(const PendingSession& pending);
  void clearPending();

  void loadDaily(char dateOut[11], uint16_t& minutesOut) const;
  void saveDaily(const char date[11], uint16_t minutes);

  void clearAll();

 private:
  bool ready_ = false;
};
