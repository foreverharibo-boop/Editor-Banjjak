import test from 'node:test';
import assert from 'node:assert/strict';

import {
    levelConfig,
    normalizeText,
    recentChatExcerpt,
    replaceRange,
    stripModelWrappers,
    withTopicParticle,
} from '../core.js';

test('normalizes dictated whitespace', () => {
    assert.equal(normalizeText('  안녕   뭐해\r\n\r\n  지금  '), '안녕 뭐해\n\n지금');
});

test('strips common model wrappers', () => {
    assert.equal(stripModelWrappers('```text\n"안녕."\n```'), '"안녕."');
    assert.equal(stripModelWrappers('편집본: 다나는 걸었다.'), '다나는 걸었다.');
});

test('chooses a Korean topic particle', () => {
    assert.equal(withTopicParticle('다나'), '다나는');
    assert.equal(withTopicParticle('담은'), '담은은');
});

test('builds a bounded recent chat excerpt and skips system messages', () => {
    const excerpt = recentChatExcerpt([
        { is_system: true, mes: 'hidden instruction' },
        { is_user: false, name: 'Chris', mes: '<웃었다>' },
        { is_user: true, name: 'Dana', mes: '왜 웃어?' },
    ]);
    assert.equal(
        excerpt,
        '<message role="character" name="Chris">&lt;웃었다&gt;</message>\n<message role="user" name="Dana">왜 웃어?</message>',
    );
});

test('falls back to the natural enhancement level', () => {
    assert.equal(levelConfig('unknown').label, '적당히');
});

test('replaces only the captured input range', () => {
    assert.deepEqual(replaceRange('앞 대충 뒤', '예쁜 문장', 2, 4), {
        value: '앞 예쁜 문장 뒤',
        cursor: 7,
    });
});
