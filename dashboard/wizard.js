// ═══════════════════════════════════════════════════════════════════════════
//  MAGMA Calibration Wizard
//  Step-by-step wizard to map motors, servos, and IMU to physical positions.
//  Stores results in localStorage for persistence across sessions.
// ═══════════════════════════════════════════════════════════════════════════

const WIZARD_STORAGE_KEY = 'magma_calibration';

// Default calibration (no remapping, no inversion)
const DEFAULT_CAL = {
    // Motor physical index (m1-m4) → wheel position (FL, FR, RL, RR)
    motorMap: { m1: 'FL', m2: 'FR', m3: 'RL', m4: 'RR' },
    // Direction multiplier per motor index (1 = normal, -1 = inverted)
    motorDir: { m1: 1, m2: 1, m3: 1, m4: 1 },
    // Servo physical index → wheel position
    servoMap: { s1: 'FL', s2: 'FR', s3: 'RL', s4: 'RR' },
    // Servo true zero per physical index (fully contracted)
    servoZero: { s1: 0, s2: 0, s3: 0, s4: 0 },
    // Servo max limit per physical index (fully extended)
    servoMax: { s1: 180, s2: 180, s3: 180, s4: 180 },
    // IMU axis mapping: which raw axis = roll/pitch, and sign
    imuRollAxis: 'roll',   // 'roll' or 'pitch' from firmware
    imuRollSign: 1,
    imuPitchAxis: 'pitch',
    imuPitchSign: 1,
    // Metadata
    calibrated: false,
    timestamp: null
};

let cal = JSON.parse(JSON.stringify(DEFAULT_CAL));
let wizardOpen = false;
let wizardStep = 0;
let wizardTemp = {};  // temporary data during calibration

// ── Load/Save ──────────────────────────────────────────────────────────
function loadCalibration() {
    try {
        const saved = localStorage.getItem(WIZARD_STORAGE_KEY);
        if (saved) {
            const parsed = JSON.parse(saved);
            cal = { ...DEFAULT_CAL, ...parsed };
            console.log('[CAL] Loaded calibration from localStorage');
        }
    } catch (e) {
        console.warn('[CAL] Failed to load calibration:', e);
    }
}

function saveCalibration() {
    cal.timestamp = new Date().toISOString();
    localStorage.setItem(WIZARD_STORAGE_KEY, JSON.stringify(cal));
    console.log('[CAL] Saved calibration');
}

function resetCalibration() {
    cal = JSON.parse(JSON.stringify(DEFAULT_CAL));
    localStorage.removeItem(WIZARD_STORAGE_KEY);
    console.log('[CAL] Reset to defaults');
}

// ── Apply calibration to outgoing motor commands ───────────────────────
// Given wheel-position-based speeds (FL,FR,RL,RR), returns {m1,m2,m3,m4}
function calMotorCommand(fl, fr, rl, rr) {
    const wheelSpeeds = { FL: fl, FR: fr, RL: rl, RR: rr };
    const result = {};
    for (let i = 1; i <= 4; i++) {
        const key = `m${i}`;
        const wheelPos = cal.motorMap[key];
        const dir = cal.motorDir[key];
        result[key] = Math.round(wheelSpeeds[wheelPos] * dir * 2.55);
    }
    return result;
}

// ── Apply calibration to servo angles ──────────────────────────────────
function calServoAngle(physIdx, rawAngle) {
    const key = `s${physIdx}`;
    const zero = cal.servoZero[key] || 0;
    const max = cal.servoMax[key] || 180;
    return Math.max(zero, Math.min(max, rawAngle));
}

// ── Get IMU roll/pitch with axis remapping ─────────────────────────────
function calIMURoll() {
    const raw = telemetry[cal.imuRollAxis] || 0;
    return raw * cal.imuRollSign;
}

function calIMUPitch() {
    const raw = telemetry[cal.imuPitchAxis] || 0;
    return raw * cal.imuPitchSign;
}

// ── Reverse map: wheel position → motor index ──────────────────────────
function getMotorForWheel(pos) {
    for (let i = 1; i <= 4; i++) {
        if (cal.motorMap[`m${i}`] === pos) return i;
    }
    return null;
}

function getServoForWheel(pos) {
    for (let i = 1; i <= 4; i++) {
        if (cal.servoMap[`s${i}`] === pos) return i;
    }
    return null;
}

