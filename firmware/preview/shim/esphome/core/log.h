#pragma once
// Stand-in for ESPHome's log.h in the WebAssembly preview trial: log lines go to the console.
#include <cinttypes>
#include <cstdio>

// ESPHome 2026.12 declares log tags with this macro.
#define ESPHOME_LOG_TAG(name, tag) static constexpr const char *const name = tag
#define ESPHELM_PREVIEW_LOG(level, tag, fmt, ...) std::printf("[" level "][%s] " fmt "\n", tag, ##__VA_ARGS__)
#define ESP_LOGE(tag, fmt, ...) ESPHELM_PREVIEW_LOG("E", tag, fmt, ##__VA_ARGS__)
#define ESP_LOGW(tag, fmt, ...) ESPHELM_PREVIEW_LOG("W", tag, fmt, ##__VA_ARGS__)
#define ESP_LOGI(tag, fmt, ...) ESPHELM_PREVIEW_LOG("I", tag, fmt, ##__VA_ARGS__)
#define ESP_LOGD(tag, fmt, ...) ESPHELM_PREVIEW_LOG("D", tag, fmt, ##__VA_ARGS__)
#define ESP_LOGV(tag, fmt, ...) ((void) 0)
#define ESP_LOGVV(tag, fmt, ...) ((void) 0)
#define ESP_LOGCONFIG(tag, fmt, ...) ESPHELM_PREVIEW_LOG("C", tag, fmt, ##__VA_ARGS__)
