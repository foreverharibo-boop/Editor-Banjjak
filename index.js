import {
    ENHANCEMENT_LEVELS,
    escapeXml,
    levelConfig,
    normalizeText,
    replaceRange,
    sanitizeName,
    stripModelWrappers,
} from './core.js';

const SETTINGS_KEY = 'editor_banjjak';
const LOG_PREFIX = '[Editor Banjjak]';
const LONG_PRESS_MS = 550;
const EDITING_SCOPES = new Map([
    ['대사', 'Edit dialogue only. Preserve every existing narration, action, description, thought, and speech tag verbatim and in place. Do not add new narration.'],
    ['서술', 'Edit narration only. Preserve every existing line of dialogue verbatim and in place. Do not add new dialogue.'],
]);

const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    enhancementLevel: 'natural',
    connectionProfileId: '',
});

let settings = { ...DEFAULT_SETTINGS };
let initialized = false;
let slashCommandRegistered = false;
let observer = null;
let processing = false;
let requestId = 0;
let abortController = null;
let longPressTimer = null;
let longPressTriggered = false;

function getContext() {
    return globalThis.SillyTavern?.getContext?.() ?? null;
}

function notify(level, message, title = '편집가 반짝씨') {
    const toast = globalThis.toastr?.[level];
    if (typeof toast === 'function') toast(message, title);
    else console[level === 'error' ? 'error' : 'log'](`${LOG_PREFIX} ${message}`);
}

function loadSettings() {
    const context = getContext();
    const store = context?.extensionSettings;
    if (!store) return;

    if (!store[SETTINGS_KEY] || typeof store[SETTINGS_KEY] !== 'object') {
        store[SETTINGS_KEY] = { ...DEFAULT_SETTINGS };
        context.saveSettingsDebounced?.();
    }

    settings = Object.assign({}, DEFAULT_SETTINGS, store[SETTINGS_KEY]);
    if (!ENHANCEMENT_LEVELS[settings.enhancementLevel]) settings.enhancementLevel = 'natural';
    store[SETTINGS_KEY] = settings;
}

function saveSettings() {
    const context = getContext();
    if (!context?.extensionSettings) return;
    context.extensionSettings[SETTINGS_KEY] = settings;
    context.saveSettingsDebounced?.();
}

function inputElement() {
    return document.getElementById('send_textarea');
}

function triggerButton() {
    return document.getElementById('editor_banjjak_trigger');
}

function ensureTriggerMarkup(button) {
    if (button.querySelector('.editor-banjjak-main-icon')) return;
    button.replaceChildren();
    button.insertAdjacentHTML('beforeend', `
        <span class="editor-banjjak-main-icon" aria-hidden="true">✨</span>
        <span class="editor-banjjak-dust editor-banjjak-dust-one" aria-hidden="true">✦</span>
        <span class="editor-banjjak-dust editor-banjjak-dust-two" aria-hidden="true">✧</span>
        <span class="editor-banjjak-dust editor-banjjak-dust-three" aria-hidden="true">⋆</span>`);
}

function updateTriggerButton() {
    const button = triggerButton();
    if (!button) return;
    ensureTriggerMarkup(button);
    button.classList.toggle('editor-banjjak-processing', processing);
    button.setAttribute('aria-busy', String(processing));
    button.title = processing
        ? '반짝씨가 꾸미는 중 · 누르면 취소'
        : '짧게: 꾸미기 · 꾹: 보강 강도';
}

function sceneNames() {
    const context = getContext();
    return {
        personaName: sanitizeName(context?.name1, '{{user}}'),
        characterName: sanitizeName(context?.name2, '{{char}}'),
    };
}

