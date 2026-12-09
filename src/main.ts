import './style.css';
import { bluetoothAvailable, connectTrainer, connectHeartRate, connectDemoTrainer } from './devices.ts';
import type { Trainer, HeartRateStrap, Handlers } from './devices.ts';
import type { Reading, SpinDownWindow, SpinDownStatus } from './ftms.ts';
import {
    PRESETS, RAMP, rampTest, rampResult, sessionFromPlan, intensityColor, zoneName,
    totalSeconds, positionAt, formatClock, formatMinutes, parseDuration, durationText,
} from './session.ts';
import type { Session, IntervalPlan } from './session.ts';
import { bestAverage, summarize } from './stats.ts';
import type { Sample, Summary } from './stats.ts';

// ---------- small DOM helpers ----------
const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
    const el = document.getElementById(id);
    if (!el) throw new Error(`Mangler element #${id}`);
    return el as T;
};
const setText = (el: HTMLElement, text: string) => { if (el.textContent !== text) el.textContent = text; };
const show = (v: number | null | undefined, digits = 0) =>
    (v === null || v === undefined ? '–' : v.toFixed(digits).replace('.', ','));
function make<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]) {
    const el = Object.assign(document.createElement(tag), props);
    el.append(...children);
    return el;
}

// ---------- settings kept in this browser ----------
function stored<T>(key: string, fallback: T): T {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v) as T; } catch { return fallback; }
}
function store(key: string, value: unknown) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}

const DEFAULT_PLAN: IntervalPlan = {
    name: '', warmupSeconds: 10 * 60, reps: 5, workSeconds: 3 * 60, workPercent: 105,
    restSeconds: 2 * 60, restPercent: 50, cooldownSeconds: 8 * 60,
};

function loadCustom(): Session[] {
    const list = stored<unknown>('sessions', []);
    if (!Array.isArray(list)) return [];
    return list.filter((s): s is Session =>
        s && typeof s.id === 'string' && typeof s.name === 'string' && Array.isArray(s.blocks) && s.blocks.length > 0);
}

// ---------- state ----------
const state = {
    ftp: stored('ftp', 200),
    freeWatts: stored('freeWatts', 150),
    sound: stored('sound', true),
    custom: loadCustom(),
    lastSummary: stored<(Summary & { name: string }) | null>('lastSummary', null),
    confirmDelete: '' as string,

    trainer: null as Trainer | null,
    heart: null as HeartRateStrap | null,
    busy: '' as '' | 'trainer' | 'heart' | 'demo',
    messages: [] as { at: string; text: string }[],
    live: { power: null, cadence: null, speedKmh: null, heartRate: null } as Record<'power' | 'cadence' | 'speedKmh' | 'heartRate', number | null>,
    powerSamples: [] as number[],

    view: 'setup' as 'setup' | 'ride' | 'calibrate',
    cal: null as null | {
        phase: 'starting' | 'speed-up' | 'coast' | 'success' | 'error';
        window: SpinDownWindow | null;
        message: string;
        startedAt: number;
    },
    plan: null as Session | null,  // null = free ride
    elapsed: 0,                    // seconds ridden
    running: false,
    bias: 1,                       // +/- 5 % steps on top of the plan
    freeTarget: null as number | null,
    finished: false,
    ergStatus: '',
    samples: [] as Sample[],       // one per second while running
    testResult: null as { ftp: number; best: number } | null,
    testTooShort: false,
    lowCadenceSince: null as number | null,
};

const canBluetooth = bluetoothAvailable();

// ---------- derived values ----------
const power3s = () => {
    const s = state.powerSamples;
    return s.length ? Math.round(s.reduce((a, b) => a + b, 0) / s.length) : null;
};
const position = () => (state.plan ? positionAt(state.plan, state.elapsed) : null);
const isRamp = () => state.plan?.kind === 'ramp';
const nextBlock = () => {
    const p = position();
    return p && state.plan ? state.plan.blocks[p.index + 1] ?? null : null;
};
const watts = (intensity: number) => Math.round(state.ftp * intensity * state.bias);
const targetWatts = (): number | null => {
    if (state.plan) {
        const p = position();
        return p ? watts(p.block.intensity) : null;
    }
    return state.freeTarget;
};
const intensity = () => {
    const p = position();
    if (state.plan && p) return p.block.intensity * state.bias;
    if (state.freeTarget) return state.freeTarget / state.ftp;
    const p3 = power3s();
    return p3 !== null ? p3 / state.ftp : 0.4;
};

