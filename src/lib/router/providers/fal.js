/**
 * FalProvider — real BYOK adapter for Fal.ai queue API (`queue.fal.run`).
 *
 * Supports image generation (`image.t2i`, `image.i2i`) and video workflows
 * (`video.t2v`, `video.i2v`, `video.lipsync`). `video.v2v` and `file.upload`
 * fail explicitly so the router can surface unsupported tasks or fall back cleanly.
 */

const FAL_QUEUE_BASE = 'https://queue.fal.run';

const DEFAULT_MODELS = {
    'image.t2i': 'fal-ai/flux-pro/v1.1',
    'image.i2i': 'fal-ai/flux/dev/image-to-image',
    'video.t2v': 'fal-ai/kling-video/v2/master/text-to-video',
    'video.i2v': 'fal-ai/kling-video/v2/master/image-to-video',
    'video.lipsync': 'fal-ai/sync-lipsync',
};

const AR_DIMENSIONS = {
    '1:1': { width: 1024, height: 1024, imageSize: 'square_hd' },
    '16:9': { width: 1344, height: 768, imageSize: 'landscape_16_9' },
    '9:16': { width: 768, height: 1344, imageSize: 'portrait_16_9' },
    '4:3': { width: 1152, height: 896, imageSize: 'landscape_4_3' },
    '3:4': { width: 896, height: 1152, imageSize: 'portrait_4_3' },
    '21:9': { width: 1536, height: 640, imageSize: { width: 1536, height: 640 } },
};

function defaultSleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function readStoredKey() {
    try {
        if (typeof globalThis.window !== 'undefined' && globalThis.window.__FAL_KEY__) {
            return globalThis.window.__FAL_KEY__;
        }
    } catch {
        // ignore non-browser env
    }
    try {
        if (typeof globalThis.localStorage !== 'undefined') {
            return globalThis.localStorage.getItem('fal_key') || '';
        }
    } catch {
        // ignore storage errors
    }
    if (typeof process !== 'undefined' && process.env?.FAL_KEY) {
        return process.env.FAL_KEY;
    }
    return '';
}

function resolveModel(params, taskClass) {
    const requested = params?.model;
    if (typeof requested === 'string' && requested.includes('/')) {
        return requested;
    }
    return DEFAULT_MODELS[taskClass] || DEFAULT_MODELS['image.t2i'];
}

function extractMediaUrl(data) {
    if (!data || typeof data !== 'object') return null;
    if (Array.isArray(data.images) && data.images[0]?.url) return data.images[0].url;
    if (data.image?.url) return data.image.url;
    if (data.video?.url) return data.video.url;
    if (Array.isArray(data.outputs) && data.outputs[0]) {
        return typeof data.outputs[0] === 'string' ? data.outputs[0] : data.outputs[0]?.url || null;
    }
    if (typeof data.url === 'string') return data.url;
    return null;
}

export class FalProvider {
    constructor(options = {}) {
        this.id = 'fal';
        this.label = 'Fal.ai';
        this.options = options;
        this.fetchFn = options.fetchFn || ((...args) => fetch(...args));
        this.sleepFn = options.sleepFn || defaultSleep;
        this.pollIntervalMs = options.pollIntervalMs ?? 1500;
        this.maxPollAttempts = options.maxPollAttempts ?? 120;
    }

    getKey() {
        const key = (this.options.apiKey || readStoredKey() || '').trim();
        if (!key) {
            throw new Error('Fal.ai API key missing. Add it in Settings (localStorage.fal_key).');
        }
        return key;
    }