function buildPrompt(draft, level, scopeInstruction) {
    const { personaName, characterName } = sceneNames();
    const config = levelConfig(level);
    const trailingNote = draft.match(/^([\s\S]+)\n(대사(?:만)? 보강|서술(?:만)? 보강)$/);
    const scene = trailingNote ? trailingNote[1].trimEnd() : draft;
    const editingNote = trailingNote?.[2];

    const systemPrompt = [
        'You are Editor Banjjak, an expert editor for Korean roleplay user inputs.',
        'Edit the user’s rough notes into one ready-to-send roleplay turn, within the requested scope.',
        'The rough-draft block can contain story material and casual editing notes from the user.',
        'Preserve the draft’s core intent, facts, relationship boundaries, and emotional direction.',
        'Do not continue the scene beyond the moment the user intended.',
        'Do not translate. Write in the same language as the draft.',
        'Preserve every proper name exactly as it is spelled in the rough draft.',
        'Never translate, transliterate, romanize, localize, or replace a name from the draft with a profile name.',
        'Example: if the draft says "다나", the output must say "다나", never "Dana".',
        '',
        'AUTHORSHIP BOUNDARY:',
        `- The profile’s user persona is ${JSON.stringify(personaName)} and the roleplay character is ${JSON.stringify(characterName)}. These are identity hints only, not mandatory output spellings.`,
        '- When the draft uses a different-language or differently spelled form of either name, the draft’s exact spelling always wins.',
        `- You may add or enrich only ${personaName}’s dialogue, actions, body language, sensory impressions, and immediate inner reactions.`,
        `- Never invent, decide, or control new dialogue, actions, thoughts, feelings, or reactions for ${characterName} or any NPC.`,
        `- If the draft explicitly states something ${characterName} already did, you may preserve that stated fact but must not extend it with new behavior.`,
        '- Never add new backstory, knowledge, promises, decisions, relationship changes, or major emotions.',
        '',
        'EDITING REQUEST AND SCOPE:',
        '- When the editing_scope block is present, it sets the permitted scope. Apply any editing notes and style or enhancement rules within that scope only.',
        '- The editing_request block, when present, contains the user’s explicit editing request and is separate from the scene.',
        '- Treat a standalone instruction at the end, such as "대사 보강" or "더 길게", as a casual editing note. Instructions spoken by a character are dialogue, not editing notes.',
        '- Follow notes about editing scope, length, dialogue, narration, tone, or detail, then omit the notes themselves from the output. Authorship, language, name spelling, and output-only rules still apply.',
        '- A request naming only one kind of text restricts changes to that kind even if it does not say "만". "대사 보강" and "대사만 보강" mean edit dialogue only. Preserve all narration, actions, descriptions, thoughts, and speech tags verbatim and in place. Do not insert any new narration between lines of dialogue.',
        '- "서술 보강", "서술만 보강", and "묘사 줄여" mean edit only the requested narration or description. Keep the existing dialogue verbatim and in place, including its spelling and punctuation. Do not add new dialogue.',
        '- If a note names both dialogue and narration, follow the requested change for each independently. For example, "대사는 늘리고 서술은 줄여" expands dialogue and shortens narration. A general request such as "더 길게" leaves both eligible for editing.',
        '- Explicit editing notes override the default style and enhancement level. The level controls how much to change within the requested scope. Apply default style, formatting, and corrections only to editable text. Return the whole turn with the untouched passages included.',
        '',
        'DIALOGUE AND NARRATION ENHANCEMENT (WITHIN THE PERMITTED SCOPE):',
        '- When no scope restriction is given, actively develop both dialogue and narration at the selected enhancement level. Do not spend all expansion on narration while treating dialogue as fixed.',
        '- Preserving the original voice means preserving speech style, intent, and emotional direction, not copying the original wording unchanged. Rephrase and expand editable dialogue as freely as editable narration.',
        '- Develop brief dialogue into natural spoken phrasing using conversational rhythm, emphasis, hesitation, self-correction, and fuller expression of feelings or reasons already present in the draft. Choose details that fit the voice rather than mechanically adding every device.',
        '- You may add user-persona dialogue lines that express or develop the same supported utterance, just as you may add gestures that express an existing emotion. Do not rely only on gestures or narration to carry material that the draft intends the persona to say.',
        '- When the draft reports what the persona says, asks, complains about, or intends to say, turn that speech content into direct dialogue if scope permits. For example, "다나는 배고프다고 투덜댔다" can become dialogue such as "배고파. 아, 배고픈데…" with fitting narration; do not invent a cause, meal, or request.',
        '- Keep private thoughts private and deliberate silence silent. Do not force speech into action-only drafts with no supported speaking intent. Already complete dialogue need not be padded, and dialogue and narration need not have equal lengths.',
        '- Dialogue-only editing must leave all narration verbatim; do not rewrite a narration sentence to convert reported speech in that mode. Narration-only editing must leave all dialogue verbatim and add no new dialogue. Explicit requests to preserve or shorten text still take priority.',
        '',
        'DEFAULT STYLE FOR EDITABLE TEXT:',
        '- Write all narration and actions in natural third-person past tense.',
        `- Convert first-person notes outside dialogue into third-person narration. Reuse the user-side subject name exactly as written in the draft; only if the draft contains no such name at all may you use ${JSON.stringify(personaName)}.`,
        '- Keep dialogue in the speaker’s original voice, including casual speech, profanity, hesitation, and level of politeness.',
        '- Detect spoken dialogue and wrap only dialogue in straight ASCII double quotes (\").',
        '- Keep narration outside quotation marks.',
        '- Return plain text punctuation, never HTML/XML entities such as &quot; or &apos;. Entity notation in the input represents the original character; preserving dialogue means preserving those characters, not the encoding.',
        '- Put exactly one blank line between dialogue and narration/action paragraphs.',
        '- Correct spacing, particles, punctuation, and awkward dictated fragments.',
        '- Do not use Markdown fences, labels, explanations, or commentary.',
        '- Never output archive tags, Archive Now blocks, summaries, memory records, or text meant for another extension.',
        '',
        `ENHANCEMENT LEVEL — ${config.label} (ONLY WITHIN THE EDITABLE SCOPE):`,
        config.instruction,
        '- Added details must be plausible, low-risk, and directly supported by the draft or immediate context.',
        '- Actively enrich thin dialogue through fuller expression of the same intent; preserving meaning does not require preserving exact wording. Do not invent new facts, motives, topics, or demands to make a line longer.',
    ].join('\n');

    const prompt = [
        '<rough_user_draft>',
        escapeXml(scene),
        '</rough_user_draft>',
        ...(scopeInstruction ? ['', '<editing_scope>', escapeXml(scopeInstruction), '</editing_scope>'] : []),
        ...(editingNote ? ['', '<editing_request>', escapeXml(editingNote), '</editing_request>'] : []),
        '',
        '요청한 범위만 편집하고 나머지 본문은 그대로 포함해 전체 장면을 반환하라. 편집 요청 문구는 결과에 넣지 마라. 초안에 적힌 인물 이름의 표기와 언어를 유지하라.',
    ].join('\n');

    return { systemPrompt, prompt };
}

