/*
 * ============================================================
 * ESP32 Relay QR Payment Controller
 * ============================================================
 * 
 * Chức năng:
 * - Kết nối WiFi
 * - Đọc trạng thái relay từ Firebase Realtime Database
 * - Điều khiển relay (đóng/mở)
 * - Tự động tắt relay khi hết thời gian
 * - Hiển thị mã QR chuyển khoản trên màn hình TFT ST7789
 * - Hiển thị trạng thái và thời gian đếm ngược
 * 
 * Phần cứng:
 * - ESP32 DevKit
 * - Màn hình TFT ST7789 240x240 (SPI)
 * - Module Relay 5V (1 kênh, active LOW)
 * 
 * Thư viện cần cài:
 * - TFT_eSPI (by Bodmer) - Cấu hình trong User_Setup.h
 * - Firebase ESP Client (by mobizt)
 * - qrcode (by Richard Moore)
 * - ArduinoJson
 * - NTPClient
 * 
 * Kết nối:
 * - Relay IN  -> GPIO 26
 * - TFT MOSI  -> GPIO 23
 * - TFT SCK   -> GPIO 18
 * - TFT CS    -> GPIO 5
 * - TFT DC    -> GPIO 16
 * - TFT RST   -> GPIO 17
 * - TFT BL    -> GPIO 4 (Backlight)
 * ============================================================
 */

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <FirebaseESP32.h>
#include <TFT_eSPI.h>
#include <qrcode.h>
#include <time.h>

// ============================================================
// CONFIGURATION - MODIFY THESE VALUES
// ============================================================

// WiFi credentials
#define WIFI_SSID "YOUR_WIFI_SSID"
#define WIFI_PASSWORD "YOUR_WIFI_PASSWORD"

// Firebase configuration
#define FIREBASE_HOST "your-project.firebaseio.com"
#define FIREBASE_API_KEY "AIzaSy_YOUR_API_KEY"

// Relay configuration
#define RELAY_PIN 26
#define RELAY_ACTIVE_LOW true  // Set to false if relay is active HIGH

// TFT Display pins (for TFT_eSPI User_Setup.h)
// These are defined in TFT_eSPI library's User_Setup.h file
// Update User_Setup.h with:
// #define ST7789_DRIVER
// #define TFT_WIDTH  240
// #define TFT_HEIGHT 240
// #define TFT_MOSI 23
// #define TFT_SCLK 18
// #define TFT_CS    5
// #define TFT_DC   16
// #define TFT_RST  17

#define TFT_BL 4  // Backlight pin

// Bank information for QR code
#define BANK_CODE "MB"           // Bank short code
#define BANK_BIN "970422"        // MB Bank BIN
#define ACCOUNT_NUMBER "0123456789"
#define ACCOUNT_NAME "NGUYEN VAN A"
#define DEFAULT_AMOUNT 20000     // 20.000 VND
#define QR_DESCRIPTION "Thanh toan dich vu"

// NTP time sync
#define NTP_SERVER "pool.ntp.org"
#define GMT_OFFSET_SEC 25200     // GMT+7 (Vietnam)
#define DAYLIGHT_OFFSET_SEC 0

// Relay duration
#define RELAY_DURATION_SEC 4500  // 1h15m = 4500 seconds

// ============================================================
// GLOBAL VARIABLES
// ============================================================
TFT_eSPI tft = TFT_eSPI();

FirebaseData firebaseData;
FirebaseData streamData;
FirebaseAuth auth;
FirebaseConfig fbConfig;

bool relayState = false;
unsigned long relayEndTime = 0;
unsigned long relayStartTime = 0;
unsigned long lastFirebaseCheck = 0;
unsigned long lastDisplayUpdate = 0;
bool wifiConnected = false;
bool firebaseConnected = false;
bool qrDisplayed = false;

