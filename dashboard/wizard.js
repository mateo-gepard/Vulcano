// ═══════════════════════════════════════════════════════════════════════════
//  MAGMA Calibration Wizard v2.0
//  Comprehensive step-by-step setup for all motors, servos, and IMU.
//  - 4× N20 motor identification + direction
//  - 4× Servo identification + zero/max calibration
//  - IMU 2-position precision calibration
//  Stores results in localStorage for persistence across sessions.
// ═══════════════════════════════════════════════════════════════════════════

const WIZARD_STORAGE_KEY = 'magma_calibration';

const DEFAULT_CAL = {
    motorMap: { m1: 'FL', m2: 'FR', m3: 'RL', m4: 'RR' },
    motorDir: { m1: 1, m2: 1, m3: 1, m4: 1 },
    servoMap: { s1: 'FL', s2: 'FR', s3: 'RL', s4: 'RR' },
    servoZero: { s1: 0, s2: 0, s3: 0, s4: 0 },
    servoMax: { s1: 180, s2: 180, s3: 180, s4: 180 },
    imuRollAxis: 'roll',
    imuRollSign: 1,
    imuPitchAxis: 'pitch',
    imuPitchSign: 1,
    calibrated: false,
    timestamp: null
};

let cal = JSON.parse(JSON.stringify(DEFAULT_CAL));
let wizardOpen = false;
let wizardStep = 0;
let wizardTemp = {};
let wizMotorTestInterval = null;

// ── Persistence ─────────────────────────────────────────────────────────
function loadCalibration() {
    try {
        const saved = localStorage.getItem(WIZARD_STORAGE_KEY);
        if (saved) {
            cal = { ...DEFAULT_CAL, ...JSON.parse(saved) };
            console.log('[CAL] Loaded calibration from localStorage');
        }
    } catch (e) { console.warn('[CAL] Load failed:', e); }
}

function saveCalibration() {
    cal.timestamp = new Date().toISOString();
    localStorage.setItem(WIZARD_STORAGE_KEY, JSON.stringify(cal));
}

function resetCalibration() {
    cal = JSON.parse(JSON.stringify(DEFAULT_CAL));
    localStorage.removeItem(WIZARD_STORAGE_KEY);
}

// ── Calibration Helpers ─────────────────────────────────────────────────
function calMotorCommand(fl, fr, rl, rr) {
    const ws = { FL: fl, FR: fr, RL: rl, RR: rr };
    const r = {};
    for (let i = 1; i <= 4; i++) {
        const k = `m${i}`;
        r[k] = Math.round(ws[cal.motorMap[k]] * cal.motorDir[k] * 2.55);
    }
    return r;
}

function calServoAngle(idx, raw) {
    const k = `s${idx}`;
    return Math.max(cal.servoZero[k] || 0, Math.min(cal.servoMax[k] || 180, raw));
}

function calIMURoll()  { return (telemetry[cal.imuRollAxis]  || 0) * cal.imuRollSign; }
function calIMUPitch() { return (telemetry[cal.imuPitchAxis] || 0) * cal.imuPitchSign; }

function getMotorForWheel(pos) { for (let i = 1; i <= 4; i++) if (cal.motorMap[`m${i}`] === pos) return i; return null; }
function getServoForWheel(pos) { for (let i = 1; i <= 4; i++) if (cal.servoMap[`s${i}`] === pos) return i; return null; }

// ═══════════════════════════════════════════════════════════════════════════
//  Wizard Steps Definition
// ═══════════════════════════════════════════════════════════════════════════
const WIZARD_STEPS = [
    { id: 'welcome',     title: 'WELCOME',              icon: '🌋' },
    { id: 'motor-id',    title: 'MOTOR IDENTIFICATION',  icon: '⚙' },
    { id: 'motor-dir',   title: 'MOTOR DIRECTION',       icon: '↻' },
    { id: 'servo-id',    title: 'SERVO IDENTIFICATION',  icon: '🎯' },
    { id: 'servo-zero',  title: 'SERVO ZERO POSITION',   icon: '⬇' },
    { id: 'servo-max',   title: 'SERVO MAX EXTENSION',   icon: '⬆' },
    { id: 'imu-cal',     title: 'IMU CALIBRATION',       icon: '⚖' },
    { id: 'summary',     title: 'COMPLETE',              icon: '✔' },
];