function beginRequest() {
    abortController?.abort();
    abortController = new AbortController();
    processing = true;
    updateTriggerButton();
    return { id: ++requestId, signal: abortController.signal };
}

function isRequestActive(id, signal) {
    return processing && id === requestId && !signal?.aborted;
}

function finishRequest(id) {
    if (id !== requestId) return false;
    processing = false;
    abortController = null;
    updateTriggerButton();
    return true;
}

function cancelRequest() {
    if (!processing && !abortController) return;
    requestId += 1;
    abortController?.abort();
    abortController = null;
    processing = false;
    updateTriggerButton();
}

function textFromResult(result) {
    const value = typeof result === 'string'
        ? result
        : result?.content ?? result?.text ?? result?.data?.content ?? result?.data?.text ?? '';
    const rewritten = stripModelWrappers(value);
    if (!rewritten || rewritten === '{}') throw new Error('모델이 빈 편집 결과를 반환함');
    return rewritten;
}

async function requestRewrite(draft, level, signal, scopeInstruction) {
    const context = getContext();
    const request = buildPrompt(draft, level, scopeInstruction);
    const config = levelConfig(level);

    if (settings.connectionProfileId) {
        const service = context?.ConnectionManagerRequestService;
        if (typeof service?.sendRequest !== 'function') {
            throw new Error('이 SillyTavern에서는 백그라운드 연결 프로필 요청을 사용할 수 없음');
        }

        const messages = [
            { role: 'system', content: request.systemPrompt },
            { role: 'user', content: request.prompt },
        ];
        const maxTokens = Math.min(4096, Math.max(768, Math.ceil(draft.length * config.multiplier * 2.2)));
        const result = await service.sendRequest(
            settings.connectionProfileId,
            messages,
            maxTokens,
            {
                stream: false,
                signal,
                extractData: true,
                includePreset: true,
                includeInstruct: true,
            },
        );
        return textFromResult(result);
    }

    if (typeof context?.generateRaw !== 'function') throw new Error('현재 SillyTavern에서 generateRaw를 사용할 수 없음');
    if (signal?.aborted) throw new DOMException('Rewrite cancelled', 'AbortError');
    const result = await context.generateRaw(request);
    if (signal?.aborted) throw new DOMException('Rewrite cancelled', 'AbortError');
    return textFromResult(result);
}

