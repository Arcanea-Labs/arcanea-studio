/**
 * ReplicateProvider — real BYOK adapter for Replicate REST API (`api.replicate.com/v1`).
 *
 * Supports `image.t2i`, `image.i2i`, `video.t2v`, `video.i2v`, and `file.upload`.
 * `video.v2v` and `video.lipsync` fail closed with clear capability errors.
 */

const REPLICATE_API_BASE = 'https://api.replicate.com/v1';

const DEFAULT_MODELS = {
    'image.t2i': 'black-forest-labs/flux-1.1-pro',
    'image.i2i': 'black-forest-labs/flux-dev',
    'video.t2v': 'wan-video/wan-2.1-t2v-480p',
    'video.i2v': 'wan-video/wan-2.1-i2v-480p',
};

const AR_DIMENSIONS = {
    '1:1': { width: 1024, height: 1024 },
    '16:9': { width: 1344, height: 768 },
    '9:16': { width: 768, height: 1344 },
    '4:3': { width: 1152, height: 896 },
    '3:4': { width: 896, height: 1152 },
    '21:9': { width: 1536, height: 640 },
};

function defaultSleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function readStoredKey() {
    try {
        if (typeof globalThis.window !== 'undefined' && globalThis.window.__REPLICATE_KEY__) {
            return globalThis.window.__REPLICATE_KEY__;
        }
    } catch {
        // ignore non-browser env
    }
    try {
        if (typeof globalThis.localStorage !== 'undefined') {
            return globalThis.localStorage.getItem('replicate_key') || '';
        }
    } catch {
        // ignore storage errors
    }
    if (typeof process !== 'undefined' && process.env?.REPLICATE_API_TOKEN) {
        return process.env.REPLICATE_API_TOKEN;
    }
    return '';
}

function resolveModelRef(params, taskClass) {
    const requested = params?.model;
    if (typeof requested === 'string' && requested.includes('/')) {
        return requested;
    }
    return DEFAULT_MODELS[taskClass] || DEFAULT_MODELS['image.t2i'];
}

function extractOutputUrls(output) {
    if (!output) return [];
    if (typeof output === 'string') return [output];
    if (Array.isArray(output)) {
        return output
            .map((item) => (typeof item === 'string' ? item : item?.url || null))
            .filter(Boolean);
    }
    if (typeof output === 'object' && typeof output.url === 'string') {
        return [output.url];
    }
    return [];
}

export class ReplicateProvider {
    constructor(options = {}) {
        this.id = 'replicate';
        this.label = 'Replicate';
        this.options = options;
        this.fetchFn = options.fetchFn || ((...args) => fetch(...args));
        this.sleepFn = options.sleepFn || defaultSleep;
        this.pollIntervalMs = options.pollIntervalMs ?? 1500;
        this.maxPollAttempts = options.maxPollAttempts ?? 120;
    }

    getKey() {
        const key = (this.options.apiKey || readStoredKey() || '').trim();
        if (!key) {
            throw new Error('Replicate API token missing. Add it in Settings (localStorage.replicate_key).');
        }
        return key;
    }