// ═══════════════════════════════════════════════════════════════════════════
//  Wizard UI
// ═══════════════════════════════════════════════════════════════════════════

const WIZARD_STEPS = [
    { id: 'motor-id',    title: 'MOTOR IDENTIFICATION',   num: 1 },
    { id: 'motor-dir',   title: 'MOTOR DIRECTION',        num: 2 },
    { id: 'servo-id',    title: 'SERVO IDENTIFICATION',   num: 3 },
    { id: 'servo-zero',  title: 'SERVO TRUE ZERO',        num: 4 },
    { id: 'servo-max',   title: 'SERVO MAX EXTENSION',    num: 5 },
    { id: 'imu-orient',  title: 'IMU ORIENTATION',        num: 6 },
];

function createWizardDOM() {
    if (document.getElementById('wizardOverlay')) return;

    const overlay = document.createElement('div');
    overlay.id = 'wizardOverlay';
    overlay.className = 'wizard-overlay';
    overlay.innerHTML = `
        <div class="wizard-modal">
            <div class="wizard-header">
                <div class="wizard-title">CALIBRATION WIZARD</div>
                <button class="wizard-close" onclick="closeWizard()">X</button>
            </div>
            <div class="wizard-progress">
                ${WIZARD_STEPS.map((s, i) => `<div class="wizard-dot ${i === 0 ? 'active' : ''}" id="wizDot${i}">${s.num}</div>`).join('')}
            </div>
            <div class="wizard-step-title" id="wizStepTitle">${WIZARD_STEPS[0].title}</div>
            <div class="wizard-body" id="wizardBody"></div>
            <div class="wizard-footer">
                <button class="wizard-btn wizard-btn-sec" id="wizBtnPrev" onclick="wizardPrev()">BACK</button>
                <button class="wizard-btn wizard-btn-skip" id="wizBtnSkip" onclick="wizardSkip()">SKIP</button>
                <button class="wizard-btn wizard-btn-pri" id="wizBtnNext" onclick="wizardNext()">NEXT</button>
            </div>
            <div class="wizard-cal-status" id="wizCalStatus"></div>
        </div>
    `;
    document.body.appendChild(overlay);
}

function openWizard() {
    createWizardDOM();
    wizardOpen = true;
    wizardStep = 0;
    wizardTemp = {
        motorMap: { ...cal.motorMap },
        motorDir: { ...cal.motorDir },
        servoMap: { ...cal.servoMap },
        servoZero: { ...cal.servoZero },
        servoMax: { ...cal.servoMax },
        imuRollAxis: cal.imuRollAxis,
        imuRollSign: cal.imuRollSign,
        imuPitchAxis: cal.imuPitchAxis,
        imuPitchSign: cal.imuPitchSign,
        currentMotor: 1,
        currentServo: 1,
        imuPhase: 'flat'
    };
    document.getElementById('wizardOverlay').style.display = 'flex';
    renderWizardStep();
    updateCalStatus();
}

function closeWizard() {
    wizardOpen = false;
    // Stop any test motors/servos
    sendDrive({ cmd: 'stop' });
    const el = document.getElementById('wizardOverlay');
    if (el) el.style.display = 'none';
}

function wizardPrev() {
    if (wizardStep > 0) { wizardStep--; renderWizardStep(); }
}

function wizardNext() {
    collectStepData();
    if (wizardStep < WIZARD_STEPS.length - 1) {
        wizardStep++;
        renderWizardStep();
    } else {
        finishWizard();
    }
}

function wizardSkip() {
    if (wizardStep < WIZARD_STEPS.length - 1) {
        wizardStep++;
        renderWizardStep();
    } else {
        finishWizard();
    }
}

function finishWizard() {
    // Apply temp to cal
    cal.motorMap = { ...wizardTemp.motorMap };
    cal.motorDir = { ...wizardTemp.motorDir };
    cal.servoMap = { ...wizardTemp.servoMap };
    cal.servoZero = { ...wizardTemp.servoZero };
    cal.servoMax = { ...wizardTemp.servoMax };
    cal.imuRollAxis = wizardTemp.imuRollAxis;
    cal.imuRollSign = wizardTemp.imuRollSign;
    cal.imuPitchAxis = wizardTemp.imuPitchAxis;
    cal.imuPitchSign = wizardTemp.imuPitchSign;
    cal.calibrated = true;
    saveCalibration();
    closeWizard();
    logConsole('sys', 'Calibration complete and saved');
}