// ---------- logging ----------
function log(text: string) {
    state.messages = [{ at: new Date().toLocaleTimeString('nb-NO'), text }, ...state.messages].slice(0, 8);
    renderLog();
}

// ---------- devices ----------
function onData(d: Reading, fromStrap = false) {
    if (d.power !== undefined) {
        state.live.power = d.power;
        state.powerSamples.push(d.power);
        if (state.powerSamples.length > 3) state.powerSamples.shift();
    }
    if (d.cadence !== undefined) state.live.cadence = d.cadence;
    if (d.speedKmh !== undefined) state.live.speedKmh = d.speedKmh;
    // A chest strap wins over heart rate the trainer passes through.
    if (d.heartRate !== undefined && (!state.heart || fromStrap)) state.live.heartRate = d.heartRate;
    renderLive();
}

async function attach(kind: 'trainer' | 'demo' | 'heart', showAll = false) {
    state.busy = kind;
    renderDevices();
    try {
        if (kind === 'heart') {
            state.heart?.disconnect();
            state.heart = await connectHeartRate({
                onData: (d) => onData(d, true),
                onLog: log,
                onDisconnect: () => { log('Pulsbeltet koblet fra'); state.heart = null; renderDevices(); },
            });
        } else {
            state.trainer?.disconnect();
            const handlers: Handlers = {
                onData: (d) => onData(d),
                onLog: log,
                onDisconnect: () => { log('Treneren koblet fra'); state.trainer = null; renderAll(); },
            };
            state.trainer = kind === 'demo' ? connectDemoTrainer(handlers) : await connectTrainer(handlers, showAll);
        }
    } catch (err) {
        // Closing the browser's device picker is not an error worth showing.
        if ((err as Error)?.name !== 'NotFoundError') log((err as Error)?.message ?? String(err));
    } finally {
        state.busy = '';
        renderAll();
    }
}

// ---------- the ride ----------
let ticker: number | undefined;
let lastTick = 0;

function tick() {
    const now = performance.now();
    if (state.running) {
        const before = position()?.left ?? 0;
        state.elapsed += (now - lastTick) / 1000;
        record();
        if (state.plan) {
            const left = position()?.left;
            if (left !== undefined && Math.ceil(left) !== Math.ceil(before) && Math.ceil(left) <= 3) beep(660, 0.08);
            if (!position()) finish();
            else if (isRamp()) watchRampEnd(now);
        }
    }
    lastTick = now;
    renderRide();
}

// One sample per whole second ridden.
function record() {
    while (state.samples.length < Math.floor(state.elapsed)) {
        state.samples.push({ t: state.samples.length, power: state.live.power, heartRate: state.live.heartRate });
    }
}

// In the ramp, the test ends by itself when you stop pedalling for 5 seconds.
function watchRampEnd(now: number) {
    const p = position();
    if (!p?.block.ramp || state.live.cadence === null) { state.lowCadenceSince = null; return; }
    if (state.live.cadence < 40) {
        state.lowCadenceSince ??= now;
        if (now - state.lowCadenceSince > 5000) finish();
    } else {
        state.lowCadenceSince = null;
    }
}

function startRide(session: Session | null) {
    Object.assign(state, {
        plan: session, elapsed: 0, bias: 1, freeTarget: session ? null : state.freeWatts,
        finished: false, running: false, view: 'ride', ergStatus: '', samples: [],
        testResult: null, testTooShort: false, lowCadenceSince: null,
    });
    if (session) fillStrip($('ride-strip'), session.kind === 'ramp' ? { ...session, blocks: session.blocks.slice(0, 22) } : session);
    lastSent = null;
    pendingWatts = null;
    lastTick = performance.now();
    clearInterval(ticker);
    ticker = window.setInterval(tick, 200);
    keepAwake();
    window.scrollTo(0, 0);
    renderAll();
}

function togglePause() {
    if (state.finished) return;
    state.running = !state.running;
    lastTick = performance.now();
    renderRide();
}

function skip() {
    const p = position();
    if (!p || p.block.ramp) return;
    state.elapsed += p.left + 0.001;
    record();
    if (!position()) finish();
    renderRide();
}

function finish() {
    if (state.finished) return;
    state.running = false;
    state.finished = true;
    beep(520, 0.25);
    if (isRamp()) {
        const rampPower = state.samples.filter((s) => s.t >= RAMP.warmupSeconds).map((s) => s.power);
        const best = bestAverage(rampPower, 60);
        state.testResult = best ? { ftp: rampResult(best), best } : null;
        state.testTooShort = !best;
    }
    // Ease the trainer off so you don't stay stuck at the last target.
    clearTimeout(sendTimer);
    const easy = Math.round(state.ftp * 0.4);
    state.trainer?.setTargetPower(easy).then((w) => { state.ergStatus = `ERG ${w} W`; }).catch(() => {});
    renderRide();
}

