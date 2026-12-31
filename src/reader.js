import { deinflect } from './deinflect.js';

const hira = text => text.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96));
const han = /[\p{Script=Han}々]/u;
const wordSelector = '#chat :is(.nihongo-word,.custom-nihongo-word)[data-word]';
// Exclude authored messages and editors, including selections with text-node endpoints.
const excludedSelector = '.mes[is_user="true"], textarea, input, [contenteditable]:not([contenteditable="false"]), #send_textarea';
export function isUserContent(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return Boolean(el?.closest(excludedSelector));
}

let readings = {};
const cache = new Map();

async function fetchData(name) {
    const response = await fetch(new URL('../data/reader/' + name + '.json', import.meta.url));
    if (!response.ok) throw new Error('Reader data: ' + response.status);
    return response.json();
}

export function shardKey(word) {
    return [...word].reduce((sum, ch) => sum + ch.codePointAt(0), 0) % 128;
}

async function lookup(word) {
    const key = shardKey(word);
    if (!cache.has(key)) {
        if (cache.size >= 12) cache.delete(cache.keys().next().value);
        cache.set(key, fetchData(key).catch(error => {
            cache.delete(key);
            throw error;
        }));
    }
    const data = await cache.get(key);
    return Object.hasOwn(data, word) ? data[word] : null;
}

// Align literal kana between groups of kanji. A failed alignment keeps one ruby
// over the complete word, rather than attaching the whole reading to one kanji.
export function alignRuby(word, reading) {
    const parts = word.match(/[\p{Script=Han}々]+|[^\p{Script=Han}々]+/gu) || [];
    if (parts.length <= 1 || parts.length > 30) return [[word, reading]];
    const sound = hira(reading);
    const failed = new Set();
    function match(i, offset) {
        if (i === parts.length) return offset === sound.length ? [] : null;
        const key = i + ':' + offset;
        if (failed.has(key)) return null;
        const part = parts[i];
        if (han.test(part)) {
            for (let end = offset + 1; end <= sound.length; end++) {
                const rest = match(i + 1, end);
                if (rest) return [[part, sound.slice(offset, end)], ...rest];
            }
        } else if (sound.startsWith(hira(part), offset)) {
            const rest = match(i + 1, offset + part.length);
            if (rest) return [[part, ''], ...rest];
        }
        failed.add(key);
        return null;
    }
    return match(0, 0) || [[word, reading]];
}

export function readerSpans(tokens, index = readings) {
    const spans = [];
    for (let start = 0; start < tokens.length;) {
        const t = tokens[start];
        let surface = t.surface_form;
        let reading = t.reading && t.reading !== '*' ? hira(t.reading) : '';
        let end = start + 1;
        // Only replace the tokenizer reading for an unambiguous name when
        // it contains an unknown token or directly precedes an honorific.
        let candidate = '';
        let sound = '';
        let missing = false;
        for (let j = start; j < Math.min(start + 5, tokens.length); j++) {
            const next = tokens[j];
            if (next.pos === '記号') break;
            candidate += next.surface_form;
            if (!next.reading || next.reading === '*') missing = true;
            else sound += hira(next.reading);
            if (!Object.hasOwn(index, candidate)) continue;
            const value = index[candidate];
            const isName = value.startsWith('@');
            const suffix = tokens[j + 1]?.surface_form;
            const beforeTitle = /^(さん|ちゃん|さま|様|くん|君|氏|先生)$/.test(suffix);
            if (isName ? (missing || beforeTitle) : (missing || hira(value) === sound)) {
                surface = candidate;
                reading = hira(isName ? value.slice(1) : value);
                end = j + 1;
            }
        }
        const base = end === start + 1 && t.basic_form !== '*' ? t.basic_form : '';
        spans.push({ start, end, surface, reading, base, matches: [] });
        start = end;
    }
    return spans;
}

export async function candidates(word, base, find = lookup) {
    const keys = new Set([word, base, hira(word)]);
    for (const item of deinflect(word)) {
        if (Object.hasOwn(readings, item.word)) keys.add(item.word);
    }
    for (const key of keys) {
        if (!key) continue;
        const entries = await find(key);
        if (entries) return { key, entries };
    }
    return { key: word, entries: {} };
}

function element(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
}

const nameLabel = /^(姓氏|地名|车站|组织|公司|产品|作品|名字|女性名|男性名|人名|专名|团体|船名|虚构人物)$/;

// A dictionary miss (or unavailable shard) must not suppress tokenizer readings.
export async function resolveSelection(word, reading, base, tokenize, find = lookup, index = readings) {
    async function search(surface, lemma) {
        try {
            return await candidates(surface, lemma, find);
        } catch (error) {
            console.warn('NihongoHelper: lookup failed', error);
            return { key: surface, entries: {} };
        }
    }
    const exact = await search(word, base);
    if (Object.keys(exact.entries).length) return [{ surface: word, reading, ...exact }];
    const spans = readerSpans(tokenize(word), index);
    if (!spans.length || spans.map(part => part.surface).join('') !== word) {
        return [{ surface: word, reading, ...exact }];
    }
    const parts = [];
    for (const span of spans) {
        const { surface, base: lemma } = span;
        const result = surface === word && (!lemma || lemma === base) ? exact :
            /[ぁ-ヿ\p{Script=Han}]/u.test(surface) ? await search(surface, lemma) : { key: surface, entries: {} };
        parts.push({ surface, reading: spans.length === 1 && reading ? reading : span.reading, ...result });
    }
    return parts;
}

