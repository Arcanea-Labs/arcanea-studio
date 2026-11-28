import test from 'node:test';
import assert from 'node:assert/strict';
import {
    ArcaneaStudioRouter,
    PROVIDER_LABELS,
    PRICING_OBSERVED_ON,
    SETTINGS_KEY,
    estimateJobCost,
    router as singletonRouter,
} from '../src/lib/router/index.js';
import { FalProvider } from '../src/lib/router/providers/fal.js';
import { ReplicateProvider } from '../src/lib/router/providers/replicate.js';
import {
    CloudflareWorkersAIProvider,
    DEFAULT_CLOUDFLARE_IMAGE_MODEL,
} from '../src/lib/router/providers/cloudflare.js';

function createMemoryStorage(initial = {}) {
    const store = new Map(Object.entries(initial));
    return {
        getItem(k) {
            return store.has(k) ? store.get(k) : null;
        },
        setItem(k, v) {
            store.set(k, String(v));
        },
        removeItem(k) {
            store.delete(k);
        },
    };
}

function makeStubProvider(id, overrides = {}) {
    const calls = [];
    return {
        id,
        calls,
        getDimensionsFromAR: () => ({ width: 1024, height: 1024 }),
        async generateImage(params) {
            calls.push({ method: 'generateImage', params });
            if (overrides.generateImage) return overrides.generateImage(params);
            return { url: `https://example.invalid/${id}.png`, provider: id };
        },
        async generateVideo(params) {
            calls.push({ method: 'generateVideo', params });
            return { url: `https://example.invalid/${id}.mp4`, provider: id };
        },
        async generateI2I(params) {
            calls.push({ method: 'generateI2I', params });
            return { url: `https://example.invalid/${id}-i2i.png`, provider: id };
        },
        async generateI2V(params) {
            calls.push({ method: 'generateI2V', params });
            return { url: `https://example.invalid/${id}-i2v.mp4`, provider: id };
        },
        async processV2V(params) {
            calls.push({ method: 'processV2V', params });
            return { url: `https://example.invalid/${id}-v2v.mp4`, provider: id };
        },
        async processLipSync(params) {
            calls.push({ method: 'processLipSync', params });
            return { url: `https://example.invalid/${id}-lipsync.mp4`, provider: id };
        },
        async uploadFile(file) {
            calls.push({ method: 'uploadFile', file });
            if (overrides.uploadFile) return overrides.uploadFile(file);
            return `https://example.invalid/${id}-upload.png`;
        },
        async pollForResult() {
            return { url: `https://example.invalid/${id}-polled.png` };
        },
    };
}

function mockJsonResponse(body, { status = 200, statusText = 'OK' } = {}) {
    return {
        ok: status >= 200 && status < 300,
        status,
        statusText,
        headers: new Headers({ 'content-type': 'application/json' }),
        async json() {
            return body;
        },
        async text() {
            return JSON.stringify(body);
        },
    };
}

test('singleton router loads cleanly in Node and registers all five providers', () => {
    assert.ok(singletonRouter instanceof ArcaneaStudioRouter);
    assert.deepEqual(
        Object.keys(singletonRouter.providers).sort(),
        ['cloudflare', 'fal', 'gemini', 'muapi', 'replicate'],
    );
    assert.ok(PROVIDER_LABELS.cloudflare);
    assert.equal(singletonRouter.getCapabilities().cloudflare.tasks['image.t2i'], true);
    assert.equal(singletonRouter.getCapabilities().cloudflare.tasks['video.t2v'], false);
});

