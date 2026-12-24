import { t } from './l10n';
import * as vscode from 'vscode';
import { DiffTracker, TrackChangesEvent } from './diffTracker';
import { inlineBlockRows, toTrackedFilePath } from './utils/inlineDiffUri';
import type { DecorationManager } from './decorationManager';

/**
 * Provides CodeLens actions for change blocks
 */
export class DiffCodeLensProvider implements vscode.CodeLensProvider {
    private _onDidChangeCodeLenses = new vscode.EventEmitter<void>();
    public readonly onDidChangeCodeLenses = this._onDidChangeCodeLenses.event;
    private lensCache = new Map<string, vscode.CodeLens[]>();
    private prewarmTimer: NodeJS.Timeout | undefined;
    private pendingPrewarmFullRefresh = false;
    private pendingPrewarmFiles = new Set<string>();
    private disposed = false;
    private readonly prewarmDelayMs = 20;
    private readonly trackingSubscription: vscode.Disposable;

    constructor(private diffTracker: DiffTracker, private readonly decorations: Pick<DecorationManager, 'isInlineReviewDisplayed'>) {
        // Refresh CodeLens when diff changes
        this.trackingSubscription = this.diffTracker.onDidTrackChanges((event: TrackChangesEvent) => {
            if (this.disposed) { return; }
            if (event.fullRefresh) {
                this.clearLensCache();
                this._onDidChangeCodeLenses.fire();
                this.schedulePrewarmVisibleEditors();
                return;
            }

            const affectedFiles = new Set<string>([
                ...event.changedFiles,
                ...event.removedFiles
            ]);
            if (affectedFiles.size === 0) {
                return;
            }

            this.invalidateLensCacheForFiles(affectedFiles);
            this._onDidChangeCodeLenses.fire();
            this.schedulePrewarmVisibleEditors(affectedFiles);
        });
    }

    public refresh(): void {
        if (this.disposed) { return; }
        this.clearLensCache();
        this._onDidChangeCodeLenses.fire();
    }

    public provideCodeLenses(
        document: vscode.TextDocument,
        _token: vscode.CancellationToken
    ): vscode.CodeLens[] | Thenable<vscode.CodeLens[]> {
        if (this.disposed || !this.diffTracker.getIsRecording()) {
            return [];
        }

        // Check if CodeLens is enabled in settings
        const config = vscode.workspace.getConfiguration('diffTracker');
        if (!config.get<boolean>('showCodeLens', true)) {
            return [];
        }

        const inline = document.uri.scheme === 'diff-tracker-inline';
        if (!inline && document.uri.scheme !== 'file') {
            return [];
        }

        const filePath = inline ? toTrackedFilePath(document.uri.fsPath) : document.uri.fsPath;
        const reviewToken = this.diffTracker.getReviewToken(filePath);
        let rows: Map<number, number> | undefined;
        if (inline) {
            const view = this.diffTracker.getInlineView(filePath);
            const change = this.diffTracker.getTrackedChange(filePath);
            if (!view || !change || change.isDeleted || !reviewToken ||
                !this.decorations.isInlineReviewDisplayed(document, view, reviewToken) ||
                view.content !== document.getText().replace(/\r\n/g, '\n')) { return []; }
            rows = inlineBlockRows(view);
        }
        const cacheKey = this.getCacheKey(document);
        // A virtual projection can keep its version while the review token changes.
        const cached = inline ? undefined : this.lensCache.get(cacheKey);
        if (cached) {
            return cached;
        }

        const blocks = this.diffTracker.getChangeBlocks(filePath);
        if (blocks.length === 0) {
            if (!inline) { this.lensCache.set(cacheKey, []); }
            return [];
        }

        const codeLenses: vscode.CodeLens[] = [];
        if (!inline) {
            const topRange = new vscode.Range(0, 0, 0, 0);
            codeLenses.push(new vscode.CodeLens(topRange, {
                title: t('↩ Revert All'),
                command: 'diffTracker.revertAllBlocksInFile',
                arguments: [filePath, reviewToken],
                tooltip: t('Revert all changes in this file')
            }));
            codeLenses.push(new vscode.CodeLens(topRange, {
                title: t('✓ Keep All'),
                command: 'diffTracker.keepAllBlocksInFile',
                arguments: [filePath, reviewToken],
                tooltip: t('Accept all changes in this file')
            }));
            codeLenses.push(new vscode.CodeLens(topRange, {
                title: (blocks.length > 1 ? t('{0} blocks', blocks.length) : t('{0} block', blocks.length)),
                command: '',
                arguments: []
            }));
        }

        // Block-level actions
        blocks.forEach((block, index) => {
            // Position CodeLens at the start of the block
            const line = rows ? rows.get(block.startLine) : Math.max(0, block.startLine - 1);
            if (line === undefined) { return; }
            const range = new vscode.Range(line, 0, line, 0);

            // "Revert" action
            codeLenses.push(new vscode.CodeLens(range, {
                title: t('↩ Revert'),
                command: 'diffTracker.revertBlock',
                arguments: [filePath, block.blockId, reviewToken],
                tooltip: inline ? t('Revert this block in the source file and save it') : t('Revert this block to original content')
            }));

            // "Keep" action
            codeLenses.push(new vscode.CodeLens(range, {
                title: t('✓ Keep'),
                command: 'diffTracker.keepBlock',
                arguments: [filePath, block.blockId, reviewToken],
                tooltip: t('Accept this change and remove from diff')
            }));

            // Block counter and navigation
            const totalBlocks = blocks.length;
            const blockNum = index + 1;

            if (!inline && totalBlocks > 1) {
                // Previous block
                if (index > 0) {
                    codeLenses.push(new vscode.CodeLens(range, {
                        title: t('↑ Previous'),
                        command: 'diffTracker.goToBlock',
                        arguments: [filePath, blocks[index - 1].blockId],
                        tooltip: t('Go to previous change block')
                    }));
                }

                // Block counter
                codeLenses.push(new vscode.CodeLens(range, {
                    title: `${blockNum} / ${totalBlocks}`,
                    command: '',
                    arguments: []
                }));

                // Next block
                if (index < totalBlocks - 1) {
                    codeLenses.push(new vscode.CodeLens(range, {
                        title: t('↓ Next'),
                        command: 'diffTracker.goToBlock',
                        arguments: [filePath, blocks[index + 1].blockId],
                        tooltip: t('Go to next change block')
                    }));
                }
            }
        });

        if (!inline) { this.lensCache.set(cacheKey, codeLenses); }
        return codeLenses;
    }