function appendRuby(parent, word, kana) {
    if (!kana || !han.test(word)) {
        parent.append(word);
        return;
    }
    for (const [text, sound] of alignRuby(word, kana)) {
        if (!sound) {
            parent.append(text);
            continue;
        }
        const ruby = element('ruby', text);
        ruby.append(element('rt', sound));
        parent.append(ruby);
    }
}

function render(tip, parts) {
    const title = element('strong', '');
    tip.replaceChildren(title);
    const names = element('details', '');
    let hasReading = false;
    for (const { surface, reading, key, entries } of parts) {
        const rows = Object.entries(entries);
        rows.sort(([a], [b]) => Number(hira(b) === reading) - Number(hira(a) === reading));
        const first = rows[0]?.[0];
        const sound = reading || (key === surface ? first : '');
        appendRuby(title, surface, sound);
        hasReading ||= Boolean(sound || first);
        const hasWord = rows.some(([, label]) => !nameLabel.test(label.split('；')[0]));
        for (const [kana, gloss] of rows) {
            const line = element('div', '');
            const meanings = gloss.split('；').filter(value => !nameLabel.test(value));
            const primary = key === surface && hira(kana) === hira(sound || '');
            if (!primary || parts.length > 1) {
                const label = element('b', '');
                if (primary) label.append(key);
                else appendRuby(label, key, kana);
                line.append(label);
            }
            line.append(element('span', meanings.join('；') || gloss));
            if (hasWord && !meanings.length && !primary) names.append(line);
            else tip.append(line);
        }
    }
    if (names.childElementCount) {
        names.prepend(element('summary', '专名读音（' + names.childElementCount + '）'));
        tip.append(names);
    }
    if (!hasReading) tip.append(element('small', '未找到读音'));
}

// Filtering belongs to passive hover only. Tap and selection are explicit requests.
export function allowsHover(pos) {
    return pos !== '助詞' && pos !== '助動詞' && pos !== '記号';
}

export async function initReader(tokenize) {
    const tip = element('aside', '');
    tip.id = 'nihongo-reader-tip';
    tip.hidden = true;
    document.body.append(tip);
    let version = 0, timer, pinned = false;
    function close() {
        clearTimeout(timer);
        version++;
        pinned = false;
        tip.hidden = true;
    }
    function show(word, rect, reading = '', base = '', pin = false) {
        close();
        pinned = pin;
        const id = version;
        const position = () => {
            tip.style.left = Math.max(8, Math.min(rect.left, innerWidth - tip.offsetWidth - 8)) + 'px';
            const y = rect.bottom + 5;
            tip.style.top = Math.max(8, y + tip.offsetHeight < innerHeight ? y : rect.top - tip.offsetHeight - 5) + 'px';
        };
        timer = setTimeout(async () => {
            let result;
            try {
                result = await resolveSelection(word, reading, base, tokenize);
            } catch (error) {
                console.warn(error);
                result = [{ surface: word, reading, key: word, entries: {} }];
            }
            if (id !== version) return;
            render(tip, result);
            tip.hidden = false;
            tip.scrollTop = 0;
            position();
            tip.querySelector('details')?.addEventListener('toggle', position);
        }, pin ? 0 : 180);
    }
    document.addEventListener('pointerover', e => {
        if (isUserContent(e.target) || pinned || e.buttons || e.pointerType === 'touch') return;
        if (tip.contains(e.target)) return clearTimeout(timer);
        const el = e.target.closest(wordSelector);
        if (!el || !allowsHover(el.dataset.pos) || el.contains(e.relatedTarget) || !/[ぁ-ヿ\p{Script=Han}]/u.test(el.dataset.word)) return;
        show(el.dataset.word, el.getBoundingClientRect(), el.dataset.reading, el.dataset.base);
    });
    document.addEventListener('pointerout', e => {
        if (pinned) return;
        const el = e.target.closest(wordSelector + ', #nihongo-reader-tip');
        if (!el || el.contains(e.relatedTarget) || tip.contains(e.relatedTarget)) return;
        clearTimeout(timer);
        version++;
        timer = setTimeout(close, 160);
    });
    document.addEventListener('pointerdown', e => {
        if (!tip.contains(e.target)) close();
    });
    document.addEventListener('pointerup', e => {
        if (tip.contains(e.target) || isUserContent(e.target)) return;
        const sel = window.getSelection();
        if (!sel?.rangeCount || sel.isCollapsed) {
            const el = e.target.closest(wordSelector);
            if (el && e.pointerType === 'touch') show(el.dataset.word, el.getBoundingClientRect(), el.dataset.reading, el.dataset.base, true);
            return;
        }
        if (isUserContent(sel.anchorNode) || isUserContent(sel.focusNode)) return;
        const range = sel.getRangeAt(0);
        const message = sel.anchorNode?.parentElement?.closest('#chat .mes_text, #chat .mes_reasoning');
        if (!message?.contains(sel.focusNode)) return;
        const fragment = range.cloneContents();
        fragment.querySelectorAll('rt,rp').forEach(node => node.remove());
        const word = fragment.textContent.trim();
        if (!word || word.length > 64 || !/[ぁ-ヿ\p{Script=Han}]/u.test(word)) return;
        const el = sel.anchorNode.parentElement.closest(wordSelector);
        const data = el?.dataset.word === word ? el.dataset : {};
        show(word, range.getBoundingClientRect(), data.reading, data.base, true);
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    document.addEventListener('scroll', e => { if (!tip.contains(e.target)) close(); }, true);
    window.addEventListener('resize', close);
    try {
        readings = await fetchData('readings');
    } catch (error) {
        console.warn('NihongoHelper: using tokenizer readings only', error);
    }
}
