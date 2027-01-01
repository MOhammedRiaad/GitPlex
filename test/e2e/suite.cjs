const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const vscode = require('vscode');

async function until(description, check) {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting until ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Hides the sidebar, and VS Code throws away the page in it with any dialog. While one is open, no other can open. */
const closeDialogs = () => vscode.commands.executeCommand('workbench.action.closeSidebar');

const git = (...args) =>
  execFileSync('git', args, { cwd: vscode.workspace.workspaceFolders[0].uri.fsPath, encoding: 'utf8' }).trim();

async function performWith(ask, operation) {
  const planned = await ask('plan', { operation });
  assert.ok(planned.ok, planned.problem);
  const result = await ask('execute', { operation, fingerprint: planned.plan.fingerprint });
  assert.equal(result.status, 'done', JSON.stringify(result));
}

/**
 * Runs every command of the palette, and fails when one throws or leaves an error that nothing handled. Nothing
 * reaches the computer: dialogs for files are answered with “cancel”, and the browser and clipboard stay closed.
 */
async function runEveryCommand({ extension, controller }) {
  const host = controller.editor;
  const replaced = ['pickArchive', 'pickBackupTarget', 'pickBackup', 'pickPatch', 'saveFile', 'openWebsite', 'copyText', 'openFolder'];
  for (const method of replaced) host[method] = async () => undefined;
  const unhandled = [];
  const note = (error) => unhandled.push(error);
  process.on('unhandledRejection', note);
  process.on('uncaughtException', note);
  try {
    const file = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'README.md');
    const withFile = new Set(['copyLink', 'openOnWebsite', 'fileHistory', 'blame', 'ignore', 'removeFromHistory', 'renameFile', 'setRunnable'].map((name) => `gitplex.${name}`));
    for (const { command } of extension.packageJSON.contributes.commands) {
      let outcome = null;
      vscode.commands.executeCommand(command, ...(withFile.has(command) ? [file] : [])).then(
        () => (outcome = { ok: true }),
        (error) => (outcome = { error }),
      );
      // A message or a list to choose from keeps the command waiting until it’s closed.
      await until(`${command} finishes`, async () => {
        if (outcome) return true;
        await new Promise((resolve) => setTimeout(resolve, 400));
        await vscode.commands.executeCommand('notifications.clearAll');
        await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
        return outcome !== null;
      });
      assert.ok(outcome.ok, `${command}: ${outcome.error?.stack ?? outcome.error}`);
    }
    // Some work goes on after a command returns.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', note);
    process.off('uncaughtException', note);
    for (const method of replaced) delete host[method];
  }
}

const withoutRepository = {
  async 'runs every command in a folder without a repository'(context) {
    assert.equal(context.controller.repository, null);
    await runEveryCommand(context);
  },
};

