// ═══════════════════════════════════════════════════════════════════════
//  PROJECT MAGMA — Unified Dashboard Controller v3.0
//  WiFi WebSocket — ESP1 (Drive) + ESP2 (Aux)
// ═══════════════════════════════════════════════════════════════════════

// ─── WebSocket State ─────────────────────────────────────────────────
let wsDrive = null;   // ESP1 connection
let wsAux   = null;   // ESP2 connection
let driveConnected = false;
let auxConnected   = false;

// ─── Telemetry State ─────────────────────────────────────────────────
const DATA_POINTS = 200;
const telemetry = {
    rpm1: 0, rpm2: 0, rpm3: 0, rpm4: 0,
    pos1: 0, pos2: 0, pos3: 0, pos4: 0,
    pwm1: 0, pwm2: 0, pwm3: 0, pwm4: 0,
    s1: 90, s2: 90, s3: 90, s4: 90,
    pid: false, t: 0,
    // IMU telemetry
    roll: 0, pitch: 0, ax: 0, ay: 0, az: 0,
    stab: false, imu_ok: false, imu_cal: false,
    // Aux telemetry
    fan: 0, bell_pos: 0, bell_tgt: 0,
    st1_pos: 0, st2_pos: 0, bell_moving: false,
    // Environmental
    temp_c: -127, ds18b20_ok: false, mlx_ok: false,
    therm_min: 0, therm_max: 0, therm_avg: 0,
    history: {
        rpm1: new Array(DATA_POINTS).fill(0),
        rpm2: new Array(DATA_POINTS).fill(0),
        rpm3: new Array(DATA_POINTS).fill(0),
        rpm4: new Array(DATA_POINTS).fill(0),
        pwm1: new Array(DATA_POINTS).fill(0),
        pwm2: new Array(DATA_POINTS).fill(0),
        pwm3: new Array(DATA_POINTS).fill(0),
        pwm4: new Array(DATA_POINTS).fill(0),
    }
};

let mPower = [0, 0, 0, 0];
let sAngle = [90, 90, 90, 90];
let servoMaxLimit = 180;

// ─── DOM Refs ────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);

// ═══════════════════════════════════════════════════════════════════════
//  LAVA PARTICLE BACKGROUND
// ═══════════════════════════════════════════════════════════════════════
(function initLavaBackground() {
    const canvas = $('lava-bg');
    const ctx = canvas.getContext('2d');
    let particles = [];
    const COUNT = 60;

    function resize() {
        canvas.width = window.innerWidth;
        canvas.height = window.innerHeight;
    }
    resize();
    window.addEventListener('resize', resize);

    class Particle {
        constructor() { this.reset(); }
        reset() {
            this.x = Math.random() * canvas.width;
            this.y = canvas.height + Math.random() * 100;
            this.size = Math.random() * 3 + 1;
            this.speedY = -(Math.random() * 0.5 + 0.15);
            this.speedX = (Math.random() - 0.5) * 0.3;
            this.opacity = Math.random() * 0.4 + 0.1;
            this.hue = Math.random() * 30 + 10;
            this.life = 0;
            this.maxLife = Math.random() * 600 + 300;
        }
        update() {
            this.x += this.speedX + Math.sin(this.life * 0.01) * 0.2;
            this.y += this.speedY;
            this.life++;
            this.opacity = Math.max(0, this.opacity * (1 - this.life / this.maxLife));
            if (this.life > this.maxLife || this.y < -20) this.reset();
        }
        draw() {
            ctx.beginPath();
            ctx.arc(this.x, this.y, this.size, 0, Math.PI * 2);
            ctx.fillStyle = `hsla(${this.hue}, 100%, 55%, ${this.opacity})`;
            ctx.fill();
            ctx.beginPath();
            ctx.arc(this.x, this.y, this.size * 3, 0, Math.PI * 2);
            ctx.fillStyle = `hsla(${this.hue}, 100%, 55%, ${this.opacity * 0.15})`;
            ctx.fill();
        }
    }

    for (let i = 0; i < COUNT; i++) {
        const p = new Particle();
        p.y = Math.random() * canvas.height;
        p.life = Math.random() * p.maxLife;
        particles.push(p);
    }

    function animateLava() {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        particles.forEach(p => { p.update(); p.draw(); });
        requestAnimationFrame(animateLava);
    }
    animateLava();
})();