function updateCalStatus() {
    const el = document.getElementById('wizCalStatus');
    if (!el) return;
    if (cal.calibrated) {
        el.textContent = `Last calibrated: ${new Date(cal.timestamp).toLocaleString()}`;
        el.style.color = '#06d6a0';
    } else {
        el.textContent = 'Not calibrated yet';
        el.style.color = 'rgba(255,255,255,0.3)';
    }
}

function renderWizardStep() {
    const body = document.getElementById('wizardBody');
    const title = document.getElementById('wizStepTitle');
    const step = WIZARD_STEPS[wizardStep];
    title.textContent = `STEP ${step.num}: ${step.title}`;

    // Update dots
    WIZARD_STEPS.forEach((s, i) => {
        const dot = document.getElementById(`wizDot${i}`);
        dot.className = 'wizard-dot' + (i === wizardStep ? ' active' : i < wizardStep ? ' done' : '');
    });

    // Update buttons
    document.getElementById('wizBtnPrev').style.visibility = wizardStep > 0 ? 'visible' : 'hidden';
    document.getElementById('wizBtnNext').textContent = wizardStep === WIZARD_STEPS.length - 1 ? 'FINISH' : 'NEXT';

    switch (step.id) {
        case 'motor-id':    renderMotorIdStep(body); break;
        case 'motor-dir':   renderMotorDirStep(body); break;
        case 'servo-id':    renderServoIdStep(body); break;
        case 'servo-zero':  renderServoZeroStep(body); break;
        case 'servo-max':   renderServoMaxStep(body); break;
        case 'imu-orient':  renderImuStep(body); break;
    }
}