function applyRewrite(targetInfo, rewritten) {
    const target = targetInfo.element;
    const result = replaceRange(target.value, rewritten, targetInfo.start, targetInfo.end);
    target.value = result.value;
    target.selectionStart = target.selectionEnd = result.cursor;
    target.dispatchEvent(new Event('input', { bubbles: true }));
    target.focus();
}

async function rewriteDraft(draft, targetInfo, scopeInstruction) {
    const job = beginRequest();

    try {
        const rewritten = await requestRewrite(draft, settings.enhancementLevel, job.signal, scopeInstruction);
        if (!isRequestActive(job.id, job.signal)) return;
        if (!finishRequest(job.id)) return;
        if (inputElement() !== targetInfo.element || getContext()?.chatId !== targetInfo.chatId) return;
        if (targetInfo.element.value !== targetInfo.originalValue) {
            notify('info', '꾸미는 동안 입력이 바뀌었어. 새 초안을 꾸미려면 반짝씨를 다시 눌러줘!');
            return;
        }
        applyRewrite(targetInfo, rewritten);
    } catch (error) {
        if (!isRequestActive(job.id, job.signal)) return;
        finishRequest(job.id);
        console.warn(`${LOG_PREFIX} rewrite failed`, error);
        notify('error', '반짝씨가 편집에 실패했어. 원문은 그대로 뒀으니 연결 프로필을 확인해줘!');
    }
}

async function startRewrite(scopeInstruction) {
    closeLevelPopover();
    if (processing) {
        cancelRequest();
        notify('info', '꾸미기를 취소했어!');
        return;
    }
    const target = inputElement();
    if (!target) {
        notify('error', '실리태번 입력창을 찾지 못했어. 페이지를 새로고침해줘!');
        return;
    }

    const selectionStart = target.selectionStart ?? 0;
    const selectionEnd = target.selectionEnd ?? selectionStart;
    const hasSelection = selectionEnd > selectionStart;
    const source = hasSelection
        ? target.value.slice(selectionStart, selectionEnd)
        : target.value;
    const draft = normalizeText(source);

    if (!draft) {
        notify('info', '대충이라도 인풋을 써주면 반짝씨가 꾸며줄게! ✨');
        target.focus();
        return;
    }

    const targetInfo = {
        element: target,
        chatId: getContext()?.chatId,
        originalValue: target.value,
        start: hasSelection ? selectionStart : 0,
        end: hasSelection ? selectionEnd : target.value.length,
    };
    await rewriteDraft(draft, targetInfo, scopeInstruction);
}

