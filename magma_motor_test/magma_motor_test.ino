// ═══════════════════════════════════════════════════════════════════════════
//  PROJECT MAGMA — Volcanic Rover Drive Controller (ESP1)
//  WiFi + WebSocket  ·  2× DRV8833 + 4× N20 + 4× Servos + MPU-9250 IMU
//
//  DRV8833 #1:
//    Motor 1: PWM=GPIO25, DIR=GPIO26, EncA=GPIO34, EncB=GPIO35
//    Motor 2: PWM=GPIO27, DIR=GPIO14, EncA=GPIO32, EncB=GPIO33
//  DRV8833 #2:
//    Motor 3: PWM=GPIO18, DIR=GPIO5,  EncA=GPIO21, EncB=GPIO19
//    Motor 4: PWM=GPIO17, DIR=GPIO16, EncA=GPIO23, EncB=GPIO22
//  Servos (wheel radius):
//    S1 (FL): GPIO13   S2 (FR): GPIO12
//    S3 (RL): GPIO4    S4 (RR): GPIO2
//  IMU (MPU-9250 / GY-9250):
//    SDA=GPIO0   SCL=GPIO15   (custom I2C, needs 4.7kΩ pull-ups)
//
//  ACTIVE STABILIZATION:
//    IMU roll/pitch → servo adjustment to level rover via wheel radius.
//    Servo 0° = fully contracted, max_limit° = fully extended.
//    Downhill wheels expand, uphill wheels contract.
//
//  WebSocket Protocol (port 81, JSON):
//    TX → {"rpm1":..,"roll":..,"pitch":..,"stab":true,...}
//    RX ← {"cmd":"set","m1":80,...}
//    RX ← {"cmd":"servo","s1":90,...}
//    RX ← {"cmd":"imu_cal"}          → recalibrate accel+gyro
//    RX ← {"cmd":"stabilize","on":true} → toggle active stabilization
//    RX ← {"cmd":"stab_gain","roll":1.0,"pitch":1.0}
//    RX ← {"cmd":"stop"}
//
//  Arduino IDE Setup:
//    1. Board: "ESP32 Dev Module"
//    2. Install libraries: ArduinoJson (v7+), ESP32Servo,
//                          WebSockets (Links2004)
//    3. Set your WiFi credentials below
//    4. Upload speed: 921600
// ═══════════════════════════════════════════════════════════════════════════

#include <WiFi.h>
#include <ESPmDNS.h>
#include <WebSocketsServer.h>
#include <ArduinoJson.h>
#include <ESP32Servo.h>
#include <Wire.h>

// ═══════════════════════════════════════════════════════════════════════════
//  WiFi Configuration — CHANGE THESE
// ═══════════════════════════════════════════════════════════════════════════
const char* WIFI_SSID = "New.Dusi.Net";
const char* WIFI_PASS = "9666973390967587";
const char* MDNS_NAME = "magma-drive";   // accessible as magma-drive.local

WebSocketsServer webSocket(81);

// ─── Number of motors & servos ──────────────────────────────────────────
#define NUM_MOTORS 4
#define NUM_SERVOS 4

// ─── Motor Pin Definitions ──────────────────────────────────────────────
//  DRV8833 #1 — Motor 1 (Front-Left) & Motor 2 (Front-Right)
#define M1_IN1  25   // AIN1
#define M1_IN2  26   // AIN2
#define M2_IN1  27   // BIN1
#define M2_IN2  14   // BIN2

//  DRV8833 #2 — Motor 3 (Rear-Left) & Motor 4 (Rear-Right)
#define M3_IN1  18   // AIN1
#define M3_IN2   5   // AIN2
#define M4_IN1  17   // BIN1
#define M4_IN2  16   // BIN2

// ─── Encoder Pin Definitions ────────────────────────────────────────────
#define M1_ENCA 34
#define M1_ENCB 35
#define M2_ENCA 32
#define M2_ENCB 33
#define M3_ENCA 21
#define M3_ENCB 19
#define M4_ENCA 23
#define M4_ENCB 22

// ─── Servo Pin Definitions ─────────────────────────────────────────────
#define SERVO1_PIN 13   // Front
#define SERVO2_PIN 12   // Front  ⚠️ boot pin
#define SERVO3_PIN  4   // Rear
#define SERVO4_PIN  2   // Rear   ⚠️ LED pin

// ─── IMU Pin Definitions (MPU-9250 via custom I2C) ─────────────────────
#define IMU_SDA  0    // ⚠️ strapping pin — I2C pull-up keeps HIGH
#define IMU_SCL  15   // ⚠️ strapping pin — I2C pull-up keeps HIGH
#define MPU9250_ADDR 0x68

// ─── PWM Configuration (motors) ────────────────────────────────────────
#define PWM_FREQ     20000   // 20 kHz — inaudible
#define PWM_RES      8       // 8-bit resolution (0–255)

// ─── Encoder Configuration ─────────────────────────────────────────────
#define ENCODER_CPR  700      // 7 PPR × 100:1 gear ratio
#define EDGES_PER_REV (ENCODER_CPR * 4)  // quadrature ×4