// ═══════════════════════════════════════════════════════════════════════
//  WEBSOCKET CONNECTIONS
// ═══════════════════════════════════════════════════════════════════════
function connectDrive() {
    const host = $('driveHost').value.trim();
    if (!host) return;
    if (wsDrive) { wsDrive.close(); wsDrive = null; }

    logConsole('sys', `Connecting to Drive: ws://${host}:81`);
    try {
        wsDrive = new WebSocket(`ws://${host}:81`);
        wsDrive.onopen = () => {
            driveConnected = true;
            updateConnectionUI();
            logConsole('sys', '🟢 Drive ESP connected');
            sendDrive({ cmd: 'ping' });
        };
        wsDrive.onclose = () => {
            driveConnected = false;
            updateConnectionUI();
            logConsole('sys', '🔴 Drive ESP disconnected');
        };
        wsDrive.onerror = () => logConsole('err', 'Drive WebSocket error');
        wsDrive.onmessage = (e) => processIncoming('drive', e.data);
    } catch (e) {
        logConsole('err', 'Drive connection failed: ' + e.message);
    }
}

function disconnectDrive() {
    if (wsDrive) { wsDrive.close(); wsDrive = null; }
    driveConnected = false;
    updateConnectionUI();
}

function connectAux() {
    const host = $('auxHost').value.trim();
    if (!host) return;
    if (wsAux) { wsAux.close(); wsAux = null; }

    logConsole('sys', `Connecting to Aux: ws://${host}:81`);
    try {
        wsAux = new WebSocket(`ws://${host}:81`);
        wsAux.onopen = () => {
            auxConnected = true;
            updateConnectionUI();
            logConsole('sys', '🟢 Aux ESP connected');
            sendAux({ cmd: 'ping' });
        };
        wsAux.onclose = () => {
            auxConnected = false;
            updateConnectionUI();
            logConsole('sys', '🔴 Aux ESP disconnected');
        };
        wsAux.onerror = () => logConsole('err', 'Aux WebSocket error');
        wsAux.onmessage = (e) => processIncoming('aux', e.data);
    } catch (e) {
        logConsole('err', 'Aux connection failed: ' + e.message);
    }
}

function disconnectAux() {
    if (wsAux) { wsAux.close(); wsAux = null; }
    auxConnected = false;
    updateConnectionUI();
}

function sendDrive(obj) {
    const json = JSON.stringify(obj);
    logConsole('tx', `[D] ${json}`);
    if (wsDrive && wsDrive.readyState === WebSocket.OPEN) wsDrive.send(json);
}

function sendAux(obj) {
    const json = JSON.stringify(obj);
    logConsole('tx', `[A] ${json}`);
    if (wsAux && wsAux.readyState === WebSocket.OPEN) wsAux.send(json);
}

function processIncoming(source, line) {
    try {
        const data = JSON.parse(line);
        if (source === 'drive' && data.rpm1 !== undefined) {
            for (let i = 1; i <= 4; i++) {
                telemetry[`rpm${i}`] = data[`rpm${i}`] || 0;
                telemetry[`pos${i}`] = data[`pos${i}`] || 0;
                telemetry[`pwm${i}`] = data[`pwm${i}`] || 0;
                telemetry[`s${i}`]   = data[`s${i}`]   || 90;
                pushHistory(`rpm${i}`, telemetry[`rpm${i}`]);
                pushHistory(`pwm${i}`, telemetry[`pwm${i}`]);
            }
            telemetry.pid = data.pid || false;
            telemetry.t = data.t || 0;
            // IMU data
            telemetry.roll = data.roll || 0;
            telemetry.pitch = data.pitch || 0;
            telemetry.ax = data.ax || 0;
            telemetry.ay = data.ay || 0;
            telemetry.az = data.az || 0;
            telemetry.stab = data.stab || false;
            telemetry.imu_ok = data.imu_ok || false;
            telemetry.imu_cal = data.imu_cal || false;
            updateTelemetryUI();
            updateIMUTelemetryUI();
        } else if (source === 'aux' && data.type === 'thermal') {
            // Thermal frame data (separate message)
            if (data.frame) renderThermalFrame(data.frame, data.min, data.max);
        } else if (source === 'aux' && data.fan !== undefined) {
            telemetry.fan = data.fan;
            telemetry.bell_pos = data.bell_pos || 0;
            telemetry.bell_tgt = data.bell_tgt || 0;
            telemetry.st1_pos = data.st1_pos || 0;
            telemetry.st2_pos = data.st2_pos || 0;
            telemetry.bell_moving = data.bell_moving || false;
            telemetry.temp_c = data.temp_c !== undefined ? data.temp_c : -127;
            telemetry.ds18b20_ok = data.ds18b20_ok || false;
            telemetry.mlx_ok = data.mlx_ok || false;
            telemetry.therm_min = data.therm_min || 0;
            telemetry.therm_max = data.therm_max || 0;
            telemetry.therm_avg = data.therm_avg || 0;
            updateAuxTelemetryUI();
            updateEnvTelemetryUI();
        } else if (data.ack) {
            logConsole('rx', `[${source[0].toUpperCase()}] ${line}`);
            // Handle calibration ACKs
            if (data.ack === 'imu_cal' && typeof handleCalAck === 'function') {
                handleCalAck(data);
            }
        } else if (data.status) {
            logConsole('sys', `${source}: ${data.status}`);
        } else if (data.error) {
            logConsole('err', `${source}: ${data.error}`);
        } else {
            logConsole('rx', `[${source[0].toUpperCase()}] ${line}`);
        }
    } catch {
        logConsole('rx', `[${source[0].toUpperCase()}] ${line}`);
    }
}

