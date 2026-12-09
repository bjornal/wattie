// Bluetooth Fitness Machine Service (FTMS) and Cycling Power Service parsing.
// Pure functions with no browser APIs, so they can be tested in Node.
// Spec references: Bluetooth SIG "Fitness Machine Service 1.0" and
// "Cycling Power Service 1.1".

export const UUID = {
    ftmsService: 0x1826,
    indoorBikeData: 0x2ad2,
    machineFeature: 0x2acc,
    powerRange: 0x2ad8,
    controlPoint: 0x2ad9,
    machineStatus: 0x2ada,
    cyclingPowerService: 0x1818,
    cyclingPowerMeasurement: 0x2a63,
    heartRateService: 0x180d,
    heartRateMeasurement: 0x2a37,
} as const;

// Wahoo trainers (KICKR, KICKR SNAP, CORE) with older firmware have no FTMS.
// They take ERG commands on their own characteristic inside the Cycling Power service
// (or a Wahoo service on newer firmware). Unlock once, then send target watts.
export const WAHOO = {
    control: 'a026e005-0a7d-4ab3-97fa-f1500f9feb8b',
    services: [
        'a026ee01-0a7d-4ab3-97fa-f1500f9feb8b',
        'a026ee03-0a7d-4ab3-97fa-f1500f9feb8b',
        'a026ee06-0a7d-4ab3-97fa-f1500f9feb8b',
        'a026ee0b-0a7d-4ab3-97fa-f1500f9feb8b',
    ],
} as const;

export const WAHOO_UNLOCK = new Uint8Array([0x20, 0xee, 0xfc]);

export function encodeWahooErg(watts: number): Uint8Array<ArrayBuffer> {
    const w = Math.max(0, Math.min(0xffff, Math.round(watts)));
    return new Uint8Array([0x42, w & 0xff, w >> 8]);
}

/** Short, readable name for a service UUID, for the log. */
export function serviceName(uuid: string): string {
    const known: Record<string, string> = {
        '00001826-0000-1000-8000-00805f9b34fb': 'FTMS',
        '00001818-0000-1000-8000-00805f9b34fb': 'wattmåler',
        '00001816-0000-1000-8000-00805f9b34fb': 'fart/tråkk',
        '0000180d-0000-1000-8000-00805f9b34fb': 'puls',
        '0000180a-0000-1000-8000-00805f9b34fb': 'enhetsinfo',
        '0000180f-0000-1000-8000-00805f9b34fb': 'batteri',
    };
    if (known[uuid]) return known[uuid];
    if (uuid.startsWith('a026ee')) return `Wahoo (${uuid.slice(0, 8)})`;
    const short = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/.exec(uuid);
    return short ? `0x${short[1]}` : uuid;
}

// Control point op codes we use.
export const OP = {
    requestControl: 0x00,
    setTargetPower: 0x05,
    startOrResume: 0x07,
    spinDownControl: 0x13,
    responseCode: 0x80,
} as const;

const RESULT_TEXT: Record<number, string> = {
    0x01: 'ok',
    0x02: 'kommandoen støttes ikke',
    0x03: 'ugyldig verdi',
    0x04: 'kommandoen feilet',
    0x05: 'styring ikke tillatt',
};

/** One reading from a trainer or strap. Only the fields the device sent are set. */
export interface Reading {
    power?: number;
    cadence?: number;
    speedKmh?: number;
    distanceM?: number;
    resistance?: number;
    heartRate?: number;
    elapsedS?: number;
}

export interface MachineFeatures {
    cadence: boolean;
    power: boolean;
    targetPower: boolean;
    targetResistance: boolean;
    simulation: boolean;
    spinDown: boolean;
}

export interface PowerRange {
    min: number;
    max: number;
    step: number;
}

export interface ControlResponse {
    op: number;
    ok: boolean;
    result: string;
    /** Extra bytes some answers carry, such as the speed window for spin-down. */
    data: number[];
}

export interface CrankSample {
    revs: number;
    time: number; // 1/1024 s
}

export interface CyclingPowerReading {
    power: number;
    crank?: CrankSample;
    cadence?: number;
}

// Indoor Bike Data (0x2AD2). Fields come in a fixed order,
// each one switched on by a bit in the 16-bit flags.
export function parseIndoorBikeData(view: DataView): Reading {
    const flags = view.getUint16(0, true);
    let i = 2;
    const out: Reading = {};

    // Bit 0 is "more data": when it is 0, instantaneous speed IS present.
    if ((flags & 0x0001) === 0) { out.speedKmh = view.getUint16(i, true) / 100; i += 2; }
    if (flags & 0x0002) { i += 2; } // average speed
    if (flags & 0x0004) { out.cadence = view.getUint16(i, true) / 2; i += 2; }
    if (flags & 0x0008) { i += 2; } // average cadence
    if (flags & 0x0010) { out.distanceM = view.getUint16(i, true) | (view.getUint8(i + 2) << 16); i += 3; }
    if (flags & 0x0020) { out.resistance = view.getInt16(i, true); i += 2; }
    if (flags & 0x0040) { out.power = view.getInt16(i, true); i += 2; }
    if (flags & 0x0080) { i += 2; } // average power
    if (flags & 0x0100) { i += 5; } // expended energy (total, per hour, per minute)
    if (flags & 0x0200) { out.heartRate = view.getUint8(i); i += 1; }
    if (flags & 0x0400) { i += 1; } // metabolic equivalent
    if (flags & 0x0800) { out.elapsedS = view.getUint16(i, true); i += 2; }

    return out;
}