// ─── Timing ─────────────────────────────────────────────────────────────
#define TELEMETRY_INTERVAL_MS  50   // 20 Hz telemetry
#define PID_INTERVAL_MS        20   // 50 Hz PID loop
#define IMU_INTERVAL_MS        10   // 100 Hz IMU read

// ─── Servo defaults ─────────────────────────────────────────────────────
#define SERVO_CENTER  90    // default boot position
#define SERVO_MIN      0    // full contraction (true zero)
#define SERVO_MAX    180    // will be overridden by max_limit from dashboard

// ═══════════════════════════════════════════════════════════════════════════
//  Encoder State (ISR-safe)
// ═══════════════════════════════════════════════════════════════════════════
volatile long enc_pos[NUM_MOTORS] = {0, 0, 0, 0};

// Motor 1 ISRs
void IRAM_ATTR enc1_isr_a() {
    enc_pos[0] += (digitalRead(M1_ENCA) == digitalRead(M1_ENCB)) ? 1 : -1;
}
void IRAM_ATTR enc1_isr_b() {
    enc_pos[0] += (digitalRead(M1_ENCA) != digitalRead(M1_ENCB)) ? 1 : -1;
}

// Motor 2 ISRs
void IRAM_ATTR enc2_isr_a() {
    enc_pos[1] += (digitalRead(M2_ENCA) == digitalRead(M2_ENCB)) ? 1 : -1;
}
void IRAM_ATTR enc2_isr_b() {
    enc_pos[1] += (digitalRead(M2_ENCA) != digitalRead(M2_ENCB)) ? 1 : -1;
}

// Motor 3 ISRs
void IRAM_ATTR enc3_isr_a() {
    enc_pos[2] += (digitalRead(M3_ENCA) == digitalRead(M3_ENCB)) ? 1 : -1;
}
void IRAM_ATTR enc3_isr_b() {
    enc_pos[2] += (digitalRead(M3_ENCA) != digitalRead(M3_ENCB)) ? 1 : -1;
}

// Motor 4 ISRs
void IRAM_ATTR enc4_isr_a() {
    enc_pos[3] += (digitalRead(M4_ENCA) == digitalRead(M4_ENCB)) ? 1 : -1;
}
void IRAM_ATTR enc4_isr_b() {
    enc_pos[3] += (digitalRead(M4_ENCA) != digitalRead(M4_ENCB)) ? 1 : -1;
}

// ═══════════════════════════════════════════════════════════════════════════
//  PID Controller
// ═══════════════════════════════════════════════════════════════════════════
struct PID {
    float kp = 1.0f;
    float ki = 0.2f;
    float kd = 0.05f;
    float integral = 0.0f;
    float prev_error = 0.0f;
    float output = 0.0f;
    float target_rpm = 0.0f;
    bool active = false;

    float compute(float current_rpm, float dt) {
        if (!active || dt <= 0) return output;
        float error = target_rpm - current_rpm;
        integral += error * dt;
        integral = constrain(integral, -500.0f, 500.0f);  // anti-windup
        float derivative = (error - prev_error) / dt;
        prev_error = error;
        output = kp * error + ki * integral + kd * derivative;
        output = constrain(output, -255.0f, 255.0f);
        return output;
    }

    void reset() {
        integral = 0;
        prev_error = 0;
        output = 0;
        target_rpm = 0;
        active = false;
    }
};

// ═══════════════════════════════════════════════════════════════════════════
//  Motor Driver — Sign-magnitude mode
//  Each motor uses 1 LEDC channel (PWM) + 1 digital GPIO (direction)
//  This keeps motor LEDC usage at 4 channels total, leaving plenty
//  of timers free for the 4 servo channels at 50 Hz.
// ═══════════════════════════════════════════════════════════════════════════
// For each motor: IN1 = PWM pin (speed), IN2 = direction pin
//   Forward:  IN1=PWM,  IN2=LOW
//   Reverse:  IN1=LOW → 0, IN2=PWM(via swap)
// We'll use IN1 for PWM always, and flip logic:
//   speed > 0 → IN1=PWM, IN2=LOW   (forward)
//   speed < 0 → IN1=LOW, IN2=PWM   (reverse)
// But since we only ledcAttach ONE pin per motor, we need to swap at runtime.
// Easier approach: attach BOTH pins to LEDC (back to 8 channels).
// ─
// Better approach: use one LEDC per motor pair on IN1, use IN2 as digital.
// IN1 = LEDC PWM, IN2 = digital direction
//   Forward:  IN2=LOW,  IN1=PWM(duty)
//   Reverse:  IN2=HIGH, IN1=PWM(255-duty) ← "slow-decay reverse" on DRV8833
//   Brake:    IN2=LOW,  IN1=0

// PWM pins (one per motor — uses only 4 LEDC channels)
const int motorPwmPin[NUM_MOTORS] = { M1_IN1, M2_IN1, M3_IN1, M4_IN1 };
// Direction pins (digital GPIO — no LEDC)
const int motorDirPin[NUM_MOTORS] = { M1_IN2, M2_IN2, M3_IN2, M4_IN2 };

