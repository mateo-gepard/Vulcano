// ═══════════════════════════════════════════════════════════════════════════
//  PROJECT MAGMA — Auxiliary Controller (ESP2)
//  WiFi + WebSocket
//  2× 28BYJ-48 Steppers + 1× Noctua Fan + MLX90641 Thermal + DS18B20 Temp
//
//  BELL MECHANISM: Two steppers on rails lower/raise a sensor bell.
//  They run in OPPOSITE directions: S1 forward = S2 backward.
//
//  Stepper 1: IN1=GPIO32, IN2=GPIO33, IN3=GPIO25, IN4=GPIO26
//  Stepper 2: IN1=GPIO27, IN2=GPIO14, IN3=GPIO13, IN4=GPIO4
//  Fan:       PWM=GPIO2  (DRV8833 IN1, IN2→GND)
//  MLX90641:  SDA=GPIO21, SCL=GPIO22 (I2C, 3.3V)
//  DS18B20:   Data=GPIO15 (OneWire, 4.7kΩ pull-up to 3.3V)
//
//  WebSocket Protocol (port 81, JSON):
//    RX ← {"cmd":"fan","speed":80}            → fan 0-100%
//    RX ← {"cmd":"bell","steps":2048}          → lower bell (neg=raise)
//    RX ← {"cmd":"bell_goto","pos":4096}       → go to abs position
//    RX ← {"cmd":"bell_home"}                  → return to position 0
//    RX ← {"cmd":"bell_zero"}                  → set current as 0
//    RX ← {"cmd":"bell_speed","speed":800}     → set stepper speed
//    RX ← {"cmd":"stop"}                       → all off
//    TX → {"fan":80,"bell_pos":...,"temp_c":...,"thermal":[...],...}
//
//  Arduino IDE Setup:
//    1. Board: "ESP32 Dev Module"
//    2. Install libraries: ArduinoJson (v7+), WebSockets (Links2004),
//                          AccelStepper, OneWire, DallasTemperature
//    3. MLX90641 library: dndubins/MLX90641
//    4. Set your WiFi credentials below
//    5. Upload speed: 921600
// ═══════════════════════════════════════════════════════════════════════════

#include <WiFi.h>
#include <ESPmDNS.h>
#include <WebSocketsServer.h>
#include <ArduinoJson.h>
#include <AccelStepper.h>
#include <Wire.h>
#include <OneWire.h>
#include <DallasTemperature.h>

// ═══════════════════════════════════════════════════════════════════════════
//  WiFi Configuration — CHANGE THESE
// ═══════════════════════════════════════════════════════════════════════════
const char* WIFI_SSID = "New.Dusi.Net";
const char* WIFI_PASS = "9666973390967587";
const char* MDNS_NAME = "magma-aux";    // accessible as magma-aux.local

// ═══════════════════════════════════════════════════════════════════════════
//  Pin Definitions
// ═══════════════════════════════════════════════════════════════════════════
// Stepper 1 (28BYJ-48 via ULN2003)
#define ST1_IN1  32
#define ST1_IN2  33
#define ST1_IN3  25
#define ST1_IN4  26

// Stepper 2 (28BYJ-48 via ULN2003)
#define ST2_IN1  27
#define ST2_IN2  14
#define ST2_IN3  13
#define ST2_IN4   4

// Fan via DRV8833 (IN2 tied to GND for one-direction)
#define FAN_PWM   2

// MLX90641 Thermal Camera (I2C)
#define THERM_SDA  21
#define THERM_SCL  22
#define MLX_ADDR   0x33   // default MLX90641 I2C address

// DS18B20 Temperature Sensor (OneWire)
#define DS18B20_PIN 15

// ─── PWM Configuration ─────────────────────────────────────────────────
#define FAN_PWM_FREQ   25000   // 25 kHz — Noctua spec
#define FAN_PWM_RES    8       // 0-255

// ─── Stepper Configuration ─────────────────────────────────────────────
// 28BYJ-48: 2048 full steps/rev (with internal 64:1 gear)
#define STEPS_PER_REV  2048
#define DEFAULT_STEPPER_SPEED   800.0   // steps/sec
#define DEFAULT_STEPPER_ACCEL  1200.0   // steps/sec²

// ─── Timing ─────────────────────────────────────────────────────────────
#define TELEMETRY_INTERVAL_MS  100   // 10 Hz (steppers don't need 20 Hz)

