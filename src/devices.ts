// Browser side of the trainer connection, using Web Bluetooth.
// Works in Chrome and Edge on desktop and Android. Not in Safari or Firefox.

import {
    UUID, OP, WAHOO, WAHOO_UNLOCK, encodeWahooErg, serviceName,
    SPIN_DOWN, parseSpinDownWindow, parseSpinDownStatus,
    parseIndoorBikeData, parseMachineFeature, parsePowerRange,
    parseControlResponse, encodeTargetPower, parseCyclingPower, parseHeartRate,
} from './ftms.ts';
import type { Reading, PowerRange, ControlResponse, CrankSample, MachineFeatures, SpinDownWindow, SpinDownStatus } from './ftms.ts';

export interface Handlers {
    onData: (reading: Reading) => void;
    onLog?: (text: string) => void;
    onDisconnect?: () => void;
}

export interface Trainer {
    name: string;
    canControl: boolean;
    demo?: boolean;
    range?: PowerRange | null;
    /** How the trainer is controlled, for the setup screen. */
    control: 'ftms' | 'wahoo' | 'none' | 'demo';
    /** Sets ERG target. Resolves with the watts actually sent (clamped to the trainer's range). */
    setTargetPower(watts: number): Promise<number>;
    /** Present when the trainer can calibrate itself from here. */
    spinDown?: SpinDown;
    disconnect(): void;
}

export interface SpinDown {
    /** Starts calibration. Resolves with the speed window once the trainer accepts. */
    start(onStatus: (status: SpinDownStatus) => void): Promise<SpinDownWindow | null>;
    cancel(): Promise<void>;
}

export interface HeartRateStrap {
    name: string;
    disconnect(): void;
}

export const bluetoothAvailable = (): boolean =>
    typeof navigator !== 'undefined' && 'bluetooth' in navigator;

// GATT only handles one operation at a time, so every read and write goes through this queue.
function createQueue() {
    let tail: Promise<unknown> = Promise.resolve();
    return <T>(task: () => Promise<T>): Promise<T> => {
        const run = tail.then(task, task);
        tail = run.catch(() => {});
        return run;
    };
}

const valueOf = (e: Event): DataView => (e.target as BluetoothRemoteGATTCharacteristic).value!;

const TRAINER_SERVICES: BluetoothServiceUUID[] = [
    UUID.ftmsService, UUID.cyclingPowerService, 0x1816, 0x180a, ...WAHOO.services,
];

/**
 * Connects to a smart trainer. Prefers FTMS (can be controlled), then Wahoo's own ERG,
 * then plain Cycling Power (read only).
 * showAll lists every Bluetooth device nearby, for trainers that don't advertise their services.
 */
