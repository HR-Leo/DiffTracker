import * as vscode from 'vscode';

type Catalog = Readonly<Record<string, string>>;
type ReasonPattern = {
    prefix: string;
    suffix: string;
    specificity: number;
    match: RegExp;
    slots: readonly number[];
    translation: string;
};
type Catalogs = { display: Catalog; patterns: readonly ReasonPattern[] };
let catalogs: Catalogs | undefined;

function isSimplifiedChinese(): boolean {
    const locale = (vscode.env?.language ?? 'en').toLowerCase().replace(/_/g, '-');
    return locale === 'zh' || locale === 'zh-cn' || locale === 'zh-sg' ||
        locale === 'zh-hans' || locale.startsWith('zh-hans-');
}

function format(message: string, args: readonly unknown[]): string {
    if (!args.length) { return message; }
    return message.replace(/\{(\d+)\}/g, (placeholder, index: string) =>
        Number(index) < args.length ? String(args[Number(index)]) : placeholder);
}

function getCatalogs(): Catalogs {
    if (catalogs) { return catalogs; }
    // Keeping the fallback explicit also supports zh-Hans locale variants.
    const ui = require('../l10n/bundle.l10n.zh-cn.json') as Catalog;
    const reasons = require('../l10n/core.zh-cn.json') as Catalog;
    const display: Catalog = Object.freeze({ ...reasons, ...ui, ...(vscode.l10n?.bundle ?? {}) });
    const patterns: ReasonPattern[] = [];
    for (const [source, translation] of Object.entries(display)) {
        const pieces = source.split(/\{(\d+)\}/);
        if (pieces.length < 3 || pieces.length > 11 || pieces.join('').length < 10) { continue; }
        const slots: number[] = [];
        const match = pieces.map((piece, index) => {
            if (index % 2 === 0) { return piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
            slots.push(Number(piece));
            return '([\\s\\S]*?)';
        }).join('');
        const literals = pieces.filter((_, index) => index % 2 === 0);
        patterns.push({
            prefix: literals[0], suffix: literals[literals.length - 1],
            specificity: literals.join('').length,
            match: new RegExp('^' + match + '$', 'u'), slots, translation
        });
    }
    patterns.sort((a, b) => b.specificity - a.specificity);
    catalogs = { display, patterns };
    return catalogs;
}

function translate(message: string): string | undefined {
    const display = getCatalogs().display;
    return Object.prototype.hasOwnProperty.call(display, message) ? display[message] : undefined;
}

/** Translate presentation text only. Do not store translated values as state or identifiers. */
export function t(message: string, ...args: readonly unknown[]): string {
    return format((isSimplifiedChinese() ? translate(message) : undefined) ?? message, args);
}

/** Preserve argument boundaries and English defaults for interpolated messages. */
export function tr(strings: TemplateStringsArray, ...args: readonly unknown[]): string {
    const message = strings.reduce((result, next, index) => index === 0 ? next : result + '{' + (index - 1) + '}' + next, '');
    return t(message, ...args);
}

/** Translate an already-composed, canonical reason at the presentation boundary. */
export function localizeReason(reason: string): string;
export function localizeReason(reason: undefined): undefined;
export function localizeReason(reason: string | undefined): string | undefined;
export function localizeReason(reason: string | undefined): string | undefined {
    if (!reason || !isSimplifiedChinese()) { return reason; }
    const exact = translate(reason);
    if (exact !== undefined) { return exact; }
    if (reason.length > 1536) { return reason; }
    for (const { prefix, suffix, match, slots, translation } of getCatalogs().patterns) {
        if (!reason.startsWith(prefix) || !reason.endsWith(suffix)) { continue; }
        const hit = match.exec(reason);
        if (!hit) { continue; }
        const args: string[] = [];
        slots.forEach((slot, index) => { args[slot] = hit[index + 1]; });
        return format(translation, args);
    }
    return reason;
}