    async _requestJson(url, { method = 'GET', body, headers = {}, key }) {
        const res = await this.fetchFn(url, {
            method,
            headers: {
                Authorization: `Bearer ${key}`,
                'Content-Type': 'application/json',
                ...headers,
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Replicate request failed: ${res.status} ${res.statusText} — ${errText.slice(0, 200)}`);
        }
        return res.json();
    }

    async _runPrediction(modelRef, input, onRequestId) {
        const key = this.getKey();
        const colonIdx = modelRef.indexOf(':');
        let endpoint;
        let payload;

        if (colonIdx !== -1) {
            const version = modelRef.slice(colonIdx + 1);
            endpoint = `${REPLICATE_API_BASE}/predictions`;
            payload = { version, input };
        } else {
            endpoint = `${REPLICATE_API_BASE}/models/${modelRef}/predictions`;
            payload = { input };
        }

        let prediction = await this._requestJson(endpoint, {
            method: 'POST',
            body: payload,
            headers: { Prefer: 'wait=15' },
            key,
        });

        if (prediction?.id && typeof onRequestId === 'function') {
            onRequestId(prediction.id);
        }

        const pollUrl = prediction?.urls?.get || (prediction?.id ? `${REPLICATE_API_BASE}/predictions/${prediction.id}` : null);
        for (let attempt = 0; attempt < this.maxPollAttempts; attempt++) {
            const status = String(prediction?.status || '').toLowerCase();
            if (status === 'succeeded') {
                const outputs = extractOutputUrls(prediction.output);
                if (!outputs.length) {
                    throw new Error(`Replicate prediction ${prediction.id || modelRef} succeeded without an output URL.`);
                }
                return {
                    url: outputs[0],
                    outputs,
                    raw: prediction,
                    model: modelRef,
                    provider: this.id,
                    request_id: prediction.id,
                };
            }
            if (status === 'failed' || status === 'canceled') {
                throw new Error(`Replicate prediction ${prediction.id || ''} ${status}: ${prediction?.error || 'unknown error'}`);
            }
            if (!pollUrl) {
                throw new Error(`Replicate prediction did not return a poll URL for ${modelRef}.`);
            }
            await this.sleepFn(this.pollIntervalMs);
            prediction = await this._requestJson(pollUrl, { key });
        }

        throw new Error(`Replicate prediction ${prediction?.id || modelRef} timed out after ${this.maxPollAttempts} attempts.`);
    }

    async generateImage(params = {}) {
        const prompt = String(params.prompt || '').trim();
        if (!prompt) throw new Error('Replicate generateImage: prompt is required.');
        const modelRef = resolveModelRef(params, 'image.t2i');
        const input = {
            prompt,
            ...(params.aspect_ratio ? { aspect_ratio: params.aspect_ratio } : {}),
            ...(params.seed !== undefined && params.seed !== -1 ? { seed: params.seed } : {}),
            ...(params.image_url ? { image: params.image_url, prompt_strength: params.strength ?? 0.65 } : {}),
        };
        return this._runPrediction(modelRef, input, params.onRequestId);
    }

    async generateI2I(params = {}) {
        const image = params.image_url || params.images_list?.[0];
        if (!image) throw new Error('Replicate generateI2I: image_url or images_list is required.');
        const prompt = String(params.prompt || '').trim();
        if (!prompt) throw new Error('Replicate generateI2I: prompt is required.');
        const modelRef = resolveModelRef(params, 'image.i2i');
        const input = {
            prompt,
            image,
            prompt_strength: params.strength ?? 0.75,
            ...(params.seed !== undefined && params.seed !== -1 ? { seed: params.seed } : {}),
        };
        return this._runPrediction(modelRef, input, params.onRequestId);
    }

    async generateVideo(params = {}) {
        const prompt = String(params.prompt || '').trim();
        if (!prompt && !params.image_url) {
            throw new Error('Replicate generateVideo: prompt or image_url is required.');
        }
        const taskClass = params.image_url ? 'video.i2v' : 'video.t2v';
        const modelRef = resolveModelRef(params, taskClass);
        const input = {
            prompt,
            ...(params.image_url ? { image: params.image_url } : {}),
            ...(params.aspect_ratio ? { aspect_ratio: params.aspect_ratio } : {}),
        };
        return this._runPrediction(modelRef, input, params.onRequestId);
    }

    async generateI2V(params = {}) {
        if (!params?.image_url) throw new Error('Replicate generateI2V: image_url is required.');
        return this.generateVideo({ ...params, model: params.model || DEFAULT_MODELS['video.i2v'] });
    }

    async processV2V() {
        throw new Error('[replicate] video.v2v is not supported by ReplicateProvider. Route video.v2v to muapi.');
    }

    async processLipSync() {
        throw new Error('[replicate] video.lipsync is not supported by ReplicateProvider. Route video.lipsync to muapi or fal.');
    }

    async uploadFile(file) {
        if (!file) throw new Error('Replicate uploadFile: file is required.');
        const key = this.getKey();
        const formData = new FormData();
        formData.append('content', file);
        const res = await this.fetchFn(`${REPLICATE_API_BASE}/files`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${key}`,
            },
            body: formData,
        });
        if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Replicate upload failed: ${res.status} ${res.statusText} — ${errText.slice(0, 200)}`);
        }
        const data = await res.json();
        const url = data?.urls?.get || data?.url;
        if (!url) throw new Error('Replicate upload succeeded without returning a file URL.');
        return url;
    }

    getDimensionsFromAR(ar) {
        return AR_DIMENSIONS[ar] || AR_DIMENSIONS['1:1'];
    }
}
