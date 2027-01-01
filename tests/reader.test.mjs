import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { wordAtOffset, groupReadings, inflectionAt, isUserContent, allowsAutoLookup, alignRuby, candidates, readerSpans, shardKey, resolveSelection } from '../src/reader.js';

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

test('hover and tap ignore particles but explicit lookup remains available', async () => {
    for (const pos of ['助詞', '助動詞', '記号']) assert.equal(allowsAutoLookup({ pos, surface: 'テスト' }), false);
    for (const pos of ['名詞', '動詞', '形容詞']) assert.equal(allowsAutoLookup({ pos, surface: 'テスト' }), true);
    assert.ok((await candidates('の', '', find)).entries['の']);
    assert.match(find('上書き')['うわがき'], /覆盖写入/);
});

test('automatic lookup skips isolated kana regardless of POS but keeps whole words and kanji', () => {
    for (const surface of ['ん', 'の', 'お', 'っ', 'カ', 'ｶﾞ', 'か\u3099', 'ー']) {
        assert.equal(allowsAutoLookup({ surface, pos: '名詞' }), false, surface);
    }
    for (const surface of ['猫', '人気', 'いい', 'こんにちは', 'テレビ', 'お茶']) {
        assert.equal(allowsAutoLookup({ surface, pos: '名詞' }), true, surface);
    }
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

// Kuromoji/IPADIC splits auxiliaries into individual tokens.
const token = (surface_form, basic_form, pos, pos_detail_1, conjugated_type) =>
    ({ surface_form, basic_form, pos, pos_detail_1, conjugated_type });
const past = token('た', 'た', '助動詞', '*', '特殊・タ');

test('causative passive works on hover and on a fresh selection, stopping at a particle', async () => {
    const tokens = [
        token('食べ', '食べる', '動詞', '自立', '一段'),
        token('させ', 'させる', '動詞', '接尾'),
        token('られ', 'られる', '動詞', '接尾'), past,
    ];
    const spans = readerSpans([...tokens, token('の', 'の', '助詞', '終助詞')]);
    assert.deepEqual(spans.map(s => s.surface), ['食べさせられた', 'の']);
    const [part] = await resolveSelection(spans[0].surface, '', '', () => tokens, find);
    assert.equal(part.key, '食べる');
    assert.equal(part.inflection, '使役被动 · 过去');
    assert.equal(part.inflection, spans[0].inflection);
    assert.ok(part.entries['たべる']);
});

test('polite negative past and adjective negative past', () => {
    const negative = token('なかっ', 'ない', '助動詞');
    const polite = inflectionAt([
        token('行き', '行く', '動詞'), token('ませ', 'ます', '助動詞'),
        token('ん', 'ん', '助動詞'), token('でし', 'です', '助動詞'), past,
    ], 0);
    assert.equal(polite.inflection, '礼貌 · 否定 · 过去');
    assert.equal(polite.end, 5);
    const adj = inflectionAt([token('高く', '高い', '形容詞'), negative, past], 0);
    assert.equal(adj.base, '高い');
    assert.equal(adj.inflection, '否定 · 过去');
});

test('potential candidate needs a godan entry and does not replace a lexical reading', () => {
    const index = data('potential');
    const form = word => inflectionAt([token(word, word, '動詞', '自立', '一段')], 0, index);
    assert.equal(form('読める').potential, '読む');
    assert.equal(form('読める').base, '読める');
    assert.equal(form('食べる'), null);
});

test('an exact dictionary hit can still be an ambiguous inflection', async () => {
    const [form] = await resolveSelection('食べられる', '', '', () => [
        token('食べ', '食べる', '動詞'), token('られる', 'られる', '動詞', '接尾'),
    ], find);
    assert.equal(form.base, '食べる');
    assert.equal(form.inflection, '被动／可能／敬语');
});

test('suru noun keeps its full lemma even when only the noun has a gloss', async () => {
    const [part] = await resolveSelection('勉強しました', '', '', () => [
        token('勉強', '勉強', '名詞', 'サ変接続'), token('し', 'する', '動詞'),
        token('まし', 'ます', '助動詞'), past,
    ], k => k === '勉強' ? find(k) : null);
    assert.equal(part.base, '勉強する');
    assert.equal(part.inflection, '礼貌 · 过去');
    assert.equal(part.key, '勉強');
});

test('origins keep direct loans, abbreviations, variants and alternative sources distinct', () => {
    const origins = data('origins');
    assert.deepEqual(origins['アルバイト'], [['de', 'Arbeit', 'loan', '']]);
    assert.deepEqual(origins['テレビ'], [['en', 'television', 'loan', 'テレビジョン']]);
    assert.equal(origins['スマホ'][0][3], 'スマートフォン');
    assert.equal(origins['コンピュータ'][0][1], 'computer');
    assert.deepEqual(origins['コンピュータ'], origins['コンピューター']);
    assert.equal(origins['サラリーマン'][0][2], 'wasei');
    assert.deepEqual(origins['パン'].map(row => row[1]).sort(), ['pan', 'pão']);
    assert.equal(origins['カタカナ'], undefined);
});

test('same gloss groups alternate readings without merging unrelated meanings', () => {
    const rows = groupReadings(Object.entries(find('人気')));
    assert.deepEqual(rows.find(g => g.gloss === '人的气息、人迹').readings, ['ひとけ','ひとげ']);
    assert.equal(rows.length, 3);
    assert.equal(groupReadings(Object.entries(find('高い'))).length, 1);
    assert.deepEqual(groupReadings(Object.entries(find('日本')))[0].readings, ['にほん','にっぽん']);
});

test('drop English-only glosses but keep readings and group names separately', () => {
    const rows = groupReadings([['くる','来；come'], ['クる','来'], ['あす','tomorrow'],
        ['ひもと','姓氏'], ['やまと','姓氏']]);
    assert.deepEqual(rows, [
        {gloss:'来', namesOnly:false, readings:['くる']},
        {gloss:'', namesOnly:false, readings:['あす']},
        {gloss:'姓氏', namesOnly:true, readings:['ひもと','やまと']},
    ]);
});

test('English-only senses keep their original readings without fallback definitions', () => {
    assert.equal(find('一刀')['ひとかたな'], '');
    assert.equal(find('フツーに')['フツーに'], '');
    assert.equal(data('origins')['ゲーム'][0][1], 'game');
});
test('numeral readings share one sense while additional meanings stay specific', () => {
    const groups = groupReadings(Object.entries(find('一')));
    const one = groups.filter(g => g.gloss === '一');
    assert.equal(one.length, 1);
    for (const kana of ['いち', 'ひと', 'ひ']) assert.ok(one[0].readings.includes(kana));
    assert.deepEqual(groups.find(g => g.gloss === '其一').readings, ['ひとつ']);
    assert.deepEqual(groups.find(g => g.gloss === '最、最好').readings, ['いっち']);
    assert.equal(groupReadings(Object.entries(find('二'))).filter(g => !g.namesOnly).length, 1);
});

test('hover resolves a word inside a long original text without processing history', () => {
    const before = '昨日は雨だった。'.repeat(10000);
    const after = '続き'.repeat(10000);
    const text = before + '人気の店。' + after;
    const tokenize = input => {
        assert.equal(input, '人気の店');
        return [
            { surface_form: '人気', reading: 'ニンキ', pos: '名詞' },
            { surface_form: 'の', reading: 'ノ', pos: '助詞' },
            { surface_form: '店', reading: 'ミセ', pos: '名詞' },
        ];
    };
    const hit = wordAtOffset(text, before.length + 1, tokenize);
    assert.equal(hit.surface, '人気');
    assert.equal(hit.offset, before.length);
    assert.equal(hit.reading, 'にんき');
    assert.equal(allowsAutoLookup(wordAtOffset(text, before.length + 2, tokenize)), false);
    assert.equal(wordAtOffset('abc', 1, () => assert.fail('unexpected tokenization')), null);
});

test('hover limits long unpunctuated text and preserves conjugated span offsets', () => {
    wordAtOffset('字'.repeat(100000), 50000, input => {
        assert.equal(input.length, 192);
        return [];
    });
    const text = '私が食べた。';
    const hit = wordAtOffset(text, 4, () => [
        token('私', '私', '名詞'), token('が', 'が', '助詞'),
        token('食べ', '食べる', '動詞'), past,
    ]);
    assert.equal(hit.surface, '食べた');
    assert.ok(allowsAutoLookup(hit));
    assert.equal(hit.offset, 2);
    assert.equal(hit.inflection, '过去');
});
