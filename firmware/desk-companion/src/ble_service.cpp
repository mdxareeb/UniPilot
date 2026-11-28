#include "ble_service.h"

#include <NimBLEDevice.h>

#include "config.h"

namespace {

class DeskServerCallbacks : public NimBLEServerCallbacks {
 public:
  void onConnect(NimBLEServer* server) override {
    Serial.printf("[ble] central connected (%u)\n",
                  static_cast<unsigned>(server->getConnectedCount()));
  }

  void onDisconnect(NimBLEServer* server) override {
    Serial.println("[ble] central disconnected");
    // NimBLE does not restart connectable advertising on every core version.
    NimBLEDevice::getAdvertising()->start();
  }
};

}  // namespace

class DeskCharacteristicCallbacks : public NimBLECharacteristicCallbacks {
 public:
  DeskCharacteristicCallbacks(BleService* owner, BleService::Kind kind)
      : owner_(owner), kind_(kind) {}

  void onWrite(NimBLECharacteristic* characteristic) override {
    owner_->handleWrite(kind_, characteristic->getValue());
  }

  void onRead(NimBLECharacteristic* characteristic) override {
    (void)characteristic;
    owner_->handleRead(kind_);
  }

 private:
  BleService* owner_;
  BleService::Kind kind_;
};

void BleService::begin(const char* uid, const char* displayName) {
  strlcpy(uid_, uid, sizeof(uid_));
  strlcpy(displayName_, displayName, sizeof(displayName_));

  char advertised[17];
  // UID is UP-XXXXXX; the advertised suffix keeps the board identifiable in a
  // scan without exposing the account or the device token.
  snprintf(advertised, sizeof(advertised), "UniPilot-%s",
           strlen(uid_) >= 6 ? uid_ + strlen(uid_) - 6 : uid_);
  strlcpy(advertised_, advertised, sizeof(advertised_));

  NimBLEDevice::init(advertised);
  NimBLEDevice::setMTU(517);
  NimBLEDevice::setPower(ESP_PWR_LVL_P9);
  // Bonding + LE Secure Connections, no MITM (Just Works). Every sensitive
  // characteristic is *_ENC, so the phone is prompted on first access.
  NimBLEDevice::setSecurityAuth(true, false, true);
  NimBLEDevice::setSecurityIOCap(BLE_HS_IO_NO_INPUT_OUTPUT);

  server_ = NimBLEDevice::createServer();
  server_->setCallbacks(new DeskServerCallbacks());

  NimBLEService* service = server_->createService(DESK_SERVICE_UUID);

  auto encryptedWrite = static_cast<uint16_t>(
      NIMBLE_PROPERTY::WRITE | NIMBLE_PROPERTY::WRITE_ENC);
  auto encryptedRead =
      static_cast<uint16_t>(NIMBLE_PROPERTY::READ | NIMBLE_PROPERTY::READ_ENC);

  controlChar_ = service->createCharacteristic(DESK_CONTROL_UUID, encryptedWrite);
  dataChar_ = service->createCharacteristic(DESK_DATA_UUID, encryptedWrite);
  commandChar_ = service->createCharacteristic(DESK_COMMAND_UUID, encryptedWrite);
  provisionStatusChar_ = service->createCharacteristic(
      DESK_PROVISION_STATUS_UUID, NIMBLE_PROPERTY::NOTIFY);
  stateChar_ = service->createCharacteristic(
      DESK_STATE_UUID,
      static_cast<uint16_t>(encryptedRead | NIMBLE_PROPERTY::NOTIFY));
  infoChar_ = service->createCharacteristic(DESK_INFO_UUID, encryptedRead);

  controlChar_->setCallbacks(
      new DeskCharacteristicCallbacks(this, Kind::Control));
  dataChar_->setCallbacks(new DeskCharacteristicCallbacks(this, Kind::Data));
  commandChar_->setCallbacks(
      new DeskCharacteristicCallbacks(this, Kind::Command));
  provisionStatusChar_->setCallbacks(
      new DeskCharacteristicCallbacks(this, Kind::ProvisionStatus));
  stateChar_->setCallbacks(new DeskCharacteristicCallbacks(this, Kind::State));
  infoChar_->setCallbacks(new DeskCharacteristicCallbacks(this, Kind::Info));

  service->start();

  started_ = true;
  Serial.printf("[ble] ready as %s\n", advertised_);
}

void BleService::startAdvertising() {
  if (!started_) return;
  NimBLEAdvertising* advertising = NimBLEDevice::getAdvertising();
  advertising->addServiceUUID(DESK_SERVICE_UUID);
  advertising->setName(advertised_);
  advertising->setScanResponse(true);
  advertising->setMinPreferred(0x06);
  advertising->setMaxPreferred(0x12);
  advertising->start();
  Serial.println("[ble] advertising");
}

void BleService::loop() {
  if (!started_) return;
  const uint32_t now = millis();
  if (now - lastStateAt_ >= 1000) {
    lastStateAt_ = now;
    publishState();
  }
}

bool BleService::connected() const {
  return server_ != nullptr && server_->getConnectedCount() > 0;
}

bool BleService::linkEncrypted() const {
  if (server_ == nullptr) return false;
  const size_t count = server_->getConnectedCount();
  for (size_t index = 0; index < count; index++) {
    if (server_->getPeerInfo(index).isEncrypted()) return true;
  }
  return false;
}

void BleService::handleWrite(Kind kind, const std::string& value) {
  if (kind == Kind::Data) {
    if (dataHandler_) {
      dataHandler_(reinterpret_cast<const uint8_t*>(value.data()), value.size());
    }
    return;
  }

  JsonHandler handler =
      kind == Kind::Control
          ? controlHandler_
          : (kind == Kind::Command ? commandHandler_ : nullptr);
  if (!handler) return;

  JsonDocument doc;
  if (deserializeJson(doc, value) != DeserializationError::Ok) {
    Serial.println("[ble] rejected malformed JSON");
    return;
  }
  JsonObjectConst object = doc.as<JsonObjectConst>();
  if (object.isNull()) return;
  handler(object);
}

void BleService::handleRead(Kind kind) {
  const char* text = nullptr;
  String value;
  if (kind == Kind::Info && infoProvider_) {
    value = infoProvider_();
    text = value.c_str();
    if (infoChar_ != nullptr) infoChar_->setValue(std::string(text));
  } else if (kind == Kind::State && stateProvider_) {
    value = stateProvider_();
    text = value.c_str();
    if (stateChar_ != nullptr) stateChar_->setValue(std::string(text));
  }
}

void BleService::notifyProvision(const String& json) {
  if (provisionStatusChar_ == nullptr) return;
  provisionStatusChar_->setValue(std::string(json.c_str()));
  if (linkEncrypted() && provisionStatusChar_->getSubscribedCount() > 0) {
    provisionStatusChar_->notify();
  }
}

void BleService::publishState() {
  if (stateChar_ == nullptr || !stateProvider_) return;
  const String json = stateProvider_();
  stateChar_->setValue(std::string(json.c_str()));
  if (linkEncrypted() && stateChar_->getSubscribedCount() > 0) {
    stateChar_->notify();
  }
}
