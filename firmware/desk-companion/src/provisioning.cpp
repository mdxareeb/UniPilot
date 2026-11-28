#include "provisioning.h"

#include <mbedtls/sha256.h>
#include <NimBLEDevice.h>

#include "config.h"

namespace {
bool isHex64(const char* value) {
  if (value == nullptr || strlen(value) != 64) return false;
  for (size_t index = 0; index < 64; index++) {
    const char c = value[index];
    if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') ||
          (c >= 'A' && c <= 'F'))) {
      return false;
    }
  }
  return true;
}

bool isUuid(const char* value) {
  if (value == nullptr || strlen(value) != 36) return false;
  for (size_t index = 0; index < 36; index++) {
    if (index == 8 || index == 13 || index == 18 || index == 23) {
      if (value[index] != '-') return false;
    } else if (!isxdigit(static_cast<unsigned char>(value[index]))) {
      return false;
    }
  }
  return true;
}

bool isHttpUrl(const char* value) {
  if (value == nullptr) return false;
  const size_t length = strlen(value);
  if (length < 10 || length > 191) return false;
  return strncmp(value, "http://", 7) == 0 || strncmp(value, "https://", 8) == 0;
}

bool isPrivateHttpUrl(const char* url) {
  if (strncmp(url, "https://", 8) == 0) return true;
  if (strncmp(url, "http://", 7) != 0) return false;
  const char* host = url + 7;
  if (strncmp(host, "[::1]", 5) == 0) {
    const char next = host[5];
    if (next == '\0' || next == ':' || next == '/') return true;
  }
  const size_t hostLength = strcspn(host, ":/");
  if (hostLength == 0 || hostLength >= 64) return false;

  char name[64];
  memcpy(name, host, hostLength);
  name[hostLength] = '\0';
  if (strcmp(name, "localhost") == 0 || strcmp(name, "[::1]") == 0) return true;
  if (hostLength >= 5 && strcmp(name + hostLength - 5, ".local") == 0) return true;

  int a = 0;
  int b = 0;
  int c = 0;
  int d = 0;
  char extra = '\0';
  if (sscanf(name, "%d.%d.%d.%d%c", &a, &b, &c, &d, &extra) != 4) return false;
  if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 ||
      d > 255) {
    return false;
  }
  return a == 127 || a == 10 || (a == 192 && b == 168) ||
         (a == 172 && b >= 16 && b <= 31) || (a == 169 && b == 254);
}

void copyField(char* target, size_t size, const char* source) {
  if (source == nullptr) {
    target[0] = '\0';
    return;
  }
  strlcpy(target, source, size);
}
}  // namespace

void Provisioning::begin(Storage* storage, TimeKeeper* time, ApiClient* api,
                         WifiManager* wifi, BleService* ble) {
  storage_ = storage;
  time_ = time;
  api_ = api;
  wifi_ = wifi;
  ble_ = ble;
  buffer_.reserve(MAX_PROVISION_BYTES);
}

void Provisioning::handleControl(JsonObjectConst control) {
  const char* op = control["op"] | "";
  if (strcmp(op, "provision.begin") == 0) {
    const int total = control["total"] | 0;
    const char* sha = control["sha256"] | "";
    if (total <= 0 || total > static_cast<int>(MAX_PROVISION_BYTES) ||
        !isHex64(sha)) {
      fail("bad_length");
      return;
    }
    buffer_.clear();
    expectedTotal_ = static_cast<uint16_t>(total);
    nextSequence_ = 0;
    expectedSha_ = sha;
    receiving_ = true;
    commitRequested_ = false;
    lastProgress_ = 0;
    notifyStatus("receiving", nullptr, 0);
    Serial.printf("[prov] begin %u bytes\n", static_cast<unsigned>(total));
    return;
  }

  if (strcmp(op, "provision.commit") == 0) {
    if (!receiving_ || buffer_.empty()) {
      fail("bad_length");
      return;
    }
    commitRequested_ = true;
    return;
  }

  if (strcmp(op, "provision.abort") == 0) {
    resetBuffer();
    notifyStatus("error", "aborted");
    return;
  }

  if (strcmp(op, "wipe") == 0) {
    wipeRequested_ = true;
    return;
  }
}

void Provisioning::handleData(const uint8_t* data, size_t length) {
  if (!receiving_ || commitRequested_ || data == nullptr ||
      length <= PROVISION_FRAME_HEADER_BYTES) {
    return;
  }
  if (data[0] != PROVISION_FRAME_VERSION) {
    fail("bad_frame");
    return;
  }
  const uint8_t sequence = data[1];
  const uint16_t total = static_cast<uint16_t>(data[2] | (data[3] << 8));
  const size_t chunkLength = length - PROVISION_FRAME_HEADER_BYTES;

  if (total != expectedTotal_ || sequence != nextSequence_ ||
      buffer_.size() + chunkLength > expectedTotal_) {
    fail("bad_frame");
    return;
  }

  buffer_.insert(buffer_.end(), data + PROVISION_FRAME_HEADER_BYTES,
                 data + length);
  nextSequence_++;

  if (buffer_.size() - lastProgress_ >= 512 ||
      buffer_.size() == expectedTotal_) {
    lastProgress_ = static_cast<uint16_t>(buffer_.size());
    notifyStatus("receiving", nullptr, static_cast<int>(buffer_.size()));
  }
}

