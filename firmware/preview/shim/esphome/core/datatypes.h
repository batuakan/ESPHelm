#pragma once
// Stand-in for ESPHome's datatypes.h: only the ConstVector font.h keeps its glyphs in.
#include <cstddef>
#include <cstdint>
#include <cstring>  // ESPHome's helpers.h brings it; font.cpp relies on that

namespace esphome {
template<typename T> class ConstVector {
 public:
  constexpr ConstVector(const T *data, size_t size) : data_(data), size_(size) {}
  const constexpr T &operator[](size_t i) const { return data_[i]; }
  constexpr size_t size() const { return size_; }
  constexpr bool empty() const { return size_ == 0; }

 protected:
  const T *data_;
  size_t size_;
};
}  // namespace esphome