function endRide() {
    clearInterval(ticker);
    record();
    if (state.samples.length >= 60) {
        state.lastSummary = { ...summarize(state.samples), name: state.plan?.name ?? 'Fri tur' };
        store('lastSummary', state.lastSummary);
    }
    state.running = false;
    state.view = 'setup';
    releaseAwake();
    state.trainer?.setTargetPower(Math.round(state.ftp * 0.4)).catch(() => {});
    renderAll();
}

function nudge(step: number) {
    if (state.finished) return;
    if (state.plan) state.bias = Math.round(Math.min(1.5, Math.max(0.5, state.bias + step)) * 100) / 100;
    else state.freeTarget = Math.max(50, (state.freeTarget ?? state.freeWatts) + Math.round(step * 200));
    renderRide();
}

function useTestResult() {
    if (!state.testResult) return;
    state.ftp = state.testResult.ftp;
    store('ftp', state.ftp);
    $<HTMLInputElement>('ftp').value = String(state.ftp);
    log(`FTP satt til ${state.ftp} W fra testen`);
    endRide();
}

// Send the target to the trainer when it changes, at most every 400 ms.
let sendTimer: number | undefined;
let lastSent: number | null = null;     // what the trainer last accepted
let pendingWatts: number | null = null; // what is waiting to be sent
function sendTarget() {
    const w = targetWatts();
    const trainer = state.trainer;
    if (!trainer?.canControl || state.view !== 'ride' || !w || state.finished) return;
    if (w === lastSent || w === pendingWatts) return;
    clearTimeout(sendTimer);
    pendingWatts = w;
    sendTimer = window.setTimeout(async () => {
        try {
            const sent = await trainer.setTargetPower(w);
            lastSent = w;
            if (!state.finished) state.ergStatus = `ERG ${sent} W`;
        } catch (err) {
            state.ergStatus = 'ERG av';
            log((err as Error).message);
        } finally {
            if (pendingWatts === w) pendingWatts = null;
        }
        renderRide();
    }, 400);
}

// ---------- spin-down calibration ----------
let calTimeout: number | undefined;
let calTicker: number | undefined;

async function startCalibration() {
    const spin = state.trainer?.spinDown;
    if (!spin) return;
    state.view = 'calibrate';
    state.cal = { phase: 'starting', window: null, message: '', startedAt: performance.now() };
    keepAwake();
    clearInterval(calTicker);
    calTicker = window.setInterval(renderCalibrate, 250);
    renderAll();
    clearTimeout(calTimeout);
    calTimeout = window.setTimeout(() => calFail('Treneren ga ikke beskjed innen to minutter. Prøv igjen.'), 120_000);
    try {
        const win = await spin.start(onSpinStatus);
        if (state.cal?.phase === 'starting') {
            state.cal.phase = 'speed-up';
            state.cal.window = win;
        }
        log(`Kalibrering startet${win ? `: tråkk opp til over ${show(win.highKmh, 1)} km/t` : ''}`);
    } catch (err) {
        calFail(`Treneren ville ikke starte kalibreringen: ${(err as Error).message}`);
    }
    renderCalibrate();
}

function onSpinStatus(status: SpinDownStatus) {
    const cal = state.cal;
    if (!cal) return;
    if (status === 'stop-pedalling') { cal.phase = 'coast'; beep(880, 0.4); }
    if (status === 'success') {
        cal.phase = 'success';
        clearTimeout(calTimeout);
        beep(660, 0.15);
        log('Kalibreringen er ferdig');
    }
    if (status === 'error') calFail('Treneren meldte feil. Tråkk jevnt opp forbi fartsmålet, og slutt helt å tråkke når den sier fra.');
    renderCalibrate();
}

function calFail(message: string) {
    if (!state.cal || state.cal.phase === 'success') return;
    state.cal.phase = 'error';
    state.cal.message = message;
    clearTimeout(calTimeout);
    log(`Kalibrering feilet: ${message}`);
    renderCalibrate();
}

