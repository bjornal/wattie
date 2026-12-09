// Workouts are a list of steady blocks. Intensity is a fraction of FTP.

export interface Block {
    seconds: number;
    intensity: number;
    label: string;
    /** Part of the ramp in an FTP test (warm-up blocks are not). */
    ramp?: boolean;
}

export interface Session {
    id: string;
    name: string;
    description?: string;
    kind: 'workout' | 'ramp';
    blocks: Block[];
    custom?: boolean;
}

export interface Position {
    index: number;
    block: Block;
    intoBlock: number;
    left: number;
}

/** Settings for the simple interval builder. Durations in seconds, intensities in % of FTP. */
export interface IntervalPlan {
    name: string;
    warmupSeconds: number;
    reps: number;
    workSeconds: number;
    workPercent: number;
    restSeconds: number;
    restPercent: number;
    cooldownSeconds: number;
}

const MIN = 60;

/** A warm-up that steps up gently, so the screen colour changes too. */
function warmup(seconds: number): Block[] {
    if (seconds <= 0) return [];
    if (seconds < 6 * MIN) return [{ seconds, intensity: 0.5, label: 'Oppvarming' }];
    const first = Math.round((seconds * 0.6) / MIN) * MIN;
    return [
        { seconds: first, intensity: 0.5, label: 'Oppvarming' },
        { seconds: seconds - first, intensity: 0.62, label: 'Oppvarming' },
    ];
}

export function buildIntervals(plan: IntervalPlan): Block[] {
    const blocks: Block[] = [...warmup(plan.warmupSeconds)];
    for (let r = 1; r <= plan.reps; r++) {
        blocks.push({
            seconds: plan.workSeconds,
            intensity: plan.workPercent / 100,
            label: plan.reps > 1 ? `Drag ${r} av ${plan.reps}` : 'Drag',
        });
        if (r < plan.reps && plan.restSeconds > 0) {
            blocks.push({ seconds: plan.restSeconds, intensity: plan.restPercent / 100, label: 'Hvile' });
        }
    }
    if (plan.cooldownSeconds > 0) {
        blocks.push({ seconds: plan.cooldownSeconds, intensity: 0.45, label: 'Nedtråkk' });
    }
    return blocks;
}

export function sessionFromPlan(plan: IntervalPlan, id: string, custom = true): Session {
    return { id, name: plan.name.trim() || 'Min økt', kind: 'workout', blocks: buildIntervals(plan), custom };
}

const preset = (id: string, description: string, plan: IntervalPlan): Session =>
    ({ ...sessionFromPlan(plan, id, false), description });

export const PRESETS: Session[] = [
    {
        id: 'grunn-45',
        name: 'Grunntrening 45 min',
        description: 'Rolig og jevnt. Bygger grunnform, og er bra første økt tilbake.',
        kind: 'workout',
        blocks: [
            ...warmup(10 * MIN),
            { seconds: 30 * MIN, intensity: 0.68, label: 'Jevnt' },
            { seconds: 5 * MIN, intensity: 0.45, label: 'Nedtråkk' },
        ],
    },
    preset('tempo-2x15', 'To lange drag i tempo. Behagelig hardt, du kan snakke i korte setninger.', {
        name: 'Tempo 2 × 15 min', warmupSeconds: 10 * MIN, reps: 2, workSeconds: 15 * MIN, workPercent: 82,
        restSeconds: 5 * MIN, restPercent: 55, cooldownSeconds: 10 * MIN,
    }),
    preset('sweetspot-3x10', 'Like under terskel. Mye utbytte for tida du bruker.', {
        name: 'Sweet spot 3 × 10 min', warmupSeconds: 10 * MIN, reps: 3, workSeconds: 10 * MIN, workPercent: 90,
        restSeconds: 4 * MIN, restPercent: 55, cooldownSeconds: 8 * MIN,
    }),
    preset('terskel-4x6', 'Rundt FTP. Hardt, men du skal klare alle fire.', {
        name: 'Terskel 4 × 6 min', warmupSeconds: 12 * MIN, reps: 4, workSeconds: 6 * MIN, workPercent: 100,
        restSeconds: 3 * MIN, restPercent: 50, cooldownSeconds: 8 * MIN,
    }),
    preset('vo2-5x3', 'Korte, harde drag over terskel. Lik hvile som drag.', {
        name: 'VO2 maks 5 × 3 min', warmupSeconds: 12 * MIN, reps: 5, workSeconds: 3 * MIN, workPercent: 115,
        restSeconds: 3 * MIN, restPercent: 50, cooldownSeconds: 8 * MIN,
    }),
];

// ---------- FTP test ----------

