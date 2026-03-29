// ============================================================
// TFT_eSPI User_Setup.h - Configuration for ESP32 + ST7789
// ============================================================
// 
// HƯỚNG DẪN:
// 1. Mở thư mục thư viện TFT_eSPI trong Arduino:
//    Documents/Arduino/libraries/TFT_eSPI/
// 2. Mở file User_Setup.h
// 3. Comment tất cả driver hiện tại
// 4. Copy nội dung dưới đây vào file
// ============================================================

// ---- Display Driver ----
#define ST7789_DRIVER

// ---- Display Size ----
#define TFT_WIDTH  240
#define TFT_HEIGHT 240
// Nếu dùng màn hình 240x320, đổi TFT_HEIGHT thành 320

// ---- Pin Connections ----
#define TFT_MOSI 23    // SPI Master Out
#define TFT_SCLK 18    // SPI Clock
#define TFT_CS    5    // Chip Select
#define TFT_DC   16    // Data/Command
#define TFT_RST  17    // Reset

// ---- SPI Frequency ----
#define SPI_FREQUENCY  40000000  // 40MHz (ổn định)
// Có thể tăng lên 80000000 (80MHz) nếu display hỗ trợ

// ---- Font ----
#define LOAD_GLCD   // Font 1
#define LOAD_FONT2  // Font 2
#define LOAD_FONT4  // Font 4
#define LOAD_FONT6  // Font 6
#define LOAD_FONT7  // Font 7
#define LOAD_FONT8  // Font 8
#define LOAD_GFXFF  // FreeFonts

#define SMOOTH_FONT