async function leaveCalibration(cancel: boolean) {
    clearTimeout(calTimeout);
    clearInterval(calTicker);
    if (cancel && state.cal && !['success', 'error'].includes(state.cal.phase)) {
        await state.trainer?.spinDown?.cancel();
        log('Kalibrering avbrutt');
    }
    state.cal = null;
    state.view = 'setup';
    releaseAwake();
    renderAll();
}

// ---------- small comforts ----------
let audio: AudioContext | null = null;
function beep(freq: number, seconds: number) {
    if (!state.sound) return;
    try {
        audio ??= new AudioContext();
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.15, audio.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + seconds);
        osc.connect(gain).connect(audio.destination);
        osc.start();
        osc.stop(audio.currentTime + seconds);
    } catch { /* no audio */ }
}

let wakeLock: WakeLockSentinel | null = null;
async function keepAwake() {
    try { wakeLock = (await navigator.wakeLock?.request('screen')) ?? null; } catch { /* not allowed */ }
}
function releaseAwake() { wakeLock?.release().catch(() => {}); wakeLock = null; }
// The browser drops the wake lock when the tab is hidden; take it again on return.
document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.view === 'ride') keepAwake();
});

function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.();
}

// ---------- interval builder ----------
const builder = $<HTMLFormElement>('builder');
const field = (name: string) => builder.elements.namedItem(name) as HTMLInputElement;

function fillBuilder(plan: IntervalPlan) {
    field('name').value = plan.name;
    field('reps').value = String(plan.reps);
    field('work').value = durationText(plan.workSeconds);
    field('workPercent').value = String(plan.workPercent);
    field('rest').value = durationText(plan.restSeconds);
    field('restPercent').value = String(plan.restPercent);
    field('warmup').value = String(Math.round(plan.warmupSeconds / 60));
    field('cooldown').value = String(Math.round(plan.cooldownSeconds / 60));
}

/** Reads the form. Returns the plan, or a message saying what to fix. */
function readBuilder(): { plan: IntervalPlan } | { error: string } {
    const num = (name: string) => Number(field(name).value);
    const reps = Math.round(num('reps'));
    const work = parseDuration(field('work').value);
    const rest = field('rest').value.trim() === '' ? 0 : parseDuration(field('rest').value);
    const workPercent = Math.round(num('workPercent'));
    const restPercent = Math.round(num('restPercent'));
    const warmup = Math.round(num('warmup'));
    const cooldown = Math.round(num('cooldown'));

    if (!(reps >= 1 && reps <= 30)) return { error: 'Antall drag må være mellom 1 og 30.' };
    if (!work || work < 10) return { error: 'Skriv draglengden som minutter (3) eller minutter og sekunder (0:30).' };
    if (rest === null) return { error: 'Skriv hvilelengden som minutter (2) eller minutter og sekunder (1:30).' };
    if (!(workPercent >= 30 && workPercent <= 200)) return { error: 'Dragintensiteten må være mellom 30 og 200 % av FTP.' };
    if (!(restPercent >= 30 && restPercent <= 100)) return { error: 'Hvileintensiteten må være mellom 30 og 100 % av FTP.' };
    if (!(warmup >= 0 && warmup <= 60) || !(cooldown >= 0 && cooldown <= 60)) return { error: 'Oppvarming og nedtråkk må være mellom 0 og 60 minutter.' };

    return {
        plan: {
            name: field('name').value.trim() || `${reps} × ${durationText(work)} min`,
            reps, workSeconds: work, workPercent, restSeconds: rest, restPercent,
            warmupSeconds: warmup * 60, cooldownSeconds: cooldown * 60,
        },
    };
}

function renderBuilder() {
    for (const el of builder.querySelectorAll<HTMLElement>('[data-watts]')) {
        const pct = Number(field(el.dataset.watts!).value);
        setText(el, pct > 0 ? `= ${Math.round((state.ftp * pct) / 100)} W` : '');
    }
    const read = readBuilder();
    const summary = $('builder-summary');
    const save = $<HTMLButtonElement>('builder-save');
    const start = $<HTMLButtonElement>('builder-start');
    if ('error' in read) {
        $('builder-strip').replaceChildren();
        summary.classList.add('warn');
        setText(summary, read.error);
        save.disabled = start.disabled = true;
        return;
    }
    const session = sessionFromPlan(read.plan, 'preview');
    fillStrip($('builder-strip'), session);
    summary.classList.remove('warn');
    setText(summary, `${read.plan.name}: ${formatMinutes(totalSeconds(session))} totalt.`);
    save.disabled = start.disabled = false;
}

