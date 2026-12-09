// Numbers for the end of a ride. Samples are one per second.

export interface Sample {
    power: number | null;
    heartRate: number | null;
    /** Seconds since the session started. Lets the FTP test look at the ramp only. */
    t: number;
}

export function average(values: (number | null)[]): number | null {
    const v = values.filter((x): x is number => x !== null);
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
}

/** Highest average over any run of `window` consecutive samples. Missing power counts as 0. */
export function bestAverage(values: (number | null)[], window: number): number | null {
    if (values.length < window) return null;
    let sum = 0;
    for (let i = 0; i < window; i++) sum += values[i] ?? 0;
    let best = sum;
    for (let i = window; i < values.length; i++) {
        sum += (values[i] ?? 0) - (values[i - window] ?? 0);
        if (sum > best) best = sum;
    }
    return Math.round(best / window);
}

/** Work in kilojoules: watts × seconds / 1000. */
export function kilojoules(values: (number | null)[]): number {
    return Math.round(values.reduce<number>((a, b) => a + (b ?? 0), 0) / 1000);
}

export interface Summary {
    seconds: number;
    avgPower: number | null;
    avgHeartRate: number | null;
    kj: number;
}

export function summarize(samples: Sample[]): Summary {
    return {
        seconds: samples.length,
        avgPower: average(samples.map((s) => s.power)),
        avgHeartRate: average(samples.map((s) => s.heartRate)),
        kj: kilojoules(samples.map((s) => s.power)),
    };
}
