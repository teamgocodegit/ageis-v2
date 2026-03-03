'use strict';

module.exports = {
    TAB_SWITCH: { dim: 'digital', base: 8 },
    WINDOW_BLUR: { dim: 'digital', base: 5 },
    FULLSCREEN_EXIT: { dim: 'digital', base: 12 },
    DEVTOOLS_OPEN: { dim: 'digital', base: 20 },
    DEVTOOLS_SHORTCUT: { dim: 'digital', base: 15 },
    REFRESH_ATTEMPT: { dim: 'digital', base: 10 },
    NAVIGATION_ATTEMPT: { dim: 'digital', base: 15 },
    RAPID_SWITCHING: { dim: 'digital', base: 18 },
    FOCUS_OSCILLATION: { dim: 'digital', base: 7 },
    COPY_ATTEMPT: { dim: 'digital', base: 6 },
    SEARCH_ENGINE_VISIT: { dim: 'digital', base: 20 },
    MULTI_WINDOW: { dim: 'digital', base: 14 },
    SPLIT_SCREEN: { dim: 'digital', base: 8 },
    RESIZE_ANOMALY: { dim: 'digital', base: 5 },
    OVERLAY_TAMPER: { dim: 'digital', base: 25 },
    NATIVE_API_TAMPER: { dim: 'digital', base: 25 },
    CLIPBOARD_EXFIL: { dim: 'digital', base: 14 },
    MONITORING_GAP: { dim: 'digital', base: 15 },
    IDLE_BURST: { dim: 'behavioral', base: 10 },
    SUSPICION_SPIKE: { dim: 'behavioral', base: 12 },
    TIMING_ANOMALY: { dim: 'behavioral', base: 6 },
    EXTENDED_IDLE: { dim: 'behavioral', base: 6 },
    CAMERA_ABSENT: { dim: 'environmental', base: 15 },
    FACE_NOT_DETECTED: { dim: 'environmental', base: 10 },
    LIGHTING_CHANGE: { dim: 'environmental', base: 6 }
};