function pushHistory(key, val) {
    telemetry.history[key].push(val);
    if (telemetry.history[key].length > DATA_POINTS) telemetry.history[key].shift();
}

// ═══════════════════════════════════════════════════════════════════════
//  UI CONTROLS — DRIVE
// ═══════════════════════════════════════════════════════════════════════
function updateConnectionUI() {
    // Drive
    const dp = $('drivePill');
    dp.className = 'status-pill ' + (driveConnected ? 'connected' : 'disconnected');
    $('driveStatus').textContent = driveConnected ? 'Connected' : 'Disconnected';
    $('btnDrive').textContent = driveConnected ? 'Disconnect' : 'Connect';
    $('btnDrive').onclick = driveConnected ? disconnectDrive : connectDrive;

    // Aux
    const ap = $('auxPill');
    ap.className = 'status-pill ' + (auxConnected ? 'connected' : 'disconnected');
    $('auxStatus').textContent = auxConnected ? 'Connected' : 'Disconnected';
    $('btnAux').textContent = auxConnected ? 'Disconnect' : 'Connect';
    $('btnAux').onclick = auxConnected ? disconnectAux : connectAux;
}

function onSlider() {
    for (let i = 0; i < 4; i++) {
        mPower[i] = parseInt($(`m${i+1}slider`).value);
        $(`m${i+1}val`).textContent = mPower[i] + '%';
    }
    const pwms = {};
    for (let i = 0; i < 4; i++) pwms[`m${i+1}`] = Math.round(mPower[i] * 2.55);
    sendDrive({ cmd: 'set', ...pwms });
}

function preset(m1, m2, m3, m4) {
    [m1, m2, m3, m4].forEach((v, i) => {
        $(`m${i+1}slider`).value = v;
        mPower[i] = v;
        $(`m${i+1}val`).textContent = v + '%';
    });
    sendDrive({ cmd: 'set', m1: Math.round(m1*2.55), m2: Math.round(m2*2.55), m3: Math.round(m3*2.55), m4: Math.round(m4*2.55) });
}

function clampServo(val) { return Math.max(0, Math.min(servoMaxLimit, val)); }

function onServoSlider() {
    for (let i = 0; i < 4; i++) {
        sAngle[i] = clampServo(parseInt($(`s${i+1}slider`).value));
        $(`s${i+1}slider`).value = sAngle[i];
        $(`s${i+1}val`).textContent = sAngle[i] + '°';
    }
    sendDrive({ cmd: 'servo', s1: sAngle[0], s2: sAngle[1], s3: sAngle[2], s4: sAngle[3] });
}

function onAllServoSlider() {
    const val = clampServo(parseInt($('sAllSlider').value));
    $('sAllSlider').value = val;
    $('sAllVal').textContent = val + '°';
    servoPreset(val, val, val, val);
}

function servoPreset(s1, s2, s3, s4) {
    const vals = [s1, s2, s3, s4].map(clampServo);
    vals.forEach((v, i) => {
        $(`s${i+1}slider`).value = v;
        sAngle[i] = v;
        $(`s${i+1}val`).textContent = v + '°';
    });
    sendDrive({ cmd: 'servo', s1: vals[0], s2: vals[1], s3: vals[2], s4: vals[3] });
}

function servoTrueZero() {
    for (let i = 0; i < 4; i++) {
        $(`s${i+1}slider`).value = 0; sAngle[i] = 0;
        $(`s${i+1}val`).textContent = '0°';
    }
    $('sAllSlider').value = 0; $('sAllVal').textContent = '0°';
    sendDrive({ cmd: 'servo', s1: 0, s2: 0, s3: 0, s4: 0 });
    logConsole('sys', '◎ True Zero — all servos to 0°');
}

function applyServoMax() {
    servoMaxLimit = Math.max(1, Math.min(180, parseInt($('servoMaxLimit').value) || 180));
    for (let i = 0; i < 4; i++) {
        $(`s${i+1}slider`).max = servoMaxLimit;
        if (sAngle[i] > servoMaxLimit) {
            sAngle[i] = servoMaxLimit;
            $(`s${i+1}slider`).value = servoMaxLimit;
            $(`s${i+1}val`).textContent = servoMaxLimit + '°';
        }
    }
    $('sAllSlider').max = servoMaxLimit;
    logConsole('sys', `⚙ Servo max → ${servoMaxLimit}°`);
}

