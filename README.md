# GitPlex: Safe Visual Git

Use Git from a friendly interface inside VS Code. See what an action will do before it runs, learn the command behind it, and undo what it changed on your computer.

![The sidebar with changes to commit, next to the graph of all branches and the details of a commit](media/screenshots/graph.png)

## What you can do

- **Do everyday work without the terminal.** Stage, commit, amend, discard, branch, merge, revert, fetch, pull and push. A new branch starts where you are, or from another branch or tag that you choose.
- **See what will happen first.** Beginner mode shows a preview before every action that changes your history or branches. It lists the commits you'll get, the files likely to conflict, and the exact Git command with an explanation. Expert mode adds more options and previews only the risky actions.
- **Undo.** Before an action changes your files, commits or branches, GitPlex takes a restore point. Undo puts back branches, staged changes and files, including new files that were never committed. Redo works too. Some things [can't be undone](#what-undo-cant-do).
- **See your history as a graph.** Every branch, tag and merge, with search and full keyboard support. Right-click a commit, or a branch or tag there and in the sidebar, to see what you can do with it.
- **Not sure where something is?** Choose **Find an action** in the sidebar, or run **GitPlex: Find an Action**, and describe what you want to do in your own words. It opens the action, or tells you where it is and what to choose there.

Before a merge, the preview shows the likely conflicts, the commits you'll get and the Git commands:

![The preview of a merge, with a warning about a conflict in one file](media/screenshots/preview.png)

Describe what you want to do, and find the action for it:

![The search for actions, with two suggestions for the words wrong branch](media/screenshots/find.png)

### Everyday work

- **See how much has changed.** The GitPlex icon shows how many files have changes, also while the sidebar is closed. Turn it off with the `gitplex.countChanges` setting.
- **Commit only the lines you mean.** Open a changed file and choose single lines to stage, unstage or discard.
- **Switch without stashing first.** When you have uncommitted changes, GitPlex can put them aside before it switches, merges or pulls, and bring them back at the end.
- **Put changes aside.** Stash everything or only the files you choose, bring them back later, and undo either step, even after deleting a stash. Look inside a stash, get a single file out of it, or bring it back on a new branch when it doesn't fit anymore.
- **Leave files out.** Tell Git to ignore a file, a kind of file or a folder. If a file with a password was committed by mistake, stop tracking it without deleting it from your computer.
- **Keep changes to yourself.** Changed a shared file only for your computer, such as its settings? GitPlex leaves those changes out of your commits and keeps them in place, and stops actions that would overwrite them.
- **Rename files so that Git notices.** That includes changes of only upper and lower case, which Windows and Mac often miss. You can also mark a script as a program, even on Windows, so that Mac and Linux can run it.
- **Work on two branches at once.** Open a branch in its own folder and window, without stashing first.

### Look back

- **Search the whole history.** Look for commits by message or author, by text that was added or removed, or by file.
- **Search the files of any version.** Find text in a branch, tag or old commit without switching to it, and open the file as it was then.
- **Did this fix ship?** Select a commit to see which versions and branches have it, whether someone copied it to another branch, and whether it was reverted later.
- **See who changed each line.** Right-click a file and choose who changed it. Go back to the file before a change, or follow the history of just those lines. Skip commits that only changed the formatting.
- **Compare branches.** See which commits and files one branch, tag or commit has that another one doesn't, as in a pull request. Get a single file from there without merging.
- **See what a rewrite changed.** After a rebase, or when someone replaced commits on the remote, compare the old and new version commit by commit.
- **See what happened lately.** How many commits there were, who made them, how many per week, and which files changed most often. It counts, and doesn't rank anybody.

### Fix mistakes

- **Find what broke.** Choose a commit that still worked. GitPlex opens versions in between and asks you if each one works, until it finds the commit that broke it. If you have a command that fails when the problem is there, such as your tests, let that answer for you.
- **Recover lost work.** Bring back single files from before any recorded action, and find commits that no branch holds anymore. Files that a commit deleted long ago are listed too, and can be brought back.
- **Committed on the wrong branch?** Move your latest commits to a new branch in one step. Your files stay as they are.
- **Wrong name or email on your commits?** Change the author of one commit, or of all your newer ones too.
- **Fix an older commit.** Forgot something? Stage it and add it to the commit it belongs to. GitPlex suggests the one that touched the same lines.
- **Fix several older commits at once.** Stage your fixes and spread them over your commits. GitPlex puts each line into the commit that last changed it, and shows you which before it starts. What doesn't clearly belong to one of them stays staged.
- **Change an older commit.** GitPlex stops at the commit you choose. Change its files, try them out, and continue. Git then puts the newer commits back on top.
- **Tidy up commits.** Choose “Edit commits” above the graph, then drag your latest commits into another order, or combine, rename or remove them. Changes you haven’t committed are put aside and brought back. Split a commit that has too much in it, by file or by line, or copy one from another branch.
- **Combine commits.** Turn a commit and everything after it into one, even across merges. Your files don't change, so nothing can conflict.
- **Go back to an earlier version.** Make your files the same as in any older commit, with a new commit. The history stays, so it's safe on shared branches.
- **Take back several commits.** Revert everything since a commit, or only the ones you choose. One undo covers them all. In the graph, hold Ctrl or Shift (⌘ or Shift on a Mac) and click to select several commits, then combine, revert, copy or compare them.
- **Committed a password or a huge file?** Remove it from the history of every branch and tag. Your copy stays on your computer. Stashes, restore points and copies that others have can still hold it, so change a password that anyone else could have seen.

### Branches and merging

- **Show only some branches.** Show the graph for your current branch, or for the branches and tags you choose. In expert mode, follow only the main line of each.
- **Get through conflicts.** GitPlex explains what happened to each file and names both sides. Use one side for the whole file, or open it and choose for each place: one side, the other, or both. A whole merge or rebase can be undone as one action.
- **A conflict you solved before.** With the setting for remembering conflicts, Git fills in the same solution next time. GitPlex says which files it filled in, and can bring the conflict back if the old solution doesn't fit.
- **Take only part of a commit.** Copy or revert just the files you choose, as a new commit or as changes to look at first.
- **Copy work between branches.** Compare two branches, then choose which commits to copy to yours. They become one action to undo, even if you had to settle conflicts on the way.
- **Move your work onto another branch.** Put your commits on top of a branch (rebase), or move a branch to an earlier commit and choose what happens to the changes (reset).
- **Build on your own work.** When you change commits that other branches are built on, take those branches along with one checkbox (stacked branches). That also works when you pull with a rebase. It needs Git 2.38 or newer.
- **Keep other branches up to date.** Get the newest commits for a branch without switching to it. In expert mode, you can also choose which remote branch it belongs to.
- **Clean up branches.** GitPlex lists the ones that are merged, or that were deleted on the remote, and says which still have commits that exist nowhere else. Delete them all at once.
- **Tag versions.** Tag any commit, with or without a message, then push one tag or all of them, rename a tag, or delete it. GitPlex can write the release notes from the commits since the last version. Edit them, copy them, or put them into the tag's message.

### Working with others

- **Open it on the website.** Open a project, branch, commit or selected lines on GitHub, GitLab, Bitbucket Cloud, Azure DevOps, Gitea, Forgejo or Codeberg, or copy the link to send to someone. Right-click in a file to do that for the lines you selected. Start a pull request or merge request for your branch.
- **Try a pull request.** Enter its number or paste its link to get it as a branch. It works with GitHub, GitLab, Gitea, Bitbucket Server and Azure DevOps.
- **Keep a fork up to date.** Get the newest commits from the original project into your branch and send them to your copy, in one action.
- **Keep some commits to yourself.** Push everything up to a commit you choose. Newer ones stay on your computer.
- **Worked on it together?** Name the others when you commit. GitHub then shows them as co-authors.
- **Add notes to commits.** Write something about a commit without changing it, also after it was pushed. Commits with a note are marked in the graph. In expert mode, send your notes to a remote and get the ones others wrote.
- **Send work without a server.** Save commits or staged changes as a patch file, and apply one that you got. Commits keep their messages and authors.
- **Share a version as a zip file.** Save the files of any commit, without the history.
- **Hidden characters are shown.** Names, messages and changes can hold characters that you can't see, such as ones that reverse the order of text. GitPlex's own views show them as marks like ‹U+202E›. Your files stay as they are.

### Keep it healthy

- **Back up a project.** Save all branches and tags with their history in one file. Open it on any computer to get the project back.
- **Every line shows as changed?** That's often because Windows ends lines in another way than Mac and Linux. Store them the same way for everyone, with one action.
- **Start an automatic build again.** In expert mode, make a commit without any changes.

### Set up, and large projects

- **Set up a project.** The setup page covers what you do once per project:
  - Tell Git your name and email, for all your projects or only for this one.
  - Connect to a remote, such as a repository on GitHub or GitLab. Change its address, or disconnect.
  - Turn on helpful Git settings, such as remembering how you resolve conflicts.
  - In large projects, turn on settings that make Git faster there.
  - Download repositories inside this one, add them, and keep them at the right version (submodules).
  - Keep only the folders you work on, in very large projects (sparse checkout).
  - Store large files outside the history (Git LFS). GitPlex also warns you before you commit a file over 50 MB.
  - Run your tests before each commit or push, and read what went wrong when they stop it (hooks).
  - Sign your commits with an SSH or GPG key.
  - Free up disk space. Tidy up the history, or choose ignored files to delete.
  - Test the connection to a remote. If it fails, GitPlex says why and what to do about it.
  - Check whether the history is damaged, for example after a power cut, and repair it. Missing parts come from your own files or from the remote.
- **Get the full history.** If a project was downloaded without its older commits (a shallow clone), GitPlex says so and downloads the rest. Until then, it stops you from changing the oldest commit you have, because Git would cut your branch off from its history.

## Getting started

1. Open a folder that contains a Git repository. In other folders, the sidebar can create one or copy one from a server.
2. Select the GitPlex icon in the activity bar.
3. Change a file, write a message, and commit.

For a short tour, run **GitPlex: Open Getting Started Guide** from the Command Palette.

You need Git 2.25 or newer. Predicting conflicts needs Git 2.38 or newer for merges, and 2.40 or newer for stashes and copied commits. Signing with SSH keys needs Git 2.34 or newer, and so does seeing changes in files outside the folders you chose to show. Getting the newest version of a repository inside yours needs Git 2.28 or newer, unless you name its branch in `.gitmodules`. Storing large files needs [Git LFS](https://git-lfs.com).

## What undo can't do

- **Pushes.** Other people may already have the commits. Revert them instead.
- **Branches and tags deleted on a remote.** The preview warns you if a branch has commits that are nowhere else.
- **A tag renamed on a remote.** Undo gives it the old name back on your computer. The remote keeps the new one.
- **Remembered conflict solutions that you forget.** Git can't get them back. It remembers what you decide the next time.
- **A password that others have seen.** You can remove it from your history, but not from theirs. Change it first. So that you can undo the removal, GitPlex also keeps the old commits on your computer. They are gone once 50 newer actions have replaced that restore point, Git's own record of where branches were (the reflog) has expired, and Git has tidied up. That takes a month or more. Stashes aren't changed. The preview names the ones that hold the file, so that you can delete them.
- **Ignored files.** Restore points leave out files that `.gitignore` excludes. If you delete them to free up space, they're gone. When another branch or commit would replace one, such as a file with your own settings, GitPlex warns you and keeps your copy in the restore point. It can't know that for commits that only arrive during a pull, so fetch first if you have such files.
- **Backups.** A backup is a file outside your project, so delete it yourself if you don't need it. It doesn't have stashes, notes, uncommitted changes or restore points. GitPlex tells you when it leaves something out.
- **Files you keep to yourself.** Undo doesn't touch them. If it would have to, it stops and names them, so that you can show their changes again first.
- **Repairs.** Undo can't take back a repair of a damaged project. The repair deletes nothing, though: it moves damaged files to a folder inside `.git` and tells you which one. If a branch has lost its place, it points it to the newest version that's still complete.
- **Large new files.** Untracked files over 10 MB are left out. GitPlex warns you before discarding one, and you can change the limit.
- **Removing a folder.** Its branch stays, but its undo history and any ignored files in it are gone. The preview lists those files first, and GitPlex never removes a folder with changes you haven't committed.
- **Other repositories inside this one.** Undo brings back which version your project uses, not files or commits inside the other repository.
- **Line endings that Git manages.** When a project has a rule such as `* text=auto`, Git writes text files with the line endings of your system. Undo and redo do the same for the files they bring back, like Git's own stash.
- **Ignored files in a folder you renamed.** Undo gives the folder its old name back, but ignored files in it stay under the new one.
- **A rule to ignore files only on this computer.** Delete its line in `.git/info/exclude` to take it back. Undo works for rules in `.gitignore`.
- **Notes you got or sent.** Undo takes back notes that you got from a remote, but not notes that you sent there.
- **Changes on the setup page to your name, remotes, Git settings, folders, checks and signing.** You can change each of them back there. Disconnecting from a remote also removes its branches from the graph, until you connect again and fetch. Hiding a folder deletes the ignored files in it. The preview lists those files first.
- **Changes made outside GitPlex.** If a terminal command moved a branch, GitPlex refuses to undo rather than guess.

Restore points are stored inside your repository under `refs/worktree/gitplex/`. GitPlex keeps the newest 50 and never pushes them. They do appear in `git log --all`. `git push --mirror` and `git clone --mirror` copy everything in a repository, so they copy restore points too, and those can hold files you never committed.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `gitplex.mode` | `beginner` | How much guidance you get |
| `gitplex.preview` | `auto` | When to preview an action |
| `gitplex.countChanges` | `true` | Show how many files have changes on the GitPlex icon |
| `gitplex.restorePoints.maxFileSizeMB` | `10` | Size limit for untracked files in restore points |
| `gitplex.websites` | `{}` | Which kind of server your own host is, so that GitPlex can link to it. For example `{ "git.example.com": "gitlab" }`. The kinds are `github`, `gitlab`, `bitbucket` (Bitbucket Cloud), `azure` and `gitea` |

A project can’t change `gitplex.mode`, `gitplex.preview` or `gitplex.restorePoints.maxFileSizeMB` with its own settings. They only count in your user settings.

## Privacy

GitPlex has no telemetry, and it doesn't fetch on its own. It runs the Git on your computer, and uses the network when you:

- fetch, pull, push or publish, update a branch or a fork, or get the full history
- get a pull request
- push, rename or delete something on a remote, such as a branch or a tag
- send or get notes
- test a connection, or copy a project from a server
- let a repair download missing parts
- add, download or update repositories inside yours (submodules), or large files (Git LFS)

In a project that was downloaded without all its files (a partial clone), Git itself downloads missing files when a command needs them. Git LFS does the same for large files, for example when you switch branches. Checks (hooks) and other programs that your Git settings name can use the network too.

Passwords inside remote addresses are hidden in the interface and in the log. When you choose to open a page on the website of your remote, your browser opens it. GitPlex builds the address from your remote's address, without any user name or password, and doesn't contact the server itself. **Copy link** only puts the address on your clipboard.

## Development

The file CONTRIBUTING.md in the source code explains how to build and test GitPlex, and how to add an action. SECURITY.md there says what GitPlex trusts, what it stores and how to report a problem.

## License

MIT, see the LICENSE file. Some icons are [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
