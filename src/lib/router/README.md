# Arcanea Studio Router

Provider-agnostic dispatcher for the four studios (Image / Video / LipSync / Cinema). Muapi is the default; Cloudflare Workers AI, Gemini NB2, Fal.ai, and Replicate are wired behind the same `ArcaneaStudioRouter` surface.

## Files

| Path | Role |
|---|---|
| `types.js` | `ProviderId`, `TaskClass`, settings shape, labels |
| `index.js` | `ArcaneaStudioRouter`, provider dispatch, settings helpers, upload fallback |
| `pricing.js` | `PROVIDER_CAPABILITIES`, `PRICING_OBSERVED_ON`, fail-closed `estimateJobCost()` |
| `providers/muapi.js` | Muapi transport — default for every task |
| `providers/cloudflare.js` | Cloudflare Workers AI REST adapter (`flux-1-schnell`, `flux-2-dev`, `flux-2-klein-9b/4b`, `lucid-origin`, `phoenix-1.0`) |
| `providers/fal.js` | Fal.ai BYOK queue adapter (`queue.fal.run`) |
| `providers/replicate.js` | Replicate BYOK REST adapter (`api.replicate.com/v1`) |
| `providers/gemini.js` | Google `gemini-3.1-flash-image-preview` (NB2) adapter |

## How dispatch resolves

```
params.provider                                1. per-call override
  ↓
localStorage 'arcanea.router' .taskMap[x]      2. per-task override
  ↓
localStorage 'arcanea.router' .activeProvider  3. current global pick
  ↓
DEFAULT_PROVIDER = 'muapi'                     4. safety net
```

Every dispatch logs `[Router] <task> -> <provider>` so the console shows routing in real time.

## Using Cloudflare Workers AI (Startup Credits)

Configure via the in-app **Settings** modal or `localStorage`:

```js
localStorage.setItem('cloudflare_account_id', '<your-cloudflare-account-id>');
localStorage.setItem('cloudflare_api_token', '<your-workers-ai-token>');

// Recommended: route Image generation to Cloudflare while keeping Muapi for Video:
localStorage.setItem(
  'arcanea.router',
  JSON.stringify({
    activeProvider: 'muapi',
    taskMap: {
      'image.t2i': 'cloudflare',
      'image.i2i': 'cloudflare',
    },
  }),
);
```

## Provider capability matrix

| Task | muapi | cloudflare | gemini | fal | replicate |
|---|---|---|---|---|---|
| `image.t2i` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `image.i2i` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `video.t2v` | ✅ | ❌ throws | ❌ throws | ✅ | ✅ |
| `video.i2v` | ✅ | ❌ throws | ❌ throws | ✅ | ✅ |
| `video.v2v` | ✅ | ❌ throws | ❌ throws | ❌ throws | ❌ throws |
| `video.lipsync` | ✅ | ❌ throws | ❌ throws | ✅ | ❌ throws |
| `file.upload` | ✅ | → falls back to muapi | → falls back to muapi | → falls back to muapi | ✅ |

Routing rule: keep `activeProvider = 'muapi'` and set `taskMap['image.t2i']` / `taskMap['image.i2i']` to `'cloudflare'`, `'gemini'`, `'fal'`, or `'replicate'` so video & upload workflows continue working seamlessly.

## Fail-closed cost estimation

`estimateJobCost({ provider, model, width, height, steps, numImages })` in `pricing.js` returns `{ known: true, usd, ... }` only for models with verified unit pricing recorded on `PRICING_OBSERVED_ON`. All other models return `{ known: false, usd: null, reason }` rather than fabricating numbers.

## Per-call override

```js
muapi.generateImage({
  prompt: 'cosmic observatory under twin moons',
  model: '@cf/black-forest-labs/flux-1-schnell',
  provider: 'cloudflare',
});
```
