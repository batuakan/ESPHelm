#pragma once
// Switch buttons (ADR-0065): the text a switch tile shows as a button and its status LED. Mirrors
// packages/schema/src/switchButton.ts; packages/schema/fixtures/switch-button.cases.json proves
// they agree. No ESPHome or LVGL dependencies. Called when a tile is built and when its state
// changes, never per value update of other paths.

#include <cctype>
#include <string>
#include <vector>

namespace esphelm {
namespace switch_button {

/// The button's text: the label (trimmed), else a name from the path (switchButtonText()).
inline std::string text(const std::string &label, const std::string &path) {
  size_t a = 0, b = label.size();
  while (a < b && label[a] == ' ')
    a++;
  while (b > a && label[b - 1] == ' ')
    b--;
  if (b > a)
    return label.substr(a, b - a);
  std::vector<std::string> parts;
  size_t start = 0;
  for (size_t i = 0; i <= path.size(); i++) {
    if (i == path.size() || path[i] == '.') {
      if (i > start)
        parts.push_back(path.substr(start, i - start));
      start = i + 1;
    }
  }
  while (parts.size() > 1 && (parts.back() == "state" || parts.back() == "value"))
    parts.pop_back();
  const std::string last = parts.empty() ? std::string() : parts.back();
  enum Kind { DIGIT, UPPER, LOWER };
  auto kind = [](char c) { return c >= '0' && c <= '9' ? DIGIT : c >= 'A' && c <= 'Z' ? UPPER : LOWER; };
  std::vector<std::string> words;
  std::string word;
  for (char c : last) {
    if (c == '_' || c == '-') {
      if (!word.empty())
        words.push_back(word);
      word.clear();
      continue;
    }
    if (!word.empty()) {
      const Kind prev = kind(word.back()), now = kind(c);
      if ((now == UPPER && prev != UPPER) || ((now == DIGIT) != (prev == DIGIT))) {
        words.push_back(word);
        word.clear();
      }
    }
    word += c;
  }
  if (!word.empty())
    words.push_back(word);
  if (words.empty())
    return "Switch";
  std::string out;
  for (const auto &w : words) {
    bool letters = false, all_upper = true;
    for (char c : w) {
      if (std::isalpha(static_cast<unsigned char>(c))) {
        letters = true;
        all_upper = all_upper && std::isupper(static_cast<unsigned char>(c));
      }
    }
    const bool acronym = w.size() > 1 && letters && all_upper;
    if (!out.empty())
      out += ' ';
    for (char c : w)
      out += acronym ? c : static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  }
  out[0] = static_cast<char>(std::toupper(static_cast<unsigned char>(out[0])));
  return out;
}

/// What the status LED shows (SWITCH_LEDS order).
enum class Led : unsigned char { UNKNOWN, OFF, ON, PENDING, FAILED };

inline Led led(bool online, bool known, bool on, bool pending, bool failed) {
  if (pending)
    return Led::PENDING;
  if (!online || !known)
    return Led::UNKNOWN;
  if (failed)
    return Led::FAILED;
  return on ? Led::ON : Led::OFF;
}

}  // namespace switch_button
}  // namespace esphelm