// Remember what you typed, so the form is the same next time.
builder.addEventListener('input', () => {
    renderBuilder();
    const read = readBuilder();
    if ('plan' in read) store('builderPlan', { ...read.plan, name: field('name').value.trim() });
});
builder.addEventListener('submit', (e) => {
    e.preventDefault();
    const read = readBuilder();
    if (!('plan' in read)) return;
    const session = sessionFromPlan(read.plan, `egen-${Date.now()}`);
    state.custom = [...state.custom, session];
    store('sessions', state.custom);
    log(`Lagret «${session.name}»`);
    renderSessions();
    $('sessions').scrollIntoView({ behavior: 'smooth', block: 'start' });
});
$('builder-start').addEventListener('click', () => {
    const read = readBuilder();
    if ('plan' in read) startRide(sessionFromPlan(read.plan, 'uten-navn', false));
});

// ---------- rendering ----------
function fillStrip(el: HTMLElement, session: Session) {
    const total = totalSeconds(session);
    el.replaceChildren(...session.blocks.map((b) => {
        const i = document.createElement('i');
        i.style.flexGrow = String(b.seconds / total);
        i.style.background = intensityColor(b.intensity);
        return i;
    }));
}

function sessionCard(session: Session): HTMLElement {
    const strip = make('span', { className: 'strip' });
    strip.setAttribute('aria-hidden', 'true');
    fillStrip(strip, session.kind === 'ramp' ? { ...session, blocks: session.blocks.slice(0, 22) } : session);
    const duration = session.kind === 'ramp' ? '15–25 min' : formatMinutes(totalSeconds(session));
    const card = make('button', { type: 'button', className: 'ride-choice' },
        strip,
        make('strong', {}, session.name, make('span', { className: 'duration' }, duration)),
        ...(session.description ? [make('span', {}, session.description)] : []),
    );
    card.addEventListener('click', () => startRide(session));

    if (!session.custom) return card;
    const confirming = state.confirmDelete === session.id;
    const del = make('button', { type: 'button', className: 'quiet delete' }, confirming ? 'Trykk igjen for å slette' : 'Slett');
    del.addEventListener('click', () => {
        if (state.confirmDelete !== session.id) { state.confirmDelete = session.id; renderSessions(); return; }
        state.custom = state.custom.filter((s) => s.id !== session.id);
        state.confirmDelete = '';
        store('sessions', state.custom);
        renderSessions();
    });
    return make('div', { className: 'session-item' }, card, del);
}

function renderSessions() {
    const list = $('session-list');
    const items: HTMLElement[] = PRESETS.map(sessionCard);
    if (state.custom.length) items.push(make('h3', {}, 'Dine økter'), ...state.custom.map(sessionCard));
    list.replaceChildren(...items);
    $('test-slot').replaceChildren(sessionCard(rampTest()));
}

function renderLive() {
    const values: Record<string, string> = {
        power: show(state.live.power),
        power3s: show(power3s()),
        cadence: show(state.live.cadence),
        speed: show(state.live.speedKmh, 1),
        heartRate: show(state.live.heartRate),
    };
    document.querySelectorAll<HTMLElement>('[data-live]').forEach((el) => setText(el, values[el.dataset.live!]));
    if (state.view === 'ride' && !state.finished) renderPowerBar(targetWatts());
}

function renderDevices() {
    const { trainer, heart, busy } = state;
    $('no-bluetooth').hidden = canBluetooth;

    setText($('trainer-status'), trainer
        ? `${trainer.name}, ${trainer.canControl ? 'motstandsstyring på' : 'bare watt'}`
        : 'Ikke tilkoblet');
    const ct = $<HTMLButtonElement>('connect-trainer');
    ct.disabled = !canBluetooth || !!busy;
    setText(ct, busy === 'trainer' ? 'Kobler til…' : trainer && !trainer.demo ? 'Koble til på nytt' : 'Koble til trener');
    $<HTMLButtonElement>('connect-demo').disabled = !!busy;
    $<HTMLButtonElement>('connect-all').disabled = !canBluetooth || !!busy;

    setText($('heart-status'), heart ? heart.name : 'Ikke tilkoblet (valgfritt)');
    const ch = $<HTMLButtonElement>('connect-heart');
    ch.disabled = !canBluetooth || !!busy;
    setText(ch, busy === 'heart' ? 'Kobler til…' : heart ? 'Koble til på nytt' : 'Koble til pulsbelte');

    $('readout').hidden = !trainer;

    $('calibrate-row').hidden = !trainer;
    const calBtn = $<HTMLButtonElement>('cal-start');
    calBtn.hidden = !trainer?.spinDown;
    let calText = '';
    if (trainer?.spinDown) calText = 'Varm opp 10 minutter først. Ta den hver gang du har pumpet dekket.';
    else if (trainer?.control === 'wahoo') calText = 'Treneren styres med Wahoos egen styring, og den kan ikke kalibreres herfra. Koble fra, kalibrer i Wahoo-appen, og koble til igjen.';
    else if (trainer) calText = 'Treneren kan ikke kalibreres fra Wattie. Bruk produsentens app: koble fra her først.';
    setText($('calibrate-text'), calText);
}

