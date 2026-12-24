import * as vscode from 'vscode';

const cacheNames = ['__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache'];

/** Only literal directory names from the setting are allowed into ignore rules. */
export function ignoredCacheDirectories(): string[] {
    const configured = vscode.workspace.getConfiguration('diffTracker').get<unknown>('ignoredCacheDirectories', cacheNames);
    return Array.isArray(configured) ? cacheNames.filter(name => configured.includes(name)) : [];
}

export function isInCacheDirectory(relativePath: string, names: readonly string[]): boolean {
    const components = relativePath.split('/');
    // A file with a cache directory's name is still an ordinary file.
    return components.slice(0, -1).some(component => names.includes(component.toLowerCase()));
}