// ═══════════════════════════════════════════════════════════════════════════
//  Wizard DOM + Navigation
// ═══════════════════════════════════════════════════════════════════════════
function createWizardDOM() {
    if (document.getElementById('wizardOverlay')) return;
    const overlay = document.createElement('div');
    overlay.id = 'wizardOverlay';
    overlay.className = 'wizard-overlay';
    overlay.innerHTML = `
        <div class="wizard-modal">
            <div class="wizard-header">
                <div class="wizard-title">⚙ CALIBRATION WIZARD</div>
                <button class="wizard-close" onclick="closeWizard()">✕</button>
            </div>
            <div class="wizard-progress" id="wizProgressBar"></div>
            <div class="wizard-step-title" id="wizStepTitle"></div>
            <div class="wizard-body" id="wizardBody"></div>
            <div class="wizard-footer">
                <button class="wizard-btn wizard-btn-sec" id="wizBtnPrev" onclick="wizardPrev()">← BACK</button>
                <button class="wizard-btn wizard-btn-skip" id="wizBtnSkip" onclick="wizardSkip()">SKIP</button>
                <button class="wizard-btn wizard-btn-pri" id="wizBtnNext" onclick="wizardNext()">NEXT →</button>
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
        // Per-step sub-index (which motor/servo we're configuring)
        currentMotor: 1,
        currentServo: 1,
        imuPhase: 'flat',
        imuFlat: { roll: 0, pitch: 0 },
        // Track completion per motor/servo
        motorIdDone: [false, false, false, false],
        motorDirDone: [false, false, false, false],
        servoIdDone: [false, false, false, false],
    };
    document.getElementById('wizardOverlay').style.display = 'flex';
    renderWizardStep();
}

function closeWizard() {
    wizardOpen = false;
    wizStopAll();
    const el = document.getElementById('wizardOverlay');
    if (el) el.style.display = 'none';
}

function wizardPrev() {
    wizStopAll();
    if (wizardStep > 0) { wizardStep--; renderWizardStep(); }
}

function wizardNext() {
    wizStopAll();
    if (wizardStep < WIZARD_STEPS.length - 1) {
        wizardStep++;
        renderWizardStep();
    } else {
        finishWizard();
    }
}

function wizardSkip() {
    wizStopAll();
    if (wizardStep < WIZARD_STEPS.length - 1) {
        wizardStep++;
        renderWizardStep();
    } else {
        finishWizard();
    }
}

function finishWizard() {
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
    logConsole('sys', '✔ Calibration complete — saved to localStorage');
}

function wizStopAll() {
    if (wizMotorTestInterval) { clearInterval(wizMotorTestInterval); wizMotorTestInterval = null; }
    sendDrive({ cmd: 'set', m1: 0, m2: 0, m3: 0, m4: 0 });
    sendDrive({ cmd: 'servo', s1: 90, s2: 90, s3: 90, s4: 90 });
}

// ═══════════════════════════════════════════════════════════════════════════
//  Render Step
// ═══════════════════════════════════════════════════════════════════════════
function renderWizardStep() {
    const body = document.getElementById('wizardBody');
    const title = document.getElementById('wizStepTitle');
    const step = WIZARD_STEPS[wizardStep];

    // Progress bar
    const prog = document.getElementById('wizProgressBar');
    prog.innerHTML = WIZARD_STEPS.map((s, i) => {
        const cls = i === wizardStep ? 'active' : i < wizardStep ? 'done' : '';
        return `<div class="wizard-dot ${cls}" title="${s.title}">${s.icon}</div>`;
    }).join('');

    title.textContent = `STEP ${wizardStep + 1}/${WIZARD_STEPS.length} — ${step.title}`;

    // Buttons
    const prev = document.getElementById('wizBtnPrev');
    const skip = document.getElementById('wizBtnSkip');
    const next = document.getElementById('wizBtnNext');
    prev.style.visibility = wizardStep > 0 ? 'visible' : 'hidden';
    skip.style.display = (step.id === 'welcome' || step.id === 'summary') ? 'none' : '';
    next.textContent = wizardStep === WIZARD_STEPS.length - 1 ? '✔ FINISH' : 'NEXT →';

    // Render step content
    switch (step.id) {
        case 'welcome':    renderWelcome(body); break;
        case 'motor-id':   renderMotorId(body); break;
        case 'motor-dir':  renderMotorDir(body); break;
        case 'servo-id':   renderServoId(body); break;
        case 'servo-zero': renderServoZero(body); break;
        case 'servo-max':  renderServoMax(body); break;
        case 'imu-cal':    renderImuCal(body); break;
        case 'summary':    renderSummary(body); break;
    }

    // Status
    const statusEl = document.getElementById('wizCalStatus');
    if (cal.calibrated) {
        statusEl.textContent = `Last calibrated: ${new Date(cal.timestamp).toLocaleString()}`;
        statusEl.style.color = '#06d6a0';
    } else {
        statusEl.textContent = 'Not yet calibrated';
        statusEl.style.color = 'rgba(255,255,255,0.3)';
    }
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 0: Welcome
// ═══════════════════════════════════════════════════════════════════════════
function renderWelcome(body) {
    const drv = typeof driveConnected !== 'undefined' && driveConnected;
    body.innerHTML = `
        <div class="wiz-welcome">
            <div class="wiz-welcome-icon">🌋</div>
            <div class="wiz-welcome-title">MAGMA ROVER SETUP</div>
            <div class="wiz-welcome-sub">This wizard will configure your rover's motors, servos, and IMU step by step.</div>

            <div class="wiz-checklist">
                <div class="wiz-check-item ${drv ? 'ok' : 'fail'}">
                    <span class="wiz-check-icon">${drv ? '✔' : '✖'}</span>
                    <span>Drive ESP connected</span>
                </div>
                <div class="wiz-check-item info">
                    <span class="wiz-check-icon">ℹ</span>
                    <span>Rover should be on a flat surface, wheels free to spin</span>
                </div>
                <div class="wiz-check-item info">
                    <span class="wiz-check-icon">ℹ</span>
                    <span>Keep hands clear of moving parts during testing</span>
                </div>
            </div>

            <div class="wiz-steps-preview">
                <div class="wiz-steps-preview-title">WHAT WE'LL CONFIGURE:</div>
                <div class="wiz-steps-list">
                    <div class="wiz-step-preview-item">
                        <span class="wiz-sp-icon">⚙</span>
                        <div>
                            <div class="wiz-sp-title">4× N20 Motors</div>
                            <div class="wiz-sp-desc">Identify which motor is which wheel, set correct direction</div>
                        </div>
                    </div>
                    <div class="wiz-step-preview-item">
                        <span class="wiz-sp-icon">🎯</span>
                        <div>
                            <div class="wiz-sp-title">4× Servos</div>
                            <div class="wiz-sp-desc">Map servo positions, calibrate zero and max travel</div>
                        </div>
                    </div>
                    <div class="wiz-step-preview-item">
                        <span class="wiz-sp-icon">⚖</span>
                        <div>
                            <div class="wiz-sp-title">IMU Sensor</div>
                            <div class="wiz-sp-desc">2-position precision calibration + axis orientation</div>
                        </div>
                    </div>
                </div>
            </div>

            ${cal.calibrated ? `
                <div class="wiz-existing-cal">
                    ⚠ Previous calibration found (${new Date(cal.timestamp).toLocaleDateString()}).
                    Running the wizard will overwrite it.
                    <button class="wiz-reset-btn" onclick="resetCalibration(); renderWizardStep();">Reset to Defaults</button>
                </div>
            ` : ''}
        </div>
    `;
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 1: Motor Identification
// ═══════════════════════════════════════════════════════════════════════════
function renderMotorId(body) {
    const m = wizardTemp.currentMotor;
    const assigned = {};
    for (let i = 1; i <= 4; i++) {
        if (wizardTemp.motorIdDone[i - 1]) assigned[wizardTemp.motorMap[`m${i}`]] = i;
    }

    const posNames = { FL: 'Front-Left', FR: 'Front-Right', RL: 'Rear-Left', RR: 'Rear-Right' };

    body.innerHTML = `
        <div class="wiz-info">
            Motor <strong>M${m}</strong> will spin. Watch the rover and click which wheel is moving.
        </div>

        <div class="wiz-rover-diagram">
            <div class="wiz-rover-body">
                <div class="wiz-rover-front-arrow">▲ FRONT</div>
                ${['FL','FR','RL','RR'].map(pos => {
                    const isAssigned = assigned[pos] !== undefined;
                    const assignedTo = isAssigned ? `M${assigned[pos]}` : '';
                    const isCurrent = wizardTemp.motorMap[`m${m}`] === pos && wizardTemp.motorIdDone[m-1];
                    return `
                    <div class="wiz-rover-wheel wiz-pos-${pos} ${isCurrent ? 'current' : ''} ${isAssigned ? 'assigned' : ''}"
                         onclick="${isAssigned ? '' : `wizAssignMotor(${m},'${pos}')`}">
                        <div class="wiz-rw-label">${pos}</div>
                        <div class="wiz-rw-sub">${isAssigned ? assignedTo : '?'}</div>
                    </div>`;
                }).join('')}
            </div>
        </div>

        <div class="wiz-action-row">
            <button class="wiz-test-btn wiz-spin-btn" onclick="wizSpinMotor(${m})">
                ⚡ SPIN M${m}
            </button>
            <button class="wiz-test-btn wiz-stop-btn" onclick="wizStopAll()">■ STOP</button>
        </div>

        <div class="wiz-motor-nav">
            ${[1,2,3,4].map(i => `
                <button class="wiz-motor-tab ${i === m ? 'active' : ''} ${wizardTemp.motorIdDone[i-1] ? 'done' : ''}"
                    onclick="wizardTemp.currentMotor=${i}; wizStopAll(); renderWizardStep();">
                    M${i} ${wizardTemp.motorIdDone[i-1] ? '✔' : ''}
                </button>
            `).join('')}
        </div>
        <div class="wiz-progress-text">${wizardTemp.motorIdDone.filter(Boolean).length}/4 motors identified</div>
    `;
}

function wizSpinMotor(m) {
    wizStopAll();
    const cmd = { cmd: 'set', m1: 0, m2: 0, m3: 0, m4: 0 };
    cmd[`m${m}`] = 80;
    sendDrive(cmd);
    logConsole('sys', `🔄 Spinning motor M${m}...`);
}

function wizAssignMotor(m, pos) {
    wizardTemp.motorMap[`m${m}`] = pos;
    wizardTemp.motorIdDone[m - 1] = true;
    wizStopAll();
    logConsole('sys', `✔ M${m} → ${pos}`);

    // Auto-advance to next unfinished motor
    const next = wizardTemp.motorIdDone.findIndex(d => !d);
    if (next !== -1) {
        wizardTemp.currentMotor = next + 1;
    }
    renderWizardStep();
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 2: Motor Direction
// ═══════════════════════════════════════════════════════════════════════════
function renderMotorDir(body) {
    const m = wizardTemp.currentMotor;
    if (m > 4) wizardTemp.currentMotor = 1;
    const pos = wizardTemp.motorMap[`m${wizardTemp.currentMotor}`];

    body.innerHTML = `
        <div class="wiz-info">
            Motor <strong>M${wizardTemp.currentMotor}</strong> (${pos}) will spin with <strong>positive PWM</strong>.
            Watch the wheel and tell me: does it drive the rover <strong>FORWARD</strong> or <strong>BACKWARD</strong>?
        </div>

        <div class="wiz-action-row">
            <button class="wiz-test-btn wiz-spin-btn" onclick="wizSpinMotor(${wizardTemp.currentMotor})">
                ⚡ SPIN M${wizardTemp.currentMotor} (${pos})
            </button>
            <button class="wiz-test-btn wiz-stop-btn" onclick="wizStopAll()">■ STOP</button>
        </div>

        <div class="wiz-dir-grid">
            <button class="wiz-dir-btn ${wizardTemp.motorDir[`m${wizardTemp.currentMotor}`] === 1 && wizardTemp.motorDirDone[wizardTemp.currentMotor-1] ? 'selected' : ''}"
                onclick="wizAssignDir(${wizardTemp.currentMotor}, 1)">
                <div class="wiz-dir-icon">▲</div>
                <div class="wiz-dir-label">FORWARD</div>
                <div class="wiz-dir-sub">Wheel pushes rover forward</div>
            </button>
            <button class="wiz-dir-btn ${wizardTemp.motorDir[`m${wizardTemp.currentMotor}`] === -1 && wizardTemp.motorDirDone[wizardTemp.currentMotor-1] ? 'selected' : ''}"
                onclick="wizAssignDir(${wizardTemp.currentMotor}, -1)">
                <div class="wiz-dir-icon">▼</div>
                <div class="wiz-dir-label">BACKWARD</div>
                <div class="wiz-dir-sub">Wheel pushes rover backward</div>
            </button>
        </div>

        <div class="wiz-motor-nav">
            ${[1,2,3,4].map(i => `
                <button class="wiz-motor-tab ${i === wizardTemp.currentMotor ? 'active' : ''} ${wizardTemp.motorDirDone[i-1] ? 'done' : ''}"
                    onclick="wizardTemp.currentMotor=${i}; wizStopAll(); renderWizardStep();">
                    M${i}→${wizardTemp.motorMap[`m${i}`]} ${wizardTemp.motorDirDone[i-1] ? '✔' : ''}
                </button>
            `).join('')}
        </div>
        <div class="wiz-progress-text">${wizardTemp.motorDirDone.filter(Boolean).length}/4 directions set</div>
    `;
}

function wizAssignDir(m, dir) {
    wizardTemp.motorDir[`m${m}`] = dir;
    wizardTemp.motorDirDone[m - 1] = true;
    wizStopAll();
    logConsole('sys', `✔ M${m} direction: ${dir === 1 ? 'NORMAL' : 'INVERTED'}`);

    const next = wizardTemp.motorDirDone.findIndex(d => !d);
    if (next !== -1) {
        wizardTemp.currentMotor = next + 1;
    }
    renderWizardStep();
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 3: Servo Identification
// ═══════════════════════════════════════════════════════════════════════════
function renderServoId(body) {
    const s = wizardTemp.currentServo;
    const assigned = {};
    for (let i = 1; i <= 4; i++) {
        if (wizardTemp.servoIdDone[i - 1]) assigned[wizardTemp.servoMap[`s${i}`]] = i;
    }

    body.innerHTML = `
        <div class="wiz-info">
            Servo <strong>S${s}</strong> will sweep. Watch which wheel's <strong>radius changes</strong> and click it.
        </div>

        <div class="wiz-rover-diagram">
            <div class="wiz-rover-body">
                <div class="wiz-rover-front-arrow">▲ FRONT</div>
                ${['FL','FR','RL','RR'].map(pos => {
                    const isAssigned = assigned[pos] !== undefined;
                    const assignedTo = isAssigned ? `S${assigned[pos]}` : '';
                    const isCurrent = wizardTemp.servoMap[`s${s}`] === pos && wizardTemp.servoIdDone[s-1];
                    return `
                    <div class="wiz-rover-wheel wiz-pos-${pos} ${isCurrent ? 'current' : ''} ${isAssigned ? 'assigned' : ''}"
                         onclick="${isAssigned ? '' : `wizAssignServo(${s},'${pos}')`}">
                        <div class="wiz-rw-label">${pos}</div>
                        <div class="wiz-rw-sub">${isAssigned ? assignedTo : '?'}</div>
                    </div>`;
                }).join('')}
            </div>
        </div>

        <div class="wiz-action-row">
            <button class="wiz-test-btn" onclick="wizSweepServo(${s})">🔄 SWEEP S${s}</button>
            <button class="wiz-test-btn" onclick="wizTestServo(${s}, 0)">⬇ 0°</button>
            <button class="wiz-test-btn" onclick="wizTestServo(${s}, 90)">◎ 90°</button>
            <button class="wiz-test-btn" onclick="wizTestServo(${s}, 180)">⬆ 180°</button>
            <button class="wiz-test-btn wiz-stop-btn" onclick="wizStopAll()">■ STOP</button>
        </div>

        <div class="wiz-motor-nav">
            ${[1,2,3,4].map(i => `
                <button class="wiz-motor-tab ${i === s ? 'active' : ''} ${wizardTemp.servoIdDone[i-1] ? 'done' : ''}"
                    onclick="wizardTemp.currentServo=${i}; wizStopAll(); renderWizardStep();">
                    S${i} ${wizardTemp.servoIdDone[i-1] ? '✔' : ''}
                </button>
            `).join('')}
        </div>
        <div class="wiz-progress-text">${wizardTemp.servoIdDone.filter(Boolean).length}/4 servos identified</div>
    `;
}

function wizTestServo(s, angle) {
    const cmd = { cmd: 'servo', s1: 90, s2: 90, s3: 90, s4: 90 };
    cmd[`s${s}`] = angle;
    sendDrive(cmd);
}

function wizSweepServo(s) {
    wizStopAll();
    let angle = 0;
    let dir = 1;
    wizMotorTestInterval = setInterval(() => {
        angle += dir * 5;
        if (angle >= 180) { angle = 180; dir = -1; }
        if (angle <= 0) { angle = 0; dir = 1; }
        const cmd = { cmd: 'servo', s1: 90, s2: 90, s3: 90, s4: 90 };
        cmd[`s${s}`] = angle;
        sendDrive(cmd);
    }, 80);
    logConsole('sys', `🔄 Sweeping servo S${s}...`);
}

function wizAssignServo(s, pos) {
    wizardTemp.servoMap[`s${s}`] = pos;
    wizardTemp.servoIdDone[s - 1] = true;
    wizStopAll();
    logConsole('sys', `✔ S${s} → ${pos}`);

    const next = wizardTemp.servoIdDone.findIndex(d => !d);
    if (next !== -1) {
        wizardTemp.currentServo = next + 1;
    }
    renderWizardStep();
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 4: Servo Zero Position
// ═══════════════════════════════════════════════════════════════════════════
function renderServoZero(body) {
    body.innerHTML = `
        <div class="wiz-info">
            Adjust each servo until the wheel is <strong>FULLY CONTRACTED</strong> (smallest radius).
            This sets the true mechanical zero for each servo.
        </div>
        <div class="wiz-servo-cal-grid">
            ${[1,2,3,4].map(i => {
                const pos = wizardTemp.servoMap[`s${i}`];
                const val = wizardTemp.servoZero[`s${i}`];
                return `
                <div class="wiz-servo-cal-row">
                    <div class="wiz-servo-cal-label">S${i} <span class="wiz-servo-cal-pos">${pos}</span></div>
                    <button class="wiz-adj-btn" onclick="wizAdjServoZero(${i}, -5)">−5</button>
                    <button class="wiz-adj-btn" onclick="wizAdjServoZero(${i}, -1)">−1</button>
                    <input type="range" min="0" max="90" value="${val}" class="wiz-servo-slider"
                        oninput="wizSetServoZero(${i}, this.value)">
                    <button class="wiz-adj-btn" onclick="wizAdjServoZero(${i}, 1)">+1</button>
                    <button class="wiz-adj-btn" onclick="wizAdjServoZero(${i}, 5)">+5</button>
                    <span class="wiz-servo-cal-val" id="wizZeroVal${i}">${val}°</span>
                </div>`;
            }).join('')}
        </div>
        <div class="wiz-action-row" style="margin-top:12px">
            <button class="wiz-test-btn" onclick="wizAllServosToZero()">SET ALL TO ZEROS</button>
            <button class="wiz-test-btn" onclick="wizQuickZeroAll()">AUTO ZERO (0° ALL)</button>
        </div>
    `;
    // Move servos to current zero positions
    wizAllServosToZero();
}

function wizSetServoZero(i, val) {
    val = parseInt(val);
    wizardTemp.servoZero[`s${i}`] = val;
    document.getElementById(`wizZeroVal${i}`).textContent = val + '°';
    const cmd = { cmd: 'servo' };
    cmd[`s${i}`] = val;
    sendDrive(cmd);
}

function wizAdjServoZero(i, delta) {
    const key = `s${i}`;
    let val = Math.max(0, Math.min(90, wizardTemp.servoZero[key] + delta));
    wizardTemp.servoZero[key] = val;
    const slider = body.querySelector(`input[oninput*="wizSetServoZero(${i}"]`);
    if (slider) slider.value = val;
    document.getElementById(`wizZeroVal${i}`).textContent = val + '°';
    const cmd = { cmd: 'servo' };
    cmd[`s${i}`] = val;
    sendDrive(cmd);
}

function wizAllServosToZero() {
    const cmd = { cmd: 'servo' };
    for (let i = 1; i <= 4; i++) cmd[`s${i}`] = wizardTemp.servoZero[`s${i}`];
    sendDrive(cmd);
}

function wizQuickZeroAll() {
    for (let i = 1; i <= 4; i++) {
        wizardTemp.servoZero[`s${i}`] = 0;
    }
    renderWizardStep();
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 5: Servo Max Extension
// ═══════════════════════════════════════════════════════════════════════════
function renderServoMax(body) {
    body.innerHTML = `
        <div class="wiz-info">
            Adjust each servo until the wheel is <strong>FULLY EXTENDED</strong> (largest radius).
            This sets the maximum travel limit for each servo.
        </div>
        <div class="wiz-servo-cal-grid">
            ${[1,2,3,4].map(i => {
                const pos = wizardTemp.servoMap[`s${i}`];
                const val = wizardTemp.servoMax[`s${i}`];
                const zero = wizardTemp.servoZero[`s${i}`];
                return `
                <div class="wiz-servo-cal-row">
                    <div class="wiz-servo-cal-label">S${i} <span class="wiz-servo-cal-pos">${pos}</span></div>
                    <button class="wiz-adj-btn" onclick="wizAdjServoMax(${i}, -5)">−5</button>
                    <button class="wiz-adj-btn" onclick="wizAdjServoMax(${i}, -1)">−1</button>
                    <input type="range" min="${zero}" max="180" value="${val}" class="wiz-servo-slider"
                        oninput="wizSetServoMax(${i}, this.value)">
                    <button class="wiz-adj-btn" onclick="wizAdjServoMax(${i}, 1)">+1</button>
                    <button class="wiz-adj-btn" onclick="wizAdjServoMax(${i}, 5)">+5</button>
                    <span class="wiz-servo-cal-val" id="wizMaxVal${i}">${val}°</span>
                    <span class="wiz-servo-range-info">range: ${val - zero}°</span>
                </div>`;
            }).join('')}
        </div>
        <div class="wiz-action-row" style="margin-top:12px">
            <button class="wiz-test-btn" onclick="wizAllServosToMax()">SET ALL TO MAX</button>
            <button class="wiz-test-btn" onclick="wizQuickMaxAll()">AUTO MAX (180° ALL)</button>
        </div>
    `;
    wizAllServosToMax();
}

function wizSetServoMax(i, val) {
    val = parseInt(val);
    wizardTemp.servoMax[`s${i}`] = val;
    document.getElementById(`wizMaxVal${i}`).textContent = val + '°';
    const rangeInfo = document.querySelector(`#wizMaxVal${i}`).nextElementSibling;
    if (rangeInfo) rangeInfo.textContent = `range: ${val - wizardTemp.servoZero[`s${i}`]}°`;
    const cmd = { cmd: 'servo' };
    cmd[`s${i}`] = val;
    sendDrive(cmd);
}

