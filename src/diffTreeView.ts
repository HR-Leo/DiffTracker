import { localizeReason, t, tr } from './l10n';
import * as path from 'path';
import * as vscode from 'vscode';
import { displayFileName, workspaceDisplayParts } from './utils/displayPath';
import { DiffTracker, FileDiff, LargeFileReminderToken, OpaqueReviewToken, ReviewKind, ReviewToken, UnknownReviewToken, SubtreeCoverageDiagnostic } from './diffTracker';

interface DirNode {
    exclusionPath?: string;
    name: string;
    childrenDirs: Map<string, DirNode>;
    files: FileDiff[];
}

export class DiffTreeDataProvider implements vscode.TreeDataProvider<TreeItem>, vscode.Disposable {
    private _onDidChangeTreeData = new vscode.EventEmitter<TreeItem | undefined | null | void>();
    readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

    constructor(private diffTracker: DiffTracker) { }

    refresh(): void {
        this._onDidChangeTreeData.fire();
    }

    getTreeItem(element: TreeItem): vscode.TreeItem {
        return element;
    }

    getChildren(element?: TreeItem): Thenable<TreeItem[]> {
        const items: TreeItem[] = [];

        // Root level - show files
        if (!element) {
            const changes = this.diffTracker.getTrackedChanges();
            const reviewTokens = this.diffTracker.getReviewTokens();
            const opaqueReviewTokens = this.diffTracker.getOpaqueReviewTokens();
            const unknownReviewTokens = this.diffTracker.getUnknownReviewTokens();
            const subtreeCoverageGaps = this.diffTracker.getSubtreeCoverageGaps();
            items.push(this.createRecordingItem());
            if (subtreeCoverageGaps.length > 0) {
                const pending = this.diffTracker.getPendingMonitoringScope();
                if (pending) {
                    const affected = this.diffTracker.getExplicitlyExcludedPendingReviewPaths(pending).length;
                    const notice = new TreeItem(t('Pending Scope'), vscode.TreeItemCollapsibleState.None);
                    notice.iconPath = new vscode.ThemeIcon('settings-gear');
                    notice.description = affected ? tr`Review first · ${affected} affected review(s)` : t('Review scope first');
                    notice.tooltip = t('Coverage checks are blocked by a pending scope. In Manage Monitoring Scope, choose Apply Saved Request or Restore Effective Configuration first.') +
                        (affected ? tr`\nApplying the saved exclusions would discard ${affected} pending review(s) after confirmation.` : '') +
                        t('\nCheck any remaining coverage warnings separately.');
                    notice.command = {command:'diffTracker.manageMonitoringScope', title:t('Manage Monitoring Scope')};
                    items.push(notice);
                }
                items.push(this.createCoverageDiagnosticItem(subtreeCoverageGaps, !!pending));
            }

            if (changes.length === 0) {
                const emptyItem = new TreeItem(t('No changes tracked'), vscode.TreeItemCollapsibleState.None);
                emptyItem.description = this.diffTracker.getIsRecording() ? t('Make some edits...') : t('Start recording to track changes');
                return Promise.resolve([...items, emptyItem]);
            }

            const counts = this.countReviewKinds(changes);
            const summary = new TreeItem(t('Pending Review'), vscode.TreeItemCollapsibleState.None);
            summary.iconPath = new vscode.ThemeIcon('list-tree');
            const reminders = [
                counts.reminder ? tr`${counts.reminder} large-file reminder(s)` : '',
                counts.retained ? tr`${counts.retained} retained review(s)` : ''
            ].filter(Boolean);
            summary.description = [tr`${counts.text} text · ${counts.opaque} read-only · ${counts.unknown} unknown`, ...reminders].join(' · ');
            summary.tooltip = tr`${changes.length} pending file(s): ${counts.text} text-reviewable, ${counts.opaque} read-only opaque, ${counts.unknown} unknown` +
                (reminders.length ? `; ${reminders.join('; ')}` : '');
            items.push(summary);

            if (reviewTokens.length > 0) {
                const revertButton = new TreeItem(t('Revert Text Changes'), vscode.TreeItemCollapsibleState.None);
                revertButton.command = {
                    command: 'diffTracker.revertAllChanges',
                    title: t('Revert Text Changes'),
                };
                revertButton.iconPath = new vscode.ThemeIcon('discard');
                revertButton.tooltip = tr`Restore ${reviewTokens.length} text-reviewable file(s); read-only and unknown entries remain pending`;
                revertButton.description = tr`${reviewTokens.length} text file(s)`;
                items.push(revertButton);

            }
            if (reviewTokens.length > 0 || opaqueReviewTokens.length > 0) {
                const keepButton = new TreeItem(t('Accept / Acknowledge Changes'), vscode.TreeItemCollapsibleState.None);
                keepButton.command = {
                    command: 'diffTracker.keepAllChanges',
                    title: t('Accept / Acknowledge Changes')
                };
                keepButton.iconPath = new vscode.ThemeIcon('check');
                keepButton.tooltip = tr`Accept ${reviewTokens.length} text file(s), acknowledge ${opaqueReviewTokens.length} read-only file(s); unknown entries remain pending`;
                keepButton.description = tr`${reviewTokens.length} text · ${opaqueReviewTokens.length} read-only`;
                items.push(keepButton);
            }

            if (unknownReviewTokens.length > 0) {
                const reset = new TreeItem(t('Reset All Unknown Baselines'), vscode.TreeItemCollapsibleState.None);
                reset.iconPath = new vscode.ThemeIcon('refresh');
                reset.description = tr`${unknownReviewTokens.length} unknown file(s)`;
                reset.tooltip = t('Explicitly discard unknown history and establish reliable current-state baselines for eligible files. No workspace files are modified.');
                reset.command = {
                    command: 'diffTracker.resetAllUnknownBaselines',
                    title: t('Reset All Unknown Baselines'),
                    arguments: [unknownReviewTokens]
                };
                items.push(reset);
            }

            const rootNode: DirNode = {
                name: '',
                childrenDirs: new Map<string, DirNode>(),
                files: []
            };

            for (const change of changes) {
                const relativePath = this.toWorkspaceRelative(change.filePath);
                this.insertFileIntoTree(rootNode, relativePath, change);
            }

            items.push(...this.buildTreeItemsFromNode(rootNode, true));
        } else if (element.children) {
            return Promise.resolve(element.children);
        }

        return Promise.resolve(items);
    }