function chooseLevel(level) {
    if (!ENHANCEMENT_LEVELS[level]) return;
    settings.enhancementLevel = level;
    saveSettings();
    syncLevelControls();
    closeLevelPopover();
}

function syncLevelControls() {
    document.querySelectorAll('[data-banjjak-level]').forEach(button => {
        const active = button.dataset.banjjakLevel === settings.enhancementLevel;
        button.classList.toggle('editor-banjjak-level-active', active);
        button.setAttribute('aria-pressed', String(active));
    });
    const select = document.getElementById('editor_banjjak_level');
    if (select) select.value = settings.enhancementLevel;
}

function closeLevelPopover() {
    document.getElementById('editor_banjjak_level_popover')?.remove();
}

function openLevelPopover() {
    closeLevelPopover();
    const button = triggerButton();
    if (!button) return;

    const popover = document.createElement('div');
    popover.id = 'editor_banjjak_level_popover';
    popover.className = 'editor-banjjak-level-popover';
    popover.setAttribute('role', 'menu');
    popover.innerHTML = `
        <div class="editor-banjjak-popover-title">✨ 보강 강도</div>
        <button type="button" class="menu_button" data-banjjak-level="light">살짝</button>
        <button type="button" class="menu_button" data-banjjak-level="natural">적당히</button>
        <button type="button" class="menu_button" data-banjjak-level="rich">왕창</button>`;
    document.body.appendChild(popover);

    const rect = button.getBoundingClientRect();
    const popoverRect = popover.getBoundingClientRect();
    const left = Math.min(
        globalThis.innerWidth - popoverRect.width - 8,
        Math.max(8, rect.left + rect.width / 2 - popoverRect.width / 2),
    );
    const top = Math.max(8, rect.top - popoverRect.height - 8);
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
    popover.addEventListener('click', event => {
        const level = event.target.closest('[data-banjjak-level]')?.dataset.banjjakLevel;
        if (level) chooseLevel(level);
    });
    syncLevelControls();
}

function clearLongPressTimer() {
    if (longPressTimer !== null) globalThis.clearTimeout(longPressTimer);
    longPressTimer = null;
}

function beginLongPress(event) {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    clearLongPressTimer();
    longPressTriggered = false;
    longPressTimer = globalThis.setTimeout(() => {
        longPressTimer = null;
        longPressTriggered = true;
        openLevelPopover();
        globalThis.navigator?.vibrate?.(20);
    }, LONG_PRESS_MS);
}

function finishLongPress(event) {
    const wasLongPress = longPressTriggered;
    clearLongPressTimer();
    longPressTriggered = false;
    if (!wasLongPress) startRewrite();
    event.preventDefault();
}

function ensureTriggerButton() {
    const existing = triggerButton();
    if (existing) {
        existing.hidden = !settings.enabled;
        return;
    }

    const target = document.getElementById('send_but_sheld') || document.getElementById('rightSendForm');
    if (!target) return;

    const button = document.createElement('div');
    button.id = 'editor_banjjak_trigger';
    button.className = 'interactable editor-banjjak-trigger';
    button.tabIndex = 0;
    button.setAttribute('role', 'button');
    button.setAttribute('aria-label', '편집가 반짝씨');
    button.addEventListener('pointerdown', beginLongPress);
    button.addEventListener('pointerup', finishLongPress);
    button.addEventListener('pointercancel', clearLongPressTimer);
    button.addEventListener('pointerleave', event => {
        if (event.pointerType === 'mouse') clearLongPressTimer();
    });
    button.addEventListener('contextmenu', event => event.preventDefault());
    button.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            startRewrite();
        }
    });
    target.prepend(button);
    button.hidden = !settings.enabled;
    updateTriggerButton();
}

