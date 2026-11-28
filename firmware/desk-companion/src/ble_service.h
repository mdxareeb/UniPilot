#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <functional>
#include <string>
#include <utility>

class NimBLEServer;
class NimBLECharacteristic;

/**
 * The GATT server.
 *
 * Every readable/writable characteristic is encrypted (`*_ENC`), so the first
 * phone access triggers LE Secure Connections Just Works bonding. The radio is
 * the only inbound command surface; the application handlers are injected by
 * main.cpp.
 */
class BleService {
 public:
  using JsonHandler = std::function<void(JsonObjectConst)>;
  using DataHandler = std::function<void(const uint8_t*, size_t)>;
  using TextProvider = std::function<String()>;

  void begin(const char* uid, const char* displayName);
  void startAdvertising();
  void loop();

  void setControlHandler(JsonHandler handler) { controlHandler_ = std::move(handler); }
  void setCommandHandler(JsonHandler handler) { commandHandler_ = std::move(handler); }
  void setDataHandler(DataHandler handler) { dataHandler_ = std::move(handler); }
  void setInfoProvider(TextProvider provider) { infoProvider_ = std::move(provider); }
  void setStateProvider(TextProvider provider) { stateProvider_ = std::move(provider); }

  void notifyProvision(const String& json);
  void publishState();
  bool connected() const;

  const char* uid() const { return uid_; }

 private:
  friend class DeskServerCallbacks;
  friend class DeskCharacteristicCallbacks;

  enum class Kind { Control, Data, ProvisionStatus, Command, State, Info };

  void handleWrite(Kind kind, const std::string& value);
  void handleRead(Kind kind);
  bool linkEncrypted() const;

  char uid_[10] = {};
  char displayName_[61] = {};
  char advertised_[17] = {};
  bool started_ = false;
  uint32_t lastStateAt_ = 0;

  JsonHandler controlHandler_;
  JsonHandler commandHandler_;
  DataHandler dataHandler_;
  TextProvider infoProvider_;
  TextProvider stateProvider_;

  NimBLEServer* server_ = nullptr;
  NimBLECharacteristic* controlChar_ = nullptr;
  NimBLECharacteristic* dataChar_ = nullptr;
  NimBLECharacteristic* provisionStatusChar_ = nullptr;
  NimBLECharacteristic* commandChar_ = nullptr;
  NimBLECharacteristic* stateChar_ = nullptr;
  NimBLECharacteristic* infoChar_ = nullptr;
};
