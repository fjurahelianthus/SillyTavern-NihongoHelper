"""Extract local loanword origins from words.zip and kaikki-ja.jsonl (see data/reader/README.md)."""
import json
import re
from collections import defaultdict
from pathlib import Path
from zipfile import ZipFile

out = Path(__file__).resolve().parents[1] / 'data' / 'reader' / 'origins.json'
katakana = re.compile('[ァ-ヺー・]+').fullmatch
languages = dict(zip(
    'eng ger fre chi por dut lat kor ita rus spa san ara gre vie tur tha hin fin heb swe may mon nor hun dan cze ukr tgl khm tib bur yid pol kur urd uzb nep per'.split(),
    'en de fr zh pt nl la ko it ru es sa ar el vi tr th hi fi he sv ms mn no hu da cs uk tl km bo my yi pl ku ur uz ne fa'.split()))
origins = defaultdict(list)
clips = defaultdict(set)
variants = []


def add(word, lang, spelling, kind='loan', via=''):
    if not spelling or not lang or lang == 'ja' or not katakana(word):
        return
    spelling = re.sub(r'<[^>]*>', '', spelling).strip()
    if not spelling or not any(c.isalpha() for c in spelling) or len(spelling) > 100:
        return
    if any(c in spelling for c in '{}[]<>|') or spelling == word:
        return
    lang = languages.get(lang, lang)
    for prev in origins[word]:
        if prev[0] == lang and prev[1].casefold() == spelling.casefold():
            if via and not prev[3]:
                prev[3] = via
            if kind == 'wasei':
                prev[2] = kind
            return
    origins[word].append([lang, spelling, kind, via])


with ZipFile('words.zip') as z:
    for line in z.open(z.namelist()[0]):
        if not line.startswith(b'{"id":'):
            continue
        row = json.JSONDecoder().raw_decode(line.decode())[0]
        spellings = [k['text'] for k in row['kana'] if katakana(k['text'])]
        if not spellings:
            continue
        if not row['kanji'] and len(spellings) > 1:
            variants.append(spellings)
        for sense in row['sense']:
            for kana in row['kana']:
                word = kana['text']
                if '*' not in sense['appliesToKana'] and word not in sense['appliesToKana']:
                    continue
                if 'abbr' in sense['misc'] and len(sense['related']) == 1:
                    full = sense['related'][0][0]
                    if katakana(full) and full.startswith(word[0]) and len(full) > len(word):
                        clips[word].add(full)
                for source in sense['languageSource']:
                    if source['full']:
                        add(word, source['lang'], source.get('text'), 'wasei' if source['wasei'] else 'loan')


def components(args, start):
    return ' '.join(args[str(i)] for i in range(start, 10) if args.get(str(i)))


with open('kaikki-ja.jsonl', encoding='utf8') as f:
    for line in f:
        if '"etymology_templates"' not in line:
            continue
        row = json.loads(line)
        word = row['word']
        if not katakana(word) or row.get('lang_code') != 'ja':
            continue
        for template in row['etymology_templates']:
            name = template['name'].rstrip('+')
            a = template.get('args', {})
            lang, term = a.get('2', ''), a.get('3', '')
            if name in ('wasei eigo', 'waei'):
                add(word, 'en', components(a, 1), 'wasei')
            elif a.get('1') != 'ja':
                continue
            elif name == 'pseudo-loan':
                add(word, lang, components(a, 3), 'wasei')
            elif name in ('bor', 'borrowed', 'lbor', 'learned borrowing', 'slbor', 'ubor'):
                add(word, lang, term)
            elif name in ('clip', 'clipping', 'short for') and katakana(lang):
                clips[word].add(lang)
            elif name in ('ety', 'etymon'):
                if lang == ':bor' and ':' in term:
                    add(word, *term.split(':', 1))
                elif lang == ':clip' and katakana(term):
                    clips[word].add(term)


def fill_variants():
    # Only propagate a unique spelling across an explicit set of JMdict variants.
    for group in variants:
        sources = {tuple(x) for w in group for x in origins.get(w, ())}
        if len(sources) == 1:
            for w in group:
                if w not in origins:
                    add(w, *next(iter(sources)))


fill_variants()


def expand(word, seen):
    if word in seen or len(seen) >= 6:
        return
    for full in sorted(clips.get(word, ())):
        yield from [(full, item) for item in origins.get(full, ())]
        yield from expand(full, seen | {word})


for word in sorted(clips):
    for full, (lang, term, kind, _) in list(expand(word, set())):
        add(word, lang, term, kind, full)

fill_variants()
out.write_text(json.dumps(dict(sorted(origins.items())), ensure_ascii=False, separators=(',', ':')), encoding='utf8')
print(len(origins), out.stat().st_size)