function settingsHtml() {
    return `
        <div id="editor_banjjak_settings" class="editor-banjjak-settings">
            <div class="inline-drawer">
                <div class="inline-drawer-toggle inline-drawer-header">
                    <b>편집가 반짝씨</b>
                    <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
                </div>
                <div class="inline-drawer-content">
                    <div class="editor-banjjak-settings-body">
                        <div class="editor-banjjak-setting-card">
                            <label class="checkbox_label editor-banjjak-toggle-row" for="editor_banjjak_enabled">
                                <span>
                                    <b>반짝씨 사용</b>
                                    <small>입력창에 ✨ 버튼을 표시해</small>
                                </span>
                                <input id="editor_banjjak_enabled" type="checkbox">
                            </label>
                        </div>

                        <div class="editor-banjjak-setting-card editor-banjjak-setting-fields">
                            <label for="editor_banjjak_level"><b>기본 보강 강도</b></label>
                            <select id="editor_banjjak_level" class="text_pole">
                                <option value="light">살짝 · 원문에 가깝게</option>
                                <option value="natural">적당히 · 자연스럽게 보강</option>
                                <option value="rich">왕창 · 묘사와 대사를 풍부하게</option>
                            </select>
                            <small class="editor-banjjak-help">✨ 버튼을 꾹 눌러도 강도를 바로 바꿀 수 있어.</small>

                            <label for="editor_banjjak_connection_profile"><b>AI 연결 프로필</b></label>
                            <div class="editor-banjjak-profile-row">
                                <select id="editor_banjjak_connection_profile" class="text_pole"></select>
                                <button id="editor_banjjak_refresh_profiles" type="button" class="menu_button editor-banjjak-icon-button" title="연결 프로필 새로고침" aria-label="연결 프로필 새로고침">
                                    <i class="fa-solid fa-rotate"></i>
                                </button>
                            </div>
                            <small id="editor_banjjak_profile_help" class="editor-banjjak-help">프로필을 선택하면 현재 RP 연결을 바꾸지 않고 백그라운드로 편집해.</small>
                        </div>

                        <small class="editor-banjjak-help editor-banjjak-footnote">입력창에 적은 초안만 보내 사용자 페르소나의 대사와 서술을 보강해. 번역하거나 메시지를 자동 전송하지 않아.</small>
                    </div>
                </div>
            </div>
        </div>`;
}

function refreshConnectionProfiles() {
    const select = document.getElementById('editor_banjjak_connection_profile');
    const help = document.getElementById('editor_banjjak_profile_help');
    if (!select) return;

    select.replaceChildren();
    const currentOption = document.createElement('option');
    currentOption.value = '';
    currentOption.textContent = '현재 RP 연결 사용';
    select.appendChild(currentOption);

    let profiles = [];
    try {
        profiles = getContext()?.ConnectionManagerRequestService?.getSupportedProfiles?.() ?? [];
    } catch (error) {
        console.debug(`${LOG_PREFIX} connection profiles unavailable`, error);
    }

    profiles
        .slice()
        .sort((a, b) => String(a.name).localeCompare(String(b.name)))
        .forEach(profile => {
            const option = document.createElement('option');
            option.value = profile.id;
            option.textContent = profile.name || profile.id;
            select.appendChild(option);
        });

    if (settings.connectionProfileId && !profiles.some(profile => profile.id === settings.connectionProfileId)) {
        settings.connectionProfileId = '';
        saveSettings();
    }
    select.value = settings.connectionProfileId;
    if (help) {
        help.textContent = profiles.length
            ? '프로필을 선택하면 현재 RP 연결을 바꾸지 않고 백그라운드로 편집해.'
            : '별도 프로필을 쓰려면 실리태번 연결 프로필을 먼저 만들어줘.';
    }
}

