#include "api_client.h"

#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>

#include "ca_bundle.h"

namespace {
constexpr uint16_t HTTP_TIMEOUT_MS = 6000;
constexpr size_t MAX_RESPONSE_BYTES = 1024;

bool isHttps(const String& url) { return url.startsWith("https://"); }
}  // namespace

void ApiClient::configure(const char* baseUrl, const char* deviceToken) {
  baseUrl_ = baseUrl == nullptr ? "" : baseUrl;
  baseUrl_.trim();
  while (baseUrl_.endsWith("/")) baseUrl_.remove(baseUrl_.length() - 1);
  token_ = deviceToken == nullptr ? "" : deviceToken;
}

bool ApiClient::configured() const {
  return baseUrl_.startsWith("http://") || baseUrl_.startsWith("https://");
}

bool ApiClient::buildUrl(const char* path, String& url) const {
  if (!configured()) return false;
  url = baseUrl_;
  url += path;
  return true;
}

int ApiClient::request(const String& url, const char* method, const String& body,
                       String& responseBody) {
  responseBody = "";
  if (!configured()) return -1;

  HTTPClient http;
  http.setConnectTimeout(HTTP_TIMEOUT_MS);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.setReuse(false);

  int code = -1;
  if (isHttps(url)) {
    WiFiClientSecure client;
    client.setCACert(ROOT_CA_BUNDLE);
    if (!http.begin(client, url)) return -1;
    http.addHeader("X-Device-Token", token_);
    http.addHeader("Accept", "application/json");
    if (body.length() > 0) http.addHeader("Content-Type", "application/json");
    code = strcmp(method, "GET") == 0 ? http.GET() : http.POST(body);
    if (code > 0) responseBody = http.getString();
    http.end();
  } else {
    WiFiClient client;
    if (!http.begin(client, url)) return -1;
    http.addHeader("X-Device-Token", token_);
    http.addHeader("Accept", "application/json");
    if (body.length() > 0) http.addHeader("Content-Type", "application/json");
    code = strcmp(method, "GET") == 0 ? http.GET() : http.POST(body);
    if (code > 0) responseBody = http.getString();
    http.end();
  }

  if (responseBody.length() > MAX_RESPONSE_BYTES) {
    responseBody.remove(MAX_RESPONSE_BYTES);
  }
  return code;
}

DeviceSummary ApiClient::fetchSummary() {
  DeviceSummary summary;
  String url;
  if (!buildUrl("/api/device/summary", url)) return summary;

  String body;
  summary.status = request(url, "GET", "", body);
  summary.reachable = summary.status > 0;
  if (summary.status != 200) return summary;

  JsonDocument doc;
  if (deserializeJson(doc, body) != DeserializationError::Ok) return summary;
  summary.focusMinutes = doc["focusMinutes"] | 25;
  summary.breakMinutes = doc["breakMinutes"] | 5;
  summary.autoFocus = doc["autoFocusEnabled"] | true;
  summary.dnd = doc["dndEnabled"] | false;
  summary.hasUrgentDeadline = doc["hasUrgentDeadline"] | false;
  if (doc["nextDueInMinutes"].is<int>()) {
    summary.hasNextDue = true;
    summary.nextDueMinutes = doc["nextDueInMinutes"].as<uint32_t>();
  }
  summary.todayPendingCount = doc["todayPendingCount"] | 0;
  const char* serverTime = doc["serverTime"] | "";
  summary.serverTime = serverTime;
  return summary;
}

SessionWriteResult ApiClient::postSession(const char* clientUuid,
                                          uint16_t plannedMinutes,
                                          const char* status,
                                          const char* startedAt,
                                          const char* endedAt,
                                          int actualMinutes,
                                          const char* triggerSource) {
  SessionWriteResult result;
  String url;
  if (!buildUrl("/api/device/sessions", url)) return result;

  JsonDocument doc;
  doc["clientSessionUuid"] = clientUuid;
  doc["plannedMinutes"] = plannedMinutes;
  doc["status"] = status;
  doc["startedAt"] = startedAt;
  doc["triggerSource"] = triggerSource;
  if (endedAt != nullptr && endedAt[0] != '\0') {
    doc["endedAt"] = endedAt;
    doc["actualMinutes"] = actualMinutes;
  }

  String requestBody;
  serializeJson(doc, requestBody);
  String responseBody;
  result.status = request(url, "POST", requestBody, responseBody);
  result.ok = result.status == 200;
  if (result.status == 409) result.activeConflict = true;

  if (!result.ok && responseBody.length() > 0) {
    JsonDocument response;
    if (deserializeJson(response, responseBody) == DeserializationError::Ok) {
      const char* message = response["error"] | "";
      result.message = message;
    }
  }
  return result;
}