void Provisioning::loop() {
  if (wipeRequested_) {
    factoryWipe();
    return;
  }
  if (commitRequested_ && !committing_) {
    commit();
  }
}

bool Provisioning::commit() {
  committing_ = true;
  commitRequested_ = false;

  if (buffer_.size() != expectedTotal_) {
    fail("bad_length");
    return false;
  }

  uint8_t digest[32];
  mbedtls_sha256(buffer_.data(), buffer_.size(), digest, 0);
  char digestHex[65];
  for (size_t index = 0; index < sizeof(digest); index++) {
    snprintf(digestHex + index * 2, 3, "%02x", digest[index]);
  }
  if (!expectedSha_.equalsIgnoreCase(digestHex)) {
    fail("bad_sha");
    return false;
  }

  JsonDocument doc;
  if (deserializeJson(doc, buffer_.data(), buffer_.size()) !=
      DeserializationError::Ok) {
    fail("bad_json");
    return false;
  }

  const int version = doc["v"] | 0;
  const char* name = doc["name"] | "";
  const char* ssid = doc["wifi"]["ssid"] | "";
  const char* password = doc["wifi"]["password"] | "";
  const char* baseUrl = doc["api"]["baseUrl"] | "";
  const char* token = doc["api"]["token"] | "";
  const char* deviceId = doc["api"]["deviceId"] | "";
  const int focusMinutes = doc["settings"]["focusMinutes"] | 0;
  const int breakMinutes = doc["settings"]["breakMinutes"] | 0;

  if (version != 1 || name[0] == '\0' || strlen(name) > 60 || ssid[0] == '\0' ||
      strlen(ssid) > 32 || strlen(password) > 64 || !isHttpUrl(baseUrl) ||
      !isPrivateHttpUrl(baseUrl) || strlen(token) < 20 || strlen(token) > 128 ||
      !isUuid(deviceId) || focusMinutes < 5 || focusMinutes > 180 ||
      breakMinutes < 1 || breakMinutes > 60) {
    fail("bad_json");
    return false;
  }

  DeskSettings next;
  storage_->load(next);
  copyField(next.wifiSsid, sizeof(next.wifiSsid), ssid);
  copyField(next.wifiPassword, sizeof(next.wifiPassword), password);
  copyField(next.apiBase, sizeof(next.apiBase), baseUrl);
  copyField(next.deviceId, sizeof(next.deviceId), deviceId);
  copyField(next.deviceToken, sizeof(next.deviceToken), token);
  copyField(next.name, sizeof(next.name), name);
  next.focusMinutes = static_cast<uint16_t>(focusMinutes);
  next.breakMinutes = static_cast<uint16_t>(breakMinutes);
  next.autoFocus = doc["settings"]["autoFocus"] | true;
  next.dnd = doc["settings"]["dnd"] | false;
  next.provisioned = true;

  Serial.println("[prov] joining Wi-Fi");
  if (!wifi_->connectBlocking(ssid, password, 20000)) {
    fail("wifi_failed");
    restoreStoredWifi();
    return false;
  }

  ApiClient verify;
  verify.configure(baseUrl, token);
  const DeviceSummary summary = verify.fetchSummary();
  if (summary.status == 401) {
    fail("bad_token");
    return false;
  }
  if (summary.status != 200 && summary.status != 429) {
    fail("server_unreachable");
    return false;
  }

  if (!storage_->saveProvisioning(next)) {
    fail("nvs_failed");
    return false;
  }

  Serial.println("[prov] saved, rebooting");
  notifyStatus("saved");
  delay(600);
  ESP.restart();
  return true;
}

void Provisioning::resetBuffer() {
  buffer_.clear();
  expectedTotal_ = 0;
  nextSequence_ = 0;
  expectedSha_ = "";
  receiving_ = false;
  commitRequested_ = false;
  committing_ = false;
  lastProgress_ = 0;
}

void Provisioning::fail(const char* code) {
  Serial.printf("[prov] error %s\n", code == nullptr ? "unknown" : code);
  notifyStatus("error", code);
  resetBuffer();
}

void Provisioning::notifyStatus(const char* state, const char* code, int received) {
  if (ble_ == nullptr) return;
  JsonDocument doc;
  doc["state"] = state;
  if (code != nullptr) doc["code"] = code;
  if (received >= 0) {
    doc["received"] = received;
    doc["total"] = expectedTotal_;
  }
  String json;
  serializeJson(doc, json);
  ble_->notifyProvision(json);
}

void Provisioning::factoryWipe() {
  Serial.println("[prov] factory wipe");
  if (storage_ != nullptr) storage_->clearAll();
  NimBLEDevice::deleteAllBonds();
  delay(200);
  ESP.restart();
}

void Provisioning::restoreStoredWifi() {
  if (storage_ == nullptr || wifi_ == nullptr) return;
  DeskSettings saved;
  storage_->load(saved);
  if (saved.provisioned) {
    wifi_->begin(saved.wifiSsid, saved.wifiPassword);
  }
}