function emergencyStop() {
    for (let i = 0; i < 4; i++) {
        $(`m${i+1}slider`).value = 0; mPower[i] = 0;
        $(`m${i+1}val`).textContent = '0%';
        $(`s${i+1}slider`).value = 90; sAngle[i] = 90;
        $(`s${i+1}val`).textContent = '90°';
    }
    sendDrive({ cmd: 'stop' });
    sendAux({ cmd: 'stop' });
    // Reset fan slider
    $('fanSlider').value = 0; $('fanVal').textContent = '0%';
}

function applyPID() {
    const kp = parseFloat($('pidKp').value) || 0;
    const ki = parseFloat($('pidKi').value) || 0;
    const kd = parseFloat($('pidKd').value) || 0;
    sendDrive({ cmd: 'pid', kp, ki, kd });
}

function toggleWiring() { $('wiringContent').classList.toggle('open'); }

// ═══════════════════════════════════════════════════════════════════════
//  UI CONTROLS — AUX (Fan + Bell)
// ═══════════════════════════════════════════════════════════════════════
function onFanSlider() {
    const val = parseInt($('fanSlider').value);
    $('fanVal').textContent = val + '%';
    sendAux({ cmd: 'fan', speed: val });
}

function fanPreset(pct) {
    $('fanSlider').value = pct;
    $('fanVal').textContent = pct + '%';
    sendAux({ cmd: 'fan', speed: pct });
}

// Bell mechanism: both steppers move in opposite directions
function bellMove(steps) {
    sendAux({ cmd: 'bell', steps });
    logConsole('sys', `🔔 Bell ${steps > 0 ? 'lower' : 'raise'} ${Math.abs(steps)} steps`);
}

function bellGoto() {
    const pos = parseInt($('bellGotoInput').value) || 0;
    sendAux({ cmd: 'bell_goto', pos });
    logConsole('sys', `🔔 Bell goto ${pos}`);
}

function bellHome() { sendAux({ cmd: 'bell_home' }); logConsole('sys', '🏠 Bell homing'); }
function bellZero() { sendAux({ cmd: 'bell_zero' }); logConsole('sys', '◎ Bell zero set'); }

function bellSpeed() {
    const spd = parseInt($('bellSpeedInput').value) || 800;
    sendAux({ cmd: 'bell_speed', speed: spd });
    logConsole('sys', `Bell speed → ${spd} steps/s`);
}

// IMU + Stabilization
function toggleStabilization() {
    const newState = !telemetry.stab;
    sendDrive({ cmd: 'stabilize', on: newState });
    logConsole('sys', `⚖ Stabilization ${newState ? 'ON' : 'OFF'}`);
}

// ── 2-Step Precision Calibration ──
let calStep1Done = false;

function imuCalStep(step) {
    if (step === 2 && !calStep1Done) {
        logConsole('err', '⚠ Complete step 1 first!');
        return;
    }

    const statusEl = $('imuCalStatus');
    const btn = $(`calStep${step}Btn`);

    // Visual: show collecting state
    btn.classList.add('collecting');
    statusEl.textContent = step === 1
        ? '📡 Collecting data — keep rover FLAT and STILL...'
        : '📡 Collecting data — keep rover FLIPPED and STILL...';
    statusEl.style.color = '#ffb703';

    logConsole('sys', `🔬 IMU precision cal step ${step} — collecting 300 samples (~1.5s)...`);
    sendDrive({ cmd: 'imu_cal', step });
}

function imuCalQuick() {
    sendDrive({ cmd: 'imu_cal' });
    logConsole('sys', '⚡ IMU quick calibration — keep rover flat and still!');
    $('imuCalStatus').textContent = '⚡ Quick calibration in progress...';
    $('imuCalStatus').style.color = '#ffb703';
}

