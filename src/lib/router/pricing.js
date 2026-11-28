/**
 * Provider capability matrix and fail-closed cost estimator for Arcanea Studio.
 *
 * Pricing figures are only emitted (`known: true`) for models whose exact rates
 * were verified from live Cloudflare / provider pricing on PRICING_OBSERVED_ON.
 * Unverified models return `{ known: false, usd: null }` instead of guessing.
 */

export const PRICING_OBSERVED_ON = '2026-11-28';

export const PROVIDER_CAPABILITIES = {
    muapi: {
        label: 'Muapi.ai (200+ models)',
        billingMode: 'byok',
        tasks: {
            'image.t2i': true,
            'image.i2i': true,
            'video.t2v': true,
            'video.i2v': true,
            'video.v2v': true,
            'video.lipsync': true,
            'file.upload': true,
        },
    },
    cloudflare: {
        label: 'Cloudflare Workers AI (Startup Credits / FLUX + Leonardo)',
        billingMode: 'credits-eligible',
        tasks: {
            'image.t2i': true,
            'image.i2i': true,
            'video.t2v': false,
            'video.i2v': false,
            'video.v2v': false,
            'video.lipsync': false,
            'file.upload': false,
        },
    },
    gemini: {
        label: 'Google Nano Banana 2 (fast iteration)',
        billingMode: 'byok',
        tasks: {
            'image.t2i': true,
            'image.i2i': true,
            'video.t2v': false,
            'video.i2v': false,
            'video.v2v': false,
            'video.lipsync': false,
            'file.upload': false,
        },
    },
    fal: {
        label: 'Fal.ai (editorial + FLUX Pro)',
        billingMode: 'byok',
        tasks: {
            'image.t2i': true,
            'image.i2i': true,
            'video.t2v': true,
            'video.i2v': true,
            'video.v2v': false,
            'video.lipsync': true,
            'file.upload': false,
        },
    },
    replicate: {
        label: 'Replicate (fine-tuned + Wan video)',
        billingMode: 'byok',
        tasks: {
            'image.t2i': true,
            'image.i2i': true,
            'video.t2v': true,
            'video.i2v': true,
            'video.v2v': false,
            'video.lipsync': false,
            'file.upload': true,
        },
    },
};

const TILE_PIXELS = 512 * 512;

export const VERIFIED_MODEL_RATES = {
    'cloudflare:@cf/leonardo/lucid-origin': {
        unit: '512x512 tile + step',
        perTileUsd: 0.007,
        perStepUsd: 0.000132,
        defaultSteps: 25,
        source: 'Cloudflare Workers AI catalog pricing (verified 2026-11-28)',
    },
    'cloudflare:@cf/leonardo/phoenix-1.0': {
        unit: '512x512 tile + step',
        perTileUsd: 0.00583,
        perStepUsd: 0.00011,
        defaultSteps: 25,
        source: 'Cloudflare Workers AI catalog pricing (verified 2026-11-28)',
    },
};

/**
 * Estimate job cost without fabricating unverified rates.
 *
 * @param {Object} params
 * @param {string} params.provider
 * @param {string} [params.model]
 * @param {number} [params.width=1024]
 * @param {number} [params.height=1024]
 * @param {number} [params.steps]
 * @param {number} [params.numImages=1]
 */
export function estimateJobCost({
    provider,
    model = '',
    width = 1024,
    height = 1024,
    steps,
    numImages = 1,
} = {}) {
    const key = `${provider}:${model}`;
    const rate = VERIFIED_MODEL_RATES[key];
    if (!rate) {
        return {
            known: false,
            usd: null,
            provider,
            model: model || null,
            observedOn: PRICING_OBSERVED_ON,
            reason: 'No verified unit rate recorded for this provider/model pair; check live provider billing before scaling.',
        };
    }

    const tiles = Math.max(1, Math.ceil((Number(width) * Number(height)) / TILE_PIXELS));
    const effectiveSteps = Math.max(1, Number(steps ?? rate.defaultSteps));
    const count = Math.max(1, Number(numImages ?? 1));
    const perImage = tiles * rate.perTileUsd + effectiveSteps * rate.perStepUsd;
    const usd = Number((perImage * count).toFixed(6));

    return {
        known: true,
        usd,
        provider,
        model,
        tiles,
        steps: effectiveSteps,
        numImages: count,
        observedOn: PRICING_OBSERVED_ON,
        source: rate.source,
    };
}
