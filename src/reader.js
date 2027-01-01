import { deinflect } from './deinflect.js';

const hira = text => text.replace(/[ァ-ヶ]/g, c => String.fromCharCode(c.charCodeAt(0) - 96));
const han = /[\p{Script=Han}々]/u;
// Exclude authored messages and editors, including selections with text-node endpoints.
const excludedSelector = '.mes[is_user="true"], textarea, input, [contenteditable]:not([contenteditable="false"]), #send_textarea';
export function isUserContent(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    return Boolean(el?.closest(excludedSelector));
}

let readings = {};
let potentials = {};
let origins = {};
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

/**
 * Interpret IPADIC inflections without guessing a verb from the final kana
 * alone. The exclusive end index keeps the next independent word separate.
 */
export function inflectionAt(tokens, start, potentialIndex = potentials) {
    const root = tokens[start];
    const next = tokens[start + 1];
    const suru = root.pos_detail_1 === 'サ変接続' && next?.basic_form === 'する' && next.pos === '動詞';
    const na = root.pos_detail_1 === '形容動詞語幹';
    if (!suru && !na && root.pos !== '動詞' && root.pos !== '形容詞') return null;
    const head = suru ? next : root;
    if (!head.basic_form || head.basic_form === '*') return null;
    const base = suru ? root.surface_form + 'する' : head.basic_form;
    let end = start + (suru ? 2 : 1);
    const potential = head.conjugated_type === '一段' && Object.hasOwn(potentialIndex, base)
        ? potentialIndex[base] : '';
    const labels = [];
    const mark = label => { if (!labels.includes(label)) labels.push(label); };
    if (head.conjugated_form?.startsWith('命令')) mark('命令');
    if (na) {
        if (next?.surface_form === 'じゃ' && tokens[end + 1]?.basic_form === 'ない') {
            end += 2;
            mark('否定');
        } else if (next?.surface_form === 'で' && tokens[end + 1]?.surface_form === 'は' &&
                   tokens[end + 2]?.basic_form === 'ない') {
            end += 3;
            mark('否定');
        } else if (next?.basic_form === 'だ' && next.surface_form === 'だっ') {
            end++;
        } else if (next?.basic_form !== 'です') return null;
    }
    while (end < tokens.length) {
        const t = tokens[end];
        const after = tokens[end + 1];
        const prev = tokens[end - 1];
        const form = t.surface_form;
        const lemma = t.basic_form;
        if (t.pos_detail_1 === '接尾' && (lemma === 'させる' || lemma === 'せる' ||
            (lemma === 'す' && after?.basic_form === 'れる'))) {
            mark('使役');
        } else if (t.pos_detail_1 === '接尾' && (lemma === 'れる' || lemma === 'られる')) {
            if (labels.at(-1) === '使役') labels[labels.length - 1] = '使役被动';
            else mark(lemma === 'られる' || head.basic_form === '来る' ? '被动／可能／敬语' : '被动／敬语');
        } else if (t.pos === '助詞' && t.pos_detail_1 === '接続助詞' && (form === 'て' || form === 'で')) {
            if (after?.pos_detail_1 === '非自立' && after.basic_form === 'いる') {
                mark('进行／状态持续');
                end++;
            } else mark('て形');
        } else if (t.pos === '助詞' && form === 'ば' && prev.conjugated_form === '仮定形') {
            mark('条件');
        } else if (t.pos === '助動詞') {
            if (lemma === 'ます' || lemma === 'です') mark('礼貌');
            else if (lemma === 'ん' && prev.surface_form === 'ませ') mark('否定');
            else if (lemma === 'ぬ' || lemma === 'ない') {
                mark('否定');
                if (form === 'なきゃ') mark('条件');
            } else if (lemma === 'たい') mark('愿望');
            else if (t.conjugated_type === '特殊・タ') mark(t.conjugated_form === '仮定形' ? '条件' : '过去');
            else if (lemma === 'う' && prev.conjugated_form === '未然ウ接続') mark('意向');
            else break;
        } else break;
        end++;
    }
    if (!labels.length && !potential) return null;
    return { base, end, potential, inflection: labels.join(' · '), fallback: suru ? root.surface_form : '' };
}

