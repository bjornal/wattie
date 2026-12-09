// Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    parseIndoorBikeData, parseMachineFeature, parseControlResponse,
    encodeTargetPower, parseCyclingPower, parseHeartRate, parsePowerRange,
    encodeWahooErg, serviceName, parseSpinDownWindow, parseSpinDownStatus, SPIN_DOWN,
} from '../src/ftms.ts';

test('spin-down: commands, speed window and status', () => {
    assert.deepEqual([...SPIN_DOWN.start], [0x13, 0x01]);
    assert.deepEqual([...SPIN_DOWN.cancel], [0x13, 0x02]);
    // trainer answers [0x80, 0x13, 0x01, low 2800 = 28.00 km/h, high 3200 = 32.00 km/h]
    const r = parseControlResponse(view([0x80, 0x13, 0x01, 0xf0, 0x0a, 0x80, 0x0c]))!;
    assert.equal(r.ok, true);
    assert.deepEqual(r.data, [0xf0, 0x0a, 0x80, 0x0c]);
    assert.deepEqual(parseSpinDownWindow(r.data), { lowKmh: 28, highKmh: 32 });
    assert.equal(parseSpinDownWindow([]), null);
    assert.equal(parseSpinDownStatus(view([0x14, 0x04])), 'stop-pedalling');
    assert.equal(parseSpinDownStatus(view([0x14, 0x02])), 'success');
    assert.equal(parseSpinDownStatus(view([0x14, 0x03])), 'error');
    assert.equal(parseSpinDownStatus(view([0x05, 0x00])), null);
});

test('machine feature: spin-down support', () => {
    // target setting bit 15
    assert.equal(parseMachineFeature(view([0, 0, 0, 0, 0x00, 0x80, 0, 0])).spinDown, true);
    assert.equal(parseMachineFeature(view([0, 0, 0, 0, 0x08, 0x00, 0, 0])).spinDown, false);
});

test('wahoo erg command', () => {
    assert.deepEqual([...encodeWahooErg(250)], [0x42, 0xfa, 0x00]);
    assert.deepEqual([...encodeWahooErg(1000)], [0x42, 0xe8, 0x03]);
    assert.deepEqual([...encodeWahooErg(-5)], [0x42, 0, 0]);
});

test('service names for the log', () => {
    assert.equal(serviceName('00001826-0000-1000-8000-00805f9b34fb'), 'FTMS');
    assert.equal(serviceName('a026ee0b-0a7d-4ab3-97fa-f1500f9feb8b'), 'Wahoo (a026ee0b)');
    assert.equal(serviceName('0000fe59-0000-1000-8000-00805f9b34fb'), '0xfe59');
});

const view = (bytes: number[]) => new DataView(new Uint8Array(bytes).buffer);

test('indoor bike data: speed, cadence and power', () => {
    // flags 0x0044: speed present (bit0 = 0), cadence (bit2), power (bit6)
    // speed 3250 = 32.50 km/h, cadence 180 = 90 rpm, power 245 W
    const d = parseIndoorBikeData(view([0x44, 0x00, 0xb2, 0x0c, 0xb4, 0x00, 0xf5, 0x00]));
    assert.deepEqual(d, { speedKmh: 32.5, cadence: 90, power: 245 });
});

test('indoor bike data: skips fields we do not use', () => {
    // flags: avg speed (bit1), cadence (bit2), distance (bit4), power (bit6), energy (bit8), heart rate (bit9)
    const flags = 0x0002 | 0x0004 | 0x0010 | 0x0040 | 0x0100 | 0x0200;
    const bytes = [
        flags & 0xff, flags >> 8,
        0x10, 0x27,             // speed 100.00 km/h
        0x00, 0x00,             // avg speed
        0xa0, 0x00,             // cadence 80 rpm
        0x10, 0x27, 0x00,       // distance 10000 m
        0x2c, 0x01,             // power 300 W
        0, 0, 0, 0, 0,          // energy
        0x96,                   // heart rate 150
    ];
    assert.deepEqual(parseIndoorBikeData(view(bytes)), {
        speedKmh: 100, cadence: 80, distanceM: 10000, power: 300, heartRate: 150,
    });
});

test('indoor bike data: more-data flag means no speed', () => {
    assert.deepEqual(parseIndoorBikeData(view([0x41, 0x00, 0x64, 0x00])), { power: 100 });
});

test('machine feature: target power support', () => {
    const f = parseMachineFeature(view([0x02, 0x40, 0, 0, 0x08, 0x20, 0, 0]));
    assert.equal(f.cadence, true);
    assert.equal(f.power, true);
    assert.equal(f.targetPower, true);
    assert.equal(f.simulation, true);
});

test('power range', () => {
    assert.deepEqual(parsePowerRange(view([0x00, 0x00, 0xd0, 0x07, 0x01, 0x00])), { min: 0, max: 2000, step: 1 });
});

test('control point response', () => {
    assert.deepEqual(parseControlResponse(view([0x80, 0x05, 0x01])), { op: 5, ok: true, result: 'ok', data: [] });
    assert.equal(parseControlResponse(view([0x80, 0x00, 0x05])).result, 'styring ikke tillatt');
    assert.equal(parseControlResponse(view([0x05, 0x00, 0x01])), null);
});

test('encode target power', () => {
    assert.deepEqual([...encodeTargetPower(250)], [0x05, 0xfa, 0x00]);
    assert.deepEqual([...encodeTargetPower(1000)], [0x05, 0xe8, 0x03]);
});