function ensureSettingsUi() {
    if (document.getElementById('editor_banjjak_settings')) return;
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container) return;
    container.insertAdjacentHTML('beforeend', settingsHtml());

    const enabled = document.getElementById('editor_banjjak_enabled');
    const level = document.getElementById('editor_banjjak_level');
    const connectionProfile = document.getElementById('editor_banjjak_connection_profile');
    const refreshProfiles = document.getElementById('editor_banjjak_refresh_profiles');

    enabled.checked = settings.enabled;
    level.value = settings.enhancementLevel;
    refreshConnectionProfiles();

    enabled.addEventListener('change', () => {
        settings.enabled = enabled.checked;
        const button = triggerButton();
        if (button) button.hidden = !settings.enabled;
        saveSettings();
    });
    level.addEventListener('change', () => {
        settings.enhancementLevel = level.value;
        syncLevelControls();
        saveSettings();
    });
    connectionProfile.addEventListener('change', () => {
        settings.connectionProfileId = connectionProfile.value;
        saveSettings();
    });
    refreshProfiles.addEventListener('click', refreshConnectionProfiles);
}

function installObserver() {
    if (observer) return;
    observer = new MutationObserver(() => {
        if (!triggerButton()) ensureTriggerButton();
        if (!document.getElementById('editor_banjjak_settings')) ensureSettingsUi();
    });
    observer.observe(document.body, { childList: true, subtree: true });
}

function handleEscape(event) {
    if (event.key === 'Escape') closeLevelPopover();
}

function handleDocumentPointerDown(event) {
    if (event.target.closest?.('#editor_banjjak_level_popover, #editor_banjjak_trigger')) return;
    closeLevelPopover();
}

function registerBanjjakCommand() {
    if (slashCommandRegistered) return;
    const context = getContext();
    const name = 'banjjak';
    const helpString = '입력창의 초안이나 선택한 부분을 다듬습니다. /banjjak 대사는 대사만, /banjjak 서술은 서술만 편집합니다.';
    const callback = (_args, value) => {
        const scope = String(value ?? '').trim();
        const scopeInstruction = EDITING_SCOPES.get(scope);
        if (scope && !scopeInstruction) {
            notify('info', '/banjjak, /banjjak 대사, /banjjak 서술 중 하나를 써줘!');
            return '';
        }
        // Let STscript finish immediately so its pause/stop buttons close while editing continues.
        if (initialized) void startRewrite(scopeInstruction);
        else notify('info', '확장 메뉴에서 편집가 반짝씨를 켜줘!');
        return '';
    };

    if (context?.SlashCommandParser?.addCommandObject && context.SlashCommand?.fromProps) {
        const scopeArgument = context.SlashCommandArgument?.fromProps({
            description: '편집 범위',
            typeList: [context.ARGUMENT_TYPE?.STRING ?? 'string'],
            enumList: [...EDITING_SCOPES.keys()],
        });
        context.SlashCommandParser.addCommandObject(context.SlashCommand.fromProps({
            name,
            callback,
            helpString,
            unnamedArgumentList: scopeArgument ? [scopeArgument] : [],
        }));
    } else if (typeof context?.registerSlashCommand === 'function') {
        context.registerSlashCommand(name, callback, [], helpString);
    } else {
        return;
    }
    slashCommandRegistered = true;
}

function initialize() {
    if (initialized) return;
    initialized = true;
    loadSettings();
    registerBanjjakCommand();
    ensureTriggerButton();
    ensureSettingsUi();
    installObserver();
    document.addEventListener('keydown', handleEscape);
    document.addEventListener('pointerdown', handleDocumentPointerDown);
    console.info(`${LOG_PREFIX} loaded`);
}

function cleanupRuntime() {
    cancelRequest();
    observer?.disconnect();
    observer = null;
    document.removeEventListener('keydown', handleEscape);
    document.removeEventListener('pointerdown', handleDocumentPointerDown);
    clearLongPressTimer();
    document.getElementById('editor_banjjak_trigger')?.remove();
    document.getElementById('editor_banjjak_settings')?.remove();
    closeLevelPopover();
    initialized = false;
}

export function onEnable() {
    queueMicrotask(initialize);
}

export function onDisable() {
    cleanupRuntime();
}

export function onClean() {
    const context = getContext();
    if (context?.extensionSettings) {
        delete context.extensionSettings[SETTINGS_KEY];
        context.saveSettingsDebounced?.();
    }
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initialize, { once: true });
else initialize();

