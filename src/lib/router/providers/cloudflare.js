/**
 * CloudflareWorkersAIProvider — adapter for Cloudflare Workers AI REST API
 * (`https://api.cloudflare.com/client/v4/accounts/<accountId>/ai/run/<model>`).
 *
 * Designed for direct Workers AI startup-credit execution with zero external API spend.
 * Handles both JSON (`{ success, result: { image } }`) and raw binary (`image/*`) responses.
 */

export const DEFAULT_CLOUDFLARE_IMAGE_MODEL = '@cf/black-forest-labs/flux-1-schnell';

export const CLOUDFLARE_IMAGE_MODELS = [
    '@cf/black-forest-labs/flux-1-schnell',
    '@cf/black-forest-labs/flux-2-dev',
    '@cf/black-forest-labs/flux-2-klein-9b',
    '@cf/black-forest-labs/flux-2-klein-4b',
    '@cf/leonardo/lucid-origin',
    '@cf/leonardo/phoenix-1.0',
];

const AR_DIMENSIONS = {
    '1:1': { width: 1024, height: 1024 },
    '16:9': { width: 1344, height: 768 },
    '9:16': { width: 768, height: 1344 },
    '4:3': { width: 1152, height: 896 },
    '3:4': { width: 896, height: 1152 },
    '21:9': { width: 1536, height: 640 },
};

function readStorage(key) {
    try {
        if (typeof globalThis.localStorage !== 'undefined') {
            return globalThis.localStorage.getItem(key) || '';
        }
    } catch {
        // ignore non-browser storage errors
    }
    return '';
}

function readWindowProp(prop) {
    try {
        if (typeof globalThis.window !== 'undefined' && globalThis.window[prop]) {
            return globalThis.window[prop];
        }
    } catch {
        // ignore non-browser env
    }
    return '';
}

function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') {
        return Buffer.from(bytes).toString('base64');
    }
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
}

function sniffMimeFromBase64(b64, fallback = 'image/png') {
    if (b64.startsWith('/9j/')) return 'image/jpeg';
    if (b64.startsWith('iVBOR')) return 'image/png';
    if (b64.startsWith('UklGR')) return 'image/webp';
    return fallback;
}

function sniffMimeFromBytes(bytes, headerType) {
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
    if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) return 'image/webp';
    if (headerType && headerType.startsWith('image/')) return headerType.split(';')[0].trim();
    return 'image/png';
}

function resolveModel(params, fallback = DEFAULT_CLOUDFLARE_IMAGE_MODEL) {
    const requested = params?.model;
    if (typeof requested === 'string' && requested.startsWith('@cf/')) {
        return requested;
    }
    return fallback;
}

export class CloudflareWorkersAIProvider {
    constructor(options = {}) {
        this.id = 'cloudflare';
        this.label = 'Cloudflare Workers AI';
        this.options = options;
        this.fetchFn = options.fetchFn || ((...args) => fetch(...args));
    }

    getCredentials() {
        const accountId = (
            this.options.accountId ||
            readWindowProp('__CLOUDFLARE_ACCOUNT_ID__') ||
            readStorage('cloudflare_account_id') ||
            (typeof process !== 'undefined' ? process.env?.CLOUDFLARE_ACCOUNT_ID : '') ||
            ''
        ).trim();

        const apiToken = (
            this.options.apiToken ||
            readWindowProp('__CLOUDFLARE_API_TOKEN__') ||
            readStorage('cloudflare_api_token') ||
            (typeof process !== 'undefined' ? process.env?.CLOUDFLARE_API_TOKEN : '') ||
            ''
        ).trim();

        const proxyUrl = (
            this.options.proxyUrl ||
            readWindowProp('__CLOUDFLARE_PROXY_URL__') ||
            readStorage('cloudflare_proxy_url') ||
            ''
        ).trim();

        if (!proxyUrl && (!accountId || !apiToken)) {
            throw new Error(
                'Cloudflare Workers AI credentials missing. Add Account ID (cloudflare_account_id) and API Token (cloudflare_api_token) in Settings, or configure a worker proxy URL.',
            );
        }
        return { accountId, apiToken, proxyUrl };
    }