test('ArcaneaStudioRouter dispatch follows per-call > taskMap > activeProvider > default precedence', async () => {
    const muapi = makeStubProvider('muapi');
    const cloudflare = makeStubProvider('cloudflare', {
        uploadFile: async () => {
            throw new Error('upload unsupported');
        },
    });
    const fal = makeStubProvider('fal');
    const replicate = makeStubProvider('replicate');
    const storage = createMemoryStorage({
        [SETTINGS_KEY]: JSON.stringify({
            activeProvider: 'fal',
            taskMap: { 'image.t2i': 'cloudflare' },
        }),
    });

    const r = new ArcaneaStudioRouter({
        storage,
        providers: { muapi, cloudflare, fal, replicate },
    });

    const imgRes = await r.generateImage({ prompt: 'starlight citadel' });
    assert.equal(imgRes.provider, 'cloudflare');

    const vidRes = await r.generateVideo({ prompt: 'camera sweep' });
    assert.equal(vidRes.provider, 'fal');

    const overrideRes = await r.generateImage({ prompt: 'override test', provider: 'replicate' });
    assert.equal(overrideRes.provider, 'replicate');

    const uploadedUrl = await r.uploadFile({ name: 'ref.png' }, 'cloudflare');
    assert.equal(uploadedUrl, 'https://example.invalid/muapi-upload.png');
});

test('ArcaneaStudioRouter falls back cleanly when stored router JSON is malformed', () => {
    const storage = createMemoryStorage({ [SETTINGS_KEY]: '{bad-json' });
    const muapi = makeStubProvider('muapi');
    const r = new ArcaneaStudioRouter({ storage, providers: { muapi } });
    assert.deepEqual(r.getSettings(), { activeProvider: 'muapi', taskMap: {} });
    const saved = r.saveSettings({ activeProvider: 'cloudflare', taskMap: { 'image.t2i': 'cloudflare' } });
    assert.equal(saved.activeProvider, 'cloudflare');
    assert.equal(JSON.parse(storage.getItem(SETTINGS_KEY)).taskMap['image.t2i'], 'cloudflare');
});

test('FalProvider fails closed without key and completes queued image workflow when mocked', async () => {
    const prevEnv = process.env.FAL_KEY;
    delete process.env.FAL_KEY;
    try {
        const missingKeyFal = new FalProvider({ apiKey: '' });
        await assert.rejects(() => missingKeyFal.generateImage({ prompt: 'x' }), /fal_key/i);
    } finally {
        if (prevEnv !== undefined) process.env.FAL_KEY = prevEnv;
    }

    const requests = [];
    const responses = [
        mockJsonResponse({
            request_id: 'req-fal-1',
            status_url: 'https://queue.fal.run/fal-ai/flux-pro/v1.1/requests/req-fal-1/status',
            response_url: 'https://queue.fal.run/fal-ai/flux-pro/v1.1/requests/req-fal-1',
        }),
        mockJsonResponse({ status: 'IN_QUEUE' }),
        mockJsonResponse({ status: 'COMPLETED' }),
        mockJsonResponse({ images: [{ url: 'https://fal.media/files/out.png' }] }),
    ];

    const fal = new FalProvider({
        apiKey: 'fal-test-key',
        pollIntervalMs: 0,
        sleepFn: async () => {},
        fetchFn: async (url, init) => {
            requests.push({ url, init });
            return responses.shift();
        },
    });

    let seenRequestId = null;
    const out = await fal.generateImage({
        prompt: 'celestial spire',
        aspect_ratio: '16:9',
        onRequestId: (id) => {
            seenRequestId = id;
        },
    });

    assert.equal(seenRequestId, 'req-fal-1');
    assert.equal(out.url, 'https://fal.media/files/out.png');
    assert.equal(out.provider, 'fal');
    assert.equal(requests[0].init.headers.Authorization, 'Key fal-test-key');
    assert.equal(JSON.parse(requests[0].init.body).image_size, 'landscape_16_9');
    await assert.rejects(() => fal.processV2V({}), /not supported/i);
});

