"""Build reader shards with Python 3. See data/reader/README.md."""
import json
from pathlib import Path
from zipfile import ZipFile

out = Path(__file__).resolve().parents[1] / 'data' / 'reader'
out.mkdir(exist_ok=True)
zh = {}
shards = [{} for _ in range(128)]
index = {}

def gloss(node):
    if isinstance(node, list):
        for item in node:
            yield from gloss(item)
    elif isinstance(node, dict):
        kind = node.get('data', {}).get('content')
        if kind == 'glossary':
            for item in (node['content'] if isinstance(node['content'], list) else [node['content']]):
                if isinstance(item, dict) and isinstance(item.get('content'), str):
                    yield item['content']
        elif kind == 'info-gloss-content' and isinstance(node['content'], str):
            yield node['content']
        else:
            yield from gloss(node.get('content'))

with ZipFile('zh.zip') as z:
    for f in z.namelist():
        if not f.startswith('term_bank_'):
            continue
        for row in json.loads(z.read(f)):
            if row[6] not in zh:
                items = list(dict.fromkeys(gloss(row[5])))[:2]
                if items:
                    zh[row[6]] = '、'.join(items)[:65]
print('Chinese glosses', len(zh), flush=True)

def entries(file):
    with ZipFile(file) as z:
        for line in z.open(z.namelist()[0]):
            if line.startswith(b'{"id":'):
                yield json.JSONDecoder().raw_decode(line.decode())[0]

def add(word, reading, label):
    bucket = shards[sum(map(ord, word)) % len(shards)]
    values = bucket.setdefault(word, {})
    old = values.setdefault(reading, '')
    if label not in old.split('；') and (not old or len(old) < 50):
        values[reading] = '；'.join(filter(None, [old, label]))

# Short labels for ambiguous readings where a literal gloss is misleading.
overrides = {
    ('上書き', 'うわがき'): '覆盖写入（文件、数据等）；信封或包裹上的收件地址、题字',
    ('上書', 'うわがき'): '覆盖写入（文件、数据等）；信封或包裹上的收件地址、题字',
    ('人気', 'にんき'): '人气、受欢迎程度', ('人気', 'ひとけ'): '人的气息、人迹',
    ('人気', 'ひとげ'): '人的气息、人迹', ('人気', 'じんき'): '民情、风气',
    ('上手', 'うわて'): '上风、技高一筹', ('上手', 'かみて'): '上方、舞台左侧（观众右侧）',
}
# Only derive potential forms from JMdict entries marked as godan verbs.
potential = {}
godan = dict(zip('うくぐすつぬぶむる', 'えけげせてねべめれ'))
for w in entries('words.zip'):
    for kana in w['kana']:
        r = kana['text']
        for k in w['kanji'] or [None]:
            s = k['text'] if k else r
            if '*' not in kana['appliesToKanji'] and s not in kana['appliesToKanji']:
                continue
            if k:
                index.setdefault(s, r)
            senses = [x for x in w['sense'] if ('*' in x['appliesToKana'] or r in x['appliesToKana']) and ('*' in x['appliesToKanji'] or s in x['appliesToKanji'])]
            if not senses:
                continue
            if k and s[-1] in godan and any(tag.startswith('v5') for sense in senses for tag in sense['partOfSpeech']):
                potential[s[:-1] + godan[s[-1]] + 'る'] = s
            label = zh.get(int(w['id'])) if senses[0] is w['sense'][0] else None
            if label and len(senses) != len(w['sense']):
                label = label.split('、')[0]
            # Keep readings even if this sense has no Chinese gloss.
            label = label or ''
            add(s, r, overrides.get((s, r), label))
            if k:
                add(r, r, label)

types = {'surname':'姓氏','place':'地名','station':'车站','org':'组织','company':'公司','product':'产品','work':'作品','given':'名字','fem':'女性名','masc':'男性名','person':'人名','unclass':'专名','group':'团体','ship':'船名','fict':'虚构人物'}
for w in entries('names.zip'):
    label = types.get(next(iter(w['translation'][0]['type']), ''), '专名')
    for kana in w['kana']:
        for k in w['kanji'] or [None]:
            s = k['text'] if k else kana['text']
            if '*' in kana['appliesToKanji'] or s in kana['appliesToKanji']:
                add(s, kana['text'], label)

def save(name, data):
    (out / (name + '.json')).write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')), encoding='utf8')
# Only unambiguous family/place names enter the automatic fallback index.
for bucket in shards:
    for word, rows in bucket.items():
        if len(rows) == 1 and word not in index and len(word) >= 2 and all('一' <= c <= '龯' for c in word):
            reading, label = next(iter(rows.items()))
            if label in ('姓氏', '地名'):
                index[word] = '@' + reading
save('readings', index)
save('potential', potential)
for i, shard in enumerate(shards):
    save(str(i), shard)
print(len(index), sum(map(len, shards)))