// Fitness Machine Feature (0x2ACC): two 32-bit fields.
export function parseMachineFeature(view: DataView): MachineFeatures {
    const machine = view.getUint32(0, true);
    const target = view.getUint32(4, true);
    return {
        cadence: Boolean(machine & (1 << 1)),
        power: Boolean(machine & (1 << 14)),
        targetPower: Boolean(target & (1 << 3)),
        targetResistance: Boolean(target & (1 << 2)),
        simulation: Boolean(target & (1 << 13)),
        spinDown: Boolean(target & (1 << 15)),
    };
}

// Supported Power Range (0x2AD8).
export function parsePowerRange(view: DataView): PowerRange {
    return {
        min: view.getInt16(0, true),
        max: view.getInt16(2, true),
        step: view.getUint16(4, true) || 1,
    };
}

// Control point indication: [0x80, request op code, result code].
export function parseControlResponse(view: DataView): ControlResponse | null {
    if (view.byteLength < 3 || view.getUint8(0) !== OP.responseCode) return null;
    const result = view.getUint8(2);
    return {
        op: view.getUint8(1),
        ok: result === 0x01,
        result: RESULT_TEXT[result] ?? `ukjent svar 0x${result.toString(16)}`,
        data: Array.from({ length: view.byteLength - 3 }, (_, i) => view.getUint8(3 + i)),
    };
}

// ---------- spin-down calibration (FTMS) ----------
// Start: control point [0x13, 0x01]. The answer holds the speed window, low then high,
// each uint16 in 0.01 km/h. Speed up past the high value, stop pedalling when told,
// and let the wheel coast. The trainer reports progress on Fitness Machine Status (0x2ADA).

export const SPIN_DOWN = {
    start: new Uint8Array([OP.spinDownControl, 0x01]),
    cancel: new Uint8Array([OP.spinDownControl, 0x02]),
};

export interface SpinDownWindow {
    lowKmh: number;
    highKmh: number;
}

export function parseSpinDownWindow(data: number[]): SpinDownWindow | null {
    if (data.length < 4) return null;
    return {
        lowKmh: (data[0] | (data[1] << 8)) / 100,
        highKmh: (data[2] | (data[3] << 8)) / 100,
    };
}

export type SpinDownStatus = 'requested' | 'success' | 'error' | 'stop-pedalling';

/** Fitness Machine Status (0x2ADA). Returns the spin-down status, or null for anything else. */
export function parseSpinDownStatus(view: DataView): SpinDownStatus | null {
    if (view.byteLength < 2 || view.getUint8(0) !== 0x14) return null;
    switch (view.getUint8(1)) {
        case 0x01: return 'requested';
        case 0x02: return 'success';
        case 0x03: return 'error';
        case 0x04: return 'stop-pedalling';
        default: return null;
    }
}

export function encodeTargetPower(watts: number): Uint8Array<ArrayBuffer> {
    const view = new DataView(new ArrayBuffer(3));
    view.setUint8(0, OP.setTargetPower);
    view.setInt16(1, Math.round(watts), true);
    return new Uint8Array(view.buffer);
}

// Cycling Power Measurement (0x2A63). Cadence is not sent directly;
// it comes from cumulative crank revolutions, so the caller keeps the
// previous sample and rpm is worked out from the difference.
export function parseCyclingPower(view: DataView, previous: CrankSample | null): CyclingPowerReading {
    const flags = view.getUint16(0, true);
    const out: CyclingPowerReading = { power: view.getInt16(2, true) };
    let i = 4;

    if (flags & 0x0001) i += 1; // pedal power balance
    if (flags & 0x0004) i += 2; // accumulated torque
    if (flags & 0x0010) i += 6; // wheel revolution data
    if (flags & 0x0020) {
        const revs = view.getUint16(i, true);
        const time = view.getUint16(i + 2, true);
        out.crank = { revs, time };
        if (previous) {
            const dRevs = (revs - previous.revs + 0x10000) % 0x10000;
            const dTime = (time - previous.time + 0x10000) % 0x10000;
            if (dTime > 0 && dRevs > 0) out.cadence = Math.round((dRevs * 1024 * 60) / dTime);
        }
    }
    return out;
}

// Heart Rate Measurement (0x2A37).
export function parseHeartRate(view: DataView): number {
    const flags = view.getUint8(0);
    return flags & 0x01 ? view.getUint16(1, true) : view.getUint8(1);
}