void setMotorIdx(int idx, int speed) {
    speed = constrain(speed, -255, 255);
    if (speed >= 0) {
        // Forward: DIR=LOW, PWM=speed
        digitalWrite(motorDirPin[idx], LOW);
        ledcWrite(motorPwmPin[idx], speed);
    } else {
        // Reverse: DIR=HIGH, PWM=(255+speed) → slow-decay reverse on DRV8833
        digitalWrite(motorDirPin[idx], HIGH);
        ledcWrite(motorPwmPin[idx], 255 + speed);  // e.g. speed=-100 → duty=155
    }
}

// ═══════════════════════════════════════════════════════════════════════════
//  Global State
// ═══════════════════════════════════════════════════════════════════════════
int   pwm_val[NUM_MOTORS]    = {0, 0, 0, 0};
float rpm_val[NUM_MOTORS]    = {0, 0, 0, 0};
long  prev_enc[NUM_MOTORS]   = {0, 0, 0, 0};
PID   pid[NUM_MOTORS];

// Servos
Servo servos[NUM_SERVOS];
int   servo_angle[NUM_SERVOS] = {SERVO_CENTER, SERVO_CENTER, SERVO_CENTER, SERVO_CENTER};
const int servo_pins[NUM_SERVOS] = { SERVO1_PIN, SERVO2_PIN, SERVO3_PIN, SERVO4_PIN };

unsigned long last_telemetry = 0;
unsigned long last_pid_time  = 0;
unsigned long last_rpm_time  = 0;
unsigned long last_imu_time  = 0;

// Serial input buffer
String serial_buffer = "";

// ═══════════════════════════════════════════════════════════════════════════
//  IMU State (MPU-9250)
// ═══════════════════════════════════════════════════════════════════════════
float imu_ax = 0, imu_ay = 0, imu_az = 0;   // accel (g)
float imu_gx = 0, imu_gy = 0, imu_gz = 0;   // gyro (deg/s)
float imu_roll = 0, imu_pitch = 0;           // filtered angles
bool  imu_ok = false;                         // sensor detected?
bool  imu_calibrated = false;

// Calibration offsets & scale factors (2-position calibration)
float gx_off = 0, gy_off = 0, gz_off = 0;
float ax_off = 0, ay_off = 0, az_off = 0;
float ax_scale = 1.0f, ay_scale = 1.0f, az_scale = 1.0f; // accel scale factors

// 2-step calibration storage
//   Step 1 (flat, right-side up): expected ax≈0, ay≈0, az≈+1g
//   Step 2 (flipped, upside down): expected ax≈0, ay≈0, az≈-1g
float cal_step1_ax = 0, cal_step1_ay = 0, cal_step1_az = 0;
float cal_step1_gx = 0, cal_step1_gy = 0, cal_step1_gz = 0;
bool  cal_step1_done = false;

// Complementary filter constant (0.98 = trust gyro, 0.02 = trust accel)
#define COMP_ALPHA 0.98f

// Active stabilization state
bool  stab_active = false;
float stab_roll_gain  = 1.0f;   // degrees tilt → degrees servo
float stab_pitch_gain = 1.0f;
int   servo_base[NUM_SERVOS] = {0, 0, 0, 0}; // base angles before stab
int   servo_max_limit = 180;    // set from dashboard

// ═══════════════════════════════════════════════════════════════════════════
//  IMU — Raw Register-Level Driver (no external library needed)
//  Works with MPU-9250, MPU-6050, MPU-6500
// ═══════════════════════════════════════════════════════════════════════════
void imuWriteReg(uint8_t reg, uint8_t val) {
    Wire.beginTransmission(MPU9250_ADDR);
    Wire.write(reg);
    Wire.write(val);
    Wire.endTransmission();
}

uint8_t imuReadReg(uint8_t reg) {
    Wire.beginTransmission(MPU9250_ADDR);
    Wire.write(reg);
    Wire.endTransmission(false);
    Wire.requestFrom((uint8_t)MPU9250_ADDR, (uint8_t)1);
    return Wire.read();
}

bool imuInit() {
    // Wire already initialized by I2C scanner in setup()
    delay(50);

    // Check WHO_AM_I
    uint8_t whoami = imuReadReg(0x75);
    Serial.printf("[IMU] WHO_AM_I: 0x%02X\n", whoami);
    // MPU-9250=0x71, MPU-6500=0x70, MPU-6050=0x68, clones=0x73, 0x75, etc.
    // Accept any value in the MPU range; 0x00 or 0xFF = no communication
    if (whoami == 0x00 || whoami == 0xFF) {
        Serial.println("[IMU] ✖ No response (0x00/0xFF) — check wiring + NCS pin!");
        return false;
    }
    if (whoami < 0x68 || whoami > 0x75) {
        Serial.printf("[IMU] ⚠ Unexpected WHO_AM_I 0x%02X — trying anyway...\n", whoami);
    }

    imuWriteReg(0x6B, 0x00);  // PWR_MGMT_1: wake up
    delay(10);
    imuWriteReg(0x6B, 0x01);  // PWR_MGMT_1: auto-select best clock
    delay(10);
    imuWriteReg(0x1C, 0x00);  // ACCEL_CONFIG: ±2g
    imuWriteReg(0x1B, 0x08);  // GYRO_CONFIG: ±500 deg/s
    imuWriteReg(0x1A, 0x03);  // CONFIG: DLPF at 41 Hz
    imuWriteReg(0x19, 0x04);  // SMPLRT_DIV: 200 Hz sample rate

    Serial.println("[IMU] MPU initialized");
    return true;
}