function renderLog() {
    $('log').hidden = state.messages.length === 0;
    $('log-list').replaceChildren(...state.messages.map((m) =>
        make('li', {}, make('time', {}, m.at), ` ${m.text}`)));
}

function renderLast() {
    const s = state.lastSummary;
    $('last').hidden = !s;
    if (!s) return;
    const item = (label: string, value: string) => make('div', {}, make('dt', {}, label), make('dd', {}, value));
    $('last-numbers').replaceChildren(
        item(s.name, formatClock(s.seconds)),
        item('Snittwatt', `${show(s.avgPower)} W`),
        item('Snittpuls', `${show(s.avgHeartRate)} bpm`),
        item('Arbeid', `${s.kj} kJ`),
    );
}

function renderSetup() {
    renderDevices();
    renderLog();
    renderLast();
    renderSessions();
    renderBuilder();
}

function renderRide() {
    if (state.view !== 'ride') return;
    const ride = $('ride');
    const { plan, finished, bias } = state;
    const ramp = isRamp();
    const p = position();
    const next = nextBlock();
    const level = intensity();

    ride.style.setProperty('--screen', intensityColor(finished ? 0.45 : level));
    ride.style.setProperty('--next', next && !finished ? intensityColor(next.intensity * bias) : intensityColor(finished ? 0.45 : level));

    // The next block's colour rises from the bottom over the last 10 seconds.
    const handover = p && next && state.running ? Math.max(0, Math.min(1, (10 - p.left) / 10)) : 0;
    $('handover').style.transform = `scaleY(${handover})`;

    $('track').hidden = !plan;
    if (plan) {
        const shown = ramp ? totalSeconds({ ...plan, blocks: plan.blocks.slice(0, 22) }) : totalSeconds(plan);
        $('track-marker').style.left = `${Math.min(100, (state.elapsed / shown) * 100)}%`;
    }

    // Header
    let label = 'Fri tur';
    let zone = '';
    if (finished) label = ramp ? 'Testen er ferdig' : 'Ferdig. Bra jobba.';
    else if (plan && p) {
        label = p.block.label;
        const z = zoneName(level);
        if (z !== label) zone = z;
    } else if (state.freeTarget) zone = zoneName(level);
    setText($('zone-label'), label);
    setText($('zone-name'), zone);

    const total = plan && !ramp ? ` av ${formatClock(totalSeconds(plan))}` : '';
    setText($('meta-elapsed'), `${formatClock(state.elapsed)}${total}`);
    setText($('meta-bias'), bias !== 1 ? `${bias > 1 ? '+' : ''}${Math.round((bias - 1) * 100)} %` : '');
    setText($('meta-erg'), state.trainer
        ? state.ergStatus || (state.trainer.canControl ? 'ERG klar' : 'Ingen ERG')
        : 'Ingen trener');

    // Hero
    const clock = $('clock');
    const hold = $('hold');
    if (finished && ramp) {
        if (state.testResult) {
            setText(clock, String(state.testResult.ftp));
            setText(hold, `watt er din nye FTP. Det er 75 % av beste minutt, som var ${state.testResult.best} W.`);
        } else {
            setText(clock, '–');
            setText(hold, 'Testen var for kort til å gi et resultat. Kom deg forbi oppvarmingen neste gang.');
        }
    } else if (finished) {
        const s = summarize(state.samples);
        setText(clock, formatClock(state.elapsed));
        setText(hold, `Snitt ${show(s.avgPower)} W, ${s.kj} kJ${s.avgHeartRate ? `, puls ${s.avgHeartRate}` : ''}`);
    } else if (plan && p) {
        setText(clock, formatClock(p.left));
        setText(hold, '');
    } else {
        // Free ride: the clock shows time ridden, the bar shows the watts.
        setText(clock, formatClock(state.elapsed));
        setText(hold, '');
    }
    renderPowerBar(finished ? null : targetWatts());

    // Controls
    const play = $<HTMLButtonElement>('play');
    play.hidden = finished;
    setText(play, state.running ? 'Pause' : state.elapsed > 0 ? 'Fortsett' : 'Start');

    const useFtp = $<HTMLButtonElement>('use-ftp');
    useFtp.hidden = !(finished && state.testResult);
    if (state.testResult) setText(useFtp, `Bruk ${state.testResult.ftp} W som FTP`);

    $('stop-test').hidden = !(ramp && !finished && p?.block.ramp);

    const minus = $<HTMLButtonElement>('minus');
    const plus = $<HTMLButtonElement>('plus');
    minus.hidden = plus.hidden = finished || ramp;
    setText(minus, plan ? '−5 %' : '−10 W');
    setText(plus, plan ? '+5 %' : '+10 W');
    minus.setAttribute('aria-label', plan ? 'Lettere med 5 prosent' : 'Ned 10 watt');
    plus.setAttribute('aria-label', plan ? 'Hardere med 5 prosent' : 'Opp 10 watt');

    const skipBtn = $<HTMLButtonElement>('skip');
    skipBtn.hidden = !plan || finished || !!p?.block.ramp;

    setText($('end'), finished ? 'Tilbake' : 'Avslutt');

    let nextText = '';
    if (next && !finished) {
        nextText = ramp && next.ramp
            ? `Neste: ${next.label}, ${watts(next.intensity)} W`
            : `Neste: ${next.label.toLowerCase()}, ${formatClock(next.seconds)} på ${watts(next.intensity)} W`;
    }
    setText($('next'), nextText);

    sendTarget();
}

