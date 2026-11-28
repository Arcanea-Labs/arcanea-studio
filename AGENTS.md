# Repository Instructions — Arcanea Studio

This repository (`Arcanea-Labs/arcanea-studio`, legacy redirect `frankxai/arcanea-studio`) is the multi-model generative studio surface for Arcanea.

## Verification

- Offline tests: `node --test` (runs `tests/*.test.js` and `tests/*.test.mjs`)
- Bundle build (when dependencies are installed): `npm run vite:build` or `npm run build`

## Agent Rules

- Read this file before modifying code.
- Work in an isolated worktree on `agent/<harness>/<scope>` branched from `origin/main`; never commit directly to `main`.
- Open draft PRs and require independent `Maker != Checker` cross-harness review before merging.
- Keep edits scoped to the declared lane files and preserve unrelated worktrees/branches.
- Keep `src/lib/router/providers/muapi.js` and `src/lib/router/providers/gemini.js` backwards-compatible for existing Image/Video/LipSync/Cinema studio components.
- Never commit API keys, tokens, `.env` files, or generated binary smoke images into git; client BYOK keys belong strictly in browser `localStorage`.
- Use fail-closed pricing (`known: false`, `usd: null` in `src/lib/router/pricing.js`) whenever a provider/model lacks a verified unit rate.

## Handoff

Report exact files changed, tests/checks run with exact output, draft PR URL, commit SHA, and any remaining cross-harness review items.