export function readerSpans(tokens, index = readings) {
    const spans = [];
    for (let start = 0; start < tokens.length;) {
        const form = inflectionAt(tokens, start);
        if (form) {
            const group = tokens.slice(start, form.end);
            const surface = group.map(t => t.surface_form).join('');
            let reading = group.every(t => t.reading && t.reading !== '*')
                ? hira(group.map(t => t.reading).join('')) : '';
            // IPADIC sometimes parses 来られる as the literary きたる + れる.
            if (form.base === '来る' && surface.startsWith('来られ')) reading = reading.replace(/^きたら/, 'こら');
            spans.push({ start, surface, reading, matches: [], ...form });
            start = form.end;
            continue;
        }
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
            if (Object.hasOwn(origins, candidate)) {
                surface = candidate;
                reading = hira(candidate);
                end = j + 1;
                continue;
            }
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
export async function resolveSelection(word, reading, base, tokenize, find = lookup, index = readings, hint = {}) {
    async function search(surface, lemma) {
        try {
            return await candidates(surface, lemma, find);
        } catch (error) {
            console.warn('NihongoHelper: lookup failed', error);
            return { key: surface, entries: {} };
        }
    }
    async function resolveForm(span) {
        // A surface form can have an unrelated noun entry. Use the actual lemma.
        // Don't recursively deinflect a known lemma into an unrelated word.
        let result = { key: span.base, entries: {} };
        try {
            const entries = await find(span.base);
            if (entries) result.entries = entries;
            else if (span.fallback) result = await search(span.fallback);
        } catch (error) {
            console.warn('NihongoHelper: lemma lookup failed', error);
        }
        if (span.potential && !Object.keys(result.entries).length) {
            result = await search(span.potential);
            return { ...span, ...result, base: span.potential, potential: '',
                inflection: ['可能', span.inflection].filter(Boolean).join(' · ') };
        }
        if (!Object.keys(result.entries).length) result = await search(span.surface);
        return { ...span, ...result };
    }
    if ((hint.inflection || hint.potential) && base) {
        return [await resolveForm({ surface: word, reading, base, inflection: hint.inflection, potential: hint.potential, fallback: hint.fallback })];
    }
    // Selection can start on a container instead of a tagged word.
    // A dictionary entry for 食べられる, for example, should not hide its analysis.
    let spans;
    if (/[ぁ-ゖ]$/.test(word)) {
        spans = readerSpans(tokenize(word), index);
        if (spans.length === 1 && spans[0].surface === word && (spans[0].inflection || spans[0].potential)) {
            return [await resolveForm(spans[0])];
        }
    }
    const exact = await search(word);
    if (Object.hasOwn(origins, word) || (exact.key === word && Object.keys(exact.entries).length && (!base || base === word))) {
        return [{ surface: word, reading, ...exact }];
    }
    spans ??= readerSpans(tokenize(word), index);
    if (!spans.length || spans.map(part => part.surface).join('') !== word) {
        return [{ surface: word, reading, ...exact }];
    }
    const parts = [];
    for (const span of spans) {
        if (span.inflection || span.potential) {
            parts.push(await resolveForm(span));
            continue;
        }
        const { surface, base: lemma } = span;
        const target = spans.length === 1 && base ? base : lemma;
        const result = surface === word && (!target || target === word) ? exact :
            /[ぁ-ヿ\p{Script=Han}]/u.test(surface) ? await search(surface, target) : { key: surface, entries: {} };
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

const languages = new Intl.DisplayNames(['zh-Hans'], { type: 'language' });
function languageName(code) {
    return code.split(',').map(id => {
        try { return languages.of(id); } catch { return id; }
    }).join('／');
}

// Multiple etymologies are alternatives, not a claim about the current sense.
function appendOrigin(tip, title, word, options, single) {
    const unique = options.length === 1;
    if (unique) {
        const ruby = element('ruby', word);
        ruby.append(element('rt', options[0][1]));
        title.append(ruby);
    } else title.append(word);
    for (const [code, spelling, kind, full] of options) {
        const lang = languageName(code);
        const label = kind === 'wasei' ? (code === 'en' ? '和制英语' : '和制外来语 · ' + lang) : lang;
        const line = element('small', '');
        line.className = 'nihongo-origin';
        if (!single) line.append(word + ' · ');
        if (!unique) line.append(spelling + ' · ');
        line.append(label);
        if (full) line.append(' · ' + full + ' 的缩写');
        tip.append(line);
    }
}

// Group by the text actually displayed, separately for each word in a selection.
export function groupReadings(rows) {
    const groups = new Map();
    for (const [kana, raw] of rows) {
        // Also handle old cached shards containing English fallback definitions.
        const labels = [...new Set(raw.split('；').map(v => v.trim()).filter(v => /\p{Script=Han}/u.test(v)))];
        const senses = labels.filter(v => !nameLabel.test(v));
        // 一、1 and 一 share the same sense. Keep extra senses like 其一
        // attached only to their own reading, never to the entire numeral group.
        const gloss = (senses.length ? senses : labels).join('；');
        const numeric = /^([零〇一二三四五六七八九十百千万亿]+)、(.+)$/.exec(gloss);
        const meanings = numeric ? [numeric[1]] : [gloss];
        if (numeric && !/^[0-9,]+$/.test(numeric[2])) meanings.push(numeric[2]);
        for (const meaning of meanings) {
            if (!groups.has(meaning)) {
                groups.set(meaning, { gloss: meaning, namesOnly: labels.length > 0 && !senses.length, readings: [] });
            }
            const group = groups.get(meaning);
            if (!group.readings.some(r => hira(r) === hira(kana))) group.readings.push(kana);
        }
    }
    return [...groups.values()];
}

function render(tip, parts) {
    const title = element('strong', '');
    tip.replaceChildren(title);
    const names = element('details', '');
    let hasReading = false;
    let nameCount = 0;
    for (const { surface, reading, key, entries, base, inflection, potential } of parts) {
        const rows = Object.entries(entries);
        rows.sort(([a], [b]) => Number(hira(b) === reading) - Number(hira(a) === reading));
        const first = rows[0]?.[0];
        const sound = reading || (key === surface ? first : '');
        const source = origins[surface.normalize('NFKC')];
        if (Array.isArray(source)) appendOrigin(tip, title, surface, source, parts.length === 1);
        else appendRuby(title, surface, sound);
        hasReading ||= Boolean(sound || first || source);
        if (inflection) {
            const info = element('small', '');
            info.className = 'nihongo-inflection';
            info.append(parts.length > 1 ? surface + ' → ' : '原形　');
            appendRuby(info, base, key === base ? first : key + 'する' === base && first ? first + 'する' : '');
            info.append(' · ' + inflection);
            tip.append(info);
        }
        if (potential) {
            const alt = element('small', '可能形候选：');
            appendRuby(alt, potential, readings[potential]);
            tip.append(alt);
        }
        const groups = groupReadings(rows);
        const hasWord = groups.some(group => !group.namesOnly);
        const displayed = inflection ? first : key === surface ? sound : '';
        for (const { gloss, readings: kana, namesOnly } of groups) {
            const primary = displayed && hira(kana[0]) === hira(displayed);
            const compact = primary && (parts.length === 1 || inflection);
            const target = namesOnly && hasWord && !primary ? names : tip;
            if (target === names) nameCount += kana.length;
            if (compact && !gloss && kana.length === 1) continue;
            const line = element('div', '');
            if (kana.length > 1) {
                line.className = 'nihongo-grouped';
                const prefix = parts.length > 1 ? key + ' · ' : '';
                line.append(element('b', prefix + kana.join(' / ')));
            } else if (!compact) {
                const label = element('b', '');
                if (primary) label.append(key);
                else appendRuby(label, key, kana[0]);
                line.append(label);
            }
            if (gloss) line.append(element('span', gloss));
            target.append(line);
        }
    }
    if (nameCount) {
        names.prepend(element('summary', '专名读音（' + nameCount + '）'));
        tip.append(names);
    }
    if (!hasReading) tip.append(element('small', '未找到读音'));
}

// Filter the complete span after grouping inflections. Manual selections bypass this.
export function allowsAutoLookup({ surface, pos }) {
    if (pos === '助詞' || pos === '助動詞' || pos === '記号') return false;
    return !/^[\p{Script=Hiragana}\p{Script=Katakana}ーｰ]$/u.test(surface.normalize('NFKC'));
}

// Resolve offsets in the original UTF-16 text. Keep tokenization independent
// of the number of messages and of the length of an unbroken paragraph.
const messageSelector = '#chat .mes_text, #chat .mes_reasoning';
const excludedText = 'code, pre, rt, rp, script, style';
const japanese = /[ぁ-ヿ\p{Script=Han}]/u;

export function wordAtOffset(text, offset, tokenize) {
    if (offset < 0 || offset >= text.length || !japanese.test(String.fromCodePoint(text.codePointAt(offset)))) return null;
    const left = text.slice(Math.max(0, offset - 96), offset).split(/[。！？\r\n]/).pop();
    const right = text.slice(offset, offset + 96).split(/[。！？\r\n]/, 1)[0];
    const input = left + right;
    const tokens = tokenize(input);
    let start = 0;
    for (const span of readerSpans(tokens)) {
        const at = input.indexOf(span.surface, start);
        if (at === -1 || at > left.length) break;
        start = at + span.surface.length;
        if (start > left.length) {
            return { ...span, pos: tokens[span.start].pos, offset: offset - left.length + at };
        }
    }
    return null;
}

// A caret points between characters. Check both neighboring glyphs so that
// hovering the right half of a glyph never picks the following word or whitespace.
function pointLookup(message, x, y, tokenize) {
    const caret = document.caretPositionFromPoint?.(x, y) ?? document.caretRangeFromPoint?.(x, y);
    const node = caret?.offsetNode ?? caret?.startContainer;
    if (node?.nodeType !== 3 || !message.contains(node) || isUserContent(node)
        || node.parentElement.closest(excludedText)) return null;
    const offset = caret.offset ?? caret.startOffset;
    const range = document.createRange();
    for (let i of [offset, offset - 1]) {
        if (i < 0 || i >= node.length) continue;
        if (i && /[\uDC00-\uDFFF]/.test(node.data[i])) i--;
        const width = node.data.codePointAt(i) > 0xffff ? 2 : 1;
        range.setStart(node, i);
        range.setEnd(node, i + width);
        const rect = range.getBoundingClientRect();
        if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) continue;
        const span = wordAtOffset(node.data, i, tokenize);
        if (!span || !allowsAutoLookup(span)) return null;
        return { span, rect, node };
    }
    return null;
}


export async function initReader(tokenize, enabled = () => true) {
    const tip = element('aside', '');
    tip.id = 'nihongo-reader-tip';
    tip.hidden = true;
    document.body.append(tip);
    let version = 0, timer, pinned = false;
    let hoverTimer, hideTimer, pending = false;
    let touchMessage = null, selectionTimer, docked = false;
    function close() {
        clearTimeout(selectionTimer);
        docked = false;
        cancelHover();
        clearTimeout(timer);
        version++;
        pinned = pending = false;
        tip.hidden = true;
    }
    function show(word, rect, reading = '', base = '', pin = false, hint = {}, anchor, dock = false) {
        close();
        docked = dock;
        pinned = pin;
        pending = true;
        const id = version;
        const position = () => {
            if (id !== version || dock) return;
            tip.style.left = Math.max(8, Math.min(rect.left, innerWidth - tip.offsetWidth - 8)) + 'px';
            const y = rect.bottom + 5;
            tip.style.top = Math.max(8, y + tip.offsetHeight < innerHeight ? y : rect.top - tip.offsetHeight - 5) + 'px';
        };
        timer = setTimeout(async () => {
            let result;
            try {
                result = await resolveSelection(word, reading, base, tokenize, lookup, readings, hint);
            } catch (error) {
                console.warn(error);
                result = [{ surface: word, reading, key: word, entries: {} }];
            }
            if (id !== version) return;
            pending = false;
            if (!enabled() || !anchor.isConnected) return close();
            if (dock) {
                // Keep the native selection handles and copy menu unobstructed.
                tip.style.removeProperty('left');
                tip.style.removeProperty('top');
                tip.dataset.edge = rect.top + rect.bottom > innerHeight ? 'top' : 'bottom';
            } else {
                delete tip.dataset.edge;
            }
            render(tip, result);
            tip.hidden = false;
            tip.scrollTop = 0;
            position();
            tip.querySelector('details')?.addEventListener('toggle', position);
        }, 0);
    }
    // One delegated listener, no text wrappers or per-message listeners.
    // Wait for a stationary pointer before layout reads and tokenization.
    function cancelHover() {
        clearTimeout(hoverTimer);
        clearTimeout(hideTimer);
        hideTimer = undefined;
    }
    function inspect(message, x, y, touch = false) {
        if (!message.isConnected || !enabled()) return close();
        const hit = pointLookup(message, x, y, tokenize);
        if (!hit) return close();
        const { span, rect, node } = hit;
        show(span.surface, rect, span.reading, span.base, touch, span, node);
    }
    function leave() {
        clearTimeout(hoverTimer);
        if (pending) return close();
        if (!pinned && !hideTimer && !tip.hidden) hideTimer = setTimeout(close, 180);
    }
    document.addEventListener('pointermove', e => {
        if (pinned || e.buttons || e.pointerType === 'touch' || !enabled()) return;
        if (tip.contains(e.target)) {
            cancelHover();
            return;
        }
        const message = e.target.closest(messageSelector);
        if (!message || isUserContent(e.target) || e.target.closest(excludedText)) return leave();
        cancelHover();
        const { clientX, clientY } = e;
        hoverTimer = setTimeout(() => inspect(message, clientX, clientY), 180);
    });
    document.addEventListener('pointerout', e => {
        if (!pinned && (!e.relatedTarget || (tip.contains(e.target) && !tip.contains(e.relatedTarget)))) leave();
    });
    function lookupSelection(sel, touch = false) {
        if (!sel?.rangeCount || sel.isCollapsed || !enabled()) return;
        if (isUserContent(sel.anchorNode) || isUserContent(sel.focusNode)) return;
        const range = sel.getRangeAt(0);
        const start = range.startContainer;
        const el = start.nodeType === 1 ? start : start.parentElement;
        const message = el?.closest(messageSelector);
        if (touch && message !== touchMessage) return;
        if (!message?.contains(range.endContainer) || el.closest(excludedText)) return;
        const word = range.toString().trim();
        if (!word || word.length > 64 || !japanese.test(word)) return;
        const hint = start.nodeType === 3 && start === range.endContainer
            ? wordAtOffset(start.data, range.startOffset, tokenize) : null;
        const data = hint?.surface === word ? hint : {};
        show(word, range.getBoundingClientRect(), data.reading, data.base, true, data, start, touch);
    }

    // Native selection handles can change the range without a pointerup.
    function scheduleSelection() {
        const sel = window.getSelection();
        if (!touchMessage || !enabled() || tip.contains(sel?.anchorNode)) return;
        if (!sel?.rangeCount || sel.isCollapsed) {
            if (docked) close();
            return;
        }
        close();
        docked = true;
        selectionTimer = setTimeout(() => lookupSelection(window.getSelection(), true), 120);
    }
    document.addEventListener('selectionchange', scheduleSelection);
    document.addEventListener('pointerdown', e => {
        if (tip.contains(e.target)) return;
        close();
        touchMessage = e.pointerType === 'touch' && !isUserContent(e.target)
            ? e.target.closest(messageSelector) : null;
    });
    document.addEventListener('pointercancel', () => {
        if (!docked) close();
    });
    document.addEventListener('pointerup', e => {
        if (!enabled() || tip.contains(e.target) || isUserContent(e.target)) return;
        const sel = window.getSelection();
        if (e.pointerType !== 'touch') return lookupSelection(sel);
        if (sel?.rangeCount && !sel.isCollapsed) return scheduleSelection();
        if (touchMessage && !e.target.closest(excludedText)) {
            inspect(touchMessage, e.clientX, e.clientY, true);
        }
    });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    document.addEventListener('scroll', e => { if (!tip.contains(e.target)) close(); }, true);
    window.addEventListener('resize', close);
    try {
        [readings, potentials, origins] = await Promise.all([
            fetchData('readings'),
            fetchData('potential').catch(() => ({})),
            fetchData('origins').catch(error => {
                console.warn('NihongoHelper: loanword data unavailable', error);
                return {};
            }),
        ]);
    } catch (error) {
        console.warn('NihongoHelper: using tokenizer readings only', error);
    }
    return close;
}