    async _requestJson(url, { method = 'GET', body, key }) {
        const res = await this.fetchFn(url, {
            method,
            headers: {
                Authorization: `Key ${key}`,
                'Content-Type': 'application/json',
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
        if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Fal.ai request failed: ${res.status} ${res.statusText} — ${errText.slice(0, 200)}`);
        }
        return res.json();
    }

    async _runQueueModel(modelId, input, onRequestId) {
        const key = this.getKey();
        const submitUrl = `${FAL_QUEUE_BASE}/${modelId}`;
        const submitted = await this._requestJson(submitUrl, {
            method: 'POST',
            body: input,
            key,
        });

        const directUrl = extractMediaUrl(submitted);
        if (directUrl && !submitted.request_id) {
            return { url: directUrl, outputs: [directUrl], raw: submitted, model: modelId, provider: this.id };
        }

        const requestId = submitted.request_id;
        if (!requestId) {
            throw new Error(`Fal.ai did not return request_id or media output for ${modelId}.`);
        }
        if (typeof onRequestId === 'function') onRequestId(requestId);

        const statusUrl = submitted.status_url || `${submitUrl}/requests/${requestId}/status`;
        const responseUrl = submitted.response_url || `${submitUrl}/requests/${requestId}`;

        for (let attempt = 0; attempt < this.maxPollAttempts; attempt++) {
            const status = await this._requestJson(statusUrl, { key });
            const state = String(status?.status || '').toUpperCase();
            if (state === 'COMPLETED') {
                const payload = await this._requestJson(responseUrl, { key });
                const result = payload?.response || payload;
                const url = extractMediaUrl(result);
                if (!url) {
                    throw new Error(`Fal.ai completed ${modelId} (${requestId}) without an image or video URL.`);
                }
                const outputs = Array.isArray(result.images)
                    ? result.images.map((item) => item?.url).filter(Boolean)
                    : [url];
                return { url, outputs: outputs.length ? outputs : [url], raw: result, model: modelId, provider: this.id, request_id: requestId };
            }
            if (state === 'FAILED' || state === 'ERROR' || state === 'CANCELED') {
                throw new Error(`Fal.ai job ${requestId} ${state.toLowerCase()}: ${status?.error || 'unknown error'}`);
            }
            await this.sleepFn(this.pollIntervalMs);
        }

        throw new Error(`Fal.ai job ${requestId} timed out after ${this.maxPollAttempts} attempts.`);
    }

    async generateImage(params = {}) {
        const prompt = String(params.prompt || '').trim();
        if (!prompt) throw new Error('Fal.ai generateImage: prompt is required.');
        const modelId = resolveModel(params, 'image.t2i');
        const arConfig = AR_DIMENSIONS[params.aspect_ratio] || AR_DIMENSIONS['1:1'];
        const input = {
            prompt,
            image_size: arConfig.imageSize,
            num_images: params.num_images || 1,
        };
        if (params.seed !== undefined && params.seed !== -1) input.seed = params.seed;
        if (params.image_url) {
            input.image_url = params.image_url;
            input.strength = params.strength ?? 0.65;
        }
        return this._runQueueModel(modelId, input, params.onRequestId);
    }

    async generateI2I(params = {}) {
        const imageUrl = params.image_url || params.images_list?.[0];
        if (!imageUrl) throw new Error('Fal.ai generateI2I: image_url or images_list is required.');
        const prompt = String(params.prompt || '').trim();
        if (!prompt) throw new Error('Fal.ai generateI2I: prompt is required.');
        const modelId = resolveModel(params, 'image.i2i');
        const input = {
            prompt,
            image_url: imageUrl,
            strength: params.strength ?? 0.75,
        };
        if (params.seed !== undefined && params.seed !== -1) input.seed = params.seed;
        return this._runQueueModel(modelId, input, params.onRequestId);
    }

    async generateVideo(params = {}) {
        const prompt = String(params.prompt || '').trim();
        if (!prompt && !params.image_url) {
            throw new Error('Fal.ai generateVideo: prompt or image_url is required.');
        }
        const taskClass = params.image_url ? 'video.i2v' : 'video.t2v';
        const modelId = resolveModel(params, taskClass);
        const input = {
            prompt,
            ...(params.image_url ? { image_url: params.image_url } : {}),
            ...(params.aspect_ratio ? { aspect_ratio: params.aspect_ratio } : {}),
            ...(params.duration ? { duration: String(params.duration) } : {}),
        };
        return this._runQueueModel(modelId, input, params.onRequestId);
    }

    async generateI2V(params = {}) {
        if (!params?.image_url) throw new Error('Fal.ai generateI2V: image_url is required.');
        return this.generateVideo({ ...params, model: params.model || DEFAULT_MODELS['video.i2v'] });
    }

    async processV2V() {
        throw new Error('[fal] video.v2v is not supported by FalProvider. Route video.v2v to muapi.');
    }

    async processLipSync(params = {}) {
        const videoUrl = params?.video_url || params?.image_url;
        const audioUrl = params?.audio_url;
        if (!videoUrl || !audioUrl) {
            throw new Error('Fal.ai processLipSync: video_url and audio_url are required.');
        }
        const modelId = resolveModel(params, 'video.lipsync');
        return this._runQueueModel(modelId, { video_url: videoUrl, audio_url: audioUrl }, params.onRequestId);
    }

    async uploadFile() {
        throw new Error('[fal] uploadFile is not implemented in client-side BYOK FalProvider. Router falls back to muapi.');
    }

    getDimensionsFromAR(ar) {
        const dims = AR_DIMENSIONS[ar] || AR_DIMENSIONS['1:1'];
        return { width: dims.width, height: dims.height };
    }
}