void imuRead() {
    Wire.beginTransmission(MPU9250_ADDR);
    Wire.write(0x3B);  // ACCEL_XOUT_H
    Wire.endTransmission(false);
    Wire.requestFrom((uint8_t)MPU9250_ADDR, (uint8_t)14);

    int16_t raw_ax = (Wire.read() << 8) | Wire.read();
    int16_t raw_ay = (Wire.read() << 8) | Wire.read();
    int16_t raw_az = (Wire.read() << 8) | Wire.read();
    Wire.read(); Wire.read();  // skip temperature
    int16_t raw_gx = (Wire.read() << 8) | Wire.read();
    int16_t raw_gy = (Wire.read() << 8) | Wire.read();
    int16_t raw_gz = (Wire.read() << 8) | Wire.read();

    // Convert to physical units (subtract offsets)
    // Apply offset and scale correction
    imu_ax = ((raw_ax / 16384.0f) - ax_off) * ax_scale;  // ±2g → 16384 LSB/g
    imu_ay = ((raw_ay / 16384.0f) - ay_off) * ay_scale;
    imu_az = ((raw_az / 16384.0f) - az_off) * az_scale;
    imu_gx = (raw_gx / 65.5f) - gx_off;     // ±500 dps → 65.5 LSB/(deg/s)
    imu_gy = (raw_gy / 65.5f) - gy_off;
    imu_gz = (raw_gz / 65.5f) - gz_off;
}

// ── Quick single-position calibration (used on boot) ──
void imuCalibrateSingle() {
    Serial.println("[IMU] Quick calibration — keep rover FLAT and STILL...");
    float sum_ax = 0, sum_ay = 0, sum_az = 0;
    float sum_gx = 0, sum_gy = 0, sum_gz = 0;
    const int N = 200;

    ax_off = 0; ay_off = 0; az_off = 0;
    gx_off = 0; gy_off = 0; gz_off = 0;
    ax_scale = 1.0f; ay_scale = 1.0f; az_scale = 1.0f;

    for (int i = 0; i < N; i++) {
        imuRead();
        sum_ax += imu_ax; sum_ay += imu_ay; sum_az += imu_az;
        sum_gx += imu_gx; sum_gy += imu_gy; sum_gz += imu_gz;
        delay(5);
    }

    gx_off = sum_gx / N;
    gy_off = sum_gy / N;
    gz_off = sum_gz / N;
    ax_off = sum_ax / N;
    ay_off = sum_ay / N;
    az_off = (sum_az / N) - 1.0f;

    imu_roll = 0;
    imu_pitch = 0;
    imu_calibrated = true;
    Serial.printf("[IMU] Quick cal done. Offsets: gx=%.2f gy=%.2f gz=%.2f ax=%.3f ay=%.3f az=%.3f\n",
                  gx_off, gy_off, gz_off, ax_off, ay_off, az_off);
}