function renderCalibrate() {
    const cal = state.cal;
    if (state.view !== 'calibrate' || !cal) return;
    const view = $('calibrate');
    const win = cal.window;
    const speed = state.live.speedKmh;

    const colour = { starting: 0.5, 'speed-up': 1.05, coast: 0.4, success: 0.7, error: 1.4 }[cal.phase];
    view.style.setProperty('--screen', intensityColor(colour));

    const title: Record<typeof cal.phase, string> = {
        starting: 'Gjør klar…',
        'speed-up': win ? `Tråkk opp over ${show(win.highKmh, 0)} km/t` : 'Tråkk opp i fart',
        coast: 'Slutt å tråkke!',
        success: 'Ferdig kalibrert',
        error: 'Kalibreringen feilet',
    };
    const text: Record<typeof cal.phase, string> = {
        starting: 'Venter på at treneren skal svare.',
        'speed-up': 'Hold farten der til treneren sier at du skal slutte å tråkke.',
        coast: 'Bena i ro. La hjulet trille helt ut av seg selv.',
        success: 'Treneren har målt hjulet og dekket på nytt. Wattallene stemmer bedre nå.',
        error: cal.message,
    };
    setText($('cal-title'), title[cal.phase]);
    setText($('cal-text'), text[cal.phase]);
    setText($('cal-elapsed'), formatClock((performance.now() - cal.startedAt) / 1000));

    const showSpeed = cal.phase === 'speed-up' || cal.phase === 'coast';
    $('cal-speed-wrap').hidden = !showSpeed;
    if (showSpeed) {
        // Scale so the high speed sits at 80 % of the bar, like the power bar.
        const high = win?.highKmh ?? 35;
        const pos = speed === null ? 0 : Math.min(100, (speed / high) * 80);
        $('cal-fill').style.width = `${pos}%`;
        setText($('cal-target-label'), `${show(high, 0)} km/t`);
        $('calibrate').querySelector('.cal-bar')!.classList.toggle('is-reached', speed !== null && speed >= high);
    }

    const done = cal.phase === 'success' || cal.phase === 'error';
    $('cal-cancel').hidden = done;
    $('cal-done').hidden = !done;
    $('cal-again').hidden = cal.phase !== 'error';
}

