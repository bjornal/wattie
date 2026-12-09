// Browser side of the trainer connection, using Web Bluetooth.
// Works in Chrome and Edge on desktop and Android. Not in Safari or Firefox.

import {
    UUID, OP,
    parseIndoorBikeData, parseMachineFeature, parsePowerRange,
    parseControlResponse, encodeTargetPower, parseCyclingPower, parseHeartRate,
} from './ftms.ts';
import type { Reading, PowerRange, ControlResponse, CrankSample, MachineFeatures } from './ftms.ts';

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
    /** Sets ERG target. Resolves with the watts actually sent (clamped to the trainer's range). */
    setTargetPower(watts: number): Promise<number>;
    disconnect(): void;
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

/**
 * Connects to a smart trainer. Prefers FTMS (can be controlled),
 * falls back to the Cycling Power service (read only).
 */
export async function connectTrainer({ onData, onLog, onDisconnect }: Handlers): Promise<Trainer> {
    const device = await navigator.bluetooth.requestDevice({
        filters: [
            { services: [UUID.ftmsService] },
            { services: [UUID.cyclingPowerService] },
        ],
        optionalServices: [UUID.ftmsService, UUID.cyclingPowerService],
    });

    const gatt = device.gatt;
    if (!gatt) throw new Error('Enheten har ingen Bluetooth-tjenester å koble til');
    const queue = createQueue();
    const server = await gatt.connect();
    device.addEventListener('gattserverdisconnected', () => onDisconnect?.());
    const name = device.name ?? 'Trener';

    let ftms: BluetoothRemoteGATTService | null = null;
    try { ftms = await server.getPrimaryService(UUID.ftmsService); } catch { /* not FTMS */ }

    if (!ftms) {
        const cps = await server.getPrimaryService(UUID.cyclingPowerService);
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
        await measurement.startNotifications();
        onLog?.(`Koblet til ${name} (bare watt, ingen motstandsstyring)`);
        return {
            name,
            canControl: false,
            setTargetPower: async () => { throw new Error('Denne treneren tar ikke imot motstandsstyring'); },
            disconnect: () => gatt.disconnect(),
        };
    }

    const service = ftms;
    let features: Pick<MachineFeatures, 'targetPower'> = { targetPower: false };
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
    if (features.targetPower) {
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

    onLog?.(`Koblet til ${name} (FTMS${control ? ', ERG tilgjengelig' : ', bare lesing'})`);

    return {
        name,
        canControl: Boolean(control),
        range,
        async setTargetPower(watts) {
            if (!control) throw new Error('Denne treneren tar ikke imot målwatt');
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
    const timer = setInterval(() => {
        t += 1;
        const goal = target ?? 150 + 40 * Math.sin(t / 20);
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
        demo: true,
        async setTargetPower(watts) { target = watts; return watts; },
        disconnect() { clearInterval(timer); onDisconnect?.(); },
    };
}