function handleCalAck(data) {
    const statusEl = $('imuCalStatus');

    if (data.mode === 'quick') {
        statusEl.textContent = '✔ Quick calibration complete';
        statusEl.style.color = '#06d6a0';
        logConsole('sys', '✔ IMU quick cal done');
        return;
    }

    if (data.step === 1) {
        calStep1Done = true;
        $('calStep1Btn').classList.remove('collecting');
        $('calStep1Btn').classList.add('done');
        $('calStep1Check').textContent = '✔';
        $('calStep2Btn').disabled = false;
        $('calStep2Btn').classList.remove('disabled');
        statusEl.textContent = '① Done — now FLIP the rover upside-down and press Step ②';
        statusEl.style.color = '#4cc9f0';
        logConsole('sys', `✔ Step 1 complete (az=${data.az?.toFixed(4) ?? '?'}g) — flip rover for step 2`);
    }
    else if (data.step === 2) {
        $('calStep2Btn').classList.remove('collecting');
        if (data.ok) {
            $('calStep2Btn').classList.add('done');
            $('calStep2Check').textContent = '✔';
            statusEl.textContent = '✔ Precision calibration complete!';
            statusEl.style.color = '#06d6a0';
            logConsole('sys', `✔ Precision cal done! Z-scale=${data.scale_z?.toFixed(4) ?? '?'}`);
        } else {
            statusEl.textContent = '✖ Step 2 failed — try again from step 1';
            statusEl.style.color = '#ef476f';
        }
        // Reset for next attempt
        calStep1Done = false;
        setTimeout(() => {
            $('calStep1Btn').classList.remove('done');
            $('calStep2Btn').classList.remove('done');
            $('calStep1Check').textContent = '';
            $('calStep2Check').textContent = '';
            $('calStep2Btn').disabled = true;
            $('calStep2Btn').classList.add('disabled');
        }, 5000);
    }
}

function applyStabGain() {
    const roll = parseFloat($('stabRollGain').value) || 1.0;
    const pitch = parseFloat($('stabPitchGain').value) || 1.0;
    sendDrive({ cmd: 'stab_gain', roll, pitch });
    logConsole('sys', `Stab gain → roll=${roll} pitch=${pitch}`);
}

// Thermal heatmap rendering
function renderThermalFrame(frame, min, max) {
    const canvas = $('thermalCanvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const W = 16, H = 12;
    const pw = canvas.width / W, ph = canvas.height / H;
    const range = Math.max(max - min, 1);

    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const val = frame[y * W + x] || 0;
            const t = Math.max(0, Math.min(1, (val - min) / range));
            // Blue → Cyan → Green → Yellow → Red
            const r = t < 0.5 ? 0 : Math.min(255, (t - 0.5) * 2 * 255);
            const g = t < 0.25 ? t * 4 * 255 : t < 0.75 ? 255 : (1 - t) * 4 * 255;
            const b = t < 0.5 ? (0.5 - t) * 2 * 255 : 0;
            ctx.fillStyle = `rgb(${Math.round(r)},${Math.round(g)},${Math.round(b)})`;
            ctx.fillRect(x * pw, y * ph, pw, ph);
        }
    }
}

// ═══════════════════════════════════════════════════════════════════════
//  CONSOLE LOG
// ═══════════════════════════════════════════════════════════════════════
const MAX_CONSOLE_LINES = 100;
function logConsole(type, msg) {
    const el = $('consoleLog');
    const line = document.createElement('div');
    line.className = 'console-line ' + type;
    const prefix = type === 'tx' ? '→ ' : type === 'rx' ? '← ' : type === 'err' ? '✖ ' : '◆ ';
    line.textContent = prefix + msg;
    el.appendChild(line);
    while (el.children.length > MAX_CONSOLE_LINES) el.removeChild(el.firstChild);
    el.scrollTop = el.scrollHeight;
}

// ═══════════════════════════════════════════════════════════════════════
//  TELEMETRY UI
// ═══════════════════════════════════════════════════════════════════════
function updateTelemetryUI() {
    for (let i = 1; i <= 4; i++) {
        $(`rpm${i}val`).textContent = Math.round(telemetry[`rpm${i}`]);
        $(`pos${i}val`).textContent = telemetry[`pos${i}`].toLocaleString();
        $(`pwm${i}val`).textContent = telemetry[`pwm${i}`];
    }
    $('pidval').textContent = telemetry.pid ? 'YES' : 'NO';
    if (telemetry.t > 0) {
        const s = Math.floor(telemetry.t / 1000);
        const m = Math.floor(s / 60);
        const h = Math.floor(m / 60);
        $('uptimeval').textContent = `${h}h ${m % 60}m ${s % 60}s`;
    }
}

function updateAuxTelemetryUI() {
    $('fanPctVal').textContent = telemetry.fan + '%';
    $('bellPosDisplay').textContent = telemetry.bell_pos.toLocaleString();
    $('bellTgtVal').textContent = telemetry.bell_tgt.toLocaleString();
    $('st1posVal').textContent = telemetry.st1_pos.toLocaleString();
    $('st2posVal').textContent = telemetry.st2_pos.toLocaleString();
    $('bellMovingVal').textContent = telemetry.bell_moving ? 'MOVING' : 'IDLE';
    $('bellMovingVal').style.color = telemetry.bell_moving ? '#06d6a0' : 'rgba(255,255,255,0.3)';
}

