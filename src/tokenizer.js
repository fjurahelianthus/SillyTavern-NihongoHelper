const library = new URL('../lib/kuromoji/', import.meta.url);
/** @type {any} */
let tokenizer = null;
let tokenizerLoading = false;

export function tokenizeSelection(text) {
    return tokenizer?.tokenize(text) ?? [];
}

/**
 * Loads the kuromoji browser script via script tag.
 * @returns {Promise<void>}
 */
function loadKuromojiScript() {
    return new Promise((resolve, reject) => {
        if (window.kuromoji) {
            resolve();
            return;
        }
        const script = document.createElement('script');
        script.src = new URL('kuromoji.js', library).href;
        script.onload = () => resolve();
        script.onerror = (err) => reject(err);
        document.head.appendChild(script);
    });
}

/**
 * Loads the kuromoji tokenizer.
 * @returns {Promise<void>}
 */
export async function loadTokenizer() {
    if (tokenizer || tokenizerLoading) return;
    tokenizerLoading = true;

    console.debug(`[NihongoHelper] Loading kuromoji tokenizer...`);

    try {
        await loadKuromojiScript();
        tokenizer = await new Promise((resolve, reject) => {
            window.kuromoji.builder({ dicPath: new URL('dict/', library).pathname }).build((err, built) => {
                if (err) reject(err);
                else resolve(built);
            });
        });
        console.debug(`[NihongoHelper] Kuromoji tokenizer loaded successfully`);
    } catch (err) {
        console.error(`[NihongoHelper] Failed to load kuromoji tokenizer:`, err);
        toastr.error(
            '无法加载日语分词器 Kuromoji。请检查扩展文件是否完整，详细信息见控制台。',
            '日语助手加载失败',
        );
        tokenizer = null;
    } finally {
        tokenizerLoading = false;
    }
}