const tests = {
  'activates and finds the repository'({ controller }) {
    assert.ok(controller.repository);
    assert.equal(controller.repository.name, 'project');
  },

  // Early, so that the sidebar was never opened.
  async 'shows the number of changed files on the icon, also without the sidebar'({ controller, counter, attention, detach }) {
    const file = join(vscode.workspace.workspaceFolders[0].uri.fsPath, 'counted.txt');
    const config = () => vscode.workspace.getConfiguration('gitplex');
    const before = config().inspect('countChanges').globalValue;
    const focused = attention.focused;
    // Somebody may be using another window while this runs.
    attention.focused = () => true;
    const attach = detach();
    try {
      assert.equal(controller.hasViews, false);
      await until('README.md is counted', () => counter.shown()?.value === 1);
      assert.equal(counter.shown().tooltip, '1 changed file');
      writeFileSync(file, 'count me\n');
      await until('the new file is counted', () => counter.shown()?.value === 2);
      await config().update('countChanges', false, vscode.ConfigurationTarget.Global);
      await until('the number is gone', () => counter.shown() === undefined);
      await config().update('countChanges', true, vscode.ConfigurationTarget.Global);
      await until('the number is back', () => counter.shown()?.value === 2);
      rmSync(file);
      await until('the file is gone from the number', () => counter.shown()?.value === 1);
    } finally {
      rmSync(file, { force: true });
      await config().update('countChanges', before, vscode.ConfigurationTarget.Global);
      attention.focused = focused;
      attach();
    }
  },

  async 'registers every command it declares'({ extension }) {
    const registered = new Set(await vscode.commands.getCommands(true));
    for (const { command } of extension.packageJSON.contributes.commands) assert.ok(registered.has(command), command);
  },

  async 'loads the graph, which asks for history'({ requests }) {
    await vscode.commands.executeCommand('gitplex.openGraph');
    await until('the graph asks for history', () => requests.includes('getLog'));
    const labels = vscode.window.tabGroups.all.flatMap((group) => group.tabs.map((tab) => tab.label));
    assert.ok(labels.includes('Commit Graph'));
  },

  async 'shows both versions of a changed file'({ controller, ask }) {
    await ask('openDiff', { path: 'README.md', side: 'unstaged' });
    const tab = await until('the comparison opens', () => {
      const active = vscode.window.tabGroups.activeTabGroup.activeTab;
      return active?.input instanceof vscode.TabInputTextDiff && active;
    });
    const text = async (uri) => (await vscode.workspace.openTextDocument(uri)).getText().trim();
    assert.equal(await text(tab.input.original), 'first');
    assert.equal(await text(tab.input.modified), 'second');
    assert.ok(controller.repository);
  },

  async 'notices edits and Git commands made elsewhere'({ controller, states }) {
    const file = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'new.txt');
    await vscode.workspace.fs.writeFile(file, Buffer.from('new'));
    await until('the new file is listed', () =>
      states.at(-1)?.repo?.unstaged.some((change) => change.path === 'new.txt'),
    );
    await controller.repository.run(['branch', 'made-elsewhere']);
    await until('the new branch is listed', () =>
      states.at(-1)?.repo?.refs.some((ref) => ref.name === 'made-elsewhere'),
    );
  },

  async 'runs an action and undoes it'({ ask, states }) {
    await performWith(ask, { type: 'createBranch', name: 'topic', checkout: true });
    assert.equal(states.at(-1).repo.head.branch, 'topic');
    await performWith(ask, { type: 'undo' });
    assert.equal(states.at(-1).repo.head.branch, 'main');
  },

  async 'edits a commit message and stashes, without opening an editor'({ ask }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const perform = (operation) => performWith(ask, operation);
    const start = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'story.txt'), 'story\n');
    await perform({ type: 'commit', message: 'Frist draft', amend: false, all: true });
    const items = [{ commit: git('rev-parse', 'HEAD'), action: 'reword', message: '#1 First draft' }];
    await perform({ type: 'rebase', base: start, items });
    assert.equal(git('log', '-1', '--format=%s'), '#1 First draft');

    writeFileSync(join(root, 'story.txt'), 'changed\n');
    await perform({ type: 'stash', message: 'Later', untracked: true });
    assert.equal(git('status', '--porcelain'), '');
    for (let i = 0; i < 3; i++) await perform({ type: 'undo' });
    assert.equal(git('rev-parse', 'HEAD'), start);
    assert.equal(git('stash', 'list'), '');
  },

  async 'opens a tab to choose lines, and stages one of them'({ ask, requests }) {
    requests.length = 0;
    await ask('openLines', { path: 'README.md', side: 'unstaged' });
    // The tab only asks for the lines when it knows which file it is for.
    await until('the tab asks for the lines', () => requests.includes('getFileDiff'));
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.label, 'Lines: README.md');

    const diff = await ask('getFileDiff', { path: 'README.md', side: 'unstaged' });
    assert.equal(diff.status, 'lines');
    const lines = diff.hunks.flatMap((hunk) => hunk.lines);
    const added = lines.findIndex((line) => line.kind === 'added');
    await performWith(ask, { type: 'stageLines', path: 'README.md', diff: diff.id, lines: [added] });
    assert.equal(git('show', ':README.md'), 'first\nsecond');
    const staged = await ask('getFileDiff', { path: 'README.md', side: 'staged' });
    const index = staged.hunks.flatMap((hunk) => hunk.lines).findIndex((line) => line.kind === 'added');
    await performWith(ask, { type: 'unstageLines', path: 'README.md', diff: staged.id, lines: [index] });
    assert.equal(git('show', ':README.md'), 'first');
  },

  async 'finds the commit that broke something, and goes back'({ ask, states }) {
    const start = git('rev-parse', 'HEAD');
    for (let i = 1; i <= 4; i++) git('commit', '--quiet', '--allow-empty', '--message', `Step ${i}`);
    await until('the new commits are noticed', () => states.at(-1)?.repo?.head.oid === git('rev-parse', 'HEAD'));
    await performWith(ask, { type: 'bisectStart', good: start });
    assert.equal(states.at(-1).repo.head.branch, null);
    while (!states.at(-1).repo.bisect.result) {
      const broken = /Step [34]/.test(git('log', '-1', '--format=%s'));
      await performWith(ask, { type: 'bisectMark', answer: broken ? 'bad' : 'good' });
    }
    assert.deepEqual(states.at(-1).repo.bisect.result.map((commit) => commit.subject), ['Step 3']);
    await performWith(ask, { type: 'bisectReset' });
    assert.equal(states.at(-1).repo.bisect, null);
    assert.equal(git('branch', '--show-current'), 'main');
    git('reset', '--quiet', '--keep', start);
  },

  async 'searches an old version, writes release notes and spreads a fix'({ ask, requests, states }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const start = git('rev-parse', 'HEAD');
    git('tag', 'e2e-1');
    for (const [name, text] of [['one', 'alpha\n'], ['two', 'alpha\nbeta\n']]) {
      writeFileSync(join(root, 'versions.txt'), text);
      git('add', 'versions.txt');
      git('commit', '--quiet', '--message', `Add ${name}`);
    }
    git('tag', 'e2e-2');
    await until('the new tag is noticed', () => states.at(-1)?.repo?.refs.some((ref) => ref.name === 'e2e-2'));

    await vscode.commands.executeCommand('gitplex.searchFiles');
    await until('the search tab opens', () => vscode.window.tabGroups.activeTabGroup.activeTab?.input instanceof vscode.TabInputWebview);
    const found = await ask('searchFiles', { version: 'refs/tags/e2e-2', query: 'BETA', matchCase: false, pattern: false });
    assert.ok(JSON.stringify(found).includes('versions.txt'));
    const two = git('rev-parse', 'e2e-2');
    await ask('openVersion', { commit: two, path: 'versions.txt', line: 2 });
    assert.deepEqual(vscode.window.activeTextEditor.document.getText().trim().split(/\r?\n/), ['alpha', 'beta']);
    assert.equal(vscode.window.activeTextEditor.selection.active.line, 1);

    requests.length = 0;
    await ask('openWhatsNew', { tag: 'e2e-2' });
    await until('the tab asks for the release notes', () => requests.includes('getReleaseNotes'));

    writeFileSync(join(root, 'versions.txt'), 'ALPHA\nBETA\n');
    git('add', 'versions.txt');
    await performWith(ask, { type: 'spreadChanges', pushed: false });
    assert.equal(git('show', 'HEAD~1:versions.txt'), 'ALPHA');
    assert.equal(git('show', 'HEAD:versions.txt'), 'ALPHA\nBETA');
    await performWith(ask, { type: 'undo' });
    assert.equal(git('rev-parse', 'HEAD'), two);
    git('restore', '--staged', '--worktree', 'versions.txt');
    git('reset', '--quiet', '--keep', start);
    git('tag', '--delete', 'e2e-1', 'e2e-2');
  },

  async 'counts the activity of the project in a tab'({ ask, controller, requests }) {
    // The test before this one moved the branch. If the tab noticed that late, it would ask again and cancel the question below.
    await controller.refresh();
    requests.length = 0;
    await vscode.commands.executeCommand('gitplex.openActivity');
    await until('the tab asks for the activity', () => requests.includes('getActivity'));
    const counted = await ask('getActivity', { period: 'all', ref: null });
    assert.ok(JSON.stringify(counted).includes('README.md'));
  },

  async 'adds a note, renames a tag and commits without changes'({ ask }) {
    const start = git('rev-parse', 'HEAD');
    await performWith(ask, { type: 'setNote', commit: start, text: 'Seen in the tests' });
    assert.equal(git('notes', 'show', start), 'Seen in the tests');
    git('tag', 'e2e-old');
    await performWith(ask, { type: 'renameTag', tag: 'e2e-old', to: 'e2e-new' });
    assert.equal(git('tag', '--list', 'e2e-*'), 'e2e-new');
    await performWith(ask, { type: 'commit', message: 'Build again', amend: false, all: false, empty: true });
    assert.equal(git('rev-parse', 'HEAD~1'), start);
    await performWith(ask, { type: 'undo' });
    assert.equal(git('rev-parse', 'HEAD'), start);
    git('tag', '--delete', 'e2e-new');
    git('notes', 'remove', start);
  },

  async 'shows the history of a file in the graph'({ requests }) {
    requests.length = 0;
    await vscode.commands.executeCommand('gitplex.fileHistory', vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'README.md'));
    await until('the graph looks for the file', () => requests.includes('searchHistory'));
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.label, 'Commit Graph');
  },

  async 'opens a tab with who changed each line'({ ask, requests }) {
    requests.length = 0;
    const file = vscode.Uri.joinPath(vscode.workspace.workspaceFolders[0].uri, 'README.md');
    await vscode.commands.executeCommand('gitplex.blame', file);
    // The tab only asks for the authors when it knows which file it is for.
    await until('the tab asks for the authors', () => requests.includes('getBlame'));
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.label, 'Who changed: README.md');

    const commit = git('rev-parse', 'HEAD');
    const blame = await ask('getBlame', { path: 'README.md', commit });
    assert.equal(blame.blocks.length, 1);
    const { original } = blame.blocks[0];
    requests.length = 0;
    await ask('openGraph', { target: { lines: { path: original.path, commit, from: 1, to: 1 } } });
    await until('the graph asks for the history of the line', () => requests.includes('getLineHistory'));
  },

  async 'tags a commit, and undoes that'({ ask, states }) {
    await performWith(ask, { type: 'createTag', name: 'v1', commit: git('rev-parse', 'HEAD'), message: 'First' });
    assert.equal(git('cat-file', '-t', 'v1'), 'tag');
    await performWith(ask, { type: 'undo' });
    assert.ok(!states.at(-1).repo.refs.some((ref) => ref.name === 'v1'));
  },

  async 'splits a commit, and undoes that'({ ask, states }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const start = git('rev-parse', 'HEAD');
    // Rewriting needs files without changes, and an earlier test left one.
    await performWith(ask, { type: 'stash', message: '', untracked: true, paths: ['README.md'] });
    writeFileSync(join(root, 'one.txt'), 'one\n1\n');
    writeFileSync(join(root, 'two.txt'), 'two\n');
    git('add', 'one.txt', 'two.txt');
    git('commit', '--quiet', '--message', 'Both');
    const both = git('rev-parse', 'HEAD');
    await until('the commit is noticed', () => states.at(-1)?.repo?.head.oid === both);
    await performWith(ask, { type: 'splitCommit', commit: both, paths: ['two.txt'], first: '#2 Two', second: 'One' });
    assert.equal(git('log', '--format=%s', '--name-only', `${start}..HEAD`), 'One\n\none.txt\n#2 Two\n\ntwo.txt');
    await performWith(ask, { type: 'undo' });
    assert.equal(git('rev-parse', 'HEAD'), both);

    const diff = await ask('getCommitDiff', { commit: both, path: 'one.txt' });
    assert.equal(diff.status, 'lines');
    const lines = [{ path: 'one.txt', diff: diff.id, lines: [1] }];
    await performWith(ask, { type: 'splitCommit', commit: both, paths: ['one.txt'], lines, first: 'Second line', second: 'Rest' });
    assert.equal(git('show', 'HEAD~1:one.txt'), '1');
    assert.equal(git('show', 'HEAD:one.txt'), 'one\n1');
    await performWith(ask, { type: 'undo' });
    assert.equal(git('rev-parse', 'HEAD'), both);
    git('reset', '--quiet', '--keep', start);
    git('stash', 'pop', '--quiet');
  },

  async 'compares two branches, and shows both versions of a file'({ ask, requests }) {
    const start = git('rev-parse', 'HEAD');
    requests.length = 0;
    await vscode.commands.executeCommand('gitplex.compare');
    await until('the tab opens', () => vscode.window.tabGroups.activeTabGroup.activeTab.label === 'Compare');
    const tree = git('rev-parse', 'HEAD^{tree}');
    const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: vscode.workspace.workspaceFolders[0].uri.fsPath, input: 'compared\n', encoding: 'utf8' }).trim();
    const other = execFileSync('git', ['mktree'], { cwd: vscode.workspace.workspaceFolders[0].uri.fsPath, input: `100644 blob ${blob}\tREADME.md\n`, encoding: 'utf8' }).trim();
    assert.notEqual(other, tree);
    const commit = git('commit-tree', '-p', start, '-m', 'Compared', other);
    git('branch', 'compared', commit);
    const versions = { left: 'refs/heads/main', right: 'refs/heads/compared' };
    await ask('openCompare', versions);
    // The tab only asks when it knows what to compare.
    await until('the tab compares', () => requests.includes('getComparison'));
    const { files, from, right } = await ask('getComparison', { ...versions, whole: false });
    assert.deepEqual([files[0].path, from, right.oid], ['README.md', start, commit]);
    await ask('openDiff', { path: 'README.md', commit, from });
    const tab = await until('the file opens', () => {
      const active = vscode.window.tabGroups.activeTabGroup.activeTab;
      return active?.input instanceof vscode.TabInputTextDiff && active;
    });
    assert.equal((await vscode.workspace.openTextDocument(tab.input.modified)).getText().trim(), 'compared');
    git('branch', '-D', 'compared');
  },

  async 'settles a conflict place by place, and adds changes to an older commit'({ ask, requests, states }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const start = git('rev-parse', 'HEAD');
    await performWith(ask, { type: 'stash', message: '', untracked: true, paths: ['README.md'] });
    const commit = (text, message) => {
      writeFileSync(join(root, 'both.txt'), text);
      git('add', 'both.txt');
      git('commit', '--quiet', '--message', message);
    };
    commit('base\n', 'Base');
    git('switch', '--quiet', '-c', 'conflicting');
    commit('theirs\n', 'Theirs');
    git('switch', '--quiet', 'main');
    commit('ours\n', 'Ours');
    await until('the commits are noticed', () => states.at(-1)?.repo?.head.oid === git('rev-parse', 'HEAD') && states.at(-1).repo.head.branch === 'main');
    const older = git('rev-parse', 'HEAD~1');
    writeFileSync(join(root, 'extra.txt'), 'extra\n');
    git('add', 'extra.txt');
    await performWith(ask, { type: 'addToCommit', commit: older });
    assert.equal(git('log', '--format=%s', '-1', '--', 'extra.txt'), 'Base');
    assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');

    const merge = { type: 'merge', source: 'conflicting', strategy: 'auto' };
    const planned = await ask('plan', { operation: merge });
    assert.equal((await ask('execute', { operation: merge, fingerprint: planned.plan.fingerprint })).status, 'conflicts');
    requests.length = 0;
    await ask('openConflict', { path: 'both.txt' });
    await until('the tab asks for the places', () => requests.includes('getConflict'));
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.label, 'Conflicts: both.txt');
    const conflict = await ask('getConflict', { path: 'both.txt' });
    await performWith(ask, { type: 'resolvePlaces', path: 'both.txt', conflict: conflict.id, choices: ['theirs-ours'] });
    await performWith(ask, { type: 'continue' });
    assert.equal(git('show', 'HEAD:both.txt'), 'theirs\nours');
    git('reset', '--quiet', '--keep', start);
    git('branch', '-D', 'conflicting');
    git('stash', 'pop', '--quiet');
  },

  async 'ignores a file, moves a commit to a new branch and applies a patch'({ ask, requests, states }) {
    const folder = vscode.workspace.workspaceFolders[0].uri;
    const root = folder.fsPath;
    const start = git('rev-parse', 'HEAD');
    await performWith(ask, { type: 'stash', message: '', untracked: true, paths: ['README.md'] });
    writeFileSync(join(root, 'secret.txt'), 'mine\n');
    await performWith(ask, { type: 'ignore', path: 'secret.txt', pattern: '/secret.txt', shared: true });
    assert.equal(git('check-ignore', 'secret.txt'), 'secret.txt');
    // The menu entry starts from a file. The sidebar loads, asks for the state, and then plans what it was handed.
    requests.length = 0;
    await vscode.commands.executeCommand('gitplex.ignore', vscode.Uri.joinPath(folder, 'README.md'));
    await until('the sidebar plans it', () => requests.includes('getState') && requests.includes('plan'));
    await closeDialogs();

    git('add', '.gitignore');
    git('commit', '--quiet', '--message', 'Ignore a file');
    const commit = git('rev-parse', 'HEAD');
    await until('the commit is noticed', () => states.at(-1)?.repo?.head.oid === commit);
    await performWith(ask, { type: 'moveCommits', commit, name: 'moved' });
    assert.equal(git('rev-parse', 'main', 'moved'), `${start}\n${commit}`);

    const patch = join(root, '..', 'ignore.patch');
    writeFileSync(patch, execFileSync('git', ['format-patch', '--stdout', '-1', commit], { cwd: root }));
    await performWith(ask, { type: 'switchBranch', branch: 'main' });
    requests.length = 0;
    await vscode.commands.executeCommand('gitplex.applyPatch', vscode.Uri.file(patch));
    await until('the sidebar loads again and plans the patch', () => requests.includes('getState') && requests.includes('plan'));
    await closeDialogs();
    await performWith(ask, { type: 'applyPatch', file: vscode.Uri.file(patch).fsPath, as: 'commits' });
    assert.equal(git('log', '-1', '--format=%s'), 'Ignore a file');
    assert.equal(readFileSync(join(root, 'secret.txt'), 'utf8'), 'mine\n');
    git('reset', '--quiet', '--keep', start);
    await performWith(ask, { type: 'copyCommits', commits: [commit] });
    const copied = git('rev-parse', 'HEAD');
    await performWith(ask, { type: 'changeAuthor', commit: copied, name: 'Somebody Else', email: 'else@example.com', newer: false });
    assert.equal(git('log', '-1', '--format=%s: %an'), 'Ignore a file: Somebody Else');
    git('reset', '--quiet', '--keep', start);
    const { main, others } = await ask('getFinishedBranches', {});
    assert.equal(main, 'main');
    assert.ok(others > 0);
    await performWith(ask, { type: 'deleteBranches', branches: ['moved'] });
    assert.equal(git('branch', '--list', 'moved'), '');
    rmSync(join(root, 'secret.txt'));
    git('stash', 'pop', '--quiet');
  },

  async 'looks inside a stash and at deleted files, combines commits and goes back'({ ask }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const start = git('rev-parse', 'HEAD');
    const dirty = git('status', '--porcelain') !== '';
    if (dirty) git('stash', 'push', '--quiet', '--include-untracked');
    const compared = async (name, before, after) => {
      const tab = await until(`${name} opens`, () => {
        const active = vscode.window.tabGroups.activeTabGroup.activeTab;
        return active?.input instanceof vscode.TabInputTextDiff && active.label.startsWith(name) && active;
      });
      const text = async (uri) => (await vscode.workspace.openTextDocument(uri)).getText().trim();
      assert.deepEqual([await text(tab.input.original), await text(tab.input.modified)], [before, after]);
    };
    writeFileSync(join(root, 'idea.txt'), 'an idea\n');
    await performWith(ask, { type: 'stash', message: 'Idea', untracked: true });
    const stash = git('rev-parse', 'stash@{0}');
    const [file] = await ask('getStashedFiles', { stash });
    await ask('openDiff', { path: file.path, commit: file.commit });
    await compared('idea.txt', '', 'an idea');
    await performWith(ask, { type: 'takeStashed', stash, paths: ['idea.txt'] });
    await performWith(ask, { type: 'commit', message: 'Add an idea', amend: false, all: true });
    const idea = git('rev-parse', 'HEAD');
    git('rm', '--quiet', 'idea.txt');
    git('commit', '--quiet', '-m', 'Drop it');
    const [gone] = (await ask('getDeletedFiles', { query: 'idea' })).files;
    assert.equal(gone.before, idea);
    await ask('openDiff', { path: gone.path, commit: gone.commit.oid });
    await compared('idea.txt', 'an idea', '');
    await performWith(ask, { type: 'goBack', commit: idea, message: 'Back' });
    assert.equal(readFileSync(join(root, 'idea.txt'), 'utf8').trim(), 'an idea');
    await performWith(ask, { type: 'combineCommits', commit: idea, message: 'One idea' });
    assert.equal(git('log', '-1', '--format=%s %P'), `One idea ${start}`);
    await performWith(ask, { type: 'dropStash', stash });
    git('reset', '--quiet', '--hard', start);
    if (dirty) git('stash', 'pop', '--quiet');
  },

  async 'takes a file out of the history, reverts commits, names co-authors and saves a zip file'({ controller, ask }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const start = git('rev-parse', 'HEAD');
    const dirty = git('status', '--porcelain') !== '';
    if (dirty) git('stash', 'push', '--quiet', '--include-untracked');
    writeFileSync(join(root, 'token.env'), 'TOKEN=1\n');
    writeFileSync(join(root, 'work.txt'), 'one\n');
    const together = [{ name: 'Bo', email: 'bo@example.com' }];
    await performWith(ask, { type: 'commit', message: 'Work', amend: false, all: true, coAuthors: together });
    assert.equal(git('log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)'), 'Bo <bo@example.com>');
    writeFileSync(join(root, 'work.txt'), 'two\n');
    await performWith(ask, { type: 'commit', message: 'More work', amend: false, all: true });

    // An earlier test left its dialog open in the sidebar, which another one never replaces. So look at what gets there.
    const handed = [];
    controller.requestOperation = (operation) => handed.push(operation);
    try {
      await vscode.commands.executeCommand('gitplex.removeFromHistory', vscode.Uri.file(join(root, 'token.env')));
      await vscode.commands.executeCommand('gitplex.removeFromHistory');
    } finally {
      delete controller.requestOperation;
    }
    assert.deepEqual(handed.map(({ path }) => path), ['token.env', '']);
    await performWith(ask, { type: 'removeFromHistory', path: 'token.env', ignore: true });
    assert.equal(git('log', '--branches', '--format=%h', '--', 'token.env'), '');
    assert.equal(readFileSync(join(root, 'token.env'), 'utf8'), 'TOKEN=1\n');
    assert.equal(git('check-ignore', 'token.env'), 'token.env');
    await performWith(ask, { type: 'undo' });
    assert.equal(git('ls-files', 'token.env'), 'token.env');

    const zip = join(root, '..', 'version.zip');
    const pick = controller.editor.pickArchive;
    controller.editor.pickArchive = async () => zip;
    try {
      await vscode.commands.executeCommand('gitplex.saveArchive');
    } finally {
      controller.editor.pickArchive = pick;
    }
    assert.equal(readFileSync(zip).toString('latin1', 0, 2), 'PK');
    rmSync(zip);

    await performWith(ask, { type: 'revertCommits', commits: git('rev-list', `${start}..HEAD`).split('\n') });
    assert.equal(git('rev-list', '--count', `${start}..HEAD`), '4');
    assert.equal(git('diff', '--stat', start, 'HEAD'), '');
    git('reset', '--quiet', '--hard', start);
    if (dirty) git('stash', 'pop', '--quiet');
  },

  async 'names files, fixes line endings, and searches with a command'({ controller, ask }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const start = git('rev-parse', 'HEAD');
    const dirty = git('status', '--porcelain') !== '';
    if (dirty) git('stash', 'push', '--quiet', '--include-untracked');
    writeFileSync(join(root, 'start.sh'), 'echo hi\n');
    git('add', 'start.sh');
    git('commit', '--quiet', '-m', 'Add a script');

    const handed = [];
    controller.requestOperation = (operation) => handed.push(operation);
    try {
      await vscode.commands.executeCommand('gitplex.renameFile', vscode.Uri.file(join(root, 'start.sh')));
      await vscode.commands.executeCommand('gitplex.setRunnable', vscode.Uri.file(join(root, 'start.sh')));
      await vscode.commands.executeCommand('gitplex.fixLineEndings');
    } finally {
      delete controller.requestOperation;
    }
    assert.deepEqual(handed, [
      { type: 'renameFile', path: 'start.sh', to: 'start.sh' },
      { type: 'setRunnable', path: 'start.sh', runnable: true },
      { type: 'fixLineEndings' },
    ]);
    await performWith(ask, { type: 'renameFile', path: 'start.sh', to: 'Start.sh' });
    await performWith(ask, { type: 'setRunnable', path: 'Start.sh', runnable: true });
    assert.match(git('ls-files', '--stage', 'Start.sh'), /^100755 /);
    await performWith(ask, { type: 'commit', message: 'Rename it', amend: false, all: false });
    await performWith(ask, { type: 'fixLineEndings' });
    assert.equal(git('show', ':.gitattributes').split('\n')[0], '* text=auto');
    await performWith(ask, { type: 'undo' });

    await performWith(ask, { type: 'bisectStart', good: start });
    await performWith(ask, { type: 'bisectRun', command: 'test ! -e start.sh && test ! -e Start.sh' });
    const state = await ask('getState', {});
    assert.equal(state.repo.bisect.result[0].subject, 'Add a script');
    await performWith(ask, { type: 'bisectReset' });
    git('reset', '--quiet', '--hard', start);
    if (dirty) git('stash', 'pop', '--quiet');
  },

  async 'stops at a commit, keeps a file, gets a pull request, and makes a backup'({ controller, ask }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const start = git('rev-parse', 'HEAD');
    const dirty = git('status', '--porcelain') !== '';
    if (dirty) git('stash', 'push', '--quiet', '--include-untracked');
    for (const name of ['one', 'two']) {
      writeFileSync(join(root, `${name}.txt`), `${name}\n`);
      git('add', `${name}.txt`);
      git('commit', '--quiet', '-m', name);
    }

    const [two, one] = git('rev-list', '--max-count=2', 'HEAD').split('\n');
    await performWith(ask, { type: 'rebase', base: start, items: [{ commit: one, action: 'edit' }, { commit: two, action: 'pick' }] });
    assert.deepEqual((await ask('getState', {})).repo.editing, { subject: 'one', moved: false });
    writeFileSync(join(root, 'one.txt'), 'better\n');
    await performWith(ask, { type: 'continue' });
    assert.equal(git('show', 'HEAD~1:one.txt'), 'better');
    assert.equal(git('log', '-1', '--format=%s'), 'two');

    writeFileSync(join(root, 'two.txt'), 'mine\n');
    await performWith(ask, { type: 'keepToYourself', path: 'two.txt', keep: true });
    assert.equal(git('status', '--porcelain'), '');
    assert.deepEqual((await ask('getState', {})).repo.kept, ['two.txt']);
    await performWith(ask, { type: 'keepToYourself', path: 'two.txt', keep: false });
    git('checkout', '--quiet', '--', 'two.txt');

    const handed = [];
    controller.requestOperation = (operation) => handed.push(operation);
    const file = join(root, '..', 'mine.bundle');
    const pick = controller.editor.pickBackupTarget;
    controller.editor.pickBackupTarget = async () => file;
    try {
      await vscode.commands.executeCommand('gitplex.getPullRequest');
      await vscode.commands.executeCommand('gitplex.saveBackup');
    } finally {
      delete controller.requestOperation;
      controller.editor.pickBackupTarget = pick;
    }
    assert.deepEqual(handed, [{ type: 'getPullRequest', which: '' }]);
    assert.match(git('bundle', 'list-heads', file), new RegExp(`^${git('rev-parse', 'HEAD')} refs/heads/main$`, 'm'));
    rmSync(file);
    git('reset', '--quiet', '--hard', start);
    if (dirty) git('stash', 'pop', '--quiet');
  },

  async 'takes changes along, copies part of a commit, compares a rewrite, and repairs damage'({ ask }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const start = git('rev-parse', 'HEAD');
    const dirty = git('status', '--porcelain') !== '';
    if (dirty) git('stash', 'push', '--quiet', '--include-untracked');
    writeFileSync(join(root, 'shared.txt'), '1\n2\n3\n4\n5\n6\n7\n8\n9\n');
    git('add', 'shared.txt');
    git('commit', '--quiet', '-m', 'Shared');
    git('switch', '--quiet', '-c', 'side');
    writeFileSync(join(root, 'shared.txt'), 'one\n2\n3\n4\n5\n6\n7\n8\n9\n');
    writeFileSync(join(root, 'other.txt'), 'other\n');
    git('add', 'shared.txt', 'other.txt');
    git('commit', '--quiet', '-m', 'Two things');
    const both = git('rev-parse', 'HEAD');
    git('switch', '--quiet', 'main');

    writeFileSync(join(root, 'shared.txt'), '1\n2\n3\n4\n5\n6\n7\n8\nnine\n');
    await performWith(ask, { type: 'switchBranch', branch: 'side' });
    assert.equal(readFileSync(join(root, 'shared.txt'), 'utf8').replaceAll('\r', ''), 'one\n2\n3\n4\n5\n6\n7\n8\nnine\n');
    assert.equal(git('stash', 'list').split('\n').filter(Boolean).length, dirty ? 1 : 0);
    git('checkout', '--quiet', '--', 'shared.txt');
    git('switch', '--quiet', 'main');

    await performWith(ask, { type: 'pickFiles', commit: both, paths: ['other.txt'], reverse: false, as: 'commit', message: 'Only one of them' });
    assert.equal(git('show', '--name-only', '--format=%s', 'HEAD'), 'Only one of them\n\nother.txt');

    const before = git('rev-parse', 'side');
    git('switch', '--quiet', 'side');
    git('commit', '--quiet', '--amend', '-m', 'Two better things');
    const { pairs } = await ask('getRewrite', { left: before, right: git('rev-parse', 'HEAD') });
    assert.deepEqual(pairs.map(({ kind, after }) => [kind, after.subject]), [['changed', 'Two better things']]);
    git('switch', '--quiet', 'main');

    assert.deepEqual((await ask('checkProject', {})).problems, []);
    const blob = git('rev-parse', 'HEAD:other.txt');
    renameSync(join(root, '.git', 'objects', blob.slice(0, 2), blob.slice(2)), join(root, '..', 'lost'));
    assert.equal((await ask('checkProject', {})).problems.length, 1);
    assert.deepEqual((await ask('repairProject', { download: false })).problems, []);
    assert.equal(git('cat-file', '-p', blob), 'other');

    git('reset', '--quiet', '--hard', start);
    git('branch', '-D', 'side');
    if (dirty) git('stash', 'pop', '--quiet');
  },

  async 'opens the getting started guide'({ extension }) {
    assert.equal(extension.packageJSON.contributes.walkthroughs[0].id, 'start');
    await vscode.commands.executeCommand('gitplex.openGuide');
    await until('the guide opens', () =>
      vscode.window.tabGroups.all.some((group) => group.tabs.some((tab) => /^(Walkthrough|Welcome|Get Started)/.test(tab.label))),
    );
  },

  async 'notices folders made and removed elsewhere'({ controller, states }) {
    const folder = join(vscode.workspace.workspaceFolders[0].uri.fsPath, '..', 'second');
    git('worktree', 'add', '--quiet', '-b', 'second', folder);
    await until('both folders are listed', () => states.at(-1)?.repo?.worktrees.length === 2);
    git('worktree', 'remove', folder);
    await until('the list is gone', () => states.at(-1)?.repo?.worktrees.length === 0).catch((error) => {
      const last = states.at(-1);
      throw new Error(`${error.message}. Last seen: ${JSON.stringify(last?.repo?.worktrees ?? last)}. Git says: ${git('worktree', 'list')}`);
    });

    // Git removes the folder with all of them after the last one, and then VS Code only mentions that one.
    git('worktree', 'add', '--quiet', folder, 'second');
    await until('the folder is listed again', () => states.at(-1)?.repo?.worktrees.length === 2);
    rmSync(folder, { recursive: true });
    await controller.refresh();
    await until('the folder is missing', () => states.at(-1)?.repo?.worktrees.some((tree) => tree.missing));
    await new Promise((resolve) => setTimeout(resolve, 3000));
    git('worktree', 'prune');
    await until('the missing folder is gone', () => states.at(-1)?.repo?.worktrees.length === 0);
  },

  async 'opens the setup page, and notices a check made elsewhere'({ ask, requests }) {
    requests.length = 0;
    await vscode.commands.executeCommand('gitplex.openSetup');
    await until('the page asks for the setup', () => requests.includes('getSetup'));
    assert.equal(vscode.window.tabGroups.activeTabGroup.activeTab.label, 'Project Setup');

    requests.length = 0;
    const hooks = join(vscode.workspace.workspaceFolders[0].uri.fsPath, '.git', 'hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await until('the page looks again', () => requests.includes('getSetup'));
    const setup = await ask('getSetup', {});
    assert.deepEqual(setup.hooks.value.items, [{ name: 'pre-commit', enabled: true, lfs: false }]);

    await ask('openHook', { name: 'pre-commit' });
    assert.ok(vscode.window.activeTextEditor.document.getText().includes('exit 1'));
    await performWith(ask, { type: 'toggleHook', name: 'pre-commit', enabled: false });
  },

  async 'finds an action from the command palette'({ extension }) {
    await vscode.commands.executeCommand('gitplex.findAction');
    const [first] = extension.packageJSON.contributes.menus['view/title'].filter(({ group }) => group.startsWith('2_tools'));
    assert.equal(first.command, 'gitplex.findAction');
  },

  async 'copies a link to the selected lines of a file'({ ask, controller }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const start = git('rev-parse', 'HEAD');
    writeFileSync(join(root, 'linked.txt'), 'one\ntwo\nthree\n');
    git('add', 'linked.txt');
    git('commit', '--quiet', '--message', 'Add a file to link to');
    const commit = git('rev-parse', 'HEAD');
    git('remote', 'add', 'origin', 'git@github.com:ada/project.git');
    git('update-ref', 'refs/remotes/origin/main', commit);
    // The clipboard belongs to whoever uses this computer, so the test only looks at what would go there.
    const { editor: host } = controller;
    const copied = [];
    host.copyText = async (text) => void copied.push(text);
    try {
      assert.equal((await ask('getWebsite', {})).name, 'GitHub');
      const editor = await vscode.window.showTextDocument(vscode.Uri.file(join(root, 'linked.txt')));
      editor.selection = new vscode.Selection(1, 0, 2, 0);
      await vscode.commands.executeCommand('gitplex.copyLink');
      const expected = `https://github.com/ada/project/blob/${commit}/linked.txt#L2`;
      const state = () => `copied ${JSON.stringify(copied)}, active file ${vscode.window.activeTextEditor?.document.uri.fsPath}`;
      assert.deepEqual(copied, [expected], state());
    } finally {
      delete host.copyText;
      git('remote', 'remove', 'origin');
      git('reset', '--quiet', '--keep', start);
    }
  },

  async 'opens the sidebar for undo from the command palette'({ requests }) {
    requests.length = 0;
    await vscode.commands.executeCommand('gitplex.undo');
    await until('the sidebar plans the undo', () => requests.includes('plan'));
  },

  async 'runs a command of the menu of a commit in the graph'({ requests, states }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const start = git('rev-parse', 'HEAD');
    const config = () => vscode.workspace.getConfiguration('gitplex');
    const before = config().inspect('mode').globalValue;
    writeFileSync(join(root, 'menu.txt'), 'menu\n');
    git('add', 'menu.txt');
    git('commit', '--quiet', '--message', 'Add a file for the menu');
    const commit = git('rev-parse', 'HEAD');
    try {
      // Without a preview, which nobody here could agree to.
      await config().update('mode', 'expert', vscode.ConfigurationTarget.Global);
      await until('the mode and the commit are noticed', () => states.at(-1)?.mode === 'expert' && states.at(-1).repo.head.oid === commit);
      // A graph that an earlier test opened may have a dialog on it.
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      requests.length = 0;
      await vscode.commands.executeCommand('gitplex.openGraph');
      await until('the graph asks for history', () => requests.includes('getLog'));
      // The answer has to reach the page and be drawn.
      await new Promise((resolve) => setTimeout(resolve, 2000));
      // What VS Code passes after a right click on the row.
      await vscode.commands.executeCommand('gitplex.menu.commit.revert', {
        webview: 'gitplex.graph',
        webviewSection: 'commit',
        preventDefaultContextMenuItems: true,
        gitplexRoot: states.at(-1).repo.root,
        gitplexCommit: commit,
        gitplexHead: true,
        gitplexInHead: true,
      });
      await until('the commit is reverted', () => git('log', '-1', '--format=%s') === 'Revert "Add a file for the menu"');
      assert.equal(git('rev-parse', 'HEAD~1'), commit);
      assert.throws(() => readFileSync(join(root, 'menu.txt')));
    } finally {
      await config().update('mode', before, vscode.ConfigurationTarget.Global);
      git('reset', '--quiet', '--keep', start);
    }
  },

  async 'runs a command of the menu for several commits'({ controller, requests, states, ask }) {
    const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
    const start = git('rev-parse', 'HEAD');
    const add = (name) => {
      writeFileSync(join(root, name), `${name}\n`);
      git('add', name);
      git('commit', '--quiet', '--message', `Add ${name}`);
      return git('rev-parse', 'HEAD');
    };
    const commits = [add('several-one.txt'), add('several-two.txt')].reverse();
    const receive = controller.receive;
    // What the view asks to have planned. Nobody here can press the button of the dialog.
    let asked;
    controller.receive = (message, post) => {
      if (message.method === 'plan') asked = message.params.operation;
      return receive(message, post);
    };
    try {
      await until('the commits are noticed', () => states.at(-1)?.repo.head.oid === commits[0]);
      await closeDialogs();
      await vscode.commands.executeCommand('workbench.action.closeAllEditors');
      requests.length = 0;
      await vscode.commands.executeCommand('gitplex.openGraph');
      await until('the graph asks for history', () => requests.includes('getLog'));
      await new Promise((resolve) => setTimeout(resolve, 2000));
      // What VS Code passes after a right click on a selected row.
      await vscode.commands.executeCommand('gitplex.menu.commits.revert', {
        webview: 'gitplex.graph',
        webviewSection: 'commits',
        preventDefaultContextMenuItems: true,
        gitplexRoot: states.at(-1).repo.root,
        gitplexCommits: commits,
        gitplexCanRevert: true,
      });
      await until('the graph plans to revert both', () => asked);
      assert.deepEqual(asked, { type: 'revertCommits', commits });
      await performWith(ask, asked);
      assert.equal(git('log', '-2', '--format=%s'), 'Revert "Add several-one.txt"\nRevert "Add several-two.txt"');
      assert.equal(git('rev-parse', 'HEAD~2'), commits[0]);
      for (const name of ['several-one.txt', 'several-two.txt']) assert.throws(() => readFileSync(join(root, name)));
    } finally {
      controller.receive = receive;
      git('reset', '--quiet', '--keep', start);
    }
  },

  async 'remembers the mode'() {
    await vscode.commands.executeCommand('gitplex.toggleMode');
    assert.equal(vscode.workspace.getConfiguration('gitplex').get('mode'), 'expert');
  },

  // Last, because it opens tabs and lists.
  async 'runs every command in a project with commits'(context) {
    await runEveryCommand(context);
  },
};

