import { t } from './l10n';
import * as vscode from 'vscode';
import { ActionResult, DiffTracker, ReviewToken } from './diffTracker';
import { inlineBlockRows, toInlineVirtualPath } from './utils/inlineDiffUri';

type BlockAction = { ref: string | number; token: ReviewToken; action: 'keep' | 'revert' };

async function revealRemainingBlock(tracker: DiffTracker, editor: vscode.TextEditor,
    block: BlockAction, index: number, focused: () => boolean): Promise<void> {
    const { filePath } = block.token;
    const document = editor.document;
    const inline = document.uri.scheme === 'diff-tracker-inline';
    const completed = tracker.getReviewToken(filePath);
    if (!completed || completed.epoch !== block.token.epoch ||
        completed.keepGitContextSignature !== block.token.keepGitContextSignature) { return; }
    const baselineChanged = completed.baselineRevision !== block.token.baselineRevision;
    const textChanged = completed.currentRevision !== block.token.currentRevision;
    if (block.action === 'keep' ? !baselineChanged || textChanged : !textChanged || baselineChanged) { return; }
    const projected = () => tracker.getInlineView(filePath)?.content === document.getText().replace(/\r\n/g, '\n');
    if (inline && !projected()) {
        // VS Code publishes virtual document contents asynchronously. Never
        // reveal a source line in the old projection or jump long after a click.
        await new Promise<void>(resolve => {
            const finish = () => { listener.dispose(); clearTimeout(deadline); resolve(); };
            const listener = vscode.workspace.onDidChangeTextDocument(event => {
                if (event.document === document && (!focused() || projected())) { finish(); }
            });
            const deadline = setTimeout(finish, 1500);
        });
    }
    if (!focused() || document.isClosed || document.isDirty || !tracker.getIsRecording() ||
        tracker.getPausedGitRepositories().length || !vscode.workspace.getConfiguration('diffTracker')
            .get<boolean>('autoRevealNextChange', false)) { return; }
    const token = tracker.getReviewToken(filePath);
    if (!token || token.epoch !== completed.epoch || token.currentRevision !== completed.currentRevision ||
        token.baselineRevision !== completed.baselineRevision ||
        token.keepGitContextSignature !== completed.keepGitContextSignature) { return; }
    const pending = tracker.getTrackedChange(filePath);
    if (!pending || pending.isDeleted || (inline ? !projected() : document.getText() !== pending.currentContent)) { return; }
    const remaining = tracker.getChangeBlocks(filePath);
    // IDs and line offsets change after the edit. The successor takes the
    // reviewed block's slot, wrapping at the end of the refreshed list.
    const next = remaining[index] ?? remaining[0];
    if (!next) { return; }
    const view = inline ? tracker.getInlineView(filePath) : undefined;
    const line = view ? inlineBlockRows(view).get(next.startLine) : next.startLine - 1;
    if (line === undefined) { return; }
    const position = new vscode.Position(Math.max(0, Math.min(line, document.lineCount - 1)), 0);
    editor.selection = new vscode.Selection(position, position);
    editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
}

/** UI-only navigation; batches deliberately never call this wrapper. */
export async function withReviewNavigation(
    tracker: DiffTracker, filePath: string, action: () => Promise<ActionResult>, block?: BlockAction
): Promise<ActionResult> {
    const config = vscode.workspace.getConfiguration('diffTracker');
    const nextFile = config.get<boolean>('autoOpenNextPendingFile', false);
    const editor = vscode.window.activeTextEditor;
    const uri = editor?.document?.uri;
    const sameEditor = uri?.scheme === 'file' ? uri.fsPath === filePath :
        uri?.scheme === 'diff-tracker-inline' && uri.fsPath === toInlineVirtualPath(filePath);
    const nextBlock = block && sameEditor && config.get<boolean>('autoRevealNextChange', false);
    if (!nextFile && !nextBlock) { return action(); }
    const blockIndex = nextBlock ? tracker.getChangeBlocks(filePath).findIndex((item, position) =>
        typeof block.ref === 'number' ? position === block.ref : item.blockId === block.ref) : -1;
    const paths = nextFile ? tracker.getTrackedChanges().map(change => change.filePath).sort((a, b) => a.localeCompare(b)) : [];
    const index = paths.indexOf(filePath);
    const candidates = index < 0 ? [] : [...paths.slice(index + 1), ...paths.slice(0, index)];
    const tab = vscode.window.tabGroups?.activeTabGroup.activeTab;
    let switched = false;
    const listener = vscode.window.onDidChangeActiveTextEditor(() => { switched = true; });
    const selectionListener = nextBlock ? vscode.window.onDidChangeTextEditorSelection(event => {
        if (event.textEditor === editor && (event.kind === vscode.TextEditorSelectionChangeKind.Keyboard ||
            event.kind === vscode.TextEditorSelectionChangeKind.Mouse)) { switched = true; }
    }) : undefined;
    const tabListener = vscode.window.tabGroups?.onDidChangeTabs(event => {
        // Each group has an active tab. A background split can refresh its
        // own selected tab without the user leaving the reviewing editor.
        if ([...event.opened, ...event.changed].some(changed =>
            changed.isActive && changed.group.isActive && changed !== tab)) { switched = true; }
    });
    const groupListener = vscode.window.tabGroups?.onDidChangeTabGroups(() => {
        if (vscode.window.tabGroups.activeTabGroup.activeTab !== tab) { switched = true; }
    });
    const canOpen = () => !switched && vscode.window.activeTextEditor === editor &&
        vscode.window.tabGroups?.activeTabGroup.activeTab === tab;
    try {
        const result = await action();
        if (result.status !== 'success' || result.filePath !== filePath || tracker.getPausedGitRepositories().length > 0 ||
            !canOpen()) { return result; }
        if (tracker.getTrackedChange(filePath)) {
            if (editor && block && blockIndex >= 0) {
                await revealRemainingBlock(tracker, editor, block, blockIndex, canOpen);
            }
            return result;
        }
        if (!nextFile || !vscode.workspace.getConfiguration('diffTracker')
            .get<boolean>('autoOpenNextPendingFile', false)) { return result; }
        const next = candidates.find(candidate => tracker.getTrackedChange(candidate));
        if (next) {
            try { await vscode.commands.executeCommand('diffTracker.openDiffDefault', next, canOpen); }
            catch { void vscode.window.showWarningMessage(t('Code Diff Tracker: Review completed, but the next file could not be opened.')); }
        }
        return result;
    } finally { listener.dispose(); selectionListener?.dispose(); tabListener?.dispose(); groupListener?.dispose(); }
}
