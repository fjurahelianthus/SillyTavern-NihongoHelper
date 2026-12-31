import { deinflect } from './deinflect.js';

const hira = text => text.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96));
const han = /[\p{Script=Han}々]/u;
const wordSelector = '#chat :is(.nihongo-word,.custom-nihongo-word)[data-word]';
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

function render(tip, word, reading, { key, entries }) {
    tip.replaceChildren(element('strong', key === word ? word : word + ' → ' + key));
    const names = element('details', '');
    let count = 0;
    const rows = Object.entries(entries);
    const hasWord = rows.some(([, label]) => !nameLabel.test(label.split('；')[0]));
    rows.sort(([a], [b]) => Number(hira(b) === reading) - Number(hira(a) === reading));
    if (reading && !rows.some(([r]) => hira(r) === reading)) {
        rows.unshift([reading, '']);
    }
    for (const [kana, gloss] of rows) {
        const line = element('div', '');
        const label = gloss.split('；')[0];
        const meanings = gloss.split('；').filter(value => !nameLabel.test(value));
        line.append(element('b', kana), element('span', meanings.join('；') || gloss));
        if (hasWord && nameLabel.test(label) && hira(kana) !== reading) {
            names.append(line);
            count++;
        } else tip.append(line);
    }
    if (count) {
        names.prepend(element('summary', '专名读音（' + count + '）'));
        tip.append(names);
    }
    if (!rows.length) tip.append(element('small', '未找到读音'));
}

export async function initReader() {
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
                result = await candidates(word, base);
            } catch (error) {
                console.warn(error);
                result = { key: word, entries: {} };
            }
            if (id !== version) return;
            render(tip, word, reading, result);
            tip.hidden = false;
            tip.scrollTop = 0;
            position();
            tip.querySelector('details')?.addEventListener('toggle', position);
        }, pin ? 0 : 180);
    }
    document.addEventListener('pointerover', e => {
        if (pinned || e.buttons || e.pointerType === 'touch') return;
        if (tip.contains(e.target)) return clearTimeout(timer);
        const el = e.target.closest(wordSelector);
        if (!el || el.contains(e.relatedTarget) || !/[ぁ-ヿ\p{Script=Han}]/u.test(el.dataset.word)) return;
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
        if (tip.contains(e.target)) return;
        const sel = window.getSelection();
        if (!sel?.rangeCount || sel.isCollapsed) {
            const el = e.target.closest(wordSelector);
            if (el && e.pointerType === 'touch') show(el.dataset.word, el.getBoundingClientRect(), el.dataset.reading, el.dataset.base, true);
            return;
        }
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
