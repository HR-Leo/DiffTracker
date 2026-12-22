const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const vscode = require('vscode');
const { ReviewComments } = require('../../../out/reviewComments.js');

exports.run = async () => {
    const extension = vscode.extensions.getExtension('lengmh.code-diff-tracker');
    await extension.activate();
    const command = (action, ...args) => vscode.commands.executeCommand(`diffTracker.comments.${action}`, ...args);
    const workspace = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const file = path.join(workspace, '章节.tex');
    const editor = await vscode.window.showTextDocument(vscode.Uri.file(file));
    const original = editor.document.getText();
    editor.selection = new vscode.Selection(1, 0, 1, 4);
    // Only replace the interactive prompts. Use the registered commands,
    // real controller, file watcher, storage and editor for the round trip.
    let view;
    const prompt = ReviewComments.prototype.input;
    ReviewComments.prototype.input = async function () { view = this; return '补充实际例子'; };
    try { await command('add'); } finally { ReviewComments.prototype.input = prompt; }
    assert.ok(view, 'Add Review Comment must prompt for the selected text');
    const item = () => view.getChildren(view.getChildren()[0])[0];
    const first = item().record;
    const thread = view.threads.get(first.id);
    assert.equal(vscode.env.language, process.env.EXPECTED_COMMENT_LOCALE);
    const zh = vscode.env.language === 'zh-cn';
    assert.equal(item().description, zh ? '待处理' : 'Open');
    assert.equal(editor.document.getText(thread.range), '需要修改');
    assert.equal(thread.comments[0].body, '补充实际例子');
    assert.equal(first.file, '章节.tex');
    assert.equal(first.status, 'open');
    assert.equal(view.store.directory.startsWith(workspace + path.sep), false);
    await fs.writeFile(path.join(view.store.directory, first.replyFile),
        JSON.stringify({ status: 'review', body: '已补充例子' }));
    const deadline = Date.now() + 10000;
    while (thread.comments.length === 1 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.equal(thread.comments[1]?.body, '已补充例子');
    assert.equal(item().record.status, 'review');
    assert.equal(thread.label, `${first.id} · ${zh ? '待审阅' : 'Review'}`);
    await command('submit', { thread, text: '再简洁一些' });
    assert.equal(item().record.status, 'reopened');
    await command('resolve', item());
    assert.equal(thread.state, vscode.CommentThreadState.Resolved);
    await command('reopen', thread);
    assert.equal(thread.state, vscode.CommentThreadState.Unresolved);
    await command('open', item());
    assert.equal(editor.document.getText(editor.selection), '需要修改');
    assert.equal(editor.document.isDirty, false);
    assert.equal(await fs.readFile(file, 'utf8'), original);
    await editor.edit(edit => edit.replace(editor.selection, '改写'));
    await command('refresh');
    assert.equal(view.threads.has(first.id), false);
    assert.equal(item().description, zh ? '重新打开 · 需要重新定位' : 'Reopened · Needs location');
    editor.selection = new vscode.Selection(1, 0, 1, 2);
    await command('reattach', item());
    assert.equal(view.threads.get(first.id).comments.length, 3);
    assert.equal(item().record.anchor.originalText, '改写');
    const changedText = editor.document.getText();
    const attached = view.threads.get(first.id);
    const confirmations = [];
    view.confirmDelete = async record => { confirmations.push(record.id); return false; };
    await command('delete', item());
    assert.equal(view.threads.get(first.id), attached);
    assert.equal((await view.store.load()).records.length, 1);
    await command('resolve', attached);
    view.confirmDelete = async record => { confirmations.push(record.id); return true; };
    await command('delete', attached);
    assert.deepEqual(confirmations, [first.id, first.id]);
    assert.equal(view.threads.size, 0);
    assert.equal(view.getChildren().length, 0);
    assert.deepEqual(await fs.readdir(view.store.directory), []);
    const second = await view.store.create(first.root, first.file, first.anchor, '删除无法定位的批注');
    await command('refresh');
    assert.ok(view.detached.has(second.id));
    await command('delete', item());
    await command('refresh');
    assert.equal(view.detached.size, 0);
    assert.equal(view.getChildren().length, 0);
    assert.deepEqual(await fs.readdir(view.store.directory), []);
    assert.equal(editor.document.getText(), changedText);
    assert.equal(await fs.readFile(file, 'utf8'), original);
    await vscode.commands.executeCommand('workbench.action.revertAndCloseActiveEditor');
    console.log(`PASS real host comment creation, agent watch, reply, resolve, navigation, reattachment and deletion (${vscode.env.language})`);
};