// Colors for vintage theme
#define COLOR_BG       0xF7BE  // Warm cream
#define COLOR_TEXT     0x3186  // Dark brown
#define COLOR_ACCENT   0x8C41  // Gold brown
#define COLOR_GREEN    0x5E85  // OliveDrab 
#define COLOR_RED      0xA945  // Sienna
#define COLOR_LIGHT    0xDEDB  // Light cream
#define COLOR_DARK     0x2945  // Very dark brown
#define COLOR_WHITE    0xFFFF
#define COLOR_BLACK    0x0000

// ============================================================
// SETUP
// ============================================================
void setup() {
  Serial.begin(115200);
  Serial.println("\n=== ESP32 Relay QR Payment ===");

  // Initialize relay
  pinMode(RELAY_PIN, OUTPUT);
  setRelay(false);

  // Initialize TFT display
  initDisplay();

  // Show boot screen
  showBootScreen();

  // Connect WiFi
  connectWiFi();

  // Sync time
  configTime(GMT_OFFSET_SEC, DAYLIGHT_OFFSET_SEC, NTP_SERVER);
  Serial.println("Syncing time with NTP...");

  // Initialize Firebase
  initFirebase();

  // Generate and display QR code
  displayQRCode();
}

// ============================================================
// MAIN LOOP
// ============================================================
void loop() {
  // Check WiFi connection
  if (WiFi.status() != WL_CONNECTED) {
    wifiConnected = false;
    if (millis() - lastFirebaseCheck > 10000) {
      Serial.println("WiFi disconnected. Reconnecting...");
      connectWiFi();
      lastFirebaseCheck = millis();
    }
  } else {
    wifiConnected = true;
  }

  // Check relay timer
  checkRelayTimer();

  // Update display every second
  if (millis() - lastDisplayUpdate > 1000) {
    updateStatusDisplay();
    lastDisplayUpdate = millis();
  }

  // Firebase stream handling is automatic via callbacks

  delay(100);
}

// ============================================================
// DISPLAY FUNCTIONS
// ============================================================
void initDisplay() {
  tft.init();
  tft.setRotation(0);
  tft.fillScreen(COLOR_BG);

  // Backlight
  pinMode(TFT_BL, OUTPUT);
  digitalWrite(TFT_BL, HIGH);

  Serial.println("Display initialized");
}

void showBootScreen() {
  tft.fillScreen(COLOR_DARK);

  // Title
  tft.setTextColor(COLOR_BG);
  tft.setTextSize(2);
  tft.setTextDatum(MC_DATUM);  // Middle center
  tft.drawString("Relay QR", 120, 80);
  tft.drawString("Payment", 120, 110);

  // Ornament
  tft.setTextColor(COLOR_ACCENT);
  tft.setTextSize(1);
  tft.drawString("--- * ---", 120, 145);

  // Version
  tft.setTextColor(COLOR_LIGHT);
  tft.drawString("Vintage Edition v1.0", 120, 180);
  tft.drawString("ESP32 IoT System", 120, 200);

  delay(2000);
  tft.fillScreen(COLOR_BG);
}