    _buildEndpoint(modelId, creds) {
        if (creds.proxyUrl) {
            return `${creds.proxyUrl.replace(/\/$/, '')}/${modelId}`;
        }
        return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(creds.accountId)}/ai/run/${modelId}`;
    }

    async _parseImageResponse(res, modelId) {
        const contentType = (res.headers.get('content-type') || '').toLowerCase();

        if (contentType.includes('application/json')) {
            const data = await res.json();
            if (data?.success === false) {
                const detail = data?.errors?.map((e) => e.message).filter(Boolean).join('; ') || 'API returned success=false';
                throw new Error(`Cloudflare Workers AI failed for ${modelId}: ${detail}`);
            }
            const rawImage = data?.result?.image || data?.image;
            if (!rawImage || typeof rawImage !== 'string') {
                throw new Error(`Cloudflare Workers AI (${modelId}) returned JSON without result.image.`);
            }
            const url = rawImage.startsWith('data:')
                ? rawImage
                : `data:${sniffMimeFromBase64(rawImage)};base64,${rawImage}`;
            return { url, outputs: [url], raw: data, model: modelId, provider: this.id };
        }

        const buffer = await res.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        if (bytes.byteLength === 0) {
            throw new Error(`Cloudflare Workers AI (${modelId}) returned an empty image body.`);
        }
        const mime = sniffMimeFromBytes(bytes, contentType);
        const url = `data:${mime};base64,${bytesToBase64(bytes)}`;
        return { url, outputs: [url], raw: { byteLength: bytes.byteLength, mime }, model: modelId, provider: this.id };
    }

    async _invoke(modelId, body) {
        const creds = this.getCredentials();
        const endpoint = this._buildEndpoint(modelId, creds);
        const headers = { 'Content-Type': 'application/json' };
        if (creds.apiToken) headers.Authorization = `Bearer ${creds.apiToken}`;

        const res = await this.fetchFn(endpoint, {
            method: 'POST',
            headers,
            body: JSON.stringify(body),
        });

        if (!res.ok) {
            const errText = await res.text();
            throw new Error(`Cloudflare Workers AI failed: ${res.status} ${res.statusText} — ${errText.slice(0, 240)}`);
        }

        return this._parseImageResponse(res, modelId);
    }

    async generateImage(params = {}) {
        const prompt = String(params.prompt || '').trim();
        if (!prompt) throw new Error('Cloudflare Workers AI generateImage: prompt is required.');
        const modelId = resolveModel(params, DEFAULT_CLOUDFLARE_IMAGE_MODEL);

        if (modelId === '@cf/black-forest-labs/flux-1-schnell') {
            const steps = Math.max(1, Math.min(8, Number(params.steps ?? 4)));
            const body = { prompt, steps };
            if (params.seed !== undefined && params.seed !== -1) body.seed = params.seed;
            return this._invoke(modelId, body);
        }

        const dims = this.getDimensionsFromAR(params.aspect_ratio || '1:1');
        const body = {
            prompt,
            width: params.width || dims.width,
            height: params.height || dims.height,
        };
        if (params.steps !== undefined) body.steps = Number(params.steps);
        if (params.guidance !== undefined) body.guidance = Number(params.guidance);
        if (params.seed !== undefined && params.seed !== -1) body.seed = params.seed;
        return this._invoke(modelId, body);
    }

    async generateI2I(params = {}) {
        const prompt = String(params.prompt || '').trim();
        if (!prompt) throw new Error('Cloudflare Workers AI generateI2I: prompt is required.');
        const refImage = params.image || params.image_b64 || params.image_url || params.images_list?.[0];
        if (!refImage) {
            throw new Error('Cloudflare Workers AI generateI2I: reference image (image_b64 or image_url) is required.');
        }
        const modelId = resolveModel(params, '@cf/black-forest-labs/flux-2-dev');
        const dims = this.getDimensionsFromAR(params.aspect_ratio || '1:1');
        const body = {
            prompt,
            width: params.width || dims.width,
            height: params.height || dims.height,
            input_image: refImage,
        };
        if (params.strength !== undefined) body.strength = params.strength;
        return this._invoke(modelId, body);
    }

    async generateVideo() {
        throw new Error('[cloudflare] video.t2v is not supported by CloudflareWorkersAIProvider. Route video tasks to muapi, fal, or replicate.');
    }

    async generateI2V() {
        throw new Error('[cloudflare] video.i2v is not supported by CloudflareWorkersAIProvider. Route video tasks to muapi, fal, or replicate.');
    }

    async processV2V() {
        throw new Error('[cloudflare] video.v2v is not supported by CloudflareWorkersAIProvider. Route video.v2v to muapi.');
    }

    async processLipSync() {
        throw new Error('[cloudflare] video.lipsync is not supported by CloudflareWorkersAIProvider. Route video.lipsync to muapi or fal.');
    }

    async uploadFile() {
        throw new Error('[cloudflare] uploadFile is not supported by CloudflareWorkersAIProvider. Router falls back to muapi.');
    }

    getDimensionsFromAR(ar) {
        return AR_DIMENSIONS[ar] || AR_DIMENSIONS['1:1'];
    }
}