// ═══════════════════════════════════════════════════════════════════════════
//  Objects
// ═══════════════════════════════════════════════════════════════════════════
WebSocketsServer webSocket(81);

// AccelStepper: HALF4WIRE for smoother motion (4096 half-steps/rev)
// Pin order for 28BYJ-48: IN1, IN3, IN2, IN4 (interleaved pairs)
AccelStepper stepper1(AccelStepper::HALF4WIRE, ST1_IN1, ST1_IN3, ST1_IN2, ST1_IN4);
AccelStepper stepper2(AccelStepper::HALF4WIRE, ST2_IN1, ST2_IN3, ST2_IN2, ST2_IN4);

// ═══════════════════════════════════════════════════════════════════════════
//  State
// ═══════════════════════════════════════════════════════════════════════════
int   fan_speed_pct = 0;   // 0-100%
float stepper_max_speed = DEFAULT_STEPPER_SPEED;
unsigned long last_telemetry = 0;
unsigned long last_thermal = 0;
unsigned long last_ds18b20 = 0;

// DS18B20
OneWire oneWire(DS18B20_PIN);
DallasTemperature ds18b20(&oneWire);
float ambient_temp_c = -127.0f;  // -127 = not read yet
bool  ds18b20_ok = false;

// MLX90641 thermal frame (16x12 = 192 pixels)
// We'll use raw I2C register reads since library support varies.
// For simplicity, we store the latest frame as float array.
float thermal_frame[192];
bool  mlx_ok = false;
unsigned long thermal_interval_ms = 500;  // 2 Hz default

// MLX90641 status tracking
float thermal_min = 0, thermal_max = 0, thermal_avg = 0;

// ═══════════════════════════════════════════════════════════════════════════
//  Fan Control
// ═══════════════════════════════════════════════════════════════════════════
void setFan(int pct) {
    pct = constrain(pct, 0, 100);
    fan_speed_pct = pct;
    int duty = map(pct, 0, 100, 0, 255);
    ledcWrite(FAN_PWM, duty);
}

// ═══════════════════════════════════════════════════════════════════════════
//  Command Parser
// ═══════════════════════════════════════════════════════════════════════════
void processCommand(const String& json_str) {
    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, json_str);
    if (err) {
        webSocket.broadcastTXT("{\"error\":\"json_parse\"}");
        return;
    }

    const char* cmd = doc["cmd"] | "";

    if (strcmp(cmd, "fan") == 0) {
        int speed = doc["speed"] | 0;
        setFan(speed);
        webSocket.broadcastTXT("{\"ack\":\"fan\"}");
    }
    // ── Bell commands (coupled opposite-direction steppers) ──
    else if (strcmp(cmd, "bell") == 0) {
        // Relative move: positive = lower bell, negative = raise
        // S1 moves +steps, S2 moves -steps (opposite direction on rail)
        long steps = doc["steps"] | 0L;
        if (steps != 0) {
            stepper1.move(steps);
            stepper2.move(-steps);  // opposite direction
        }
        webSocket.broadcastTXT("{\"ack\":\"bell\"}");
    }
    else if (strcmp(cmd, "bell_goto") == 0) {
        // Absolute position (S1 position is the reference)
        long pos = doc["pos"] | stepper1.targetPosition();
        stepper1.moveTo(pos);
        stepper2.moveTo(-pos);  // mirrored
        webSocket.broadcastTXT("{\"ack\":\"bell_goto\"}");
    }
    else if (strcmp(cmd, "bell_home") == 0) {
        stepper1.moveTo(0);
        stepper2.moveTo(0);
        webSocket.broadcastTXT("{\"ack\":\"bell_home\"}");
    }
    else if (strcmp(cmd, "bell_zero") == 0) {
        // Calibration: set current position as 0
        stepper1.setCurrentPosition(0);
        stepper2.setCurrentPosition(0);
        webSocket.broadcastTXT("{\"ack\":\"bell_zero\"}");
    }
    else if (strcmp(cmd, "bell_speed") == 0) {
        float spd = doc["speed"] | stepper_max_speed;
        stepper_max_speed = constrain(spd, 100.0f, 4000.0f);
        stepper1.setMaxSpeed(stepper_max_speed);
        stepper2.setMaxSpeed(stepper_max_speed);
        webSocket.broadcastTXT("{\"ack\":\"bell_speed\"}");
    }
    // ── Individual stepper override (advanced) ──
    else if (strcmp(cmd, "stepper") == 0) {
        long s1 = doc["s1"] | 0L;
        long s2 = doc["s2"] | 0L;
        if (s1 != 0) stepper1.move(s1);
        if (s2 != 0) stepper2.move(s2);
        webSocket.broadcastTXT("{\"ack\":\"stepper\"}");
    }
    else if (strcmp(cmd, "stop") == 0) {
        stepper1.stop();
        stepper2.stop();
        stepper1.setCurrentPosition(stepper1.currentPosition());
        stepper2.setCurrentPosition(stepper2.currentPosition());
        setFan(0);
        webSocket.broadcastTXT("{\"ack\":\"stop\"}");
    }
    else if (strcmp(cmd, "ping") == 0) {
        char buf[128];
        snprintf(buf, sizeof(buf),
            "{\"ack\":\"pong\",\"device\":\"magma-aux\",\"bell\":true,\"fan\":true,\"mlx\":%s,\"ds18b20\":%s}",
            mlx_ok ? "true" : "false", ds18b20_ok ? "true" : "false");
        webSocket.broadcastTXT(buf);
    }
    else {
        webSocket.broadcastTXT("{\"error\":\"unknown_cmd\"}");
    }
}