// The bar: target sits at 80 % of its length, so there is room to show going over.
const TARGET_AT = 80;
function renderPowerBar(target: number | null) {
    const bar = $('power-bar');
    $('hold').hidden = target !== null;
    bar.hidden = target === null;
    if (target === null) return;

    const now = power3s();
    const pos = now === null ? 0 : Math.min(100, (now / target) * TARGET_AT);
    const over = now !== null && now > target * 1.03;
    const wayOver = now !== null && now > target * 1.1;

    $('pb-fill').style.width = `${Math.min(pos, TARGET_AT)}%`;
    const overEl = $('pb-over');
    overEl.style.width = `${Math.max(0, pos - TARGET_AT)}%`;
    bar.classList.toggle('is-over', over);
    bar.classList.toggle('is-way-over', wayOver);

    setText($('pb-target'), `${target} W`);
    const nowEl = $('pb-now');
    setText(nowEl, now === null ? '– W' : `${now} W`);
    // Keep the number inside the fill when there is room, otherwise just after it.
    nowEl.classList.toggle('outside', pos < 22);
    nowEl.style.left = `${pos}%`;

    bar.setAttribute('aria-valuemax', String(Math.round(target / (TARGET_AT / 100))));
    bar.setAttribute('aria-valuenow', String(now ?? 0));
    bar.setAttribute('aria-valuetext', now === null ? `Mål ${target} watt, ingen måling` : `${now} av ${target} watt`);
}

function renderAll() {
    $('setup').hidden = state.view !== 'setup';
    $('ride').hidden = state.view !== 'ride';
    $('calibrate').hidden = state.view !== 'calibrate';
    renderCalibrate();
    if (state.view === 'setup') renderSetup();
    renderLive();
    renderRide();
}

// ---------- wiring ----------
function numberInput(id: string, key: 'ftp' | 'freeWatts', min: number, max: number, after?: () => void) {
    const input = $<HTMLInputElement>(id);
    input.value = String(state[key]);
    input.addEventListener('change', () => {
        const v = Math.round(Number(input.value));
        if (v >= min && v <= max) { state[key] = v; store(key, v); after?.(); }
        else input.value = String(state[key]);
    });
}
numberInput('ftp', 'ftp', 50, 600, renderBuilder);
numberInput('free-watts', 'freeWatts', 50, 1000);

const soundInput = $<HTMLInputElement>('sound');
soundInput.checked = state.sound;
soundInput.addEventListener('change', () => { state.sound = soundInput.checked; store('sound', state.sound); });

$('connect-trainer').addEventListener('click', () => attach('trainer'));
$('connect-demo').addEventListener('click', () => attach('demo'));
$('connect-all').addEventListener('click', () => attach('trainer', true));
$('connect-heart').addEventListener('click', () => attach('heart'));
$('start-free').addEventListener('click', () => {
    $<HTMLInputElement>('free-watts').dispatchEvent(new Event('change'));
    startRide(null);
});

$('cal-start').addEventListener('click', startCalibration);
$('cal-cancel').addEventListener('click', () => leaveCalibration(true));
$('cal-done').addEventListener('click', () => leaveCalibration(false));
$('cal-again').addEventListener('click', () => { leaveCalibration(false).then(startCalibration); });
$('disconnect-trainer').addEventListener('click', () => {
    const t = state.trainer;
    state.trainer = null;
    t?.disconnect();
    log('Koblet fra treneren');
    renderAll();
});

$('play').addEventListener('click', togglePause);
$('use-ftp').addEventListener('click', useTestResult);
$('stop-test').addEventListener('click', finish);
$('minus').addEventListener('click', () => nudge(-0.05));
$('plus').addEventListener('click', () => nudge(0.05));
$('skip').addEventListener('click', skip);
$('fullscreen').addEventListener('click', toggleFullscreen);
$('end').addEventListener('click', endRide);

window.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement;
    if (state.view !== 'ride' || target.closest?.('input')) return;
    // Space on a focused button already clicks that button.
    if (e.code === 'Space' && !target.closest?.('button')) { e.preventDefault(); togglePause(); }
    if (isRamp()) return;
    if (e.code === 'ArrowUp') nudge(0.05);
    if (e.code === 'ArrowDown') nudge(-0.05);
    if (e.code === 'ArrowRight') skip();
});

// ---------- installable app ----------
// Chrome fires this when the app can be installed. We show our own button instead of the mini bar.
interface BeforeInstallPromptEvent extends Event {
    prompt(): Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
let installPrompt: BeforeInstallPromptEvent | null = null;
window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt = e as BeforeInstallPromptEvent;
    $('install').hidden = false;
});
window.addEventListener('appinstalled', () => { installPrompt = null; $('install').hidden = true; log('Installert som app'); });
$('install').addEventListener('click', async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    await installPrompt.userChoice;
    installPrompt = null;
    $('install').hidden = true;
});

if ('serviceWorker' in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register('./sw.js').catch((err) => log(`Fikk ikke slått på frakoblet modus: ${(err as Error).message}`));
}

fillBuilder({ ...DEFAULT_PLAN, ...stored<Partial<IntervalPlan> | null>('builderPlan', null) });
renderAll();