// ── 2-Position Precision Calibration ──
// Step 1: rover FLAT right-side up → collects +1g on Z
// Step 2: rover FLIPPED upside-down → collects -1g on Z
// From two positions we compute:
//   offset = (reading_up + reading_down) / 2
//   scale  = 2.0 / (reading_up - reading_down)   (should span 2g)
void imuCalibrateStep(int step) {
    const int N = 300;  // more samples for precision
    float sum_ax = 0, sum_ay = 0, sum_az = 0;
    float sum_gx = 0, sum_gy = 0, sum_gz = 0;

    // Reset offsets/scale so we read raw values
    ax_off = 0; ay_off = 0; az_off = 0;
    gx_off = 0; gy_off = 0; gz_off = 0;
    ax_scale = 1.0f; ay_scale = 1.0f; az_scale = 1.0f;
    imu_calibrated = false;

    Serial.printf("[IMU] Precision cal step %d — collecting %d samples...\n", step, N);

    for (int i = 0; i < N; i++) {
        imuRead();
        sum_ax += imu_ax; sum_ay += imu_ay; sum_az += imu_az;
        sum_gx += imu_gx; sum_gy += imu_gy; sum_gz += imu_gz;
        delay(5);
    }

    float avg_ax = sum_ax / N, avg_ay = sum_ay / N, avg_az = sum_az / N;
    float avg_gx = sum_gx / N, avg_gy = sum_gy / N, avg_gz = sum_gz / N;

    if (step == 1) {
        // Store step 1 averages (right-side up: Z ≈ +1g)
        cal_step1_ax = avg_ax;  cal_step1_ay = avg_ay;  cal_step1_az = avg_az;
        cal_step1_gx = avg_gx;  cal_step1_gy = avg_gy;  cal_step1_gz = avg_gz;
        cal_step1_done = true;

        Serial.printf("[IMU] Step 1 stored: ax=%.4f ay=%.4f az=%.4f\n", avg_ax, avg_ay, avg_az);
        Serial.println("[IMU] Now FLIP the rover upside-down and run step 2.");
    }
    else if (step == 2 && cal_step1_done) {
        // Step 2 averages (upside-down: Z ≈ -1g)
        float s2_ax = avg_ax, s2_ay = avg_ay, s2_az = avg_az;

        // Compute offsets: midpoint between two orientations
        ax_off = (cal_step1_ax + s2_ax) / 2.0f;
        ay_off = (cal_step1_ay + s2_ay) / 2.0f;
        az_off = (cal_step1_az + s2_az) / 2.0f;

        // Compute scale factors: should span 2g
        float delta_ax = fabs(cal_step1_ax - s2_ax);
        float delta_ay = fabs(cal_step1_ay - s2_ay);
        float delta_az = fabs(cal_step1_az - s2_az);

        // Z axis shows the real 2g span; X and Y should be near 0
        // Only apply scale if delta is reasonable (> 0.5g)
        ax_scale = (delta_ax > 0.5f) ? 2.0f / delta_ax : 1.0f;
        ay_scale = (delta_ay > 0.5f) ? 2.0f / delta_ay : 1.0f;
        az_scale = (delta_az > 0.5f) ? 2.0f / delta_az : 1.0f;

        // Gyro offsets: average of both positions
        gx_off = (cal_step1_gx + avg_gx) / 2.0f;
        gy_off = (cal_step1_gy + avg_gy) / 2.0f;
        gz_off = (cal_step1_gz + avg_gz) / 2.0f;

        imu_roll = 0;
        imu_pitch = 0;
        imu_calibrated = true;
        cal_step1_done = false;

        Serial.printf("[IMU] ✔ Precision cal complete!\n");
        Serial.printf("[IMU]   Offsets: ax=%.4f ay=%.4f az=%.4f\n", ax_off, ay_off, az_off);
        Serial.printf("[IMU]   Scales:  ax=%.4f ay=%.4f az=%.4f\n", ax_scale, ay_scale, az_scale);
        Serial.printf("[IMU]   Gyro:    gx=%.2f gy=%.2f gz=%.2f\n", gx_off, gy_off, gz_off);
    }
    else {
        Serial.println("[IMU] ⚠ Step 2 called without step 1. Start with step 1.");
    }
}

void imuUpdateFilter(float dt) {
    // Accel-based angle estimate
    float accel_roll  = atan2(imu_ay, imu_az) * 57.2958f;  // rad→deg
    float accel_pitch = atan2(-imu_ax, sqrt(imu_ay * imu_ay + imu_az * imu_az)) * 57.2958f;

    // Complementary filter: blend gyro (fast) with accel (stable)
    imu_roll  = COMP_ALPHA * (imu_roll  + imu_gx * dt) + (1.0f - COMP_ALPHA) * accel_roll;
    imu_pitch = COMP_ALPHA * (imu_pitch + imu_gy * dt) + (1.0f - COMP_ALPHA) * accel_pitch;
}

// ═══════════════════════════════════════════════════════════════════════════
//  Active Stabilization
//  Maps tilt → servo adjustment. Downhill wheels expand, uphill contract.
//  Servo layout: S1=FL, S2=FR, S3=RL, S4=RR
//  0° = fully contracted, max_limit° = fully extended
// ═══════════════════════════════════════════════════════════════════════════
void applyStabilization() {
    if (!stab_active || !imu_ok || !imu_calibrated) return;

    // Roll: positive = tilted right → expand right wheels (S2,S4), contract left (S1,S3)
    // Pitch: positive = tilted forward → expand front (S1,S2), contract rear (S3,S4)
    float roll_adj  = imu_roll  * stab_roll_gain;
    float pitch_adj = imu_pitch * stab_pitch_gain;

    // Servo adjustments (additive to base angle)
    //   FL(S1): -roll + pitch   FR(S2): +roll + pitch
    //   RL(S3): -roll - pitch   RR(S4): +roll - pitch
    float adj[4] = {
        -roll_adj + pitch_adj,   // S1 FL
        +roll_adj + pitch_adj,   // S2 FR
        -roll_adj - pitch_adj,   // S3 RL
        +roll_adj - pitch_adj    // S4 RR
    };

    for (int i = 0; i < NUM_SERVOS; i++) {
        int angle = servo_base[i] + (int)adj[i];
        angle = constrain(angle, SERVO_MIN, servo_max_limit);
        servo_angle[i] = angle;
        servos[i].write(angle);
    }
}