test('cycling power with crank data gives cadence', () => {
    // flags 0x20 (crank data), power 200, revs 10, time 1024 (1 s)
    const first = parseCyclingPower(view([0x20, 0x00, 0xc8, 0x00, 0x0a, 0x00, 0x00, 0x04]), null);
    assert.equal(first.power, 200);
    assert.equal(first.cadence, undefined);
    // 1.5 revs is impossible; use 1 rev in 0.667 s => 90 rpm (683/1024 s)
    const second = parseCyclingPower(view([0x20, 0x00, 0xc8, 0x00, 0x0b, 0x00, 0xab, 0x06]), first.crank);
    assert.equal(second.cadence, 90);
});

test('cycling power handles counter wrap-around', () => {
    const prev = { revs: 0xffff, time: 0xff00 };
    const d = parseCyclingPower(view([0x20, 0x00, 0x64, 0x00, 0x00, 0x00, 0xab, 0x01]), prev);
    assert.equal(d.cadence, 90);
});

test('heart rate 8 and 16 bit', () => {
    assert.equal(parseHeartRate(view([0x00, 0x8c])), 140);
    assert.equal(parseHeartRate(view([0x01, 0x2c, 0x01])), 300);
});

import {
    PRESETS, buildIntervals, rampTest, rampResult, positionAt, totalSeconds,
    intensityColor, formatClock, formatMinutes, zoneName, parseDuration, durationText,
} from '../src/session.ts';
import { average, bestAverage, kilojoules, summarize } from '../src/stats.ts';

test('five presets, each with warm-up and cool-down', () => {
    assert.equal(PRESETS.length, 5);
    for (const p of PRESETS) {
        assert.equal(p.blocks[0].label, 'Oppvarming');
        assert.equal(p.blocks.at(-1)!.label, 'Nedtråkk');
        const min = totalSeconds(p) / 60;
        assert.ok(min >= 40 && min <= 65, `${p.name} is ${min} min`);
    }
});

test('interval builder', () => {
    const blocks = buildIntervals({
        name: 'x', warmupSeconds: 600, reps: 3, workSeconds: 180, workPercent: 110,
        restSeconds: 120, restPercent: 50, cooldownSeconds: 300,
    });
    // warm-up in two steps, 3 drag, 2 hvile (none after the last), cool-down
    assert.deepEqual(blocks.map((b) => b.label),
        ['Oppvarming', 'Oppvarming', 'Drag 1 av 3', 'Hvile', 'Drag 2 av 3', 'Hvile', 'Drag 3 av 3', 'Nedtråkk']);
    assert.equal(blocks[2].intensity, 1.1);
    assert.equal(blocks.reduce((a, b) => a + b.seconds, 0), 600 + 3 * 180 + 2 * 120 + 300);
});

test('interval builder without warm-up, rest or cool-down', () => {
    const blocks = buildIntervals({
        name: 'x', warmupSeconds: 0, reps: 1, workSeconds: 1200, workPercent: 95,
        restSeconds: 0, restPercent: 50, cooldownSeconds: 0,
    });
    assert.deepEqual(blocks, [{ seconds: 1200, intensity: 0.95, label: 'Drag' }]);
});

test('ramp test', () => {
    const s = rampTest();
    assert.equal(s.kind, 'ramp');
    assert.equal(s.blocks[0].ramp, undefined);
    assert.equal(s.blocks[1].intensity, 0.5);
    assert.ok(Math.abs(s.blocks[2].intensity - 0.56) < 1e-9);
    assert.equal(rampResult(300), 225);
    assert.equal(rampResult(311), 235);
});

test('session position', () => {
    const s = PRESETS[0];
    assert.equal(positionAt(s, 0)!.index, 0);
    const p = positionAt(s, 610)!;
    assert.equal(p.block.label, 'Jevnt');
    assert.equal(positionAt(s, totalSeconds(s)), null);
});

test('durations', () => {
    assert.equal(parseDuration('3'), 180);
    assert.equal(parseDuration('3:30'), 210);
    assert.equal(parseDuration('0:45'), 45);
    assert.equal(parseDuration('1,5'), 90);
    assert.equal(parseDuration('abc'), null);
    assert.equal(parseDuration('3:75'), null);
    assert.equal(durationText(210), '3:30');
    assert.equal(durationText(600), '10');
    assert.equal(formatMinutes(2700), '45 min');
    assert.equal(formatMinutes(3900), '1 t 5 min');
});

test('colours and labels', () => {
    assert.match(intensityColor(0.5), /^oklch\(/);
    assert.equal(intensityColor(0.1), intensityColor(0.4));
    assert.equal(formatClock(65), '1:05');
    assert.equal(formatClock(3725), '1:02:05');
    assert.equal(zoneName(1.0), 'Terskel');
});

test('stats', () => {
    assert.equal(average([100, null, 200]), 150);
    assert.equal(average([null]), null);
    assert.equal(bestAverage([100, 100, 300, 300, 100], 2), 300);
    assert.equal(bestAverage([100, null, 100], 3), 67);
    assert.equal(bestAverage([100], 2), null);
    assert.equal(kilojoules(Array(3600).fill(200)), 720);
    const sum = summarize([{ t: 0, power: 100, heartRate: 120 }, { t: 1, power: 200, heartRate: null }]);
    assert.deepEqual(sum, { seconds: 2, avgPower: 150, avgHeartRate: 120, kj: 0 });
});