function collectStepData() {
    // Data is collected in real-time via button clicks, nothing to do here
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 1: Motor Identification
//  Spin each motor, user clicks which wheel position is moving
// ═══════════════════════════════════════════════════════════════════════════
function renderMotorIdStep(body) {
    const m = wizardTemp.currentMotor;
    const assigned = [];
    for (let i = 1; i <= 4; i++) {
        if (i < m) assigned.push(wizardTemp.motorMap[`m${i}`]);
    }

    body.innerHTML = `
        <div class="wiz-info">I will spin motor M${m}. Watch the rover and click which wheel is moving.</div>
        <div class="wiz-action-row">
            <button class="wiz-test-btn" onclick="wizTestMotor(${m})">SPIN M${m}</button>
            <button class="wiz-test-btn wiz-stop-btn" onclick="wizStopMotors()">STOP</button>
        </div>
        <div class="wiz-wheel-grid">
            ${['FL','FR','RL','RR'].map(pos => `
                <button class="wiz-wheel-btn ${wizardTemp.motorMap[`m${m}`] === pos ? 'selected' : ''} ${assigned.includes(pos) ? 'used' : ''}"
                    onclick="wizAssignMotor(${m}, '${pos}')" ${assigned.includes(pos) ? 'disabled' : ''}>
                    <div class="wiz-wheel-pos">${pos}</div>
                    <div class="wiz-wheel-sub">${pos === 'FL' ? 'Front Left' : pos === 'FR' ? 'Front Right' : pos === 'RL' ? 'Rear Left' : 'Rear Right'}</div>
                </button>
            `).join('')}
        </div>
        <div class="wiz-motor-progress">Motor ${m} of 4</div>
    `;
}

function wizTestMotor(m) {
    const cmd = { cmd: 'set', m1: 0, m2: 0, m3: 0, m4: 0 };
    cmd[`m${m}`] = 80;  // low speed test
    sendDrive(cmd);
}

function wizStopMotors() {
    sendDrive({ cmd: 'set', m1: 0, m2: 0, m3: 0, m4: 0 });
}

function wizAssignMotor(m, pos) {
    wizardTemp.motorMap[`m${m}`] = pos;
    if (m < 4) {
        wizardTemp.currentMotor = m + 1;
        wizStopMotors();
    }
    renderWizardStep();
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 2: Motor Direction
//  Spin each motor at +PWM, user says if wheel goes forward or backward
// ═══════════════════════════════════════════════════════════════════════════
function renderMotorDirStep(body) {
    wizardTemp.currentMotor = wizardTemp.currentMotor > 4 ? 1 : wizardTemp.currentMotor;
    const m = wizardTemp.currentMotor;
    const pos = wizardTemp.motorMap[`m${m}`];

    body.innerHTML = `
        <div class="wiz-info">I will spin M${m} (${pos}) with positive PWM. Does the wheel spin FORWARD or BACKWARD?</div>
        <div class="wiz-action-row">
            <button class="wiz-test-btn" onclick="wizTestMotor(${m})">SPIN M${m} (${pos})</button>
            <button class="wiz-test-btn wiz-stop-btn" onclick="wizStopMotors()">STOP</button>
        </div>
        <div class="wiz-dir-grid">
            <button class="wiz-dir-btn ${wizardTemp.motorDir[`m${m}`] === 1 ? 'selected' : ''}"
                onclick="wizAssignDir(${m}, 1)">
                FORWARD
                <div class="wiz-dir-sub">Wheel moves rover forward</div>
            </button>
            <button class="wiz-dir-btn ${wizardTemp.motorDir[`m${m}`] === -1 ? 'selected' : ''}"
                onclick="wizAssignDir(${m}, -1)">
                BACKWARD
                <div class="wiz-dir-sub">Wheel moves rover backward</div>
            </button>
        </div>
        <div class="wiz-motor-progress">Motor ${m} of 4 (${pos})</div>
    `;
}

function wizAssignDir(m, dir) {
    wizardTemp.motorDir[`m${m}`] = dir;
    if (m < 4) {
        wizardTemp.currentMotor = m + 1;
        wizStopMotors();
    }
    renderWizardStep();
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 3: Servo Identification
//  Move each servo, user clicks which wheel's radius changed
// ═══════════════════════════════════════════════════════════════════════════
function renderServoIdStep(body) {
    wizardTemp.currentServo = wizardTemp.currentServo > 4 ? 1 : wizardTemp.currentServo;
    const s = wizardTemp.currentServo;
    const assigned = [];
    for (let i = 1; i <= 4; i++) {
        if (i < s) assigned.push(wizardTemp.servoMap[`s${i}`]);
    }

    body.innerHTML = `
        <div class="wiz-info">I will move servo S${s}. Watch which wheel's radius changes and click it.</div>
        <div class="wiz-action-row">
            <button class="wiz-test-btn" onclick="wizTestServo(${s}, 45)">MOVE S${s} TO 45</button>
            <button class="wiz-test-btn" onclick="wizTestServo(${s}, 90)">MOVE S${s} TO 90</button>
            <button class="wiz-test-btn" onclick="wizTestServo(${s}, 0)">RESET S${s} TO 0</button>
        </div>
        <div class="wiz-wheel-grid">
            ${['FL','FR','RL','RR'].map(pos => `
                <button class="wiz-wheel-btn ${wizardTemp.servoMap[`s${s}`] === pos ? 'selected' : ''} ${assigned.includes(pos) ? 'used' : ''}"
                    onclick="wizAssignServo(${s}, '${pos}')" ${assigned.includes(pos) ? 'disabled' : ''}>
                    <div class="wiz-wheel-pos">${pos}</div>
                    <div class="wiz-wheel-sub">${pos === 'FL' ? 'Front Left' : pos === 'FR' ? 'Front Right' : pos === 'RL' ? 'Rear Left' : 'Rear Right'}</div>
                </button>
            `).join('')}
        </div>
        <div class="wiz-motor-progress">Servo ${s} of 4</div>
    `;
}

function wizTestServo(s, angle) {
    const cmd = { cmd: 'servo', s1: 0, s2: 0, s3: 0, s4: 0 };
    cmd[`s${s}`] = angle;
    sendDrive(cmd);
}

function wizAssignServo(s, pos) {
    wizardTemp.servoMap[`s${s}`] = pos;
    if (s < 4) {
        wizardTemp.currentServo = s + 1;
    }
    renderWizardStep();
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 4: Servo True Zero
//  User adjusts each servo until wheel is fully contracted = true zero
// ═══════════════════════════════════════════════════════════════════════════
function renderServoZeroStep(body) {
    body.innerHTML = `
        <div class="wiz-info">Adjust each servo until the wheel is FULLY CONTRACTED (smallest radius). This sets the true zero for each servo.</div>
        <div class="wiz-servo-cal-grid">
            ${[1,2,3,4].map(i => {
                const pos = wizardTemp.servoMap[`s${i}`];
                const zero = wizardTemp.servoZero[`s${i}`];
                return `
                <div class="wiz-servo-cal-row">
                    <div class="wiz-servo-cal-label">S${i} (${pos})</div>
                    <input type="range" min="0" max="180" value="${zero}" class="wiz-servo-slider"
                        oninput="wizSetServoZero(${i}, this.value)">
                    <span class="wiz-servo-cal-val" id="wizZeroVal${i}">${zero}</span>
                </div>`;
            }).join('')}
        </div>
        <div class="wiz-action-row" style="margin-top:12px">
            <button class="wiz-test-btn" onclick="wizAllServosTo('zero')">SET ALL TO CURRENT ZEROS</button>
        </div>
    `;
}

function wizSetServoZero(i, val) {
    val = parseInt(val);
    wizardTemp.servoZero[`s${i}`] = val;
    document.getElementById(`wizZeroVal${i}`).textContent = val;
    // Move the actual servo to show the position
    const cmd = { cmd: 'servo' };
    cmd[`s${i}`] = val;
    sendDrive(cmd);
}

function wizAllServosTo(type) {
    const cmd = { cmd: 'servo' };
    for (let i = 1; i <= 4; i++) {
        cmd[`s${i}`] = type === 'zero' ? wizardTemp.servoZero[`s${i}`] : wizardTemp.servoMax[`s${i}`];
    }
    sendDrive(cmd);
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 5: Servo Max Extension
//  User adjusts each servo until wheel is fully extended = max limit
// ═══════════════════════════════════════════════════════════════════════════
function renderServoMaxStep(body) {
    body.innerHTML = `
        <div class="wiz-info">Adjust each servo until the wheel is FULLY EXTENDED (largest radius). This sets the maximum limit for each servo.</div>
        <div class="wiz-servo-cal-grid">
            ${[1,2,3,4].map(i => {
                const pos = wizardTemp.servoMap[`s${i}`];
                const max = wizardTemp.servoMax[`s${i}`];
                return `
                <div class="wiz-servo-cal-row">
                    <div class="wiz-servo-cal-label">S${i} (${pos})</div>
                    <input type="range" min="0" max="180" value="${max}" class="wiz-servo-slider"
                        oninput="wizSetServoMax(${i}, this.value)">
                    <span class="wiz-servo-cal-val" id="wizMaxVal${i}">${max}</span>
                </div>`;
            }).join('')}
        </div>
        <div class="wiz-action-row" style="margin-top:12px">
            <button class="wiz-test-btn" onclick="wizAllServosTo('max')">SET ALL TO CURRENT MAXES</button>
        </div>
    `;
}

function wizSetServoMax(i, val) {
    val = parseInt(val);
    wizardTemp.servoMax[`s${i}`] = val;
    document.getElementById(`wizMaxVal${i}`).textContent = val;
    const cmd = { cmd: 'servo' };
    cmd[`s${i}`] = val;
    sendDrive(cmd);
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 6: IMU Orientation
//  Capture flat baseline, then user tilts rover to establish axes
// ═══════════════════════════════════════════════════════════════════════════
function renderImuStep(body) {
    const phase = wizardTemp.imuPhase;

    let content = '';
    if (phase === 'flat') {
        content = `
            <div class="wiz-info">Place the rover on a FLAT surface. Make sure it is level and still.</div>
            <div class="wiz-imu-readout">
                <div>Roll: <span id="wizImuRoll">${(telemetry.roll || 0).toFixed(1)}</span></div>
                <div>Pitch: <span id="wizImuPitch">${(telemetry.pitch || 0).toFixed(1)}</span></div>
            </div>
            <div class="wiz-action-row">
                <button class="wiz-test-btn" onclick="wizImuCapture('flat')">CAPTURE FLAT BASELINE</button>
            </div>
        `;
    } else if (phase === 'tilt-fwd') {
        content = `
            <div class="wiz-info">Now tilt the rover NOSE DOWN (front goes down). Hold it steady and capture.</div>
            <div class="wiz-imu-readout">
                <div>Roll: <span id="wizImuRoll">${(telemetry.roll || 0).toFixed(1)}</span></div>
                <div>Pitch: <span id="wizImuPitch">${(telemetry.pitch || 0).toFixed(1)}</span></div>
            </div>
            <div class="wiz-action-row">
                <button class="wiz-test-btn" onclick="wizImuCapture('tilt-fwd')">CAPTURE TILT FORWARD</button>
            </div>
        `;
    } else if (phase === 'tilt-right') {
        content = `
            <div class="wiz-info">Now tilt the rover to the RIGHT (right side goes down). Hold it steady and capture.</div>
            <div class="wiz-imu-readout">
                <div>Roll: <span id="wizImuRoll">${(telemetry.roll || 0).toFixed(1)}</span></div>
                <div>Pitch: <span id="wizImuPitch">${(telemetry.pitch || 0).toFixed(1)}</span></div>
            </div>
            <div class="wiz-action-row">
                <button class="wiz-test-btn" onclick="wizImuCapture('tilt-right')">CAPTURE TILT RIGHT</button>
            </div>
        `;
    } else if (phase === 'done') {
        content = `
            <div class="wiz-info">IMU orientation captured successfully.</div>
            <div class="wiz-imu-result">
                <div>Roll axis: <strong>${wizardTemp.imuRollAxis}</strong> (sign: ${wizardTemp.imuRollSign > 0 ? '+' : '-'})</div>
                <div>Pitch axis: <strong>${wizardTemp.imuPitchAxis}</strong> (sign: ${wizardTemp.imuPitchSign > 0 ? '+' : '-'})</div>
            </div>
        `;
    }

    body.innerHTML = content;
}

function wizImuCapture(phase) {
    const roll = telemetry.roll || 0;
    const pitch = telemetry.pitch || 0;

    if (phase === 'flat') {
        wizardTemp.imuFlat = { roll, pitch };
        wizardTemp.imuPhase = 'tilt-fwd';
    } else if (phase === 'tilt-fwd') {
        const dRoll = Math.abs(roll - (wizardTemp.imuFlat.roll || 0));
        const dPitch = Math.abs(pitch - (wizardTemp.imuFlat.pitch || 0));

        // The axis with bigger change = pitch (since we tilted forward)
        if (dPitch >= dRoll) {
            wizardTemp.imuPitchAxis = 'pitch';
            wizardTemp.imuPitchSign = (pitch - wizardTemp.imuFlat.pitch) > 0 ? 1 : -1;
        } else {
            // Roll axis responded more → IMU is rotated 90°
            wizardTemp.imuPitchAxis = 'roll';
            wizardTemp.imuPitchSign = (roll - wizardTemp.imuFlat.roll) > 0 ? 1 : -1;
        }
        wizardTemp.imuPhase = 'tilt-right';
    } else if (phase === 'tilt-right') {
        const dRoll = Math.abs(roll - (wizardTemp.imuFlat.roll || 0));
        const dPitch = Math.abs(pitch - (wizardTemp.imuFlat.pitch || 0));

        if (dRoll >= dPitch) {
            wizardTemp.imuRollAxis = 'roll';
            wizardTemp.imuRollSign = (roll - wizardTemp.imuFlat.roll) > 0 ? 1 : -1;
        } else {
            wizardTemp.imuRollAxis = 'pitch';
            wizardTemp.imuRollSign = (pitch - wizardTemp.imuFlat.pitch) > 0 ? 1 : -1;
        }
        wizardTemp.imuPhase = 'done';
    }

    renderWizardStep();
}

// Live update IMU readout during wizard
setInterval(() => {
    if (!wizardOpen) return;
    const rollEl = document.getElementById('wizImuRoll');
    const pitchEl = document.getElementById('wizImuPitch');
    if (rollEl) rollEl.textContent = (telemetry.roll || 0).toFixed(1);
    if (pitchEl) pitchEl.textContent = (telemetry.pitch || 0).toFixed(1);
}, 200);

// ── Override preset() to use calibration ───────────────────────────────
const _origPreset = typeof preset === 'function' ? preset : null;

// Replace the global preset function to use calibration
window.preset = function(m1, m2, m3, m4) {
    // Presets are now defined in raw percentage for each physical motor
    // Apply direction calibration
    const vals = [m1, m2, m3, m4];
    for (let i = 0; i < 4; i++) {
        const key = `m${i+1}`;
        vals[i] = vals[i] * cal.motorDir[key];
        const slider = document.getElementById(`m${i+1}slider`);
        if (slider) slider.value = vals[i];
        const label = document.getElementById(`m${i+1}val`);
        if (label) label.textContent = vals[i] + '%';
    }
    sendDrive({
        cmd: 'set',
        m1: Math.round(vals[0] * 2.55),
        m2: Math.round(vals[1] * 2.55),
        m3: Math.round(vals[2] * 2.55),
        m4: Math.round(vals[3] * 2.55)
    });
};

// ── Init ───────────────────────────────────────────────────────────────
loadCalibration();