// ═══════════════════════════════════════════════════════════════════════════
//  Command Parser
// ═══════════════════════════════════════════════════════════════════════════
void processCommand(const String& json_str) {
    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, json_str);
    if (err) {
        Serial.print("{\"error\":\"");
        Serial.print(err.c_str());
        Serial.println("\"}");
        return;
    }

    const char* cmd = doc["cmd"] | "";

    if (strcmp(cmd, "set") == 0) {
        for (int i = 0; i < NUM_MOTORS; i++) pid[i].active = false;
        const char* keys[] = {"m1", "m2", "m3", "m4"};
        for (int i = 0; i < NUM_MOTORS; i++) {
            pwm_val[i] = doc[keys[i]] | pwm_val[i];
            pwm_val[i] = constrain(pwm_val[i], -255, 255);
            setMotorIdx(i, pwm_val[i]);
        }
        wsBroadcast("{\"ack\":\"set\"}");
    }
    else if (strcmp(cmd, "servo") == 0) {
        const char* keys[] = {"s1", "s2", "s3", "s4"};
        for (int i = 0; i < NUM_SERVOS; i++) {
            if (doc[keys[i]].is<int>()) {
                servo_angle[i] = constrain((int)doc[keys[i]], SERVO_MIN, SERVO_MAX);
                servos[i].write(servo_angle[i]);
            }
        }
        wsBroadcast("{\"ack\":\"servo\"}");
    }
    else if (strcmp(cmd, "stop") == 0) {
        for (int i = 0; i < NUM_MOTORS; i++) {
            pid[i].reset(); pwm_val[i] = 0; setMotorIdx(i, 0);
        }
        stab_active = false;
        for (int i = 0; i < NUM_SERVOS; i++) {
            servo_angle[i] = SERVO_CENTER; servos[i].write(SERVO_CENTER);
            servo_base[i] = SERVO_CENTER;
        }
        wsBroadcast("{\"ack\":\"stop\"}");
    }
    else if (strcmp(cmd, "pid") == 0) {
        float kp = doc["kp"] | pid[0].kp;
        float ki = doc["ki"] | pid[0].ki;
        float kd = doc["kd"] | pid[0].kd;
        for (int i = 0; i < NUM_MOTORS; i++) {
            pid[i].kp = kp; pid[i].ki = ki; pid[i].kd = kd;
        }
        char buf[128];
        snprintf(buf, sizeof(buf), "{\"ack\":\"pid\",\"kp\":%.4f,\"ki\":%.4f,\"kd\":%.4f}", kp, ki, kd);
        wsBroadcast(buf);
    }
    else if (strcmp(cmd, "setpid") == 0) {
        const char* keys[] = {"m1", "m2", "m3", "m4"};
        for (int i = 0; i < NUM_MOTORS; i++) {
            pid[i].target_rpm = doc[keys[i]] | 0.0f;
            pid[i].active = true; pid[i].integral = 0;
        }
        wsBroadcast("{\"ack\":\"setpid\"}");
    }
    else if (strcmp(cmd, "reset_enc") == 0) {
        noInterrupts();
        for (int i = 0; i < NUM_MOTORS; i++) enc_pos[i] = 0;
        interrupts();
        for (int i = 0; i < NUM_MOTORS; i++) prev_enc[i] = 0;
        wsBroadcast("{\"ack\":\"reset_enc\"}");
    }
    else if (strcmp(cmd, "imu_cal") == 0) {
        if (!imu_ok) {
            wsBroadcast("{\"ack\":\"imu_cal\",\"ok\":false,\"error\":\"no_imu\"}");
        } else {
            int step = doc["step"] | 0;  // 0=quick, 1=precision step1, 2=precision step2
            if (step == 0) {
                // Legacy: quick single-position calibration
                imuCalibrateSingle();
                wsBroadcast("{\"ack\":\"imu_cal\",\"ok\":true,\"mode\":\"quick\"}");
            } else {
                imuCalibrateStep(step);
                char buf[128];
                if (step == 1) {
                    snprintf(buf, sizeof(buf),
                        "{\"ack\":\"imu_cal\",\"ok\":true,\"step\":1,\"az\":%.4f}", cal_step1_az);
                } else {
                    snprintf(buf, sizeof(buf),
                        "{\"ack\":\"imu_cal\",\"ok\":%s,\"step\":2,\"scale_z\":%.4f}",
                        imu_calibrated ? "true" : "false", az_scale);
                }
                wsBroadcast(buf);
            }
        }
    }
    else if (strcmp(cmd, "stabilize") == 0) {
        stab_active = doc["on"] | false;
        if (stab_active) {
            // Capture current servo positions as base for stabilization
            for (int i = 0; i < NUM_SERVOS; i++) servo_base[i] = servo_angle[i];
        }
        char buf[64];
        snprintf(buf, sizeof(buf), "{\"ack\":\"stabilize\",\"on\":%s}", stab_active ? "true" : "false");
        wsBroadcast(buf);
    }
    else if (strcmp(cmd, "stab_gain") == 0) {
        stab_roll_gain  = doc["roll"]  | stab_roll_gain;
        stab_pitch_gain = doc["pitch"] | stab_pitch_gain;
        stab_roll_gain  = constrain(stab_roll_gain, 0.1f, 5.0f);
        stab_pitch_gain = constrain(stab_pitch_gain, 0.1f, 5.0f);
        wsBroadcast("{\"ack\":\"stab_gain\"}");
    }
    else if (strcmp(cmd, "servo_max") == 0) {
        servo_max_limit = constrain((int)(doc["max"] | 180), 10, 180);
        char buf[64];
        snprintf(buf, sizeof(buf), "{\"ack\":\"servo_max\",\"max\":%d}", servo_max_limit);
        wsBroadcast(buf);
    }
    else if (strcmp(cmd, "ping") == 0) {
        wsBroadcast("{\"ack\":\"pong\",\"device\":\"magma-drive\",\"motors\":4,\"servos\":4,\"imu\":true}");
    }
    else {
        wsBroadcast("{\"error\":\"unknown_cmd\"}");
    }
}

