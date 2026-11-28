#include "board_io.h"

namespace {
constexpr uint8_t LED_PWM_CHANNEL = 0;
constexpr uint32_t LED_PWM_FREQ = 5000;
constexpr uint8_t LED_PWM_BITS = 8;
constexpr uint16_t LED_FULL = (1u << LED_PWM_BITS) - 1;

uint16_t invertDuty(uint8_t level) {
  return LED_ACTIVE_HIGH ? level : LED_FULL - level;
}
}  // namespace

void BoardIo::begin(PressHandler onShortPress, FactoryResetHandler onFactoryReset) {
  onShortPress_ = onShortPress;
  onFactoryReset_ = onFactoryReset;

  pinMode(PIN_BUTTON, INPUT_PULLUP);
  ledcSetup(LED_PWM_CHANNEL, LED_PWM_FREQ, LED_PWM_BITS);
  ledcAttachPin(PIN_LED, LED_PWM_CHANNEL);
  ledcWrite(LED_PWM_CHANNEL, invertDuty(0));
}

void BoardIo::setPattern(LedPattern pattern) {
  if (pattern_ == pattern) return;
  pattern_ = pattern;
}

void BoardIo::loop() {
  const uint32_t now = millis();
  const bool down = digitalRead(PIN_BUTTON) == LOW;

  if (down && !pressed_ && now - lastEdgeAt_ >= BUTTON_DEBOUNCE_MS) {
    pressed_ = true;
    holdFired_ = false;
    pressStartedAt_ = now;
    lastEdgeAt_ = now;
  } else if (!down && pressed_ && now - lastEdgeAt_ >= BUTTON_DEBOUNCE_MS) {
    const uint32_t held = now - pressStartedAt_;
    pressed_ = false;
    lastEdgeAt_ = now;
    if (!holdFired_ && held >= BUTTON_DEBOUNCE_MS && held < BUTTON_SHORT_PRESS_MS) {
      if (onShortPress_ != nullptr) onShortPress_();
    }
  }

  if (pressed_ && !holdFired_ && now - pressStartedAt_ >= BUTTON_FACTORY_HOLD_MS) {
    holdFired_ = true;
    if (onFactoryReset_ != nullptr) onFactoryReset_();
  }

  applyPattern(now);
}

void BoardIo::applyPattern(uint32_t now) {
  uint16_t level = 0;
  switch (pattern_) {
    case LedPattern::Off:
      level = 0;
      break;
    case LedPattern::Solid:
      level = LED_FULL;
      break;
    case LedPattern::Breathe: {
      // 4-second triangle wave, 2.5 s..255.
      const uint32_t period = 4000;
      const uint32_t phase = now % period;
      const uint32_t half = period / 2;
      const uint32_t up = phase < half ? phase : period - phase;
      level = static_cast<uint16_t>(16 + (up * (LED_FULL - 16)) / half);
      break;
    }
    case LedPattern::SlowBlink:
      level = (now / 500) % 2 == 0 ? LED_FULL : 0;
      break;
    case LedPattern::FastBlink:
      level = (now / 100) % 2 == 0 ? LED_FULL : 0;
      break;
    case LedPattern::DoubleBlink: {
      const uint32_t phase = now % 2000;
      level = (phase < 120 || (phase >= 240 && phase < 360)) ? LED_FULL : 0;
      break;
    }
    case LedPattern::TripleBlink: {
      const uint32_t phase = now % 1500;
      level = (phase < 100 || (phase >= 200 && phase < 300) ||
               (phase >= 400 && phase < 500))
                  ? LED_FULL
                  : 0;
      break;
    }
  }
  ledcWrite(LED_PWM_CHANNEL, invertDuty(static_cast<uint8_t>(level)));
}