export async function connectTrainer({ onData, onLog, onDisconnect }: Handlers, showAll = false): Promise<Trainer> {
    const device = await navigator.bluetooth.requestDevice(showAll
        ? { acceptAllDevices: true, optionalServices: TRAINER_SERVICES }
        : {
            filters: [
                { services: [UUID.ftmsService] },
                { services: [UUID.cyclingPowerService] },
                // Some trainers leave the services out of what they broadcast. Match on name too.
                { namePrefix: 'KICKR' },
                { namePrefix: 'Wahoo' },
                { namePrefix: 'Tacx' },
                { namePrefix: 'TACX' },
                { namePrefix: 'Elite' },
                { namePrefix: 'Saris' },
            ],
            optionalServices: TRAINER_SERVICES,
        });

    const gatt = device.gatt;
    if (!gatt) throw new Error('Enheten har ingen Bluetooth-tjenester å koble til');
    const queue = createQueue();
    const server = await gatt.connect();
    device.addEventListener('gattserverdisconnected', () => onDisconnect?.());
    const name = device.name ?? 'Trener';

    // Write down what the trainer offers. Handy when something doesn't work.
    try {
        const services = await server.getPrimaryServices();
        onLog?.(`${name} har: ${services.map((sv) => serviceName(sv.uuid)).join(', ') || 'ingen kjente tjenester'}`);
    } catch { /* listing is only for the log */ }

    let ftms: BluetoothRemoteGATTService | null = null;
    try { ftms = await server.getPrimaryService(UUID.ftmsService); } catch { /* not FTMS */ }

    if (!ftms) {
        let cps: BluetoothRemoteGATTService;
        try { cps = await server.getPrimaryService(UUID.cyclingPowerService); }
        catch { gatt.disconnect(); throw new Error(`${name} har verken FTMS eller wattmåler. Er det riktig enhet?`); }
        const measurement = await cps.getCharacteristic(UUID.cyclingPowerMeasurement);
        let previousCrank: CrankSample | null = null;
        let lastCadenceAt = 0;
        measurement.addEventListener('characteristicvaluechanged', (e) => {
            const d = parseCyclingPower(valueOf(e), previousCrank);
            if (d.crank) previousCrank = d.crank;
            const now = performance.now();
            if (d.cadence !== undefined) lastCadenceAt = now;
            const reading: Reading = { power: d.power };
            // No new crank event for 3 s means you have stopped pedalling.
            if (d.cadence !== undefined) reading.cadence = d.cadence;
            else if (now - lastCadenceAt > 3000) reading.cadence = 0;
            onData(reading);
        });
        await queue(() => measurement.startNotifications());

        // Wahoo's own ERG control, inside the power service or a Wahoo service.
        let wahoo: BluetoothRemoteGATTCharacteristic | null = null;
        for (const sv of [cps, ...await server.getPrimaryServices().catch(() => [])]) {
            try { wahoo = await sv.getCharacteristic(WAHOO.control); break; } catch { /* not here */ }
        }
        if (wahoo) {
            const ch = wahoo;
            try {
                await queue(() => ch.startNotifications());
                await queue(() => ch.writeValueWithResponse(WAHOO_UNLOCK));
                onLog?.(`Koblet til ${name} (Wahoo-styring, ERG tilgjengelig)`);
                return {
                    name,
                    canControl: true,
                    control: 'wahoo',
                    async setTargetPower(watts) {
                        await queue(() => ch.writeValueWithResponse(encodeWahooErg(watts)));
                        return Math.round(watts);
                    },
                    disconnect: () => gatt.disconnect(),
                };
            } catch (err) {
                onLog?.(`Wahoo-styring svarte ikke: ${(err as Error).message}`);
            }
        }

        onLog?.(`Koblet til ${name} (bare watt, ingen motstandsstyring)`);
        return {
            name,
            canControl: false,
            control: 'none',
            setTargetPower: async () => { throw new Error('Denne treneren tar ikke imot motstandsstyring'); },
            disconnect: () => gatt.disconnect(),
        };
    }

    const service = ftms;
    let features: Pick<MachineFeatures, 'targetPower' | 'spinDown'> = { targetPower: false, spinDown: false };
    let range: PowerRange | null = null;
    try {
        features = parseMachineFeature(await queue(async () =>
            (await service.getCharacteristic(UUID.machineFeature)).readValue()));
    } catch { onLog?.('Klarte ikke å lese hva treneren støtter'); }
    try {
        range = parsePowerRange(await queue(async () =>
            (await service.getCharacteristic(UUID.powerRange)).readValue()));
    } catch { /* optional characteristic */ }

    const bikeData = await service.getCharacteristic(UUID.indoorBikeData);
    bikeData.addEventListener('characteristicvaluechanged', (e) => onData(parseIndoorBikeData(valueOf(e))));
    await queue(() => bikeData.startNotifications());

    // Each control command is answered with an indication. We wait for it.
    let control: BluetoothRemoteGATTCharacteristic | null = null;
    let pending: ((r: ControlResponse) => void) | null = null;
    if (features.targetPower || features.spinDown) {
        control = await service.getCharacteristic(UUID.controlPoint);
        control.addEventListener('characteristicvaluechanged', (e) => {
            const r = parseControlResponse(valueOf(e));
            if (r && pending) { pending(r); pending = null; }
        });
        const cp = control;
        await queue(() => cp.startNotifications());
    }

    const send = (bytes: Uint8Array<ArrayBuffer>) => queue(async () => {
        if (!control) throw new Error('Treneren har ikke styringskanal');
        const answer = new Promise<ControlResponse>((resolve, reject) => {
            pending = resolve;
            setTimeout(() => reject(new Error('Treneren svarte ikke')), 3000);
        });
        await control.writeValueWithResponse(bytes);
        const r = await answer;
        if (!r.ok) throw new Error(`Treneren avviste: ${r.result}`);
        return r;
    });

    let haveControl = false;
    const ensureControl = async () => {
        if (haveControl) return;
        await send(new Uint8Array([OP.requestControl]));
        await send(new Uint8Array([OP.startOrResume])).catch(() => {}); // some trainers skip this
        haveControl = true;
    };

    if (control) {
        try { await ensureControl(); onLog?.('Treneren godtok styring'); }
        catch (err) { onLog?.(`Fikk ikke styring ennå: ${(err as Error).message}`); }
    }

    // Spin-down progress arrives on Fitness Machine Status.
    let onSpinStatus: ((s: SpinDownStatus) => void) | null = null;
    let spinDown: SpinDown | undefined;
    if (control && features.spinDown) {
        try {
            const status = await service.getCharacteristic(UUID.machineStatus);
            status.addEventListener('characteristicvaluechanged', (e) => {
                const st = parseSpinDownStatus(valueOf(e));
                if (st) onSpinStatus?.(st);
            });
            await queue(() => status.startNotifications());
            spinDown = {
                async start(onStatus) {
                    onSpinStatus = onStatus;
                    await ensureControl();
                    const r = await send(SPIN_DOWN.start);
                    return parseSpinDownWindow(r.data);
                },
                async cancel() {
                    onSpinStatus = null;
                    await send(SPIN_DOWN.cancel).catch(() => {});
                },
            };
        } catch { onLog?.('Treneren sier den kan kalibrere, men mangler statuskanalen'); }
    }

    onLog?.(`Koblet til ${name} (FTMS${features.targetPower ? ', ERG tilgjengelig' : ', bare lesing'}${spinDown ? ', kan kalibrere' : ''})`);

    return {
        name,
        canControl: Boolean(control && features.targetPower),
        control: features.targetPower ? 'ftms' : 'none',
        spinDown,
        range,
        async setTargetPower(watts) {
            if (!control || !features.targetPower) throw new Error('Denne treneren tar ikke imot målwatt');
            if (range) watts = Math.min(range.max, Math.max(range.min, watts));
            await ensureControl();
            await send(encodeTargetPower(watts));
            return watts;
        },
        disconnect: () => gatt.disconnect(),
    };
}

