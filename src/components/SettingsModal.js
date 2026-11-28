import { DEFAULT_PROVIDER, PROVIDER_LABELS } from '../lib/router/types.js';
import { SETTINGS_KEY } from '../lib/router/index.js';

const KEY_FIELDS = [
    {
        id: 'muapi_key',
        label: 'Muapi API Key (default & video fallback)',
        type: 'password',
        placeholder: 'Enter Muapi API key...',
    },
    {
        id: 'cloudflare_account_id',
        label: 'Cloudflare Account ID (Workers AI)',
        type: 'text',
        placeholder: '32-char Cloudflare account ID...',
    },
    {
        id: 'cloudflare_api_token',
        label: 'Cloudflare Workers AI Token',
        type: 'password',
        placeholder: 'Enter Cloudflare API token (Workers AI Read/Run)...',
    },
    {
        id: 'gemini_key',
        label: 'Google Gemini Key (Nano Banana 2)',
        type: 'password',
        placeholder: 'AIza...',
    },
    {
        id: 'fal_key',
        label: 'Fal.ai API Key',
        type: 'password',
        placeholder: 'key_id:key_secret...',
    },
    {
        id: 'replicate_key',
        label: 'Replicate API Token',
        type: 'password',
        placeholder: 'r8_...',
    },
];

