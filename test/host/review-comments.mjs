import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTests } from '@vscode/test-electron';

const root = await mkdtemp(path.join(tmpdir(), 'difftracker-comments-host-'));
const workspace = path.join(root, 'workspace');
try {
    await mkdir(workspace);
    await writeFile(path.join(workspace, '章节.tex'), '\\section{背景}\n需要修改的内容\n');
    await runTests({
        vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH,
        extensionDevelopmentPath: fileURLToPath(new URL('../../', import.meta.url)),
        extensionTestsPath: fileURLToPath(new URL('./suite/review-comments.test.cjs', import.meta.url)),
        launchArgs: [
            workspace, '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes',
            '--user-data-dir', path.join(root, 'profile'), '--extensions-dir', path.join(root, 'extensions')
        ]
    });
} finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
}
