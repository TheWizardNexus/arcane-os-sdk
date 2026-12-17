import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

import test from '../src/testing.mjs';

const runtime = new URL('../runtime/arcane/', import.meta.url);

test('layout.css exposes shared theme-aware .markdown styling without palette declarations', async () => {
    const layout = await readFile(new URL('css/layout.css', runtime), 'utf8');

    assert.match(layout, /\.markdown\s*\{[^}]*min-width:\s*0;[^}]*line-height:/u);
    assert.match(layout, /\.markdown\s*>\s*:first-child\s*\{[^}]*margin-top:\s*0;/u);
    assert.match(layout, /\.markdown\s*>\s*:last-child\s*\{[^}]*margin-bottom:\s*0;/u);
    assert.match(layout, /\.markdown\s+:where\(h1,\s*h2,\s*h3,\s*h4,\s*h5,\s*h6\)\s*\{/u);
    assert.match(layout, /\.markdown\s+blockquote\s*\{[^}]*border-inline-start:[^;]*var\(--border-color\);/u);
    assert.match(layout, /\.markdown\s+hr\s*\{[^}]*border-top:\s*1px solid var\(--border-color\);/u);
    assert.match(layout, /\.markdown\s+img\s*\{[^}]*max-width:\s*100%;[^}]*height:\s*auto;/u);
    assert.match(layout, /\.markdown\s+table\s*\{[^}]*border-collapse:\s*collapse;/u);
    assert.doesNotMatch(layout, /\.markdown\s+table\s*\{[^}]*display:\s*block\b/u);
    assert.match(layout, /\.markdown\s+th,\s*\.markdown\s+td\s*\{[^}]*border:\s*1px solid var\(--border-color\);/u);
    assert.doesNotMatch(layout, /--(?:arcane-palette-[\w-]+|background)\s*:/u);
});

test('chat, markdown-editor, and voice-transcription share .markdown styling and preserve contrast', async () => {
    const [chat, editor, voice, markdownDocument] = await Promise.all([
        readFile(new URL('components/chat.html', runtime), 'utf8'),
        readFile(new URL('components/markdown-editor.html', runtime), 'utf8'),
        readFile(new URL('components/voice-transcription.html', runtime), 'utf8'),
        readFile(new URL('components/markdown-document.html', runtime), 'utf8')
    ]);

    assert.match(chat, /<link rel="stylesheet" href="\.\/arcane\/css\/layout\.css"\s*\/?>/u);
    assert.match(chat, /markdown\.className\s*=\s*'markdown';/u);
    for (const selector of ['a', 'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'strong', 'blockquote']) {
        assert.match(
            chat,
            new RegExp(`\\.chat_output\\s*>\\s*li\\.user\\s+${selector}\\b[^{]*\\{[^}]*color:\\s*inherit;`, 'u'),
            `chat.html user bubble must inherit color for ${selector}`
        );
    }
    assert.match(chat, /\.chat_output\s+table\s*\{[^}]*border-collapse:\s*collapse;/u);
    assert.match(chat, /\.chat_output\s*>\s*li\.user\s+:not\(pre\)\s*>\s*code\s*\{[^}]*color:\s*inherit;/u);

    assert.match(editor, /<link rel="stylesheet" href="\.\/arcane\/css\/layout\.css"\s*\/?>/u);
    assert.match(editor, /<section id="preview" class="preview markdown"[^>]*>/u);

    assert.match(voice, /<link rel="stylesheet" href="\.\/arcane\/css\/layout\.css"\s*\/?>/u);
    assert.match(voice, /<section id="transcript" class="transcript markdown"[^>]*>/u);

    assert.match(markdownDocument, /\.document-content\s*\{/u);
    assert.match(markdownDocument, /<article[\s\S]*?id="content"[\s\S]*?class="document-content"/u);
    assert.doesNotMatch(markdownDocument, /class="(?:[^"]*\s)?markdown(?:\s[^"]*)?"/u);
});
