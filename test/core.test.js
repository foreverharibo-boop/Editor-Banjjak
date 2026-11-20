import test from 'node:test';
import assert from 'node:assert/strict';

import {
    escapeXml,
    levelConfig,
    normalizeText,
    replaceRange,
    stripModelWrappers,
    withTopicParticle,
} from '../core.js';

test('draft encoding preserves dialogue quotes while protecting block boundaries', () => {
    assert.equal(escapeXml('"안녕." Don\'t <tag> &'), '"안녕." Don\'t &lt;tag&gt; &amp;');
    assert.equal(escapeXml('</rough_user_draft>'), '&lt;/rough_user_draft&gt;');
});

test('quoted dialogue survives encoded model echoes without changing its words', () => {
    for (const quote of ['&quot;', '&#34;', '&#x22;', '&amp;quot;', '&amp;#034;']) {
        assert.equal(stripModelWrappers(`${quote}나, 처음이란 말이야.${quote}`), '"나, 처음이란 말이야."');
    }
    assert.equal(stripModelWrappers('Don&apos;t / Don&#39;t / Don&#x27;t'), "Don't / Don't / Don't");
    assert.equal(stripModelWrappers('&lt;script&gt; &amp; &unknown;'), '&lt;script&gt; &amp; &unknown;');
    assert.equal(stripModelWrappers('"원래 대사."\n\n그는 웃었다.'), '"원래 대사."\n\n그는 웃었다.');
});

test('normalizes dictated whitespace', () => {
    assert.equal(normalizeText('  안녕   뭐해\r\n\r\n  지금  '), '안녕 뭐해\n\n지금');
});

test('strips common model wrappers', () => {
    assert.equal(stripModelWrappers('```text\n"안녕."\n```'), '"안녕."');
    assert.equal(stripModelWrappers('편집본: 다나는 걸었다.'), '다나는 걸었다.');
    assert.equal(
        stripModelWrappers('"그만해."\n\n다나는 손을 뿌리쳤다.\n\n<archive-now>Do not include this.</archive-now>'),
        '"그만해."\n\n다나는 손을 뿌리쳤다.',
    );
    assert.equal(stripModelWrappers('다나는 웃었다.\n<archive-now>unfinished'), '다나는 웃었다.');
});

test('chooses a Korean topic particle', () => {
    assert.equal(withTopicParticle('다나'), '다나는');
    assert.equal(withTopicParticle('담은'), '담은은');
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