// ═══════════════════════════════════════════════════════════════════════════
//  WebSocket Events
// ═══════════════════════════════════════════════════════════════════════════
void webSocketEvent(uint8_t num, WStype_t type, uint8_t* payload, size_t length) {
    switch (type) {
        case WStype_CONNECTED: {
            Serial.printf("[WS] Client #%u connected\n", num);
            // Send identity
            webSocket.sendTXT(num, "{\"status\":\"connected\",\"device\":\"magma-aux\"}");
            break;
        }
        case WStype_DISCONNECTED:
            Serial.printf("[WS] Client #%u disconnected\n", num);
            break;
        case WStype_TEXT: {
            String msg = String((char*)payload);
            Serial.printf("[WS] ← %s\n", msg.c_str());
            processCommand(msg);
            break;
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════════
//  Telemetry
// ═══════════════════════════════════════════════════════════════════════════
void sendTelemetry() {
    JsonDocument doc;
    doc["fan"]       = fan_speed_pct;
    doc["bell_pos"]  = stepper1.currentPosition();
    doc["bell_tgt"]  = stepper1.targetPosition();
    doc["st1_pos"]   = stepper1.currentPosition();
    doc["st2_pos"]   = stepper2.currentPosition();
    doc["bell_moving"] = (stepper1.isRunning() || stepper2.isRunning());
    doc["temp_c"]    = ambient_temp_c;
    doc["ds18b20_ok"]= ds18b20_ok;
    doc["mlx_ok"]    = mlx_ok;
    if (mlx_ok) {
        doc["therm_min"] = thermal_min;
        doc["therm_max"] = thermal_max;
        doc["therm_avg"] = thermal_avg;
    }
    doc["t"]         = millis();

    String json;
    serializeJson(doc, json);
    webSocket.broadcastTXT(json);
}

// Send thermal frame as separate message (large payload)
void sendThermalFrame() {
    if (!mlx_ok) return;
    JsonDocument doc;
    doc["type"] = "thermal";
    JsonArray arr = doc["frame"].to<JsonArray>();
    for (int i = 0; i < 192; i++) {
        arr.add(serialized(String(thermal_frame[i], 1)));
    }
    doc["min"] = thermal_min;
    doc["max"] = thermal_max;
    String json;
    serializeJson(doc, json);
    webSocket.broadcastTXT(json);
}

// ═══════════════════════════════════════════════════════════════════════════
//  Setup
// ═══════════════════════════════════════════════════════════════════════════
void setup() {
    Serial.begin(115200);
    delay(500);
    Serial.println("\n[MAGMA-AUX] Booting...");

    // ── Fan PWM ──
    ledcAttach(FAN_PWM, FAN_PWM_FREQ, FAN_PWM_RES);
    setFan(0);
    Serial.println("[MAGMA-AUX] Fan PWM ready on GPIO 12");

    // ── Steppers ──
    stepper1.setMaxSpeed(DEFAULT_STEPPER_SPEED);
    stepper1.setAcceleration(DEFAULT_STEPPER_ACCEL);
    stepper2.setMaxSpeed(DEFAULT_STEPPER_SPEED);
    stepper2.setAcceleration(DEFAULT_STEPPER_ACCEL);
    Serial.println("[MAGMA-AUX] Steppers ready");

    // ── WiFi ──
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASS);
    Serial.printf("[MAGMA-AUX] Connecting to %s", WIFI_SSID);
    int tries = 0;
    while (WiFi.status() != WL_CONNECTED && tries < 40) {
        delay(500);
        Serial.print(".");
        tries++;
    }
    if (WiFi.status() == WL_CONNECTED) {
        Serial.printf("\n[MAGMA-AUX] Connected! IP: %s\n", WiFi.localIP().toString().c_str());
    } else {
        Serial.println("\n[MAGMA-AUX] WiFi FAILED — continuing without network");
    }

    // ── mDNS ──
    if (MDNS.begin(MDNS_NAME)) {
        MDNS.addService("ws", "tcp", 81);
        Serial.printf("[MAGMA-AUX] mDNS: %s.local\n", MDNS_NAME);
    }

    // ── WebSocket ──
    webSocket.begin();
    webSocket.onEvent(webSocketEvent);
    Serial.println("[MAGMA-AUX] WebSocket server on port 81");

    // ══ DS18B20 ══
    ds18b20.begin();
    if (ds18b20.getDeviceCount() > 0) {
        ds18b20_ok = true;
        ds18b20.setResolution(12);
        ds18b20.setWaitForConversion(false);  // non-blocking
        ds18b20.requestTemperatures();
        Serial.printf("[MAGMA-AUX] DS18B20 found (%d device(s))\n", ds18b20.getDeviceCount());
    } else {
        Serial.println("[MAGMA-AUX] ⚠ DS18B20 not found");
    }

    // ══ MLX90641 I2C ══
    Wire.begin(THERM_SDA, THERM_SCL);
    Wire.setClock(400000);
    // Probe for MLX90641 on I2C
    Wire.beginTransmission(MLX_ADDR);
    if (Wire.endTransmission() == 0) {
        mlx_ok = true;
        Serial.println("[MAGMA-AUX] MLX90641 detected on I2C");
        // Initialize with default frame data
        for (int i = 0; i < 192; i++) thermal_frame[i] = 25.0f;
    } else {
        Serial.println("[MAGMA-AUX] ⚠ MLX90641 not found (check wiring)");
    }

    Serial.println("[MAGMA-AUX] Ready.");
}

// ═══════════════════════════════════════════════════════════════════════════
//  Main Loop
// ═══════════════════════════════════════════════════════════════════════════
void loop() {
    webSocket.loop();

    // ── Run steppers (non-blocking) ──
    stepper1.run();
    stepper2.run();

    unsigned long now = millis();

    // ── DS18B20 read (every 1 second) ──
    if (ds18b20_ok && (now - last_ds18b20 >= 1000)) {
        last_ds18b20 = now;
        float t = ds18b20.getTempCByIndex(0);
        if (t != DEVICE_DISCONNECTED_C) {
            ambient_temp_c = t;
        }
        ds18b20.requestTemperatures();  // start next conversion (non-blocking)
    }

    // ── MLX90641 thermal frame read ──
    // NOTE: Full frame reading requires the MLX90641 library (dndubins).
    // This sends thermal stats from the stored frame.
    // When you install the MLX90641 library, uncomment the frame read code.
    if (mlx_ok && (now - last_thermal >= thermal_interval_ms)) {
        last_thermal = now;
        // TODO: Replace with actual MLX90641 frame read when library is installed
        // For now, compute stats from stored frame
        thermal_min = 999; thermal_max = -999; float sum = 0;
        for (int i = 0; i < 192; i++) {
            if (thermal_frame[i] < thermal_min) thermal_min = thermal_frame[i];
            if (thermal_frame[i] > thermal_max) thermal_max = thermal_frame[i];
            sum += thermal_frame[i];
        }
        thermal_avg = sum / 192.0f;
        sendThermalFrame();
    }

    // ── Telemetry ──
    if (now - last_telemetry >= TELEMETRY_INTERVAL_MS) {
        last_telemetry = now;
        sendTelemetry();
    }

    // ── Serial debug ──
    static String serial_buffer = "";
    while (Serial.available()) {
        char c = Serial.read();
        if (c == '\n' || c == '\r') {
            if (serial_buffer.length() > 0) {
                processCommand(serial_buffer);
                serial_buffer = "";
            }
        } else {
            serial_buffer += c;
        }
    }
}