function updateIMUTelemetryUI() {
    $('imuRollVal').textContent = telemetry.roll.toFixed(1) + '°';
    $('imuPitchVal').textContent = telemetry.pitch.toFixed(1) + '°';

    const imuEl = $('imuStatusVal');
    if (!telemetry.imu_ok) {
        imuEl.textContent = 'NOT FOUND';
        imuEl.style.color = '#ef476f';
    } else if (!telemetry.imu_cal) {
        imuEl.textContent = 'UNCALIBRATED';
        imuEl.style.color = '#ffb703';
    } else {
        imuEl.textContent = 'OK';
        imuEl.style.color = '#06d6a0';
    }

    const stabBtn = $('stabToggleBtn');
    if (telemetry.stab) {
        stabBtn.textContent = 'ON';
        stabBtn.style.background = 'rgba(6,214,160,0.15)';
        stabBtn.style.borderColor = '#06d6a0';
        stabBtn.style.color = '#06d6a0';
    } else {
        stabBtn.textContent = 'OFF';
        stabBtn.style.background = '';
        stabBtn.style.borderColor = '';
        stabBtn.style.color = '';
    }
}

function updateEnvTelemetryUI() {
    // DS18B20
    const tempEl = $('ambientTempVal');
    if (telemetry.temp_c > -100) {
        tempEl.textContent = telemetry.temp_c.toFixed(1);
    } else {
        tempEl.textContent = '—';
    }
    const dsEl = $('ds18b20Status');
    dsEl.textContent = telemetry.ds18b20_ok ? 'OK' : 'NOT FOUND';
    dsEl.style.color = telemetry.ds18b20_ok ? '#06d6a0' : 'rgba(255,255,255,0.3)';

    // MLX90641
    const mlxEl = $('mlxStatus');
    mlxEl.textContent = telemetry.mlx_ok ? 'OK' : 'NOT FOUND';
    mlxEl.style.color = telemetry.mlx_ok ? '#06d6a0' : 'rgba(255,255,255,0.3)';

    if (telemetry.mlx_ok) {
        $('thermMinVal').textContent = telemetry.therm_min.toFixed(1) + '°C';
        $('thermAvgVal').textContent = telemetry.therm_avg.toFixed(1) + '°C';
        $('thermMaxVal').textContent = telemetry.therm_max.toFixed(1) + '°C';
    }
}

// ═══════════════════════════════════════════════════════════════════════
//  GAUGE RENDERING
// ═══════════════════════════════════════════════════════════════════════
function drawGauge(canvasId, value, maxVal, color1, color2) {
    const canvas = $(canvasId);
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const cx = w / 2, cy = h / 2;
    const r = Math.min(w, h) / 2 - 8;
    ctx.clearRect(0, 0, w, h);
    const startAngle = Math.PI * 0.75, endAngle = Math.PI * 2.25;
    const totalArc = endAngle - startAngle;

    ctx.beginPath();
    ctx.arc(cx, cy, r, startAngle, endAngle);
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.stroke();

    const pct = Math.min(Math.abs(value) / maxVal, 1);
    const valAngle = startAngle + totalArc * pct;
    const grad = ctx.createLinearGradient(0, h, w, 0);
    grad.addColorStop(0, color1); grad.addColorStop(1, color2);

    ctx.beginPath();
    ctx.arc(cx, cy, r, startAngle, valAngle);
    ctx.strokeStyle = grad; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, r, startAngle, valAngle);
    ctx.strokeStyle = color1; ctx.lineWidth = 10; ctx.lineCap = 'round';
    ctx.globalAlpha = 0.12; ctx.stroke(); ctx.globalAlpha = 1;
}

// ═══════════════════════════════════════════════════════════════════════
//  GRAPH RENDERING
// ═══════════════════════════════════════════════════════════════════════
const graphColors = [
    'rgba(255,107,53,1)', 'rgba(76,201,240,1)',
    'rgba(6,214,160,1)',  'rgba(255,183,3,1)',
];

