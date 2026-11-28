/**
 * @file ArcaneaStudioRouter — provider-agnostic dispatcher.
 *
 *  Goal: keep MuapiClient's method surface so the four studios
 *  (Image / Video / LipSync / Cinema) work unchanged, while we layer
 *  Arcanea's multi-provider stack in behind them.
 *
 *  Selection order:
 *    1. explicit `params.provider` argument (per-call override)
 *    2. localStorage `arcanea.router.taskMap[<taskClass>]`
 *    3. localStorage `arcanea.router.activeProvider`
 *    4. DEFAULT_PROVIDER (muapi)
 *
 *  The router never silently swaps providers; every call logs
 *  `[Router] <taskClass> -> <provider>` so the studio dashboard can
 *  visualize routing in real time.
 */

import { DEFAULT_PROVIDER, PROVIDER_LABELS, TASK_CLASSES } from './types.js';
import { MuapiProvider } from './providers/muapi.js';
import { GeminiProvider } from './providers/gemini.js';
import { FalProvider } from './providers/fal.js';
import { ReplicateProvider } from './providers/replicate.js';
import { CloudflareWorkersAIProvider } from './providers/cloudflare.js';
import { PROVIDER_CAPABILITIES, PRICING_OBSERVED_ON, estimateJobCost } from './pricing.js';

export const SETTINGS_KEY = 'arcanea.router';

function getDefaultStorage() {
    try {
        return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
    } catch {
        return null;
    }
}

function readSettings(storage = getDefaultStorage()) {
    try {
        if (!storage) return { activeProvider: DEFAULT_PROVIDER, taskMap: {} };
        const raw = storage.getItem(SETTINGS_KEY);
        if (!raw) return { activeProvider: DEFAULT_PROVIDER, taskMap: {} };
        const parsed = JSON.parse(raw);
        return {
            activeProvider: parsed?.activeProvider || DEFAULT_PROVIDER,
            taskMap: parsed?.taskMap && typeof parsed.taskMap === 'object' ? parsed.taskMap : {},
        };
    } catch {
        return { activeProvider: DEFAULT_PROVIDER, taskMap: {} };
    }
}

function writeSettings(nextSettings, storage = getDefaultStorage()) {
    const normalized = {
        activeProvider: nextSettings?.activeProvider || DEFAULT_PROVIDER,
        taskMap: nextSettings?.taskMap && typeof nextSettings.taskMap === 'object' ? nextSettings.taskMap : {},
    };
    if (storage) {
        storage.setItem(SETTINGS_KEY, JSON.stringify(normalized));
    }
    return normalized;
}

function createDefaultMuapiProvider() {
    // `MuapiProvider` reads `import.meta.env.DEV` in its constructor, which is defined in Vite
    // browser/Electron builds but undefined in plain Node test runners.
    if (typeof import.meta !== 'undefined' && import.meta.env !== undefined) {
        return new MuapiProvider();
    }
    const fallbackDims = {
        '1:1': { width: 1024, height: 1024 },
        '16:9': { width: 1344, height: 768 },
        '9:16': { width: 768, height: 1344 },
        '4:3': { width: 1152, height: 896 },
        '3:4': { width: 896, height: 1152 },
        '21:9': { width: 1536, height: 640 },
    };
    const requireViteEnv = (method) => {
        throw new Error(`MuapiProvider.${method} requires Vite import.meta.env or an injected mock provider.`);
    };
    return {
        id: 'muapi',
        label: 'Muapi.ai',
        getDimensionsFromAR: (ar) => fallbackDims[ar] || fallbackDims['1:1'],
        generateImage: async () => requireViteEnv('generateImage'),
        generateVideo: async () => requireViteEnv('generateVideo'),
        generateI2I: async () => requireViteEnv('generateI2I'),
        generateI2V: async () => requireViteEnv('generateI2V'),
        processV2V: async () => requireViteEnv('processV2V'),
        processLipSync: async () => requireViteEnv('processLipSync'),
        uploadFile: async () => requireViteEnv('uploadFile'),
        pollForResult: async () => requireViteEnv('pollForResult'),
    };
}

export class ArcaneaStudioRouter {
    constructor(options = {}) {
        this.storage = options.storage !== undefined ? options.storage : getDefaultStorage();
        const custom = options.providers || {};
        this.providers = {
            muapi: custom.muapi || createDefaultMuapiProvider(),
            cloudflare: custom.cloudflare || new CloudflareWorkersAIProvider(options.cloudflare),
            gemini: custom.gemini || new GeminiProvider(),
            fal: custom.fal || new FalProvider(options.fal),
            replicate: custom.replicate || new ReplicateProvider(options.replicate),
        };
    }

    getSettings() {
        return readSettings(this.storage);
    }

    saveSettings(nextSettings) {
        return writeSettings(nextSettings, this.storage);
    }

    getCapabilities() {
        return PROVIDER_CAPABILITIES;
    }

    estimateCost(params) {
        return estimateJobCost(params);
    }

    _pick(taskClass, override) {
        if (override && this.providers[override]) return this.providers[override];
        const settings = this.getSettings();
        const mapped = settings.taskMap[taskClass];
        if (mapped && this.providers[mapped]) return this.providers[mapped];
        const active = settings.activeProvider;
        return this.providers[active] || this.providers[DEFAULT_PROVIDER];
    }

    async _dispatch(taskClass, method, params = {}) {
        const provider = this._pick(taskClass, params.provider);
        console.log(`[Router] ${taskClass} -> ${provider.id}`);
        return provider[method](params);
    }

    generateImage(params) { return this._dispatch(TASK_CLASSES.IMAGE_T2I, 'generateImage', params); }
    generateVideo(params) { return this._dispatch(TASK_CLASSES.VIDEO_T2V, 'generateVideo', params); }
    generateI2I(params) { return this._dispatch(TASK_CLASSES.IMAGE_I2I, 'generateI2I', params); }
    generateI2V(params) { return this._dispatch(TASK_CLASSES.VIDEO_I2V, 'generateI2V', params); }
    processV2V(params) { return this._dispatch(TASK_CLASSES.VIDEO_V2V, 'processV2V', params); }
    processLipSync(params) { return this._dispatch(TASK_CLASSES.VIDEO_LIPSYNC, 'processLipSync', params); }

    async uploadFile(file, providerOverride) {
        const provider = this._pick(TASK_CLASSES.FILE_UPLOAD, providerOverride);
        console.log(`[Router] file.upload -> ${provider.id}`);
        try {
            return await provider.uploadFile(file);
        } catch (err) {
            if (provider.id !== DEFAULT_PROVIDER) {
                console.warn(`[Router] ${provider.id} upload failed, falling back to muapi:`, err.message);
                return this.providers[DEFAULT_PROVIDER].uploadFile(file);
            }
            throw err;
        }
    }

    pollForResult(requestId, key, maxAttempts, interval) {
        return this.providers[DEFAULT_PROVIDER].pollForResult(requestId, key, maxAttempts, interval);
    }

    getDimensionsFromAR(ar, providerOverride) {
        const provider = this._pick(TASK_CLASSES.IMAGE_T2I, providerOverride);
        if (typeof provider?.getDimensionsFromAR === 'function') {
            return provider.getDimensionsFromAR(ar);
        }
        return this.providers[DEFAULT_PROVIDER].getDimensionsFromAR(ar);
    }
}

export { PROVIDER_LABELS, PRICING_OBSERVED_ON, PROVIDER_CAPABILITIES, estimateJobCost };
export const router = new ArcaneaStudioRouter();
