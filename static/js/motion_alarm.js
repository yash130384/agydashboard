// Alarm state management
let alarmEnabled = localStorage.getItem('haMotionAlarmEnabled') === 'true';
let lastAlarmTime = parseInt(localStorage.getItem('haMotionAlarmLastTrigger')) || 0;
const ALARM_COOLDOWN_MS = 30000; // 30 seconds cooldown

// Audio Autoplay unlock helper
function unlockAudio() {
    const audio = document.getElementById('alarmAudio');
    if (audio && typeof audio.play === 'function') {
        // Unlock Web Audio context if available
        if (typeof window !== 'undefined' && typeof window.getAudioCtx === 'function') {
            try {
                const ctx = window.getAudioCtx();
                if (ctx && ctx.state === 'suspended') ctx.resume();
            } catch (e) {}
        }
    }
}

// Initialize alarm toggle button
function initializeAlarmToggle() {
    const toggle = document.getElementById('alarmToggle');
    if (toggle) {
        toggle.checked = alarmEnabled;
        toggle.addEventListener('change', function() {
            alarmEnabled = this.checked;
            localStorage.setItem('haMotionAlarmEnabled', alarmEnabled.toString());
            if (alarmEnabled) {
                unlockAudio();
                startMotionPolling();
                pollHomeAssistantMotion();
            } else {
                stopMotionPolling();
            }
        });
    }
}

// Play alarm sound and show visual alert
function triggerAlarm() {
    const sensorName = arguments.length > 0 ? arguments[0] : null;
    const now = Date.now();
    if (now - lastAlarmTime < ALARM_COOLDOWN_MS) {
        console.log('Alarm cooldown active, skipping trigger');
        return;
    }
    
    lastAlarmTime = now;
    localStorage.setItem('haMotionAlarmLastTrigger', lastAlarmTime.toString());
    
    // Play alarm sound
    const audio = document.getElementById('alarmAudio');
    if (audio) {
        audio.currentTime = 0;
        audio.play().catch(e => {
            console.error('Audio play error:', e);
            // Fallback: LCARS klaxon beep if audio play fails (e.g. autoplay policy)
            if (typeof playLcarsBeep === 'function') {
                playLcarsBeep(980, 440);
                setTimeout(() => playLcarsBeep(980, 440), 250);
            }
        });
    }
    
    // Show visual alert banner
    const alert = document.getElementById('intruderAlert');
    if (alert) {
        const textEl = document.getElementById('intruderAlertText');
        if (textEl && sensorName) {
            textEl.textContent = 'SENSOR AKTIVIERT // ' + String(sensorName).toUpperCase();
        }
        alert.style.display = 'block';
        if (typeof setTimeout === 'function') {
            setTimeout(() => {
                alert.style.display = 'none';
            }, 5000); // Hide after 5 seconds
        }
    }
    
    // Trigger red alert theme
    document.body.setAttribute('data-theme', 'redalert');
    if (typeof setTimeout === 'function') {
        setTimeout(() => {
            document.body.removeAttribute('data-theme');
        }, 5000);
    }
}

// Check for motion sensor events
function checkMotionEvents(eventData) {
    if (!alarmEnabled) return;
    
    // Check if any binary sensor has state 'on'
    const sensors = eventData.data?.entities || {};
    for (const entityId in sensors) {
        if (entityId.includes('binary_sensor') && 
            entityId.includes('motion') && 
            sensors[entityId]?.state === 'on') {
            triggerAlarm();
            break;
        }
    }
}

// Polling interval for Home Assistant motion sensors
let haMotionPollTimer = null;

// Poll /api/homeassistant/data for motion/occupancy/treppe sensors
async function pollHomeAssistantMotion() {
    if (!alarmEnabled) return;

    try {
        const resp = await fetch('/api/homeassistant/data');
        if (!resp.ok) return;
        const data = await resp.json();
        if (!data || !data.success) return;

        const allEntities = [];
        if (Array.isArray(data.areas)) {
            for (const area of data.areas) {
                if (Array.isArray(area.entities)) {
                    allEntities.push(...area.entities);
                }
            }
        }
        if (Array.isArray(data.unassigned)) {
            allEntities.push(...data.unassigned);
        }

        for (const ent of allEntities) {
            const eid = (ent.entity_id || '').toLowerCase();
            const devClass = (ent.controls?.device_class || '').toLowerCase();
            const state = String(ent.state || '').toLowerCase();

            const isMotionDeviceClass = (devClass === 'motion' || devClass === 'occupancy');
            const isMotionPattern = eid.includes('binary_sensor') && (eid.includes('motion') || eid.includes('treppe') || eid.includes('bewegu') || eid.includes('sensor'));

            if ((isMotionDeviceClass || isMotionPattern) && (state === 'on' || state === 'active' || state === 'detected')) {
                const sensorName = ent.friendly_name || ent.entity_id || 'Bewegungssensor';
                triggerAlarm(sensorName);
                break;
            }
        }
    } catch (err) {
        // Silent fail on network error
    }
}

function startMotionPolling() {
    if (typeof clearInterval === 'function' && haMotionPollTimer) clearInterval(haMotionPollTimer);
    if (typeof setInterval === 'function') {
        haMotionPollTimer = setInterval(pollHomeAssistantMotion, 3500);
    }
}

function stopMotionPolling() {
    if (haMotionPollTimer && typeof clearInterval === 'function') {
        clearInterval(haMotionPollTimer);
        haMotionPollTimer = null;
    }
}

// Hook called when user toggles alarm in UI
function onAlarmToggleChanged(enabled) {
    alarmEnabled = enabled;
    localStorage.setItem('haMotionAlarmEnabled', enabled.toString());
    const toggle = document.getElementById('alarmToggle');
    if (toggle && toggle.checked !== enabled) {
        toggle.checked = enabled;
    }
    unlockAudio();
    if (enabled) {
        startMotionPolling();
        pollHomeAssistantMotion();
    } else {
        stopMotionPolling();
    }
}

// Initialize when DOM is loaded
document.addEventListener('DOMContentLoaded', function() {
    initializeAlarmToggle();
    
    // Subscribe to Home Assistant events if available
    if (typeof haSubscribe === 'function') {
        haSubscribe('state_changed', checkMotionEvents);
    }

    if (alarmEnabled) {
        startMotionPolling();
        pollHomeAssistantMotion();
    }
});