function readRouterConfig() {
    try {
        const raw = localStorage.getItem(SETTINGS_KEY);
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

function makeLabel(text, htmlFor) {
    const label = document.createElement('label');
    label.textContent = text;
    if (htmlFor) label.htmlFor = htmlFor;
    label.className = 'block text-xs font-medium text-secondary mb-1.5';
    return label;
}

export function SettingsModal(onClose) {
    const currentRouter = readRouterConfig();

    const overlay = document.createElement('div');
    overlay.className = 'fixed inset-0 bg-black/80 flex items-center justify-center z-50 p-4';
    overlay.style.position = 'fixed';
    overlay.style.inset = '0';
    overlay.style.backgroundColor = 'rgba(0, 0, 0, 0.8)';
    overlay.style.display = 'flex';
    overlay.style.alignItems = 'center';
    overlay.style.justifyContent = 'center';
    overlay.style.zIndex = '1000';

    const modal = document.createElement('div');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'arcanea-settings-title');
    modal.className = 'bg-panel border border-border-color p-6 rounded-xl w-full max-w-lg max-h-[90vh] overflow-y-auto shadow-2xl';
    modal.style.backgroundColor = 'var(--bg-panel, #111622)';
    modal.style.padding = '1.5rem';
    modal.style.borderRadius = '0.75rem';
    modal.style.width = '100%';
    modal.style.maxWidth = '32rem';
    modal.style.maxHeight = '90vh';
    modal.style.overflowY = 'auto';
    modal.style.border = '1px solid var(--border-color, #273043)';

    const closeModal = () => {
        document.removeEventListener('keydown', onKeyDown);
        if (overlay.parentNode) {
            overlay.parentNode.removeChild(overlay);
        }
        if (typeof onClose === 'function') onClose();
    };

    const onKeyDown = (e) => {
        if (e.key === 'Escape') {
            e.preventDefault();
            closeModal();
        }
    };
    document.addEventListener('keydown', onKeyDown);

    const header = document.createElement('div');
    header.className = 'flex items-center justify-between mb-4';
    const title = document.createElement('h2');
    title.id = 'arcanea-settings-title';
    title.textContent = 'Provider & Router Settings';
    title.className = 'text-xl font-bold';

    const closeIconBtn = document.createElement('button');
    closeIconBtn.type = 'button';
    closeIconBtn.setAttribute('aria-label', 'Close settings dialog');
    closeIconBtn.textContent = '×';
    closeIconBtn.className = 'text-secondary hover:text-white text-xl px-2 py-0.5 rounded';
    closeIconBtn.onclick = closeModal;
    header.append(title, closeIconBtn);

    const subtitle = document.createElement('p');
    subtitle.textContent = 'All keys stay in your browser localStorage. Route Images to Cloudflare Workers AI, Gemini, Fal, or Replicate while keeping Muapi for video.';
    subtitle.className = 'text-xs text-secondary mb-4';

    // Global Active Provider selector
    const globalGroup = document.createElement('div');
    globalGroup.className = 'mb-3';
    const globalSelect = document.createElement('select');
    globalSelect.id = 'arcanea-active-provider';
    globalSelect.className = 'w-full p-2 rounded bg-input border border-border-color text-sm';
    Object.entries(PROVIDER_LABELS).forEach(([id, labelText]) => {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = labelText;
        globalSelect.appendChild(opt);
    });
    globalSelect.value = currentRouter.activeProvider || DEFAULT_PROVIDER;
    globalGroup.append(makeLabel('Default Provider (all tasks)', 'arcanea-active-provider'), globalSelect);

    // Image override selector (image.t2i + image.i2i)
    const imageGroup = document.createElement('div');
    imageGroup.className = 'mb-5';
    const imageSelect = document.createElement('select');
    imageSelect.id = 'arcanea-image-provider';
    imageSelect.className = 'w-full p-2 rounded bg-input border border-border-color text-sm';
    const inheritOpt = document.createElement('option');
    inheritOpt.value = '';
    inheritOpt.textContent = 'Same as Default Provider';
    imageSelect.appendChild(inheritOpt);
    Object.entries(PROVIDER_LABELS).forEach(([id, labelText]) => {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = labelText;
        imageSelect.appendChild(opt);
    });
    imageSelect.value = currentRouter.taskMap?.['image.t2i'] || '';
    imageGroup.append(makeLabel('Image Studio Override (image.t2i / image.i2i)', 'arcanea-image-provider'), imageSelect);

    // BYOK input grid
    const inputsById = {};
    const fieldsWrap = document.createElement('div');
    fieldsWrap.className = 'space-y-3 mb-4';
    KEY_FIELDS.forEach((field) => {
        const row = document.createElement('div');
        const input = document.createElement('input');
        input.id = `arcanea-field-${field.id}`;
        input.type = field.type;
        input.autocomplete = 'off';
        input.className = 'w-full p-2 rounded bg-input border border-border-color text-sm';
        input.value = localStorage.getItem(field.id) || '';
        input.placeholder = field.placeholder;
        inputsById[field.id] = input;
        row.append(makeLabel(field.label, input.id), input);
        fieldsWrap.appendChild(row);
    });

    const statusBanner = document.createElement('div');
    statusBanner.setAttribute('role', 'status');
    statusBanner.setAttribute('aria-live', 'polite');
    statusBanner.className = 'text-xs mb-4 min-h-[1.25rem]';

    const btnGroup = document.createElement('div');
    btnGroup.className = 'flex justify-end gap-2';
    btnGroup.style.display = 'flex';
    btnGroup.style.justifyContent = 'flex-end';
    btnGroup.style.gap = '0.5rem';

    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'Cancel';
    cancelBtn.className = 'px-4 py-2 rounded bg-white/10 hover:bg-white/20 text-sm';
    cancelBtn.onclick = closeModal;

    const saveBtn = document.createElement('button');
    saveBtn.type = 'button';
    saveBtn.textContent = 'Save Settings';
    saveBtn.className = 'px-4 py-2 rounded bg-primary text-black font-semibold text-sm hover:opacity-90';
    saveBtn.onclick = () => {
        const activeProvider = globalSelect.value || DEFAULT_PROVIDER;
        const imageProvider = imageSelect.value;

        const hasAnyCredential = KEY_FIELDS.some((f) => inputsById[f.id].value.trim().length > 0);
        if (!hasAnyCredential) {
            statusBanner.textContent = 'Enter at least one provider API key or token before saving.';
            statusBanner.style.color = '#f87171';
            return;
        }

        KEY_FIELDS.forEach((f) => {
            const val = inputsById[f.id].value.trim();
            if (val) localStorage.setItem(f.id, val);
            else localStorage.removeItem(f.id);
        });

        const nextTaskMap = { ...(currentRouter.taskMap || {}) };
        if (imageProvider) {
            nextTaskMap['image.t2i'] = imageProvider;
            nextTaskMap['image.i2i'] = imageProvider;
        } else {
            delete nextTaskMap['image.t2i'];
            delete nextTaskMap['image.i2i'];
        }

        localStorage.setItem(
            SETTINGS_KEY,
            JSON.stringify({
                activeProvider,
                taskMap: nextTaskMap,
            }),
        );

        statusBanner.textContent = `Saved (${PROVIDER_LABELS[activeProvider] || activeProvider}).`;
        statusBanner.style.color = '#34d399';
        closeModal();
    };

    btnGroup.append(cancelBtn, saveBtn);
    modal.append(header, subtitle, globalGroup, imageGroup, fieldsWrap, statusBanner, btnGroup);
    overlay.appendChild(modal);

    overlay.onclick = (e) => {
        if (e.target === overlay) closeModal();
    };

    return overlay;
}
