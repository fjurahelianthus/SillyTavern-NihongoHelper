import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isUserContent, allowsHover, alignRuby, candidates, readerSpans, shardKey, resolveSelection } from '../src/reader.js';

const data = key => JSON.parse(readFileSync(new URL('../data/reader/' + key + '.json', import.meta.url)));
const find = word => data(shardKey(word))[word];

test('aligns multiple kanji runs and falls back safely', () => {
    assert.deepEqual(alignRuby('取り戻す', 'とりもどす'), [['取','と'], ['り',''], ['戻','もど'], ['す','']]);
    assert.deepEqual(alignRuby('お祝い', 'おいわい'), [['お',''], ['祝','いわ'], ['い','']]);
    assert.deepEqual(alignRuby('明日', 'あす'), [['明日','あす']]);
    assert.deepEqual(alignRuby('大人しい', 'おとな'), [['大人しい','おとな']]);
});

test('ambiguous spellings and proper names resolve offline', async () => {
    assert.deepEqual(Object.keys(find('人気')).sort(), ['にんき','ひとけ','ひとげ','じんき'].sort());
    assert.match(find('人気')['にんき'], /人气、受欢迎程度/);
    assert.match(find('生物')['なまもの'], /生鲜/);
    assert.equal(find('小鳥遊')['たかなし'], '姓氏');
    assert.equal((await candidates('取り戻し', '取り戻す', word => word === '取り戻す' && find(word))).key, '取り戻す');
    assert.deepEqual((await candidates('未登録の言葉', '', () => null)).entries, {});
});

test('proper names fill gaps without overriding contextual readings', () => {
    const tokens = [['小鳥','コトリ'],['遊'],['さん','サン'],['人気','ヒトケ'],['架空語彙外']]
        .map(([surface_form,reading]) => ({surface_form,reading}));
    const result = readerSpans(tokens, data('readings'));
    assert.deepEqual(result.map(t => t.reading), ['たかなし','さん','ひとけ','']);
    assert.equal(result.map(t => t.surface).join(''), '小鳥遊さん人気架空語彙外');
});

test('exact hits keep kana outside ruby without further tokenizing', async () => {
    const [part] = await resolveSelection('甘えん坊', '', '', () => assert.fail('unexpected split'), find);
    assert.deepEqual(alignRuby(part.surface, Object.keys(part.entries)[0]),
        [['甘','あま'], ['えん',''], ['坊','ぼう']]);
});

test('selection fallback keeps compounds and looks up their glosses', async () => {
    const tokenize = () => [
        { surface_form: '一番', reading: 'イチバン' },
        { surface_form: '特等', reading: 'トクトウ' },
        { surface_form: '席', reading: 'セキ' },
    ];
    const parts = await resolveSelection('一番特等席', '', '', tokenize, find, { 特等席: 'とくとうせき' });
    assert.deepEqual(parts.map(p => [p.surface, p.reading]), [['一番','いちばん'], ['特等席','とくとうせき']]);
    assert.match(parts[1].entries['とくとうせき'], /特别席位/);
});

test('unlisted tokens retain readings and unknown characters stay unannotated', async () => {
    const parts = await resolveSelection('架空語龍', '', '', () => [
        { surface_form: '架空語', reading: 'カクウゴ' }, { surface_form: '龍', reading: '*' },
    ], () => null);
    assert.deepEqual(parts.map(p => p.reading), ['かくうご', '']);
    assert.equal(parts.map(p => p.surface).join(''), '架空語龍');
});

test('passive hover ignores particles but explicit lookup remains available', async () => {
    for (const pos of ['助詞', '助動詞', '記号']) assert.equal(allowsHover(pos), false);
    for (const pos of ['名詞', '動詞', '形容詞']) assert.equal(allowsHover(pos), true);
    assert.ok((await candidates('の', '', find)).entries['の']);
    assert.match(find('上書き')['うわがき'], /覆盖写入/);
});

test('exclude user messages, editor fields and text selections inside them', () => {
    function element(selector) {
        return { nodeType: 1, closest: selectors => selectors.split(', ').includes(selector) ? {} : null };
    }
    for (const selector of ['.mes[is_user="true"]', 'textarea', 'input', '#send_textarea', '[contenteditable]:not([contenteditable="false"])']) {
        assert.ok(isUserContent(element(selector)));
        assert.ok(isUserContent({ nodeType: 3, parentElement: element(selector) }));
    }
    assert.equal(isUserContent(element('.mes[is_user="false"]')), false);
    assert.equal(isUserContent(null), false);
});
