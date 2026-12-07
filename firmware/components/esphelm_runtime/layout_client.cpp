#include "layout_client.h"
#include "server_tls.h"

#include "esphome/core/log.h"

#include <algorithm>
#include <cstring>

#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
#include <esp_http_client.h>
#include <freertos/FreeRTOS.h>
#include <freertos/task.h>
#endif

#ifdef USE_HOST
#include <chrono>
#include <thread>
#include <ixwebsocket/IXHttpClient.h>
#endif

namespace esphome {
namespace esphelm_runtime {

static const char *const TAG = "esphelm.http";
static const int TIMEOUT_MS = 5000;

void LayoutClient::start() {
  std::lock_guard<std::mutex> lock(this->mutex_);
  if (this->started_)
    return;
  this->started_ = true;
#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
  // esp_http_client needs a few KB of stack; 8 KB leaves room for TLS-free HTTP and logging.
  xTaskCreate([](void *self) { static_cast<LayoutClient *>(self)->run_(); }, "esphelm_http", 8192, this, 5,
              nullptr);
#else
  std::thread([this]() { this->run_(); }).detach();
#endif
}

void LayoutClient::submit(HttpRequest &&request) {
  std::lock_guard<std::mutex> lock(this->mutex_);
  for (auto &p : this->pending_) {
    if (p.kind == request.kind) {
      p = std::move(request);
      return;
    }
  }
  this->pending_.push_back(std::move(request));
}

bool LayoutClient::poll(HttpResult &out) {
  std::lock_guard<std::mutex> lock(this->mutex_);
  if (this->done_.empty())
    return false;
  out = std::move(this->done_.front());
  this->done_.pop_front();
  return true;
}

bool LayoutClient::busy() const {
  std::lock_guard<std::mutex> lock(this->mutex_);
  return this->in_flight_ || !this->pending_.empty();
}

void LayoutClient::run_() {
  for (;;) {
    HttpRequest request;
    bool have = false;
    {
      std::lock_guard<std::mutex> lock(this->mutex_);
      if (!this->pending_.empty()) {
        request = std::move(this->pending_.front());
        this->pending_.pop_front();
        this->in_flight_ = true;
        have = true;
      }
    }
    if (!have) {
#ifdef USE_ESP32_FRAMEWORK_ESP_IDF
      vTaskDelay(pdMS_TO_TICKS(50));
#else
      std::this_thread::sleep_for(std::chrono::milliseconds(50));
#endif
      continue;
    }
    HttpResult result = this->perform_(request);
    std::lock_guard<std::mutex> lock(this->mutex_);
    this->done_.push_back(std::move(result));
    this->in_flight_ = false;
  }
}

#ifdef USE_ESP32_FRAMEWORK_ESP_IDF

namespace {
struct Capture {
  std::string etag;
};

esp_err_t on_http_event(esp_http_client_event_t *evt) {
  if (evt->event_id == HTTP_EVENT_ON_HEADER && evt->user_data != nullptr &&
      strcasecmp(evt->header_key, "ETag") == 0) {
    static_cast<Capture *>(evt->user_data)->etag = evt->header_value;
  }
  return ESP_OK;
}
}  // namespace

/// Internal RAM, where std::string grows (CONFIG_SPIRAM_USE_CAPS_ALLOC: new/malloc never use
/// PSRAM), has a block of `bytes` with room to spare. Exceptions are off, so a failed allocation
/// in a std::string aborts and restarts the display: ask first.
static bool internal_room(size_t bytes) {
  return heap_caps_get_largest_free_block(MALLOC_CAP_DEFAULT) >= bytes + 16 * 1024;
}

static void out_of_memory(HttpResult &result, size_t bytes) {
  ESP_LOGW(TAG, "No memory for a %u byte answer", (unsigned) bytes);
  result.status = 0;  // a transport error to the caller: tried again later
  result.error = "out of memory";
  result.body.clear();
  result.body.shrink_to_fit();
  result.blob.reset();
  result.blob_size = 0;
}

static void read_string(esp_http_client_handle_t client, int64_t content_length, size_t max_body,
                        HttpResult &result) {
  if (content_length > 0) {
    // Exactly the body: a string doubling its way up would ask for twice the memory.
    if (!internal_room(static_cast<size_t>(content_length) + 1)) {
      out_of_memory(result, static_cast<size_t>(content_length));
      return;
    }
    result.body.reserve(static_cast<size_t>(content_length));
  }
  char buf[1024];
  int n;
  while ((n = esp_http_client_read(client, buf, sizeof(buf))) > 0) {
    if (result.body.size() + n > max_body) {
      result.truncated = true;
      break;
    }
    const size_t need = result.body.size() + n;
    if (need > result.body.capacity() && !internal_room(std::max(need, 2 * result.body.capacity()) + 1)) {
      out_of_memory(result, need);
      return;
    }
    result.body.append(buf, n);
  }
}

static void read_blob(esp_http_client_handle_t client, int64_t content_length, size_t max_body,
                      HttpResult &result) {
  // No length (chunked: -1) reads up to the most the caller takes; an empty answer reads nothing.
  if (content_length == 0)
    return;
  const size_t cap = content_length > 0 ? static_cast<size_t>(content_length) : max_body;
  result.blob.reset(static_cast<uint8_t *>(heap_caps_malloc(cap, MALLOC_CAP_SPIRAM | MALLOC_CAP_8BIT)));
  if (!result.blob) {
    out_of_memory(result, cap);
    return;
  }
  size_t len = 0;
  int n;
  while (len < cap && (n = esp_http_client_read(client, reinterpret_cast<char *>(result.blob.get()) + len,
                                                static_cast<int>(cap - len))) > 0)
    len += static_cast<size_t>(n);
  if (len == cap && content_length < 0) {
    // No length given and the buffer is full: anything more is too much.
    char extra;
    if (esp_http_client_read(client, &extra, 1) > 0)
      result.truncated = true;
  }
  result.blob_size = len;
}

HttpResult LayoutClient::perform_(const HttpRequest &request) {
  HttpResult result;
  result.kind = request.kind;
  result.tag = request.tag;
  Capture capture;
  esp_http_client_config_t config = {};
  config.url = request.url.c_str();
  config.method = request.body.empty() ? HTTP_METHOD_GET : HTTP_METHOD_POST;
  config.timeout_ms = TIMEOUT_MS;
  config.event_handler = on_http_event;
  config.user_data = &capture;
  config.disable_auto_redirect = true;
  apply_server_tls(config, request.url);
  esp_http_client_handle_t client = esp_http_client_init(&config);
  if (client == nullptr) {
    result.error = "esp_http_client_init failed";
    return result;
  }
  std::string auth;
  if (!request.token.empty()) {
    auth = "Bearer " + request.token;
    esp_http_client_set_header(client, "Authorization", auth.c_str());
  }
  if (!request.if_none_match.empty())
    esp_http_client_set_header(client, "If-None-Match", request.if_none_match.c_str());
  if (!request.body.empty())
    esp_http_client_set_header(client, "Content-Type", "application/json");

  esp_err_t err = esp_http_client_open(client, request.body.size());
  if (err == ESP_OK && !request.body.empty() &&
      esp_http_client_write(client, request.body.data(), request.body.size()) < 0) {
    err = ESP_FAIL;
  }
  if (err != ESP_OK) {
    result.error = esp_err_to_name(err);
    esp_http_client_cleanup(client);
    return result;
  }
  const int64_t content_length = esp_http_client_fetch_headers(client);
  result.status = esp_http_client_get_status_code(client);
  if (content_length > 0 && static_cast<size_t>(content_length) > request.max_body) {
    result.truncated = true;  // refuse before reading a body the device cannot hold
  } else if (request.large) {
    read_blob(client, content_length, request.max_body, result);
  } else {
    read_string(client, content_length, request.max_body, result);
  }
  result.etag = capture.etag;
  esp_http_client_close(client);
  esp_http_client_cleanup(client);
  return result;
}

#else  // host (SDL) build

HttpResult LayoutClient::perform_(const HttpRequest &request) {
  HttpResult result;
  result.kind = request.kind;
  result.tag = request.tag;
  ix::HttpClient http;
  apply_server_tls(http, request.url);
  ix::HttpRequestArgsPtr args = http.createRequest();
  args->connectTimeout = TIMEOUT_MS / 1000;
  args->transferTimeout = TIMEOUT_MS / 1000;
  ix::WebSocketHttpHeaders headers;
  if (!request.token.empty())
    headers["Authorization"] = "Bearer " + request.token;
  if (!request.if_none_match.empty())
    headers["If-None-Match"] = request.if_none_match;
  if (!request.body.empty())
    headers["Content-Type"] = "application/json";
  args->extraHeaders = headers;
  ix::HttpResponsePtr response =
      request.body.empty() ? http.get(request.url, args) : http.post(request.url, request.body, args);
  if (!response || response->statusCode == 0) {
    result.error = response ? response->errorMsg : "no response";
    return result;
  }
  result.status = response->statusCode;
  auto it = response->headers.find("ETag");
  if (it != response->headers.end())
    result.etag = it->second;
  if (response->body.size() > request.max_body) {
    result.truncated = true;
  } else if (request.large) {
    result.blob.reset(new uint8_t[response->body.size() + 1]);
    std::memcpy(result.blob.get(), response->body.data(), response->body.size());
    result.blob_size = response->body.size();
  } else {
    result.body = response->body;
  }
  return result;
}

#endif

}  // namespace esphelm_runtime
}  // namespace esphome