function drawGraph(canvasId, dataKeys, maxVal) {
    const canvas = $(canvasId);
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const rect = canvas.parentElement.getBoundingClientRect();
    canvas.width = rect.width - 24; canvas.height = 140;
    const w = canvas.width, h = canvas.height;
    const pad = { top: 5, bottom: 20, left: 5, right: 5 };
    const plotW = w - pad.left - pad.right, plotH = h - pad.top - pad.bottom;
    ctx.clearRect(0, 0, w, h);

    ctx.strokeStyle = 'rgba(255,255,255,0.04)'; ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i++) {
        const y = pad.top + (plotH / 4) * i;
        ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(w - pad.right, y); ctx.stroke();
    }

    const zeroY = pad.top + plotH / 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath(); ctx.moveTo(pad.left, zeroY); ctx.lineTo(w - pad.right, zeroY); ctx.stroke();

    function plotLine(data, color) {
        if (data.length < 2) return;
        ctx.beginPath();
        for (let i = 0; i < data.length; i++) {
            const x = pad.left + (i / (data.length - 1)) * plotW;
            const y = zeroY - (data[i] / maxVal) * (plotH / 2);
            i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
        }
        ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.lineTo(pad.left + plotW, zeroY); ctx.lineTo(pad.left, zeroY); ctx.closePath();
        ctx.fillStyle = color.replace('1)', '0.04)').replace('rgb', 'rgba'); ctx.fill();
    }

    dataKeys.forEach((key, idx) => plotLine(telemetry.history[key], graphColors[idx]));

    ctx.font = '9px "JetBrains Mono", monospace';
    ['M1', 'M2', 'M3', 'M4'].forEach((label, idx) => {
        ctx.fillStyle = graphColors[idx];
        ctx.fillText('● ' + label, pad.left + 4 + idx * 50, h - 4);
    });
}

// ═══════════════════════════════════════════════════════════════════════
//  ROVER VISUALIZER (4WD + Wheel Radius)
// ═══════════════════════════════════════════════════════════════════════
function drawRover() {
    const canvas = $('roverCanvas');
    const ctx = canvas.getContext('2d');
    const w = canvas.width, h = canvas.height;
    const cx = w / 2, cy = h / 2;
    ctx.clearRect(0, 0, w, h);

    const bw = 110, bh = 180, br = 14;
    ctx.beginPath(); ctx.roundRect(cx - bw/2, cy - bh/2, bw, bh, br);
    ctx.fillStyle = 'rgba(30,30,38,0.8)'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,107,53,0.25)'; ctx.lineWidth = 1.5; ctx.stroke();

    ctx.beginPath(); ctx.moveTo(cx, cy - bh/2 + 16);
    ctx.lineTo(cx - 12, cy - bh/2 + 34); ctx.lineTo(cx + 12, cy - bh/2 + 34);
    ctx.closePath(); ctx.fillStyle = 'rgba(255,107,53,0.4)'; ctx.fill();

    ctx.font = '600 9px "Orbitron", monospace';
    ctx.fillStyle = 'rgba(255,107,53,0.6)'; ctx.textAlign = 'center';
    ctx.fillText('MAGMA', cx, cy + 5);
    ctx.font = '7px "Inter", sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.25)';
    ctx.fillText('FRONT', cx, cy - bh/2 + 44);

    function drawWheel(x, y, power, angle, motorLabel) {
        const ww = 22, wh = 48;
        const intensity = Math.abs(power) / 100;
        const isReverse = power < 0;

        ctx.beginPath(); ctx.roundRect(x - ww/2, y - wh/2, ww, wh, 6);
        if (intensity > 0.01) {
            ctx.fillStyle = isReverse ? `rgba(76,201,240,${intensity*0.5})` : `rgba(255,107,53,${intensity*0.5})`;
            ctx.shadowColor = isReverse ? '#4cc9f0' : '#ff6b35'; ctx.shadowBlur = intensity * 20;
        } else { ctx.fillStyle = 'rgba(60,60,70,0.8)'; ctx.shadowBlur = 0; }
        ctx.fill(); ctx.shadowBlur = 0;
        ctx.strokeStyle = intensity > 0.01 ? (isReverse ? 'rgba(76,201,240,0.5)' : 'rgba(255,107,53,0.5)') : 'rgba(255,255,255,0.1)';
        ctx.lineWidth = 1; ctx.stroke();

        ctx.strokeStyle = 'rgba(255,255,255,0.08)';
        for (let i = 0; i < 5; i++) { const ty = y - wh/2 + 7 + i*9; ctx.beginPath(); ctx.moveTo(x-ww/2+3,ty); ctx.lineTo(x+ww/2-3,ty); ctx.stroke(); }

        if (intensity > 0.05) {
            ctx.fillStyle = isReverse ? 'rgba(76,201,240,0.7)' : 'rgba(255,107,53,0.7)';
            const arrowY = isReverse ? y + wh/2 + 10 : y - wh/2 - 10;
            const dir = isReverse ? 1 : -1;
            ctx.beginPath(); ctx.moveTo(x, arrowY); ctx.lineTo(x-5, arrowY+dir*7); ctx.lineTo(x+5, arrowY+dir*7); ctx.closePath(); ctx.fill();
        }

        const maxR = servoMaxLimit || 180;
        const radiusPct = angle / maxR;
        const ringR = 8 + radiusPct * 16;
        const ringAlpha = 0.2 + radiusPct * 0.5;
        ctx.beginPath(); ctx.arc(x, y, ringR, 0, Math.PI*2);
        ctx.strokeStyle = `rgba(6,214,160,${ringAlpha})`; ctx.lineWidth = 2; ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, 2.5, 0, Math.PI*2);
        ctx.fillStyle = `rgba(6,214,160,${ringAlpha+0.2})`; ctx.fill();

        ctx.font = '600 7px "Orbitron", monospace'; ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.textAlign = 'center';
        ctx.fillText(motorLabel, x, y + wh/2 + 22);
        ctx.font = '500 9px "JetBrains Mono", monospace';
        ctx.fillStyle = intensity > 0.01 ? (isReverse ? '#4cc9f0' : '#ff6b35') : 'rgba(255,255,255,0.2)';
        ctx.fillText(power + '%', x, y + wh/2 + 33);
        ctx.font = '400 7px "JetBrains Mono", monospace'; ctx.fillStyle = 'rgba(6,214,160,0.6)';
        ctx.fillText('R ' + angle + '°', x, y - wh/2 - 10);
    }

    const offX = bw/2 + 28, offY = bh/2 - 34;
    drawWheel(cx - offX, cy - offY, mPower[0], sAngle[0], 'M1');
    drawWheel(cx + offX, cy - offY, mPower[1], sAngle[1], 'M2');
    drawWheel(cx - offX, cy + offY, mPower[2], sAngle[2], 'M3');
    drawWheel(cx + offX, cy + offY, mPower[3], sAngle[3], 'M4');

    ctx.strokeStyle = 'rgba(255,255,255,0.06)'; ctx.lineWidth = 2; ctx.setLineDash([4,4]);
    [[cx-bw/2, cx-offX+12], [cx+bw/2, cx+offX-12]].forEach(([a,b]) => {
        [cy-offY, cy+offY].forEach(y => { ctx.beginPath(); ctx.moveTo(a,y); ctx.lineTo(b,y); ctx.stroke(); });
    });
    ctx.setLineDash([]);
}