void displayQRCode() {
  tft.fillScreen(COLOR_BG);

  // Title bar
  tft.fillRect(0, 0, 240, 28, COLOR_DARK);
  tft.setTextColor(COLOR_BG);
  tft.setTextSize(1);
  tft.setTextDatum(MC_DATUM);
  tft.drawString("CHUYEN KHOAN QR", 120, 14);

  // Build VietQR string
  String qrContent = buildVietQRString();

  // Generate QR code
  QRCode qrcode;
  uint8_t qrcodeData[qrcode_getBufferSize(10)];  // version 10
  qrcode_initText(&qrcode, qrcodeData, 10, ECC_MEDIUM, qrContent.c_str());

  // Calculate QR display parameters
  int qrSize = qrcode.size;
  int scale = min(170 / qrSize, 170 / qrSize);  // Fit in 170x170 area
  if (scale < 1) scale = 1;
  int offsetX = (240 - qrSize * scale) / 2;
  int offsetY = 35;

  // Draw white background for QR
  int qrAreaW = qrSize * scale + 8;
  int qrAreaH = qrSize * scale + 8;
  tft.fillRect((240 - qrAreaW) / 2, offsetY - 4, qrAreaW, qrAreaH, COLOR_WHITE);

  // Draw QR modules
  for (int y = 0; y < qrSize; y++) {
    for (int x = 0; x < qrSize; x++) {
      if (qrcode_getModule(&qrcode, x, y)) {
        tft.fillRect(offsetX + x * scale, offsetY + y * scale, scale, scale, COLOR_DARK);
      }
    }
  }

  // Display amount below QR
  int infoY = offsetY + qrSize * scale + 14;

  tft.setTextColor(COLOR_ACCENT);
  tft.setTextSize(2);
  tft.setTextDatum(MC_DATUM);
  
  // Format amount
  char amountStr[20];
  sprintf(amountStr, "%d.000 VND", DEFAULT_AMOUNT / 1000);
  tft.drawString(amountStr, 120, infoY);

  // Bank info
  tft.setTextColor(COLOR_TEXT);
  tft.setTextSize(1);
  tft.drawString(String(BANK_CODE) + " - " + String(ACCOUNT_NUMBER), 120, infoY + 22);
  tft.drawString(ACCOUNT_NAME, 120, infoY + 36);

  qrDisplayed = true;
  Serial.println("QR Code displayed");
}

void updateStatusDisplay() {
  // Bottom status bar area (last 40px)
  int statusY = 200;
  tft.fillRect(0, statusY, 240, 40, COLOR_DARK);

  tft.setTextSize(1);
  tft.setTextDatum(MC_DATUM);

  if (relayState) {
    // Show relay ON and remaining time
    unsigned long now = millis();
    unsigned long endMs = relayEndTime;

    if (endMs > now) {
      unsigned long remaining = (endMs - now) / 1000;
      int hours = remaining / 3600;
      int minutes = (remaining % 3600) / 60;
      int seconds = remaining % 60;

      char timeStr[20];
      sprintf(timeStr, "%02d:%02d:%02d", hours, minutes, seconds);

      tft.setTextColor(COLOR_GREEN);
      tft.drawString("RELAY: ON", 120, statusY + 10);
      tft.setTextColor(COLOR_BG);
      tft.drawString(timeStr, 120, statusY + 26);
    } else {
      tft.setTextColor(COLOR_RED);
      tft.drawString("HET THOI GIAN", 120, statusY + 10);
    }
  } else {
    // Show relay OFF
    tft.setTextColor(COLOR_RED);
    tft.drawString("RELAY: OFF", 120, statusY + 10);
    tft.setTextColor(COLOR_LIGHT);
    tft.drawString("Cho thanh toan...", 120, statusY + 26);
  }

  // WiFi indicator
  tft.setTextSize(1);
  tft.setTextDatum(TL_DATUM);
  if (wifiConnected) {
    tft.setTextColor(COLOR_GREEN);
    tft.drawString("WiFi", 4, statusY + 2);
  } else {
    tft.setTextColor(COLOR_RED);
    tft.drawString("NoWF", 4, statusY + 2);
  }
}

// ============================================================
// WIFI
// ============================================================
void connectWiFi() {
  Serial.print("Connecting to WiFi: ");
  Serial.println(WIFI_SSID);

  tft.fillScreen(COLOR_BG);
  tft.setTextColor(COLOR_TEXT);
  tft.setTextSize(1);
  tft.setTextDatum(MC_DATUM);
  tft.drawString("Dang ket noi WiFi...", 120, 100);
  tft.drawString(WIFI_SSID, 120, 120);

  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  int attempts = 0;

  while (WiFi.status() != WL_CONNECTED && attempts < 30) {
    delay(500);
    Serial.print(".");
    attempts++;

    // Show progress
    tft.fillRect(60, 140, 120, 10, COLOR_LIGHT);
    tft.fillRect(60, 140, (attempts * 4), 10, COLOR_ACCENT);
  }

  if (WiFi.status() == WL_CONNECTED) {
    wifiConnected = true;
    Serial.println("\nWiFi Connected!");
    Serial.print("IP: ");
    Serial.println(WiFi.localIP());

    tft.fillScreen(COLOR_BG);
    tft.setTextColor(COLOR_GREEN);
    tft.drawString("WiFi Da Ket Noi!", 120, 100);
    tft.setTextColor(COLOR_TEXT);
    tft.drawString(WiFi.localIP().toString(), 120, 120);
    delay(1500);
  } else {
    wifiConnected = false;
    Serial.println("\nWiFi Connection Failed!");

    tft.fillScreen(COLOR_BG);
    tft.setTextColor(COLOR_RED);
    tft.drawString("WiFi That Bai!", 120, 100);
    tft.setTextColor(COLOR_TEXT);
    tft.drawString("Se thu lai...", 120, 120);
    delay(2000);
  }
}