export async function connectHeartRate({ onData, onLog, onDisconnect }: Handlers): Promise<HeartRateStrap> {
    const device = await navigator.bluetooth.requestDevice({
        filters: [{ services: [UUID.heartRateService] }],
    });
    const gatt = device.gatt;
    if (!gatt) throw new Error('Enheten har ingen Bluetooth-tjenester å koble til');
    const server = await gatt.connect();
    device.addEventListener('gattserverdisconnected', () => onDisconnect?.());
    const service = await server.getPrimaryService(UUID.heartRateService);
    const ch = await service.getCharacteristic(UUID.heartRateMeasurement);
    ch.addEventListener('characteristicvaluechanged', (e) => onData({ heartRate: parseHeartRate(valueOf(e)) }));
    await ch.startNotifications();
    const name = device.name ?? 'Pulsbelte';
    onLog?.(`Koblet til ${name}`);
    return { name, disconnect: () => gatt.disconnect() };
}

/**
 * A pretend trainer for trying the screen without hardware.
 * In ERG mode power settles towards the target like a real trainer would.
 */
export function connectDemoTrainer({ onData, onLog, onDisconnect }: Handlers): Trainer {
    let target: number | null = null;
    let power = 120;
    let t = 0;
    let spinTimers: number[] = [];
    let coasting = false;
    const timer = setInterval(() => {
        t += 1;
        if (coasting) { power = Math.max(0, power * 0.5); }
        const goal = coasting ? 0 : target ?? 150 + 40 * Math.sin(t / 20);
        power += (goal - power) * 0.25 + (Math.random() - 0.5) * 12;
        onData({
            power: Math.max(0, Math.round(power)),
            cadence: Math.round(88 + 4 * Math.sin(t / 7) + (Math.random() - 0.5) * 3),
            speedKmh: Math.round(Math.max(0, power) ** 0.4 * 34) / 10,
            heartRate: Math.round(118 + power / 6 + 3 * Math.sin(t / 30)),
        });
    }, 1000);
    onLog?.('Demotrener kjører. Tallene er simulert.');
    return {
        name: 'Demotrener',
        canControl: true,
        control: 'demo',
        demo: true,
        async setTargetPower(watts) { target = watts; return watts; },
        spinDown: {
            async start(onStatus) {
                // Pretend: speed up for 6 s, then coast for 5 s.
                spinTimers = [
                    window.setTimeout(() => { coasting = true; onStatus('stop-pedalling'); }, 6000),
                    window.setTimeout(() => { coasting = false; onStatus('success'); }, 11000),
                ];
                return { lowKmh: 28, highKmh: 32 };
            },
            async cancel() { spinTimers.forEach(clearTimeout); coasting = false; },
        },
        disconnect() { clearInterval(timer); spinTimers.forEach(clearTimeout); onDisconnect?.(); },
    };
}
