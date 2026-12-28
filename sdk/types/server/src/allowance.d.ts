/**
 * The free allowance: anonymous install tokens, daily caps per install, per network and for the
 * whole service, and what each ask cost from its real token usage. Web Crypto only, so it runs
 * wherever the handler runs.
 */
import type { CounterStore } from './store.js';
export declare const TOKEN_PREFIX = "openidiom1";
export declare const INSTALL_ID: RegExp;
/** US dollars per million tokens. A price per million tokens is also micro-dollars per token. */
export declare const PRICES: Record<string, {
    input: number;
    output: number;
}>;
/** Any other model is priced like the dearest one here, so the cap errs on the safe side. */
export declare const OTHER_PRICE: {
    input: number;
    output: number;
};
export declare function priceOf(model: string): {
    input: number;
    output: number;
};
/** What one call cost, in whole micro-dollars, rounded up. */
export declare function costMicros(model: string, usage: {
    input?: number;
    output?: number;
}): number;
export type AllowanceScope = 'install' | 'ip' | 'service';
export interface AllowanceState {
    remaining: number;
    /** Asks a day for one install. */
    limit: number;
    /** Next midnight UTC, ISO. */
    reset: string;
}
export type Admission = (AllowanceState & {
    ok: true;
}) | (AllowanceState & {
    ok: false;
    scope: AllowanceScope;
});
export interface AllowanceOptions {
    /** Signs install tokens. A long random string or 32 random bytes. Never logged. */
    secret: string | Uint8Array;
    store: CounterStore;
    /** Asks a day for one install. Default 20. */
    perInstall?: number;
    /** Asks a day from one network address. Default 60. */
    perIp?: number;
    /** Spending a day for the whole service, in US dollars. Default 5. */
    usdPerDay?: number;
    /** False is the kill switch: register and allowance plans answer 503. Default true. */
    enabled?: boolean;
    now?: () => Date;
}
export interface AllowanceService {
    readonly enabled: boolean;
    readonly perInstall: number;
    readonly perIp: number;
    readonly usdPerDay: number;
    /** A signed token for a valid install id, or null for an invalid one. Stores nothing. */
    register(install: string): Promise<string | null>;
    /** The install id the token was made for, or null when it does not verify. */
    verify(token: string): Promise<string | null>;
    /** Counts one ask when every cap has room; changes nothing when one is full. */
    admit(install: string, ip: string): Promise<Admission>;
    /** Gives back an ask that admit() counted and the model never answered. */
    refund(install: string, ip: string): Promise<void>;
    /** What is left today, without counting an ask. */
    peek(install: string, ip: string): Promise<AllowanceState>;
    /** Counts one spoken line: three for every ask a day, and no more once today's voice spending is at `usdCap`. */
    admitLine(install: string, ip: string, usdCap: number): Promise<boolean>;
    /** Adds what a spoken line cost. Kept apart from what asks cost, so a voice never uses up the answers. */
    chargeLine(micros: number): Promise<void>;
    /** Adds what an ask cost, in micro-dollars, to today's total. */
    charge(micros: number): Promise<void>;
    /** Next midnight UTC, ISO. */
    reset(): string;
}
/** True when the text has the shape of an install token, whether or not it verifies. */
export declare function isInstallToken(token: string): boolean;
export declare function createAllowance(opts: AllowanceOptions): AllowanceService;
