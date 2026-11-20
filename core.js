export const ENHANCEMENT_LEVELS = Object.freeze({
    light: Object.freeze({
        label: '살짝',
        multiplier: 1.35,
        instruction: 'Polish dialogue and narration equally lightly within the permitted scope. Where sparse, add a brief spoken phrase or a short narration detail that develops the existing intent. Improve spoken rhythm as well as narrative flow. Keep the result close to the original length.',
    }),
    natural: Object.freeze({
        label: '적당히',
        multiplier: 2.1,
        instruction: 'Expand both editable dialogue and narration naturally with equal attention. Develop sparse user-persona dialogue into fuller, expressive spoken phrases or connected lines using fitting rhythm, emphasis, and supported emotional nuance. Add fitting gestures, expressions, and transitions alongside it so the turn feels complete without repetitive padding.',
    }),
    rich: Object.freeze({
        label: '왕창',
        multiplier: 3.5,
        instruction: 'Expand both editable dialogue and narration richly with equal attention. Develop user-persona speech through fuller phrasing, connected dialogue lines, varied rhythm, and layered expression of the feelings and reasons already present. Give dialogue as much creative development as body language, sensory detail, inner reaction, and pacing, while staying focused on the exact intent of the draft.',
    }),
});

export function normalizeText(value) {
    return String(value ?? '')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/ *\n */g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

export function stripModelWrappers(value) {
    let text = normalizeText(value);
    text = text.replace(/^```(?:text|markdown|md)?\s*/i, '').replace(/\s*```$/i, '').trim();
    text = text
        .replace(/<archive[-_ ]?now\b[^>]*>[\s\S]*?<\/archive[-_ ]?now\s*>/gi, '')
        .replace(/<archive[-_ ]?now\b[^>]*>[\s\S]*$/gi, '')
        .replace(/<\/?archive[-_ ]?now\b[^>]*>/gi, '')
        .trim();

    for (const prefix of [
        /^편집(?:된)?\s*(?:문장|결과|텍스트|본)\s*[:：]\s*/i,
        /^결과\s*[:：]\s*/i,
        /^rewritten\s*(?:text)?\s*[:：]\s*/i,
    ]) {
        text = text.replace(prefix, '');
    }

    // Restore quote entities copied from older prompts, including one extra
    // escaping layer after re-editing. Do not decode markup or arbitrary HTML.
    return text
        .replace(/&(?:amp;)?(?:quot|#0*34|#x0*22);/gi, '"')
        .replace(/&(?:amp;)?(?:apos|#0*39|#x0*27);/gi, "'")
        .trim();
}

export function escapeXml(value) {
    // Used inside element text, never attributes: quotes need no escaping.
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
}

export function sanitizeName(value, fallback) {
    return normalizeText(value)
        .replace(/[<>\r\n]/g, ' ')
        .trim()
        .slice(0, 80) || fallback;
}

export function withTopicParticle(name) {
    const lastCharacter = Array.from(String(name ?? '')).at(-1) ?? '';
    const codePoint = lastCharacter.codePointAt(0) ?? 0;
    const isHangulSyllable = codePoint >= 0xAC00 && codePoint <= 0xD7A3;
    const hasFinalConsonant = isHangulSyllable && (codePoint - 0xAC00) % 28 !== 0;
    return `${name}${hasFinalConsonant ? '은' : '는'}`;
}

export function levelConfig(level) {
    return ENHANCEMENT_LEVELS[level] ?? ENHANCEMENT_LEVELS.natural;
}

export function replaceRange(source, replacement, start, end) {
    const original = String(source ?? '');
    const value = normalizeText(replacement);
    const safeStart = Number.isInteger(start) ? Math.max(0, Math.min(start, original.length)) : 0;
    const safeEnd = Number.isInteger(end) ? Math.max(safeStart, Math.min(end, original.length)) : original.length;
    return {
        value: original.slice(0, safeStart) + value + original.slice(safeEnd),
        cursor: safeStart + value.length,
    };
}