export const RAMP = {
    warmupSeconds: 5 * MIN,
    warmupIntensity: 0.45,
    startIntensity: 0.5,
    stepIntensity: 0.06, // per minute, of the FTP you start from
    stepSeconds: 60,
    steps: 30,           // more than anyone can finish
    resultFactor: 0.75,  // FTP = 75 % of best 1-minute power
};

/** Ramp test: warm up, then +6 % of current FTP every minute until you can't hold it. */
export function rampTest(): Session {
    const blocks: Block[] = [{ seconds: RAMP.warmupSeconds, intensity: RAMP.warmupIntensity, label: 'Oppvarming' }];
    for (let s = 0; s < RAMP.steps; s++) {
        blocks.push({
            seconds: RAMP.stepSeconds,
            intensity: RAMP.startIntensity + s * RAMP.stepIntensity,
            label: `Trinn ${s + 1}`,
            ramp: true,
        });
    }
    return {
        id: 'ftp-ramp',
        name: 'FTP-test (rampe)',
        description: '5 min oppvarming, så øker watten hvert minutt til du ikke klarer mer. Tar 15 til 25 minutter.',
        kind: 'ramp',
        blocks,
    };
}

export function rampResult(bestMinuteWatts: number): number {
    return Math.round((bestMinuteWatts * RAMP.resultFactor) / 5) * 5;
}

// ---------- colours, zones, time ----------

// Colour stops by intensity. The whole ride screen takes this colour,
// so the hue alone tells you how hard you should be going.
// Lightness stays high enough for dark text to read on every stop.
const STOPS = [
    { at: 0.40, l: 0.80, c: 0.08, h: 200 }, // very easy: pale blue-green
    { at: 0.60, l: 0.79, c: 0.15, h: 155 }, // endurance: green
    { at: 0.80, l: 0.84, c: 0.16, h: 105 }, // tempo: yellow-green
    { at: 0.95, l: 0.85, c: 0.16, h: 85 },  // sweet spot: yellow
    { at: 1.05, l: 0.76, c: 0.17, h: 55 },  // threshold: orange
    { at: 1.20, l: 0.68, c: 0.20, h: 30 },  // VO2: red-orange
    { at: 1.50, l: 0.62, c: 0.22, h: 18 },  // anaerobic: red
];

export function intensityColor(intensity: number): string {
    const x = Math.min(STOPS[STOPS.length - 1].at, Math.max(STOPS[0].at, intensity));
    let i = 0;
    while (i < STOPS.length - 2 && x > STOPS[i + 1].at) i++;
    const a = STOPS[i];
    const b = STOPS[i + 1];
    const t = (x - a.at) / (b.at - a.at);
    const mix = (p: number, q: number) => p + (q - p) * t;
    return `oklch(${mix(a.l, b.l).toFixed(3)} ${mix(a.c, b.c).toFixed(3)} ${mix(a.h, b.h).toFixed(1)})`;
}

// Coggan power zones.
export function zoneName(intensity: number): string {
    if (intensity < 0.56) return 'Restitusjon';
    if (intensity < 0.76) return 'Utholdenhet';
    if (intensity < 0.91) return 'Tempo';
    if (intensity < 1.06) return 'Terskel';
    if (intensity < 1.21) return 'VO2 maks';
    return 'Anaerob';
}

export function totalSeconds(session: Session): number {
    return session.blocks.reduce((sum, b) => sum + b.seconds, 0);
}

/** Where are we, given seconds ridden since the start? Null when finished. */
export function positionAt(session: Session, elapsed: number): Position | null {
    let start = 0;
    for (let index = 0; index < session.blocks.length; index++) {
        const block = session.blocks[index];
        if (elapsed < start + block.seconds) {
            return { index, block, intoBlock: elapsed - start, left: start + block.seconds - elapsed };
        }
        start += block.seconds;
    }
    return null;
}

export function formatClock(seconds: number): string {
    const s = Math.max(0, Math.ceil(seconds));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
}

/** "45 min" or "1 t 5 min", for lists. */
export function formatMinutes(seconds: number): string {
    const m = Math.round(seconds / 60);
    return m >= 60 ? `${Math.floor(m / 60)} t${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
}

/** Reads "3", "3:30" or "0:45" as seconds. Returns null if it can't. */
export function parseDuration(text: string): number | null {
    const t = text.trim().replace(',', '.');
    const colon = /^(\d{1,3}):([0-5]?\d)$/.exec(t);
    if (colon) return Number(colon[1]) * 60 + Number(colon[2]);
    if (/^\d{1,3}(\.\d+)?$/.test(t)) return Math.round(Number(t) * 60);
    return null;
}

export function durationText(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return s ? `${m}:${String(s).padStart(2, '0')}` : String(m);
}
