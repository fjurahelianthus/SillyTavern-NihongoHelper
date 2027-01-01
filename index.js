import { eventSource, saveSettingsDebounced } from '../../../../script.js';
import { event_types } from '../../../events.js';
import { extension_settings } from '../../../extensions.js';
import { initReader } from './src/reader.js';
import { loadTokenizer, tokenizeSelection } from './src/tokenizer.js';

let started = false;

export async function init() {
    if (started) return;
    started = true;

    // Keep the existing global pause preference across upgrades.
    const settings = extension_settings.nihongo_helper ??= {};
    void loadTokenizer();
    const closePopup = await initReader(tokenizeSelection, () => !settings.readerPaused);
    installReaderSwitch(settings, closePopup);
    eventSource.on(event_types.CHAT_CHANGED, closePopup);
}

function installReaderSwitch(settings, closePopup) {
    const group = document.createElement('div');
    group.className = 'extension_container';
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'nihongo-reader-switch';
    button.className = 'list-group-item flex-container interactable';
    button.setAttribute('role', 'switch');
    button.setAttribute('aria-label', '日语助手（所有对话）');
    const kana = document.createElement('span');
    kana.className = 'extensionsMenuExtensionButton';
    kana.setAttribute('aria-hidden', 'true');
    kana.textContent = 'あ';
    const toggle = document.createElement('span');
    toggle.className = 'nihongo-toggle';
    toggle.setAttribute('aria-hidden', 'true');
    button.append(kana, '日语助手', toggle);
    group.append(button);

    function update() {
        const enabled = !settings.readerPaused;
        button.setAttribute('aria-checked', String(enabled));
        button.title = enabled ? '暂停日语助手（所有对话）' : '开启日语助手（所有对话）';
    }
    button.addEventListener('click', event => {
        event.stopPropagation();
        settings.readerPaused = !settings.readerPaused;
        saveSettingsDebounced();
        closePopup();
        update();
    });

    // Some hosts build or replace the extensions menu when it opens.
    function mount() {
        const menu = document.querySelector('#extensionsMenu, #extensions_menu');
        if (menu && group.parentElement !== menu) menu.append(group);
        update();
    }
    mount();
    document.getElementById('extensionsMenuButton')?.addEventListener('click', () => {
        requestAnimationFrame(mount);
    });
}