// ═══════════════════════════════════════════════════════════════════════════
//  WebSocket Events
// ═══════════════════════════════════════════════════════════════════════════
void webSocketEvent(uint8_t num, WStype_t type, uint8_t* payload, size_t length) {
    switch (type) {
        case WStype_CONNECTED:
            Serial.printf("[WS] Client #%u connected\n", num);
            webSocket.sendTXT(num, "{\"status\":\"connected\",\"device\":\"magma-drive\"}");
            break;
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

void wsBroadcast(const char* msg) {
    webSocket.broadcastTXT(msg);
    Serial.println(msg);  // debug echo
}

// ═══════════════════════════════════════════════════════════════════════════
//  Setup
// ═══════════════════════════════════════════════════════════════════════════
void setup() {
    Serial.begin(115200);
    delay(500);
    Serial.println("[MAGMA-DRIVE] Booting...");

    // ══ SERVOS FIRST — grab LEDC timers before motors ══
    ESP32PWM::allocateTimer(0);
    ESP32PWM::allocateTimer(1);
    for (int i = 0; i < NUM_SERVOS; i++) {
        servos[i].setPeriodHertz(50);
        servos[i].attach(servo_pins[i], 500, 2400);
        servos[i].write(SERVO_CENTER);
        delay(20);
    }
    Serial.println("[MAGMA-DRIVE] Servos ready");

    // ══ MOTOR PWM ══
    for (int i = 0; i < NUM_MOTORS; i++) {
        ledcAttach(motorPwmPin[i], PWM_FREQ, PWM_RES);
        pinMode(motorDirPin[i], OUTPUT);
        digitalWrite(motorDirPin[i], LOW);
    }
    Serial.println("[MAGMA-DRIVE] Motors ready");

    // ── Encoders ──
    const int encPinsA[NUM_MOTORS] = { M1_ENCA, M2_ENCA, M3_ENCA, M4_ENCA };
    const int encPinsB[NUM_MOTORS] = { M1_ENCB, M2_ENCB, M3_ENCB, M4_ENCB };
    for (int i = 0; i < NUM_MOTORS; i++) {
        pinMode(encPinsA[i], INPUT);
        pinMode(encPinsB[i], INPUT);
    }
    attachInterrupt(digitalPinToInterrupt(M1_ENCA), enc1_isr_a, CHANGE);
    attachInterrupt(digitalPinToInterrupt(M1_ENCB), enc1_isr_b, CHANGE);
    attachInterrupt(digitalPinToInterrupt(M2_ENCA), enc2_isr_a, CHANGE);
    attachInterrupt(digitalPinToInterrupt(M2_ENCB), enc2_isr_b, CHANGE);
    attachInterrupt(digitalPinToInterrupt(M3_ENCA), enc3_isr_a, CHANGE);
    attachInterrupt(digitalPinToInterrupt(M3_ENCB), enc3_isr_b, CHANGE);
    attachInterrupt(digitalPinToInterrupt(M4_ENCA), enc4_isr_a, CHANGE);
    attachInterrupt(digitalPinToInterrupt(M4_ENCB), enc4_isr_b, CHANGE);

    for (int i = 0; i < NUM_MOTORS; i++) setMotorIdx(i, 0);

    // ══ WiFi ══
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASS);
    Serial.printf("[MAGMA-DRIVE] Connecting to %s", WIFI_SSID);
    int tries = 0;
    while (WiFi.status() != WL_CONNECTED && tries < 40) {
        delay(500); Serial.print("."); tries++;
    }
    if (WiFi.status() == WL_CONNECTED) {
        Serial.printf("\n[MAGMA-DRIVE] Connected! IP: %s\n", WiFi.localIP().toString().c_str());
    } else {
        Serial.println("\n[MAGMA-DRIVE] WiFi FAILED");
    }

    // ── mDNS ──
    if (MDNS.begin(MDNS_NAME)) {
        MDNS.addService("ws", "tcp", 81);
        Serial.printf("[MAGMA-DRIVE] mDNS: %s.local\n", MDNS_NAME);
    }

    // ── WebSocket ──
    webSocket.begin();
    webSocket.onEvent(webSocketEvent);
    Serial.println("[MAGMA-DRIVE] WebSocket on port 81");

    // ══ IMU ══
    // First: scan the I2C bus to see what's connected
    Wire.begin(IMU_SDA, IMU_SCL);
    Wire.setClock(400000);
    delay(100);
    Serial.println("[I2C SCAN] Scanning bus (SDA=GPIO0, SCL=GPIO15)...");
    int devicesFound = 0;
    for (uint8_t addr = 1; addr < 127; addr++) {
        Wire.beginTransmission(addr);
        uint8_t error = Wire.endTransmission();
        if (error == 0) {
            Serial.printf("[I2C SCAN] ✔ Device found at 0x%02X\n", addr);
            devicesFound++;
        }
    }
    if (devicesFound == 0) {
        Serial.println("[I2C SCAN] ✖ NO devices found! Check wiring:");
        Serial.println("[I2C SCAN]   - SDA → GPIO 0, SCL → GPIO 15");
        Serial.println("[I2C SCAN]   - VCC → 3.3V, GND → GND");
        Serial.println("[I2C SCAN]   - NCS/CS pin → 3.3V (for I2C mode!)");
    } else {
        Serial.printf("[I2C SCAN] Found %d device(s)\n", devicesFound);
    }

    imu_ok = imuInit();
    if (imu_ok) {
        imuCalibrateSingle();
        Serial.println("[MAGMA-DRIVE] IMU ready + quick-calibrated");
    } else {
        Serial.println("[MAGMA-DRIVE] ⚠ IMU not found — stabilization disabled");
    }

    last_rpm_time = millis();
    last_imu_time = millis();
    Serial.println("[MAGMA-DRIVE] Ready.");
}

// ═══════════════════════════════════════════════════════════════════════════
//  Main Loop
// ═══════════════════════════════════════════════════════════════════════════
void loop() {
    unsigned long now = millis();

    // ── WebSocket ──
    webSocket.loop();

    // ── Serial debug commands (still works for testing) ──
    while (Serial.available()) {
        char c = Serial.read();
        if (c == '\n' || c == '\r') {
            if (serial_buffer.length() > 0) {
                processCommand(serial_buffer);
                serial_buffer = "";
            }
        } else {
            serial_buffer += c;
            if (serial_buffer.length() > 512) serial_buffer = "";
        }
    }

    // ── Compute RPM & PID ──
    if (now - last_rpm_time >= PID_INTERVAL_MS) {
        float dt = (now - last_rpm_time) / 1000.0f;
        last_rpm_time = now;

        noInterrupts();
        long enc_snap[NUM_MOTORS];
        for (int i = 0; i < NUM_MOTORS; i++) enc_snap[i] = enc_pos[i];
        interrupts();

        for (int i = 0; i < NUM_MOTORS; i++) {
            long delta = enc_snap[i] - prev_enc[i];
            prev_enc[i] = enc_snap[i];
            rpm_val[i] = (delta / (float)EDGES_PER_REV) * (60.0f / dt);
            if (pid[i].active) {
                pwm_val[i] = (int)pid[i].compute(rpm_val[i], dt);
                setMotorIdx(i, pwm_val[i]);
            }
        }
    }

    // ── IMU Read + Stabilization (100 Hz) ──
    if (imu_ok && imu_calibrated && (now - last_imu_time >= IMU_INTERVAL_MS)) {
        float dt = (now - last_imu_time) / 1000.0f;
        last_imu_time = now;
        imuRead();
        imuUpdateFilter(dt);
        applyStabilization();
    }

    // ── Telemetry over WebSocket ──
    if (now - last_telemetry >= TELEMETRY_INTERVAL_MS) {
        last_telemetry = now;

        noInterrupts();
        long pos_snap[NUM_MOTORS];
        for (int i = 0; i < NUM_MOTORS; i++) pos_snap[i] = enc_pos[i];
        interrupts();

        // Build JSON telemetry (includes IMU data)
        char buf[600];
        snprintf(buf, sizeof(buf),
            "{\"rpm1\":%.1f,\"rpm2\":%.1f,\"rpm3\":%.1f,\"rpm4\":%.1f,"
            "\"pos1\":%ld,\"pos2\":%ld,\"pos3\":%ld,\"pos4\":%ld,"
            "\"pwm1\":%d,\"pwm2\":%d,\"pwm3\":%d,\"pwm4\":%d,"
            "\"s1\":%d,\"s2\":%d,\"s3\":%d,\"s4\":%d,"
            "\"roll\":%.1f,\"pitch\":%.1f,"
            "\"ax\":%.3f,\"ay\":%.3f,\"az\":%.3f,"
            "\"stab\":%s,\"imu_ok\":%s,\"imu_cal\":%s,"
            "\"pid\":%s,\"t\":%lu}",
            rpm_val[0], rpm_val[1], rpm_val[2], rpm_val[3],
            pos_snap[0], pos_snap[1], pos_snap[2], pos_snap[3],
            pwm_val[0], pwm_val[1], pwm_val[2], pwm_val[3],
            servo_angle[0], servo_angle[1], servo_angle[2], servo_angle[3],
            imu_roll, imu_pitch,
            imu_ax, imu_ay, imu_az,
            stab_active ? "true" : "false",
            imu_ok ? "true" : "false",
            imu_calibrated ? "true" : "false",
            pid[0].active ? "true" : "false", now);

        webSocket.broadcastTXT(buf);
    }
}