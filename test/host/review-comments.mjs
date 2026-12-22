import { copyFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runTests } from '@vscode/test-electron';

const root = await mkdtemp(path.join(tmpdir(), 'difftracker-comments-host-'));
const workspace = path.join(root, 'workspace');
const profile = path.join(root, 'profile');
const locale = process.env.VSCODE_TEST_LANGUAGE_PACKS ? 'zh-cn' : 'en';
try {
    const nested = path.join(workspace, 'deleted-directory', 'nested');
    await mkdir(nested, { recursive: true });
    await writeFile(path.join(nested, 'deleted.tex'), 'An actual recorded before-image\n');
    if (process.env.VSCODE_TEST_LANGUAGE_PACKS) {
        await mkdir(profile);
        await copyFile(process.env.VSCODE_TEST_LANGUAGE_PACKS, path.join(profile, 'languagepacks.json'));
    }
    await writeFile(path.join(workspace, '章节.tex'), '\\section{背景}\n需要修改的内容\n');
    await runTests({
        vscodeExecutablePath: process.env.VSCODE_EXECUTABLE_PATH,
        extensionDevelopmentPath: fileURLToPath(new URL('../../', import.meta.url)),
        extensionTestsPath: fileURLToPath(new URL('./suite/review-comments.test.cjs', import.meta.url)),
        extensionTestsEnv: { EXPECTED_COMMENT_LOCALE: locale },
        launchArgs: [
            workspace, '--disable-extensions', '--disable-workspace-trust', '--skip-welcome', '--skip-release-notes',
            `--locale=${locale}`,
            '--user-data-dir', profile, '--extensions-dir', path.join(root, 'extensions')
        ]
    });
} finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 });
}