test('ReplicateProvider fails closed without token, polls predictions, and uploads files', async () => {
    const prevEnv = process.env.REPLICATE_API_TOKEN;
    delete process.env.REPLICATE_API_TOKEN;
    try {
        const missing = new ReplicateProvider({ apiKey: '' });
        await assert.rejects(() => missing.generateImage({ prompt: 'x' }), /replicate_key/i);
    } finally {
        if (prevEnv !== undefined) process.env.REPLICATE_API_TOKEN = prevEnv;
    }

    const calls = [];
    const queue = [
        mockJsonResponse({
            id: 'pred-123',
            status: 'starting',
            urls: { get: 'https://api.replicate.com/v1/predictions/pred-123' },
        }),
        mockJsonResponse({
            id: 'pred-123',
            status: 'succeeded',
            output: ['https://replicate.delivery/pbxt/example.png'],
        }),
        mockJsonResponse({
            id: 'file-1',
            urls: { get: 'https://api.replicate.com/v1/files/file-1' },
        }),
    ];

    const replicate = new ReplicateProvider({
        apiKey: 'r8_test_token',
        pollIntervalMs: 0,
        sleepFn: async () => {},
        fetchFn: async (url, init) => {
            calls.push({ url, init });
            return queue.shift();
        },
    });

    const img = await replicate.generateImage({ prompt: 'emerald dragon' });
    assert.equal(img.url, 'https://replicate.delivery/pbxt/example.png');
    assert.equal(img.provider, 'replicate');
    assert.equal(calls[0].url, 'https://api.replicate.com/v1/models/black-forest-labs/flux-1.1-pro/predictions');
    assert.equal(calls[0].init.headers.Authorization, 'Bearer r8_test_token');

    const fileUrl = await replicate.uploadFile(new Blob(['hello'], { type: 'text/plain' }));
    assert.equal(fileUrl, 'https://api.replicate.com/v1/files/file-1');
    await assert.rejects(() => replicate.processLipSync({}), /not supported/i);
});

test('CloudflareWorkersAIProvider parses JSON base64 & raw binary responses and rejects unsupported video', async () => {
    const samplePngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const sampleBase64 = Buffer.from(samplePngBytes).toString('base64');

    let seenReq;
    const cfJson = new CloudflareWorkersAIProvider({
        accountId: 'acct-test',
        apiToken: 'cf-test-token',
        fetchFn: async (url, init) => {
            seenReq = { url, init };
            return mockJsonResponse({ success: true, result: { image: sampleBase64 } });
        },
    });

    const jsonOut = await cfJson.generateImage({ prompt: 'glass astrolabe', steps: 4 });
    assert.equal(jsonOut.model, DEFAULT_CLOUDFLARE_IMAGE_MODEL);
    assert.ok(jsonOut.url.startsWith('data:image/png;base64,'));
    assert.equal(
        seenReq.url,
        'https://api.cloudflare.com/client/v4/accounts/acct-test/ai/run/@cf/black-forest-labs/flux-1-schnell',
    );
    assert.equal(JSON.parse(seenReq.init.body).steps, 4);

    const cfBinary = new CloudflareWorkersAIProvider({
        accountId: 'acct-test',
        apiToken: 'cf-test-token',
        fetchFn: async () => ({
            ok: true,
            status: 200,
            statusText: 'OK',
            headers: new Headers({ 'content-type': 'image/png' }),
            async arrayBuffer() {
                return samplePngBytes.buffer;
            },
        }),
    });

    const binOut = await cfBinary.generateImage({
        prompt: 'neon conservatory',
        model: '@cf/leonardo/lucid-origin',
        aspect_ratio: '16:9',
    });
    assert.equal(binOut.model, '@cf/leonardo/lucid-origin');
    assert.equal(binOut.url, `data:image/png;base64,${sampleBase64}`);
    await assert.rejects(() => cfBinary.generateVideo({ prompt: 'x' }), /not supported/i);
});

