import * as path from 'path';
import * as vscode from 'vscode';
import type { FileDiff } from '../diffTracker';
import { workspaceDisplayParts } from './displayPath';

type ReviewEntry = Pick<FileDiff, 'filePath' | 'fileName'>;

export interface ReviewDirectory<T extends ReviewEntry = FileDiff> {
    exclusionPath?: string;
    name: string;
    childrenDirs: Map<string, ReviewDirectory<T>>;
    files: T[];
}

export function reviewDisplayParts(filePath: string): string[] {
    const folder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(filePath));
    return workspaceDisplayParts(filePath, folder && { fsPath: folder.uri.fsPath, name: folder.name },
        (vscode.workspace.workspaceFolders?.length ?? 0) > 1);
}

// Build the sidebar and the manual navigation queue from the same display
// hierarchy. Folder labels can coincide across separate workspace roots.
export function reviewTree<T extends ReviewEntry>(changes: readonly T[]): ReviewDirectory<T> {
    const root: ReviewDirectory<T> = { name: '', childrenDirs: new Map(), files: [] };
    for (const change of changes) {
        const parts = reviewDisplayParts(change.filePath);
        let parent = root;
        for (let i = 0; i < parts.length - 1; i++) {
            const name = parts[i];
            const physicalPath = path.resolve(change.filePath, ...Array(parts.length - 1 - i).fill('..'));
            let child = parent.childrenDirs.get(name);
            if (!child) {
                child = { name, exclusionPath: physicalPath, childrenDirs: new Map(), files: [] };
                parent.childrenDirs.set(name, child);
            } else if (child.exclusionPath !== physicalPath) {
                child.exclusionPath = undefined;
            }
            parent = child;
        }
        parent.files.push(change);
    }
    function sort(node: ReviewDirectory<T>) {
        node.childrenDirs = new Map([...node.childrenDirs].sort(([a], [b]) => a.localeCompare(b)));
        node.files.sort((a, b) => a.fileName.localeCompare(b.fileName) || a.filePath.localeCompare(b.filePath));
        for (const child of node.childrenDirs.values()) { sort(child); }
    }
    sort(root);
    return root;
}

export function pendingReviewPaths(changes: readonly ReviewEntry[]): string[] {
    if (changes.length < 2) { return changes.map(change => change.filePath); }
    const paths: string[] = [];
    function visit(node: ReviewDirectory<ReviewEntry>) {
        for (const child of node.childrenDirs.values()) { visit(child); }
        for (const file of node.files) { paths.push(file.filePath); }
    }
    visit(reviewTree(changes));
    return paths;
}
