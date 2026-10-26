export const ENHANCEMENT_LEVELS = Object.freeze({
    light: Object.freeze({
        label: '살짝',
        multiplier: 1.35,
        instruction: 'Polish lightly. Add at most one or two short narration details only where the draft feels abruptly empty. Keep the result close to the original length.',
    }),
    natural: Object.freeze({
        label: '적당히',
        multiplier: 2.1,
        instruction: 'Expand naturally. Add fitting user-persona gestures, expressions, transitions, and modest dialogue detail so the turn feels complete without becoming verbose.',
    }),
    rich: Object.freeze({
        label: '왕창',
        multiplier: 3.5,
        instruction: 'Expand richly. Add layered user-persona body language, sensory detail, inner reaction, pacing, and fuller dialogue while staying focused on the exact intent of the draft.',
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

    return text.trim();
}

export function escapeXml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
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