test('estimateJobCost computes verified Workers AI prices and fails closed on unverified models', () => {
    assert.equal(PRICING_OBSERVED_ON, '2026-11-28');

    const lucid = estimateJobCost({
        provider: 'cloudflare',
        model: '@cf/leonardo/lucid-origin',
        width: 1024,
        height: 1024,
        steps: 25,
        numImages: 1,
    });
    assert.equal(lucid.known, true);
    assert.equal(lucid.tiles, 4);
    assert.equal(lucid.usd, 0.0313);

    const unknown = estimateJobCost({
        provider: 'cloudflare',
        model: '@cf/black-forest-labs/flux-1-schnell',
    });
    assert.equal(unknown.known, false);
    assert.equal(unknown.usd, null);
});

test('SettingsModal renders all five providers, avoids alert(), and saves router + BYOK config', async () => {
    const storage = createMemoryStorage();
    const listeners = new Map();
    const makeEl = (tag) => ({
        tagName: tag.toUpperCase(),
        children: [],
        attributes: {},
        style: {},
        value: '',
        parentNode: null,
        setAttribute(k, v) { this.attributes[k] = v; },
        getAttribute(k) { return this.attributes[k]; },
        append(...nodes) {
            nodes.forEach((n) => {
                n.parentNode = this;
                this.children.push(n);
            });
        },
        appendChild(n) {
            n.parentNode = this;
            this.children.push(n);
            return n;
        },
        removeChild(n) {
            this.children = this.children.filter((c) => c !== n);
            n.parentNode = null;
        },
    });

    const prevDoc = globalThis.document;
    const prevStorage = globalThis.localStorage;
    const prevAlert = globalThis.alert;
    let alertCalls = 0;

    globalThis.localStorage = storage;
    globalThis.alert = () => { alertCalls += 1; };
    globalThis.document = {
        createElement: makeEl,
        addEventListener: (ev, fn) => listeners.set(ev, fn),
        removeEventListener: (ev) => listeners.delete(ev),
    };

    try {
        const { SettingsModal } = await import('../src/components/SettingsModal.js');
        let closed = false;
        const overlay = SettingsModal(() => { closed = true; });
        const dialog = overlay.children[0];
        assert.equal(dialog.getAttribute('role'), 'dialog');
        assert.equal(dialog.getAttribute('aria-modal'), 'true');

        // Locate selects, inputs, and Save button cleanly in the DOM tree
        const walk = (node, out = []) => {
            out.push(node);
            (node.children || []).forEach((c) => walk(c, out));
            return out;
        };
        const nodes = walk(dialog);
        const globalSelect = nodes.find((n) => n.id === 'arcanea-active-provider');
        const imageSelect = nodes.find((n) => n.id === 'arcanea-image-provider');
        const cfAcctInput = nodes.find((n) => n.id === 'arcanea-field-cloudflare_account_id');
        const cfTokenInput = nodes.find((n) => n.id === 'arcanea-field-cloudflare_api_token');
        const saveBtn = nodes.find((n) => n.tagName === 'BUTTON' && n.textContent === 'Save Settings');

        assert.deepEqual(
            globalSelect.children.map((o) => o.value),
            ['muapi', 'cloudflare', 'fal', 'gemini', 'replicate'],
        );

        globalSelect.value = 'muapi';
        imageSelect.value = 'cloudflare';
        cfAcctInput.value = 'acct-demo';
        cfTokenInput.value = 'tok-demo';
        saveBtn.onclick();

        assert.equal(alertCalls, 0);
        assert.equal(closed, true);
        assert.equal(storage.getItem('cloudflare_account_id'), 'acct-demo');
        assert.equal(storage.getItem('cloudflare_api_token'), 'tok-demo');
        const savedRouter = JSON.parse(storage.getItem(SETTINGS_KEY));
        assert.equal(savedRouter.activeProvider, 'muapi');
        assert.equal(savedRouter.taskMap['image.t2i'], 'cloudflare');
        assert.equal(savedRouter.taskMap['image.i2i'], 'cloudflare');
    } finally {
        globalThis.document = prevDoc;
        globalThis.localStorage = prevStorage;
        globalThis.alert = prevAlert;
    }
});
