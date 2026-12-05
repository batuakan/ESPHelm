#pragma once
// Stand-in for ESPHome's hal.h in the WebAssembly preview trial: the harness owns the clock.
#include <cstdint>

namespace esphome {
uint32_t millis();
}  // namespace esphome