    private createCoverageDiagnosticItem(diagnostics: SubtreeCoverageDiagnostic[], pending: boolean): TreeItem {
        const recheckBlocker = this.diffTracker.getObservationCoverageRecheckBlocker();
        const item = new TreeItem(t('Monitoring Coverage Limited'), vscode.TreeItemCollapsibleState.Expanded);
        item.iconPath = new vscode.ThemeIcon('warning');
        item.description = tr`${diagnostics.length} subtree(s)`;
        item.tooltip = t('Some monitored directories do not have complete observation coverage. Expand for details or open monitoring scope management.');

        item.children = diagnostics.map(diagnostic => {
            const relative = this.toWorkspaceRelative(diagnostic.targetPath).join('/');
            const child = new TreeItem(relative || displayFileName(diagnostic.targetPath), vscode.TreeItemCollapsibleState.None);
            child.iconPath = new vscode.ThemeIcon('warning');
            // A quick exclusion would be refused until the saved request is resolved.
            child.contextValue = pending ? 'coverageDiagnosticPendingScope'
                : recheckBlocker ? 'coverageDiagnosticSubtree' : 'coverageDiagnosticSubtreeRecheck';
            child.coveragePath = diagnostic.targetPath;
            child.description = diagnostic.reasonCode;
            const recovery = recheckBlocker
                ? tr`${localizeReason(recheckBlocker)}\nOpen Manage Monitoring Scope to review this requirement.`
                : t('To check existing observation owners, use Check Observation Coverage. To force a clean watcher-owner handoff and bounded replay, use Rebuild Observation Coverage. Neither operation replaces original review baselines or pending diffs.');
            child.tooltip = pending
                ? tr`${diagnostic.targetPath}\n${localizeReason(diagnostic.reason)}\n${t('Resolve the pending scope before checking coverage or adding another exclusion.')}`
                : tr`${diagnostic.targetPath}\n${localizeReason(diagnostic.reason)}\n${recovery}\nTo stop monitoring, right-click or use the inline action to save and apply a narrow exclusion. Affected pending reviews require confirmation.`;
            child.command = {
                command: 'diffTracker.manageMonitoringScope',
                title: t('Manage Monitoring Scope')
            };
            return child;
        });
        return item;
    }