// ============================================================
// FIREBASE
// ============================================================
void initFirebase() {
  fbConfig.api_key = FIREBASE_API_KEY;
  fbConfig.database_url = FIREBASE_HOST;

  // Anonymous authentication (configure Firebase rules accordingly)
  auth.user.email = "";
  auth.user.password = "";

  Firebase.begin(&fbConfig, &auth);
  Firebase.reconnectWiFi(true);

  // Set stream for relay status
  if (Firebase.beginStream(streamData, "/relay")) {
    Firebase.setStreamCallback(streamData, streamCallback, streamTimeoutCallback);
    firebaseConnected = true;
    Serial.println("Firebase stream started");
  } else {
    Serial.println("Firebase stream failed: " + streamData.errorReason());
    firebaseConnected = false;
  }
}

void streamCallback(StreamData data) {
  Serial.println("Firebase stream data received");
  Serial.println("Path: " + data.dataPath());
  Serial.println("Type: " + data.dataType());

  if (data.dataPath() == "/") {
    // Full relay object received
    if (data.dataType() == "json") {
      FirebaseJson json = data.jsonData();
      FirebaseJsonData statusData, startData, endData;

      json.get(statusData, "status");
      json.get(startData, "startTime");
      json.get(endData, "endTime");

      bool newStatus = statusData.boolValue;
      unsigned long newStartTime = startData.to<unsigned long>();
      unsigned long newEndTime = endData.to<unsigned long>();

      handleRelayUpdate(newStatus, newStartTime, newEndTime);
    }
  } else if (data.dataPath() == "/status") {
    bool newStatus = data.boolData();
    if (!newStatus) {
      handleRelayUpdate(false, 0, 0);
    }
  } else if (data.dataPath() == "/endTime") {
    unsigned long newEndTime = data.to<unsigned long>();
    if (relayState && newEndTime > 0) {
      // Update end time
      relayEndTime = convertTimestampToMillis(newEndTime);
    }
  }
}

void streamTimeoutCallback(bool timeout) {
  if (timeout) {
    Serial.println("Firebase stream timeout, resuming...");
    firebaseConnected = false;
  }
  if (!streamData.httpConnected()) {
    Serial.println("Firebase stream disconnected");
    firebaseConnected = false;
  }
}

void handleRelayUpdate(bool status, unsigned long startTimeMs, unsigned long endTimeMs) {
  Serial.printf("Relay update: status=%d, start=%lu, end=%lu\n", status, startTimeMs, endTimeMs);

  if (status && endTimeMs > 0) {
    // Calculate remaining time
    unsigned long now = getEpochTimeMs();
    if (endTimeMs > now) {
      unsigned long remainingMs = endTimeMs - now;
      relayState = true;
      relayStartTime = millis();
      relayEndTime = millis() + remainingMs;
      setRelay(true);
      Serial.printf("Relay ON for %lu seconds\n", remainingMs / 1000);

      // Update display to show active state
      displayRelayOn();
    } else {
      // Already expired
      relayState = false;
      setRelay(false);
      // Update Firebase
      Firebase.setBool(firebaseData, "/relay/status", false);
    }
  } else {
    relayState = false;
    relayEndTime = 0;
    setRelay(false);

    // Show QR code again
    if (!qrDisplayed) {
      displayQRCode();
    }
  }
}

