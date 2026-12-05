#pragma once
// Stand-in for ESPHome's color.h: font.cpp only needs Color for display printing, which the
// preview leaves out (no USE_DISPLAY).
#include <cstdint>

namespace esphome {
struct Color {};
}  // namespace esphome