    private createRecordingItem(): TreeItem {
        const state = this.diffTracker.getBaselineState();

        if (state === 'idle') {
            const item = new TreeItem(t('Start Recording'), vscode.TreeItemCollapsibleState.None);
            item.command = {
                command: 'diffTracker.startRecording',
                title: t('Start Recording')
            };
            item.iconPath = new vscode.ThemeIcon('record');
            item.tooltip = t('Start tracking file changes');
            return item;
        }

        const item = new TreeItem(t('Recording'), vscode.TreeItemCollapsibleState.None);
        item.command = {
            command: 'diffTracker.stopRecording',
            title: t('Stop Recording')
        };
        item.iconPath = state === 'building'
            ? new vscode.ThemeIcon('sync~spin')
            : new vscode.ThemeIcon('circle-filled');
        item.description = state === 'building' ? t('Starting...') : t('On');
        item.tooltip = state === 'building'
            ? t('Recording started. Baseline is initializing...')
            : t('Recording is active. Click to stop recording.');
        return item;
    }

    private createFileItem(fileDiff: FileDiff): TreeItem {
        const fileName = displayFileName(fileDiff.filePath);
        const displayName = fileDiff.isDeleted ? tr`${fileName} [Deleted]` : fileName;
        const item = new TreeItem(displayName, vscode.TreeItemCollapsibleState.None);
        const reviewKind = this.reviewKindOf(fileDiff);
        item.filePath = fileDiff.filePath;
        item.reviewToken = this.diffTracker.getReviewToken(fileDiff.filePath);
        item.opaqueReviewToken = this.diffTracker.getOpaqueReviewToken(fileDiff.filePath);
        item.unknownReviewToken = this.diffTracker.getUnknownReviewToken(fileDiff.filePath);
        item.isDeleted = fileDiff.isDeleted;
        item.resourceUri = vscode.Uri.file(fileDiff.filePath);
        item.tooltip = fileDiff.filePath;

        if (fileDiff.largeFileReminder) {
            const reminder = fileDiff.largeFileReminder;
            item.largeFileReminderToken = this.diffTracker.getLargeFileReminderToken(fileDiff.filePath);
            item.description = reminder.pending
                ? tr`Large-file reminder · ${reminder.currentExists ? t('Metadata') : t('Deleted')}${reminder.currentSize !== undefined ? ` · ${this.formatBytes(reminder.currentSize)}` : ''}`
                : t('Prior review retained · Reminder acknowledged');
            item.iconPath = new vscode.ThemeIcon('info');
            item.contextValue = reminder.pending ? 'largeFileReminder' : 'retainedLargeFileReview';
            item.tooltip += t('\nLarge-file metadata only; content was not compared. Same-size content edits are not detected.');
            item.tooltip += reminder.pending
                ? t('\nAcknowledge dismisses this reminder only. It preserves prior review evidence and Undo.')
                : t('\nThe reminder was acknowledged. Prior review evidence and Undo are still retained.');
            if (reminder.retainedReview) { item.tooltip += t('\nThe prior review remains pending; no content baseline was accepted.'); }
            item.command = {
                command: 'diffTracker.showWebviewDiff',
                title: t('Inspect Large-file Reminder'),
                arguments: [item]
            };
        } else if (reviewKind === 'opaque') {
            const state = fileDiff.isDeleted ? t('Deleted') : fileDiff.baselineExists === false ? t('Added') : t('Changed');
            item.description = tr`Read-only · ${state}${fileDiff.currentSize !== undefined ? ` · ${this.formatBytes(fileDiff.currentSize)}` : ''}`;
            item.iconPath = new vscode.ThemeIcon('file-binary');
            item.contextValue = 'opaqueFile';
            item.tooltip += tr`\nRead-only file review\n${localizeReason(fileDiff.reviewReason) ?? t('Content is not text-reviewable')}`;
            item.tooltip += this.identityTooltip(fileDiff);
            item.command = {
                command: 'diffTracker.showWebviewDiff',
                title: t('Inspect Read-only Change'),
                arguments: [item]
            };
        } else if (reviewKind === 'unknown') {
            const reason = localizeReason(fileDiff.reviewReason ?? fileDiff.unavailableReason ?? t('Review evidence is incomplete'));
            item.description = tr`Unknown · ${reason}`;
            item.iconPath = new vscode.ThemeIcon('warning');
            item.contextValue = 'unknownFile';
            item.tooltip += tr`\nReview status unknown\n${reason}`;
            item.command = {
                command: 'diffTracker.showWebviewDiff',
                title: t('Inspect Unknown Change'),
                arguments: [item]
            };
        } else {
            const sourceNote = fileDiff.sourceNote && vscode.workspace.getConfiguration('diffTracker').get<boolean>('enableSourceTracking',false)
                ? fileDiff.sourceNote : undefined;
            item.description = sourceNote ? t('Source uncertain') : undefined;
            item.iconPath = vscode.ThemeIcon.File;
            item.contextValue = 'changedFile';
            item.tooltip += fileDiff.isDeleted ? t('\nDeleted from disk') : '';
            if (sourceNote) { item.tooltip += `\n${localizeReason(sourceNote)}`; }
            item.command = {
                command: 'diffTracker.openDiffDefault',
                title: t('Open Diff'),
                arguments: [item]
            };
        }

        return item;
    }