exports.run = async function run() {
  const extension = vscode.extensions.all.find((candidate) => candidate.packageJSON.name === 'gitplex');
  assert.ok(extension, 'The extension is installed');
  const { controller, counter, attention } = await extension.activate();

  const requests = [];
  const receive = controller.receive.bind(controller);
  controller.receive = (message, post) => {
    requests.push(message.method);
    return receive(message, post);
  };
  const states = [];
  const answers = new Map();
  const post = (message) => {
    if (message.kind === 'state') states.push(message.state);
    if (message.kind === 'response') answers.set(message.id, message);
  };
  let disconnect = controller.connect(post, { primary: false });
  /** Takes this view away for a while. Returns how to bring it back. */
  const detach = () => {
    disconnect();
    return () => (disconnect = controller.connect(post, { primary: false }));
  };
  let id = 0;
  const ask = async (method, params) => {
    await receive({ kind: 'request', id: ++id, method, params }, post);
    const answer = answers.get(id);
    assert.ok(answer?.ok, answer?.error?.message ?? `No answer to ${method}`);
    return answer.result;
  };

  let failures = 0;
  // Part of a name runs only the tests that have it.
  const only = process.env.GITPLEX_E2E ?? '';
  const chosen = process.env.GITPLEX_E2E_EMPTY ? withoutRepository : tests;
  for (const [name, test] of Object.entries(chosen)) {
    if (!name.includes(only)) continue;
    try {
      // A message that waits for a click would otherwise stop everything, and nobody would know where.
      let timer;
      const limit = new Promise((_, reject) => (timer = setTimeout(() => reject(new Error('This took more than 2 minutes')), 120_000)));
      await Promise.race([test({ extension, controller, counter, attention, detach, requests, states, ask }), limit]).finally(() => clearTimeout(timer));
      await closeDialogs();
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failures++;
      console.error(`  ✗ ${name}\n`, error);
    }
  }
  if (failures > 0) throw new Error(`${failures} end-to-end tests failed`);
};
