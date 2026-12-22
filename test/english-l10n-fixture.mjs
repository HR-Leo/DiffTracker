import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

// Existing VM suites extract production UI closures without their imports.
// Supply the production localization functions with an English host, not mocks
// that might mask argument or confirmation-label regressions.
const module = { exports: {} };
runInNewContext(ts.transpileModule(readFileSync(new URL('../src/l10n.ts', import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
}).outputText, {
    module, exports: module.exports,
    require: name => {
        if (name === 'vscode') { return { env: { language: 'en' } }; }
        throw new Error('Unexpected localization dependency in the English host: ' + name);
    }
});
export const englishL10n = module.exports;

export function readEnglishManifest() {
    const messages = JSON.parse(readFileSync(new URL('../package.nls.json', import.meta.url), 'utf8'));
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'), (_key, value) => {
        const placeholder = typeof value === 'string' ? /^%([^%]+)%$/.exec(value)?.[1] : undefined;
        return placeholder && Object.hasOwn(messages, placeholder) ? messages[placeholder] : value;
    });
}