function wizAdjServoMax(i, delta) {
    const key = `s${i}`;
    const zero = wizardTemp.servoZero[key];
    let val = Math.max(zero, Math.min(180, wizardTemp.servoMax[key] + delta));
    wizardTemp.servoMax[key] = val;
    document.getElementById(`wizMaxVal${i}`).textContent = val + '°';
    const rangeInfo = document.querySelector(`#wizMaxVal${i}`).nextElementSibling;
    if (rangeInfo) rangeInfo.textContent = `range: ${val - zero}°`;
    const cmd = { cmd: 'servo' };
    cmd[`s${i}`] = val;
    sendDrive(cmd);
}

function wizAllServosToMax() {
    const cmd = { cmd: 'servo' };
    for (let i = 1; i <= 4; i++) cmd[`s${i}`] = wizardTemp.servoMax[`s${i}`];
    sendDrive(cmd);
}

function wizQuickMaxAll() {
    for (let i = 1; i <= 4; i++) {
        wizardTemp.servoMax[`s${i}`] = 180;
    }
    renderWizardStep();
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 6: IMU Calibration
// ═══════════════════════════════════════════════════════════════════════════
function renderImuCal(body) {
    const phase = wizardTemp.imuPhase;
    const hasIMU = telemetry.imu_ok;

    let content = `<div class="wiz-imu-section">`;

    if (!hasIMU) {
        content += `
            <div class="wiz-imu-warning">
                <div class="wiz-imu-warning-icon">⚠</div>
                <div>IMU not detected. Check wiring and NCS pin. You can skip this step.</div>
            </div>
        `;
    }

    // Live IMU readout
    content += `
        <div class="wiz-imu-live">
            <div class="wiz-imu-live-item">
                <div class="wiz-imu-live-label">ROLL</div>
                <div class="wiz-imu-live-val" id="wizLiveRoll">${(telemetry.roll || 0).toFixed(1)}°</div>
            </div>
            <div class="wiz-imu-live-item">
                <div class="wiz-imu-live-label">PITCH</div>
                <div class="wiz-imu-live-val" id="wizLivePitch">${(telemetry.pitch || 0).toFixed(1)}°</div>
            </div>
            <div class="wiz-imu-live-item">
                <div class="wiz-imu-live-label">STATUS</div>
                <div class="wiz-imu-live-val" id="wizLiveStatus" style="color:${hasIMU ? '#06d6a0' : '#ef476f'}">${hasIMU ? 'OK' : 'N/A'}</div>
            </div>
        </div>
    `;

    // Phase-based content
    if (phase === 'flat') {
        content += `
            <div class="wiz-imu-phase">
                <div class="wiz-imu-phase-title">① Place rover FLAT on wheels</div>
                <div class="wiz-imu-phase-desc">Put the rover on a level surface and keep it still.</div>
                <button class="wiz-test-btn wiz-imu-btn" onclick="wizImuCapture('flat')">
                    📡 CAPTURE FLAT BASELINE
                </button>
            </div>
        `;
    } else if (phase === 'tilt-fwd') {
        content += `
            <div class="wiz-imu-phase">
                <div class="wiz-imu-phase-title">② Tilt rover NOSE DOWN</div>
                <div class="wiz-imu-phase-desc">Lift the rear of the rover so the front dips down. Hold steady.</div>
                <button class="wiz-test-btn wiz-imu-btn" onclick="wizImuCapture('tilt-fwd')">
                    📡 CAPTURE NOSE DOWN
                </button>
            </div>
        `;
    } else if (phase === 'tilt-right') {
        content += `
            <div class="wiz-imu-phase">
                <div class="wiz-imu-phase-title">③ Tilt rover to the RIGHT</div>
                <div class="wiz-imu-phase-desc">Lift the left side so the right side goes down. Hold steady.</div>
                <button class="wiz-test-btn wiz-imu-btn" onclick="wizImuCapture('tilt-right')">
                    📡 CAPTURE TILT RIGHT
                </button>
            </div>
        `;
    } else if (phase === 'done') {
        content += `
            <div class="wiz-imu-phase">
                <div class="wiz-imu-phase-title" style="color:#06d6a0">✔ IMU Orientation Captured!</div>
                <div class="wiz-imu-results">
                    <div class="wiz-imu-result-row">
                        <span>Roll axis:</span>
                        <strong>${wizardTemp.imuRollAxis}</strong>
                        <span>(sign: ${wizardTemp.imuRollSign > 0 ? '+1' : '-1'})</span>
                    </div>
                    <div class="wiz-imu-result-row">
                        <span>Pitch axis:</span>
                        <strong>${wizardTemp.imuPitchAxis}</strong>
                        <span>(sign: ${wizardTemp.imuPitchSign > 0 ? '+1' : '-1'})</span>
                    </div>
                </div>
            </div>
        `;
    }

    // Precision calibration buttons
    content += `
        <div class="wiz-imu-precision">
            <div class="wiz-imu-precision-title">PRECISION 2-STEP CALIBRATION</div>
            <div class="wiz-imu-precision-desc">For accurate offset and scale factor correction.</div>
            <div class="wiz-action-row">
                <button class="wiz-test-btn" onclick="imuCalStep(1)">① FLAT (wheels down)</button>
                <button class="wiz-test-btn" onclick="imuCalStep(2)">② FLIPPED (upside-down)</button>
            </div>
            <div class="wiz-imu-precision-status" id="wizImuPrecisionStatus">
                ${telemetry.imu_cal ? '✔ Calibrated' : 'Not yet calibrated'}
            </div>
        </div>
    `;

    content += `</div>`;
    body.innerHTML = content;
}

function wizImuCapture(phase) {
    const roll = telemetry.roll || 0;
    const pitch = telemetry.pitch || 0;

    if (phase === 'flat') {
        wizardTemp.imuFlat = { roll, pitch };
        wizardTemp.imuPhase = 'tilt-fwd';
        logConsole('sys', `📐 Flat baseline: roll=${roll.toFixed(1)} pitch=${pitch.toFixed(1)}`);
    } else if (phase === 'tilt-fwd') {
        const dRoll = Math.abs(roll - wizardTemp.imuFlat.roll);
        const dPitch = Math.abs(pitch - wizardTemp.imuFlat.pitch);

        if (dPitch >= dRoll) {
            wizardTemp.imuPitchAxis = 'pitch';
            wizardTemp.imuPitchSign = (pitch - wizardTemp.imuFlat.pitch) > 0 ? 1 : -1;
        } else {
            wizardTemp.imuPitchAxis = 'roll';
            wizardTemp.imuPitchSign = (roll - wizardTemp.imuFlat.roll) > 0 ? 1 : -1;
        }
        wizardTemp.imuPhase = 'tilt-right';
        logConsole('sys', `📐 Pitch axis: ${wizardTemp.imuPitchAxis} (Δroll=${dRoll.toFixed(1)} Δpitch=${dPitch.toFixed(1)})`);
    } else if (phase === 'tilt-right') {
        const dRoll = Math.abs(roll - wizardTemp.imuFlat.roll);
        const dPitch = Math.abs(pitch - wizardTemp.imuFlat.pitch);

        if (dRoll >= dPitch) {
            wizardTemp.imuRollAxis = 'roll';
            wizardTemp.imuRollSign = (roll - wizardTemp.imuFlat.roll) > 0 ? 1 : -1;
        } else {
            wizardTemp.imuRollAxis = 'pitch';
            wizardTemp.imuRollSign = (pitch - wizardTemp.imuFlat.pitch) > 0 ? 1 : -1;
        }
        wizardTemp.imuPhase = 'done';
        logConsole('sys', `📐 Roll axis: ${wizardTemp.imuRollAxis} (Δroll=${dRoll.toFixed(1)} Δpitch=${dPitch.toFixed(1)})`);
    }
    renderWizardStep();
}

// ═══════════════════════════════════════════════════════════════════════════
//  Step 7: Summary
// ═══════════════════════════════════════════════════════════════════════════
function renderSummary(body) {
    body.innerHTML = `
        <div class="wiz-summary">
            <div class="wiz-summary-title">🌋 CALIBRATION SUMMARY</div>

            <div class="wiz-summary-section">
                <div class="wiz-summary-section-title">N20 MOTORS</div>
                <table class="wiz-summary-table">
                    <tr><th>Physical</th><th>Position</th><th>Direction</th></tr>
                    ${[1,2,3,4].map(i => `
                        <tr>
                            <td>M${i}</td>
                            <td class="wiz-sum-pos">${wizardTemp.motorMap[`m${i}`]}</td>
                            <td class="${wizardTemp.motorDir[`m${i}`] === -1 ? 'wiz-sum-inv' : 'wiz-sum-norm'}">
                                ${wizardTemp.motorDir[`m${i}`] === 1 ? '▲ Normal' : '▼ Inverted'}
                            </td>
                        </tr>
                    `).join('')}
                </table>
            </div>

            <div class="wiz-summary-section">
                <div class="wiz-summary-section-title">SERVOS</div>
                <table class="wiz-summary-table">
                    <tr><th>Physical</th><th>Position</th><th>Zero</th><th>Max</th><th>Range</th></tr>
                    ${[1,2,3,4].map(i => {
                        const z = wizardTemp.servoZero[`s${i}`];
                        const mx = wizardTemp.servoMax[`s${i}`];
                        return `
                        <tr>
                            <td>S${i}</td>
                            <td class="wiz-sum-pos">${wizardTemp.servoMap[`s${i}`]}</td>
                            <td>${z}°</td>
                            <td>${mx}°</td>
                            <td class="wiz-sum-range">${mx - z}°</td>
                        </tr>`;
                    }).join('')}
                </table>
            </div>

            <div class="wiz-summary-section">
                <div class="wiz-summary-section-title">IMU</div>
                <table class="wiz-summary-table">
                    <tr><td>Roll axis</td><td class="wiz-sum-pos">${wizardTemp.imuRollAxis} (×${wizardTemp.imuRollSign > 0 ? '+1' : '-1'})</td></tr>
                    <tr><td>Pitch axis</td><td class="wiz-sum-pos">${wizardTemp.imuPitchAxis} (×${wizardTemp.imuPitchSign > 0 ? '+1' : '-1'})</td></tr>
                    <tr><td>Status</td><td style="color:${telemetry.imu_cal ? '#06d6a0' : '#ffb703'}">${telemetry.imu_cal ? 'Precision calibrated' : 'Quick cal / not calibrated'}</td></tr>
                </table>
            </div>

            <div class="wiz-summary-note">
                Click <strong>FINISH</strong> to save this configuration. It will persist across browser sessions.
            </div>
        </div>
    `;
}

// ═══════════════════════════════════════════════════════════════════════════
//  Live Updates
// ═══════════════════════════════════════════════════════════════════════════
setInterval(() => {
    if (!wizardOpen) return;
    const r = document.getElementById('wizLiveRoll');
    const p = document.getElementById('wizLivePitch');
    if (r) r.textContent = (telemetry.roll || 0).toFixed(1) + '°';
    if (p) p.textContent = (telemetry.pitch || 0).toFixed(1) + '°';
}, 200);

// ── Override preset() to use calibration ─────────────────────────────────
window.preset = function(m1, m2, m3, m4) {
    const vals = [m1, m2, m3, m4];
    for (let i = 0; i < 4; i++) {
        vals[i] = vals[i] * cal.motorDir[`m${i+1}`];
        const sl = document.getElementById(`m${i+1}slider`);
        if (sl) sl.value = vals[i];
        const lb = document.getElementById(`m${i+1}val`);
        if (lb) lb.textContent = vals[i] + '%';
    }
    sendDrive({
        cmd: 'set',
        m1: Math.round(vals[0] * 2.55),
        m2: Math.round(vals[1] * 2.55),
        m3: Math.round(vals[2] * 2.55),
        m4: Math.round(vals[3] * 2.55)
    });
};

// ── Init ─────────────────────────────────────────────────────────────────
loadCalibration();