void displayRelayOn() {
  // Show relay active screen (keep QR but add status overlay)
  // The status bar area handles this in updateStatusDisplay()
  qrDisplayed = true;
}

// ============================================================
// RELAY CONTROL
// ============================================================
void setRelay(bool on) {
  if (RELAY_ACTIVE_LOW) {
    digitalWrite(RELAY_PIN, on ? LOW : HIGH);
  } else {
    digitalWrite(RELAY_PIN, on ? HIGH : LOW);
  }
  Serial.printf("Relay set: %s\n", on ? "ON" : "OFF");
}

void checkRelayTimer() {
  if (!relayState) return;

  unsigned long now = millis();

  if (now >= relayEndTime) {
    Serial.println("Timer expired! Turning off relay.");
    relayState = false;
    relayEndTime = 0;
    setRelay(false);

    // Update Firebase
    if (firebaseConnected) {
      Firebase.setBool(firebaseData, "/relay/status", false);
      Firebase.setInt(firebaseData, "/relay/startTime", 0);
      Firebase.setInt(firebaseData, "/relay/endTime", 0);
    }

    // Show QR code again
    displayQRCode();
  }
}

// ============================================================
// VietQR STRING BUILDER
// ============================================================
String buildVietQRString() {
  String payload = "";

  // Payload Format Indicator
  payload += tlv("00", "01");

  // Point of Initiation Method (12 = Dynamic)
  payload += tlv("01", "12");

  // Merchant Account Information (NAPAS)
  String merchantInfo = "";
  merchantInfo += tlv("00", "A000000727");
  merchantInfo += tlv("01", BANK_BIN);
  merchantInfo += tlv("02", ACCOUNT_NUMBER);
  payload += tlv("38", merchantInfo);

  // Merchant Category Code
  payload += tlv("52", "0000");

  // Transaction Currency (VND = 704)
  payload += tlv("53", "704");

  // Transaction Amount
  payload += tlv("54", String(DEFAULT_AMOUNT));

  // Country Code
  payload += tlv("58", "VN");

  // Merchant Name
  payload += tlv("59", ACCOUNT_NAME);

  // Merchant City
  payload += tlv("60", "HANOI");

  // Additional Data Field Template
  String addData = tlv("08", QR_DESCRIPTION);
  payload += tlv("62", addData);

  // CRC placeholder
  payload += "6304";

  // Calculate CRC
  uint16_t crc = calculateCRC16(payload);
  char crcStr[5];
  sprintf(crcStr, "%04X", crc);
  payload += String(crcStr);

  Serial.println("QR String: " + payload);
  return payload;
}

String tlv(String tag, String value) {
  char lenStr[3];
  sprintf(lenStr, "%02d", value.length());
  return tag + String(lenStr) + value;
}

uint16_t calculateCRC16(String data) {
  uint16_t crc = 0xFFFF;
  for (int i = 0; i < data.length(); i++) {
    crc ^= (uint16_t)data[i] << 8;
    for (int j = 0; j < 8; j++) {
      if (crc & 0x8000) {
        crc = (crc << 1) ^ 0x1021;
      } else {
        crc <<= 1;
      }
    }
  }
  return crc & 0xFFFF;
}

// ============================================================
// TIME UTILITIES
// ============================================================
unsigned long getEpochTimeMs() {
  time_t now;
  time(&now);
  return (unsigned long)now * 1000UL;
}

unsigned long convertTimestampToMillis(unsigned long timestamp) {
  // Firebase timestamps are in milliseconds
  // Convert to local millis() equivalent
  unsigned long nowEpoch = getEpochTimeMs();
  unsigned long nowMillis = millis();

  if (timestamp > nowEpoch) {
    return nowMillis + (timestamp - nowEpoch);
  }
  return 0;
}
