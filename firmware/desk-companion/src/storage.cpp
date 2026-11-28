#include "storage.h"

#include <Preferences.h>

namespace {
constexpr const char* NVS_NAMESPACE = "unipilot";
}  // namespace

bool Storage::begin() {
  Preferences prefs;
  ready_ = prefs.begin(NVS_NAMESPACE, false);
  return ready_;
}

void Storage::load(DeskSettings& out) const {
  if (!ready_) return;
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, true)) return;

  prefs.getString("wifi_ssid", out.wifiSsid, sizeof(out.wifiSsid));
  prefs.getString("wifi_pass", out.wifiPassword, sizeof(out.wifiPassword));
  prefs.getString("api_base", out.apiBase, sizeof(out.apiBase));
  prefs.getString("device_id", out.deviceId, sizeof(out.deviceId));
  prefs.getString("device_tok", out.deviceToken, sizeof(out.deviceToken));
  prefs.getString("name", out.name, sizeof(out.name));
  out.focusMinutes = prefs.getUShort("focus_min", out.focusMinutes);
  out.breakMinutes = prefs.getUShort("break_min", out.breakMinutes);
  out.autoFocus = prefs.getBool("auto_focus", out.autoFocus);
  out.dnd = prefs.getBool("dnd", out.dnd);
  out.provisioned = prefs.getBool("provisioned", false);
  prefs.end();
}

bool Storage::saveProvisioning(const DeskSettings& settings) {
  if (!ready_) return false;
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, false)) return false;
  prefs.putString("wifi_ssid", settings.wifiSsid);
  prefs.putString("wifi_pass", settings.wifiPassword);
  prefs.putString("api_base", settings.apiBase);
  prefs.putString("device_id", settings.deviceId);
  prefs.putString("device_tok", settings.deviceToken);
  prefs.putString("name", settings.name);
  prefs.putUShort("focus_min", settings.focusMinutes);
  prefs.putUShort("break_min", settings.breakMinutes);
  prefs.putBool("auto_focus", settings.autoFocus);
  prefs.putBool("dnd", settings.dnd);
  prefs.putBool("provisioned", true);

  // Verify the write instead of assuming it: a full/partitioned NVS must fail
  // setup now, not after a reboot that looks unprovisioned.
  const bool ok =
      prefs.getBool("provisioned", false) &&
      prefs.getString("api_base", "") == settings.apiBase &&
      prefs.getString("device_id", "") == settings.deviceId &&
      prefs.getString("device_tok", "") == settings.deviceToken &&
      prefs.getString("wifi_ssid", "") == settings.wifiSsid &&
      prefs.getUShort("focus_min", 0) == settings.focusMinutes;
  prefs.end();
  return ok;
}

void Storage::updateSettings(uint16_t focusMinutes, uint16_t breakMinutes,
                             bool autoFocus, bool dnd) {
  if (!ready_) return;
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, false)) return;
  prefs.putUShort("focus_min", focusMinutes);
  prefs.putUShort("break_min", breakMinutes);
  prefs.putBool("auto_focus", autoFocus);
  prefs.putBool("dnd", dnd);
  prefs.end();
}

void Storage::updateName(const char* name) {
  if (!ready_ || name == nullptr) return;
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, false)) return;
  prefs.putString("name", name);
  prefs.end();
}

PendingSession Storage::loadPending() const {
  PendingSession pending;
  if (!ready_) return pending;
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, true)) return pending;
  pending.valid = prefs.getBool("pend_valid", false);
  if (pending.valid) {
    prefs.getString("pend_uuid", pending.uuid, sizeof(pending.uuid));
    prefs.getString("pend_start", pending.startedAt, sizeof(pending.startedAt));
    prefs.getString("pend_trigger", pending.trigger, sizeof(pending.trigger));
    pending.plannedMinutes = prefs.getUShort("pend_planned", 25);
    pending.actualMinutes = prefs.getUShort("pend_actual", 0);
    pending.abandoned = prefs.getBool("pend_abandoned", false);
  }
  prefs.end();
  return pending;
}

void Storage::savePending(const PendingSession& pending) {
  if (!ready_) return;
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, false)) return;
  prefs.putBool("pend_valid", pending.valid);
  if (pending.valid) {
    prefs.putString("pend_uuid", pending.uuid);
    prefs.putString("pend_start", pending.startedAt);
    prefs.putString("pend_trigger", pending.trigger);
    prefs.putUShort("pend_planned", pending.plannedMinutes);
    prefs.putUShort("pend_actual", pending.actualMinutes);
    prefs.putBool("pend_abandoned", pending.abandoned);
  }
  prefs.end();
}

void Storage::clearPending() {
  if (!ready_) return;
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, false)) return;
  prefs.putBool("pend_valid", false);
  prefs.end();
}

void Storage::loadDaily(char dateOut[11], uint16_t& minutesOut) const {
  dateOut[0] = '\0';
  minutesOut = 0;
  if (!ready_) return;
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, true)) return;
  prefs.getString("day_key", dateOut, 11);
  minutesOut = prefs.getUShort("day_min", 0);
  prefs.end();
}

void Storage::saveDaily(const char date[11], uint16_t minutes) {
  if (!ready_) return;
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, false)) return;
  prefs.putString("day_key", date);
  prefs.putUShort("day_min", minutes);
  prefs.end();
}

void Storage::clearAll() {
  if (!ready_) return;
  Preferences prefs;
  if (!prefs.begin(NVS_NAMESPACE, false)) return;
  prefs.clear();
  prefs.end();
  ready_ = false;
}
