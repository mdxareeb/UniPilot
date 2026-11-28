#pragma once

#include <Arduino.h>

/**
 * Bare-ESP32 Desk Companion board map.
 *
 * There is no OLED and no encoder: the onboard LED and the BOOT button are the
 * only physical UI. LED_ACTIVE_HIGH is a compile-time constant because some
 * dev boards wire the LED through a transistor and invert it; changing this
 * one line is the only board-specific edit.
 */

static constexpr uint8_t PIN_LED = 2;
static constexpr uint8_t PIN_BUTTON = 0;
static constexpr bool LED_ACTIVE_HIGH = true;
static constexpr uint32_t BUTTON_DEBOUNCE_MS = 30;
static constexpr uint32_t BUTTON_SHORT_PRESS_MS = 800;
static constexpr uint32_t BUTTON_FACTORY_HOLD_MS = 5000;

enum class LedPattern {
  Off,
  Solid,
  Breathe,
  SlowBlink,
  FastBlink,
  DoubleBlink,
  TripleBlink,
};

/**
 * The non-blocking physical edge: debounced short press, 5-second factory
 * hold, and one PWM channel for the LED. No delay() in the LED loop.
 */
class BoardIo {
 public:
  using PressHandler = void (*)();
  using FactoryResetHandler = void (*)();

  void begin(PressHandler onShortPress, FactoryResetHandler onFactoryReset);
  void loop();
  void setPattern(LedPattern pattern);
  LedPattern pattern() const { return pattern_; }

 private:
  void applyPattern(uint32_t now);

  PressHandler onShortPress_ = nullptr;
  FactoryResetHandler onFactoryReset_ = nullptr;
  LedPattern pattern_ = LedPattern::Off;
  bool pressed_ = false;
  bool holdFired_ = false;
  uint32_t pressStartedAt_ = 0;
  uint32_t lastEdgeAt_ = 0;
};
