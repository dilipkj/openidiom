/** One TinyASR v10 model per worker, one streaming session per press or hands-free turn. */
export type Request = {
    type: 'load';
    model: string;
    lang: string;
    hints?: string;
} | {
    type: 'start' | 'finish' | 'abort';
    id: number;
} | {
    type: 'audio';
    id: number;
    samples: Float32Array;
};
export type Reply = {
    type: 'ready';
} | {
    type: 'error';
} | {
    type: 'result';
    id: number;
    final: string;
    partial: string;
    joined?: boolean;
} | {
    type: 'end';
    id: number;
};
