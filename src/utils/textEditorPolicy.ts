import * as path from 'path';
import * as vscode from 'vscode';
import ignore, { Ignore } from 'ignore';

/** Check file read-only settings without opening an editor. */
export class TextEditorPolicy {
    private readonly patterns = new Map<string, Ignore>();

    constructor(private readonly expand: (pattern: string) => string[] | undefined) {}

    public invalidate(): void {
        this.patterns.clear();
    }

    private matches(pattern: string, uri: vscode.Uri, relative: string, editor: boolean): boolean {
        if (!pattern || /[\r\n\0]/.test(pattern)) { return false; }
        // The common *.ext selectors need no per-path glob cache during scans.
        if (editor && /^\*\.[\w+.-]+$/.test(pattern)) {
            return path.basename(uri.fsPath).toLowerCase().endsWith(pattern.slice(1).toLowerCase());
        }
        const glob = pattern.replace(/\\/g, '/').replace(/^\.\//, '');
        const target = !glob.includes('/') ? path.basename(uri.fsPath)
            : path.isAbsolute(pattern) ? uri.fsPath.replace(/\\/g, '/').replace(/^\/+/, '') : relative;
        const key = `${editor}:${glob}`;
        let matcher = this.patterns.get(key);
        if (!matcher) {
            // Anchor the last component too. A parent named "x.ipynb" must
            // not select a notebook editor for "x.ipynb/notes.tex".
            const variants = this.expand(glob.replace(/^\/+/, ''));
            if (!variants) { return false; }
            matcher = ignore({ ignorecase: editor || process.platform !== 'linux' })
                .add(variants.map(value => `/${value}/__file__`));
            this.patterns.set(key, matcher);
        }
        return matcher.ignores(`${target}/__file__`);
    }

    public isReadOnly(uri: vscode.Uri): boolean {
        const folder = vscode.workspace.getWorkspaceFolder(uri);
        if (!folder || vscode.workspace.fs.isWritableFileSystem?.('file') === false) { return true; }
        const relative = path.relative(folder.uri.fsPath, uri.fsPath).replace(/\\/g, '/');
        const settings = vscode.workspace.getConfiguration('files', uri);
        const matches = (key: string) => Object.entries(settings.get<Record<string, boolean>>(key, {}))
            .some(([pattern, enabled]) => enabled && this.matches(pattern, uri, relative, false));
        return matches('readonlyInclude') && !matches('readonlyExclude');
    }
}