    private reviewKindOf(fileDiff: FileDiff): ReviewKind {
        return fileDiff.reviewKind ?? (fileDiff.unavailableReason ? 'unknown' : 'text');
    }

    private countReviewKinds(changes: FileDiff[]): Record<ReviewKind | 'reminder' | 'retained', number> {
        const counts = { text: 0, opaque: 0, unknown: 0, reminder: 0, retained: 0 };
        for (const change of changes) {
            if (change.largeFileReminder) { counts[change.largeFileReminder.pending ? 'reminder' : 'retained']++; }
            else { counts[this.reviewKindOf(change)]++; }
        }
        return counts;
    }

    private formatBytes(value: number): string {
        if (value < 1024) { return `${value} B`; }
        if (value < 1024 * 1024) { return `${(value / 1024).toFixed(1)} KiB`; }
        return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
    }

    private identityTooltip(fileDiff: FileDiff): string {
        const lines: string[] = [];
        lines.push(tr`\nBaseline: ${fileDiff.baselineExists === false ? t('missing') : t('exists')}`);
        if (fileDiff.baselineSize !== undefined) { lines.push(` · ${this.formatBytes(fileDiff.baselineSize)}`); }
        if (fileDiff.baselineFingerprint) { lines.push(tr`\nBaseline SHA-256: ${fileDiff.baselineFingerprint}`); }
        lines.push(tr`\nCurrent: ${fileDiff.currentExists === false ? t('missing') : t('exists')}`);
        if (fileDiff.currentSize !== undefined) { lines.push(` · ${this.formatBytes(fileDiff.currentSize)}`); }
        if (fileDiff.currentFingerprint) { lines.push(tr`\nCurrent SHA-256: ${fileDiff.currentFingerprint}`); }
        return lines.join('');
    }