// ═══════════════════════════════════════════════════════════════════════
//  RENDER LOOP
// ═══════════════════════════════════════════════════════════════════════
function renderFrame() {
    drawGauge('gauge1', telemetry.rpm1, 300, 'rgba(255,107,53,1)', 'rgba(230,57,70,1)');
    drawGauge('gauge2', telemetry.rpm2, 300, 'rgba(76,201,240,1)', 'rgba(6,214,160,1)');
    drawGauge('gauge3', telemetry.rpm3, 300, 'rgba(6,214,160,1)', 'rgba(76,201,240,1)');
    drawGauge('gauge4', telemetry.rpm4, 300, 'rgba(255,183,3,1)', 'rgba(255,107,53,1)');
    drawGraph('graphRPM', ['rpm1','rpm2','rpm3','rpm4'], 300);
    drawGraph('graphPWM', ['pwm1','pwm2','pwm3','pwm4'], 255);
    drawRover();
    requestAnimationFrame(renderFrame);
}

// ═══════════════════════════════════════════════════════════════════════
//  DEMO MODE
// ═══════════════════════════════════════════════════════════════════════
let demoMode = false;
function startDemoMode() {
    demoMode = true;
    let tick = 0;
    setInterval(() => {
        if ((driveConnected && auxConnected) || !demoMode) return;
        tick++;
        const noise = () => (Math.random() - 0.5) * 10;
        if (!driveConnected) {
            for (let i = 0; i < 4; i++) {
                const simRPM = mPower[i] * 2.5 + noise();
                telemetry[`rpm${i+1}`] = simRPM;
                telemetry[`pos${i+1}`] += Math.round(mPower[i] * 0.7);
                telemetry[`pwm${i+1}`] = Math.round(mPower[i] * 2.55);
                telemetry[`s${i+1}`] = sAngle[i];
                pushHistory(`rpm${i+1}`, simRPM);
                pushHistory(`pwm${i+1}`, telemetry[`pwm${i+1}`]);
            }
            telemetry.t = tick * 50;
            updateTelemetryUI();
        }
        if (!auxConnected) {
            telemetry.fan = parseInt($('fanSlider').value) || 0;
            updateAuxTelemetryUI();
        }
    }, 50);
}

// ═══════════════════════════════════════════════════════════════════════
//  INIT
// ═══════════════════════════════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', () => {
    logConsole('sys', '🌋 MAGMA Dual-ESP Control Dashboard v3.0');
    logConsole('sys', 'Enter ESP IP addresses and click Connect');
    logConsole('sys', 'Demo mode active for preview');
    updateConnectionUI();
    startDemoMode();
    renderFrame();
});