    public dispose(): void {
        if (this.disposed) { return; }
        this.disposed = true;
        this.trackingSubscription.dispose();
        if (this.prewarmTimer) {
            clearTimeout(this.prewarmTimer);
            this.prewarmTimer = undefined;
        }
        this.clearLensCache();
        this._onDidChangeCodeLenses.dispose();
    }

    private getCacheKey(document: vscode.TextDocument): string {
        return `${document.uri.toString()}::${document.version}`;
    }

    private clearLensCache(): void {
        this.lensCache.clear();
    }

    private invalidateLensCacheForFiles(filePaths: Set<string>): void {
        if (filePaths.size === 0) {
            return;
        }

        const prefixes = Array.from(filePaths).map(filePath => `${vscode.Uri.file(filePath).toString()}::`);
        for (const key of this.lensCache.keys()) {
            if (prefixes.some(prefix => key.startsWith(prefix))) {
                this.lensCache.delete(key);
            }
        }
    }

    private schedulePrewarmVisibleEditors(filePaths?: Set<string>): void {
        if (this.disposed) {
            return;
        }

        if (filePaths && filePaths.size > 0) {
            filePaths.forEach(filePath => this.pendingPrewarmFiles.add(filePath));
        } else {
            this.pendingPrewarmFullRefresh = true;
        }

        if (this.prewarmTimer) {
            return;
        }

        this.prewarmTimer = setTimeout(() => {
            this.prewarmTimer = undefined;
            const fullRefresh = this.pendingPrewarmFullRefresh;
            const pendingFiles = new Set(this.pendingPrewarmFiles);
            this.pendingPrewarmFullRefresh = false;
            this.pendingPrewarmFiles.clear();

            if (fullRefresh) {
                void this.prewarmVisibleEditors();
                return;
            }
            void this.prewarmVisibleEditors(pendingFiles);
        }, this.prewarmDelayMs);
    }

    private async prewarmVisibleEditors(filePaths?: Set<string>): Promise<void> {
        if (this.disposed || !this.diffTracker.getIsRecording()) {
            return;
        }

        const config = vscode.workspace.getConfiguration('diffTracker');
        if (!config.get<boolean>('showCodeLens', true)) {
            return;
        }

        const seen = new Set<string>();
        for (const editor of vscode.window.visibleTextEditors) {
            if (this.disposed) {
                return;
            }

            const document = editor.document;
            if (document.uri.scheme !== 'file') {
                continue;
            }

            if (filePaths && filePaths.size > 0 && !filePaths.has(document.uri.fsPath)) {
                continue;
            }

            const uriKey = document.uri.toString();
            if (seen.has(uriKey)) {
                continue;
            }
            seen.add(uriKey);

            const cacheKey = this.getCacheKey(document);
            if (this.lensCache.has(cacheKey)) {
                continue;
            }

            try {
                await vscode.commands.executeCommand<vscode.CodeLens[]>(
                    'vscode.executeCodeLensProvider',
                    document.uri
                );
            } catch {
                // Ignore prewarm failures and let normal pull-based rendering continue.
            }
        }
    }
}