    private toWorkspaceRelative(filePath: string): string[] {
        const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath));
        return workspaceDisplayParts(
            filePath,
            workspaceFolder && { fsPath: workspaceFolder.uri.fsPath, name: workspaceFolder.name },
            (vscode.workspace.workspaceFolders?.length ?? 0) > 1
        );
    }

    private insertFileIntoTree(rootNode: DirNode, parts: string[], fileDiff: FileDiff): void {
        if (parts.length === 0) {
            rootNode.files.push(fileDiff);
            return;
        }

        let current = rootNode;
        for (let i = 0; i < parts.length - 1; i++) {
            const dirName = parts[i];
            let next = current.childrenDirs.get(dirName);
            if (!next) {
                next = {
                    name: dirName,
                    exclusionPath: path.resolve(fileDiff.filePath, ...Array(parts.length - 1 - i).fill('..')),
                    childrenDirs: new Map<string, DirNode>(),
                    files: []
                };
                current.childrenDirs.set(dirName, next);
            }
            const physicalPath = path.resolve(fileDiff.filePath, ...Array(parts.length - 1 - i).fill('..'));
            if (next.exclusionPath !== physicalPath) { next.exclusionPath = undefined; }
            current = next;
        }

        current.files.push(fileDiff);
    }

    private buildTreeItemsFromNode(node: DirNode, isRoot = false): TreeItem[] {
        const items: TreeItem[] = [];

        const sortedDirNames = [...node.childrenDirs.keys()].sort((a, b) => a.localeCompare(b));
        for (const dirName of sortedDirNames) {
            const childNode = node.childrenDirs.get(dirName);
            if (!childNode) {
                continue;
            }

            const dirItem = new TreeItem(childNode.name, vscode.TreeItemCollapsibleState.Expanded);
            dirItem.iconPath = new vscode.ThemeIcon('folder');
            dirItem.exclusionPath = childNode.exclusionPath;
            dirItem.children = this.buildTreeItemsFromNode(childNode);
            // Snapshot actual descendant review tokens, not a recursive path
            // prefix that might escape a multi-root workspace.
            const descendants = (items: TreeItem[]): TreeItem[] => items.flatMap(child =>
                child.children ? descendants(child.children) : child.filePath ? [child] : []);
            dirItem.reviewEntries = descendants(dirItem.children).map(child => ({
                filePath: child.filePath!,
                reviewToken: child.reviewToken,
                opaqueReviewToken: child.opaqueReviewToken
            }));
            const owningRoots = new Set(dirItem.reviewEntries.map(entry =>
                vscode.workspace.getWorkspaceFolder(vscode.Uri.file(entry.filePath))?.uri.fsPath));
            // Display labels can collide across separate roots. Never turn a
            // visually merged group into an action spanning two repositories.
            dirItem.contextValue = owningRoots.size === 1 && !owningRoots.has(undefined)
                ? 'reviewFolder' : 'ambiguousReviewFolder';
            dirItem.description = tr`${this.countFilesInNode(childNode)} file(s)`;
            items.push(dirItem);
        }

        const sortedFiles = [...node.files].sort((a, b) =>
            a.fileName.localeCompare(b.fileName) || a.filePath.localeCompare(b.filePath)
        );
        for (const file of sortedFiles) {
            items.push(this.createFileItem(file));
        }

        if (isRoot) {
            return items;
        }

        return items;
    }

    private countFilesInNode(node: DirNode): number {
        let count = node.files.length;
        for (const childNode of node.childrenDirs.values()) {
            count += this.countFilesInNode(childNode);
        }
        return count;
    }

    public dispose(): void {
        this._onDidChangeTreeData.dispose();
    }

}

class TreeItem extends vscode.TreeItem {
    public children?: TreeItem[];
    public filePath?: string;
    public coveragePath?: string;
    public exclusionPath?: string;
    public isDeleted?: boolean;
    public reviewToken?: ReviewToken;
    public opaqueReviewToken?: OpaqueReviewToken;
    public unknownReviewToken?: UnknownReviewToken;
    public largeFileReminderToken?: LargeFileReminderToken;
    public reviewEntries?: Array<{ filePath: string; reviewToken?: ReviewToken; opaqueReviewToken?: OpaqueReviewToken }>;

    constructor(
        public readonly label: string,
        public readonly collapsibleState: vscode.TreeItemCollapsibleState
    ) {
        super(label, collapsibleState);
    }
}
