# Git UI: Safe Visual Git

Use Git from a friendly interface inside VS Code. See what every action will do before it runs, learn the command behind it, and undo it with one click.

## What you can do

- **See your history as a graph.** Every branch, tag and merge, with search and full keyboard support.
- **Not sure where something is?** Choose **Find an action** in the sidebar, or run **Git UI: Find an Action**, and describe what you want to do in your own words. It opens the action, or tells you where it is and what to choose there.
- **Show only some branches.** Show the graph for your current branch, or for the branches and tags you choose. In expert mode, follow only the main line of each.
- **Open it on the website.** Open a project, branch, commit or selected lines on GitHub, GitLab, Bitbucket Cloud, Azure DevOps, Gitea, Forgejo or Codeberg, or copy the link to send to someone. Right-click in a file to do that for the lines you selected. Start a pull request or merge request for your branch.
- **Do everyday work without the terminal.** Stage, commit, amend, branch, merge, revert, fetch, pull and push.
- **Preview before anything happens.** The preview lists the commits you'll get, the files likely to conflict, and the exact Git command with an explanation.
- **Undo.** Git UI takes a restore point before each action on this computer. Undo puts back branches, staged changes and files, including new files that were never committed. Redo works too.
- **Commit only the lines you mean.** Open a changed file and choose single lines to stage, unstage or discard.
- **Find what broke.** Choose a commit that still worked. Git UI opens versions in between and asks you if each one works, until it finds the commit that broke it. If you have a command that fails when the problem is there, such as your tests, let that answer for you.
- **Search the whole history.** Look for commits by message or author, by text that was added or removed, or by file.
- **Search the files of any version.** Find text in a branch, tag or old commit without switching to it, and open the file as it was then.
- **Did this fix ship?** Select a commit to see which versions and branches have it, whether someone copied it to another branch, and whether it was reverted later.
- **See who changed each line.** Right-click a file and choose who changed it. Go back to the file before a change, or follow the history of just those lines. Skip commits that only changed the formatting.
- **Work on two branches at once.** Open a branch in its own folder and window, without stashing first.
- **Get through conflicts.** Git UI explains what happened to each file and names both sides. Use one side for the whole file, or open it and choose for each place: one side, the other, or both. A whole merge or rebase can be undone as one action.
- **Compare branches.** See which commits and files one branch, tag or commit has that another one doesn't, as in a pull request. Get a single file from there without merging.
- **Put changes aside.** Stash everything or only the files you choose, bring them back later, and undo either step, even after deleting a stash. Look inside a stash, get a single file out of it, or bring it back on a new branch when it doesn't fit anymore.
- **Tidy up commits.** Select a commit in the graph to move, combine, rename or remove it and the newer ones. Split a commit that has too much in it, by file or by line, or copy one from another branch.
- **Change an older commit.** Git UI stops at the commit you choose. Change its files, try them out, and continue. Git then puts the newer commits back on top.
- **Combine commits.** Turn a commit and everything after it into one, even across merges. Your files don't change, so nothing can conflict.
- **Switch without stashing first.** When you have uncommitted changes, Git UI can put them aside before it switches, merges or pulls, and bring them back at the end.
- **Take only part of a commit.** Copy or revert just the files you choose, as a new commit or as changes to look at first.
- **See what a rewrite changed.** After a rebase, or when someone replaced commits on the remote, compare the old and new version commit by commit.
- **Go back to an earlier version.** Make your files the same as in any older commit, with a new commit. The history stays, so it's safe on shared branches.
- **Take back several commits.** Revert everything since a commit, or only the ones you choose. One undo covers them all.
- **Committed a password or a huge file?** Remove it from every commit, branch and tag, as if it had never been there. Your copy stays on your computer. The preview says what to do if others already have it.
- **Worked on it together?** Name the others when you commit. GitHub then shows them as co-authors.
- **Share a version as a zip file.** Save the files of any commit, without the history.
- **Back up a project.** Save all branches and tags with their history in one file. Open it on any computer to get the project back.
- **Fix an older commit.** Forgot something? Stage it and add it to the commit it belongs to. Git UI suggests the one that touched the same lines.
- **Fix several older commits at once.** Stage your fixes and spread them over your commits. Git UI puts each line into the commit that last changed it, and shows you which before it starts. What doesn't clearly belong to one of them stays staged.
- **Leave files out.** Tell Git to ignore a file, a kind of file or a folder. If a file with a password was committed by mistake, stop tracking it without deleting it from your computer.
- **Keep changes to yourself.** Changed a shared file only for your computer, such as its settings? Git UI leaves those changes out of your commits and keeps them in place, and stops actions that would overwrite them.
- **Try a pull request.** Enter its number or paste its link to get it as a branch. It works with GitHub, GitLab, Gitea, Bitbucket Server and Azure DevOps.
- **Copy work between branches.** Compare two branches, then choose which commits to copy to yours. They become one action to undo, even if you had to settle conflicts on the way.
- **Clean up branches.** Git UI lists the ones that are merged, or that were deleted on the remote, and says which still have commits that exist nowhere else. Delete them all at once.
- **Keep other branches up to date.** Get the newest commits for a branch without switching to it. In expert mode, you can also choose which remote branch it belongs to.
- **Keep a fork up to date.** Get the newest commits from the original project into your branch and send them to your copy, in one action.
- **Wrong name or email on your commits?** Change the author of one commit, or of all your newer ones too.
- **Committed on the wrong branch?** Move your latest commits to a new branch in one step. Your files stay as they are.
- **Send work without a server.** Save commits or staged changes as a patch file, and apply one that you got. Commits keep their messages and authors.
- **Move your work onto another branch.** Put your commits on top of a branch (rebase), or move a branch to an earlier commit and choose what happens to the changes (reset).
- **Build on your own work.** When you change commits that other branches are built on, take those branches along with one checkbox (stacked branches). That also works when you pull with a rebase. It needs Git 2.38 or newer.
- **Keep some commits to yourself.** Push everything up to a commit you choose. Newer ones stay on your computer.
- **Every line shows as changed?** That's often because Windows ends lines in another way than Mac and Linux. Store them the same way for everyone, with one action.
- **Rename files so that Git notices.** That includes changes of only upper and lower case, which Windows and Mac often miss. You can also mark a script as a program, even on Windows, so that Mac and Linux can run it.
- **Tag versions.** Tag any commit, with or without a message, then push one tag or all of them, rename a tag, or delete it. Git UI can write the release notes from the commits since the last version. Edit them, copy them, or put them into the tag's message.
- **Recover lost work.** Bring back single files from before any recorded action, and find commits that no branch holds anymore. Files that a commit deleted long ago are listed too, and come back with one click.
- **Get the full history.** If a project was downloaded without its older commits (a shallow clone), Git UI says so and downloads the rest. Until then, it stops you from changing the oldest commit you have, because Git would cut your branch off from its history.
- **Set up a project.** The setup page covers what you do once per project:
  - Tell Git your name and email, for all your projects or only for this one.
  - Connect to a remote, such as a repository on GitHub or GitLab. Change its address, or disconnect.
  - Turn on helpful Git settings, such as remembering how you resolve conflicts.
  - In large projects, turn on settings that make Git faster there.
  - Download repositories inside this one, add them, and keep them at the right version (submodules).
  - Keep only the folders you work on, in very large projects (sparse checkout).
  - Store large files outside the history (Git LFS). Git UI also warns you before you commit a file over 50 MB.
  - Run your tests before each commit or push, and read what went wrong when they stop it (hooks).
  - Sign your commits with an SSH or GPG key.
  - Free up disk space. Tidy up the history, or choose ignored files to delete.
  - Test the connection to a remote. If it fails, Git UI says why and what to do about it.
  - Check whether the history is damaged, for example after a power cut, and repair it. Missing parts come from your own files or from the remote.
- **Add notes to commits.** Write something about a commit without changing it, also after it was pushed. Commits with a note are marked in the graph. In expert mode, send your notes to a remote and get the ones others wrote.
- **A conflict you solved before.** With the setting for remembering conflicts, Git fills in the same solution next time. Git UI says which files it filled in, and can bring the conflict back if the old solution doesn't fit.
- **See what happened lately.** How many commits there were, who made them, how many per week, and which files changed most often. It counts, and doesn't rank anybody.
- **Start an automatic build again.** In expert mode, make a commit without any changes.
- **Choose your level.** Beginner mode explains each step and previews every action. Expert mode adds more options and previews only the risky ones.

## Getting started

1. Open a folder that contains a Git repository.
2. Select the Git UI icon in the activity bar.
3. Change a file, write a message, and commit.

For a short tour, run **Git UI: Open Getting Started Guide** from the Command Palette.

You need Git 2.25 or newer. Predicting conflicts needs Git 2.38 or newer for merges, and 2.40 or newer for stashes and copied commits. Signing with SSH keys needs Git 2.34 or newer, and so does seeing changes in files outside the folders you chose to show. Getting the newest version of a repository inside yours needs Git 2.28 or newer, unless you name its branch in `.gitmodules`. Storing large files needs [Git LFS](https://git-lfs.com).

## What undo can't do

- **Pushes.** Other people may already have the commits. Revert them instead.
- **Branches and tags deleted on a remote.** The preview warns you if a branch has commits that are nowhere else.
- **A tag renamed on a remote.** Undo gives it the old name back on your computer. The remote keeps the new one.
- **Remembered conflict solutions that you forget.** Git can't get them back. It remembers what you decide the next time.
- **A password that others have seen.** You can remove it from your history, but not from theirs. Change it first. So that you can undo the removal, Git UI also keeps the old commits on your computer, until 50 newer actions have replaced that restore point and Git has tidied up.
- **Ignored files.** Restore points leave out files that `.gitignore` excludes. If you delete them to free up space, they're gone. When another branch or commit would replace one, such as a file with your own settings, Git UI warns you and keeps your copy in the restore point. It can't know that for commits that only arrive during a pull, so fetch first if you have such files.
- **Backups.** A backup is a file outside your project, so delete it yourself if you don't need it. It doesn't have stashes, notes, uncommitted changes or restore points. Git UI tells you when it leaves something out.
- **Files you keep to yourself.** Undo doesn't touch them. If it would have to, it stops and names them, so that you can show their changes again first.
- **Repairs.** Undo can't take back a repair of a damaged project. The repair deletes nothing, though: it moves damaged files to a folder inside `.git` and tells you which one. If a branch has lost its place, it points it to the newest version that's still complete.
- **Large new files.** Untracked files over 10 MB are left out. Git UI warns you before discarding one, and you can change the limit.
- **Removing a folder.** Its branch stays, but its undo history and any ignored files in it are gone. The preview lists those files first, and Git UI never removes a folder with changes you haven't committed.
- **Other repositories inside this one.** Undo brings back which version your project uses, not files or commits inside the other repository.
- **Ignored files in a folder you renamed.** Undo gives the folder its old name back, but ignored files in it stay under the new one.
- **A rule to ignore files only on this computer.** Delete its line in `.git/info/exclude` to take it back. Undo works for rules in `.gitignore`.
- **Notes you got or sent.** Undo takes back notes that you got from a remote, but not notes that you sent there.
- **Changes on the setup page to your name, remotes, Git settings, folders, checks and signing.** You can change each of them back there. Disconnecting from a remote also removes its branches from the graph, until you connect again and fetch. Hiding a folder deletes the ignored files in it. The preview lists those files first.
- **Changes made outside Git UI.** If a terminal command moved a branch, Git UI refuses to undo rather than guess.

Restore points are stored inside your repository under `refs/worktree/git-ui/`. Git UI keeps the newest 50 and never pushes them. They do appear in `git log --all`. `git push --mirror` and `git clone --mirror` copy everything in a repository, so they copy restore points too, and those can hold files you never committed.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `gitUi.mode` | `beginner` | How much guidance you get |
| `gitUi.preview` | `auto` | When to preview an action |
| `gitUi.restorePoints.maxFileSizeMB` | `10` | Size limit for untracked files in restore points |
| `gitUi.websites` | `{}` | Which kind of server your own host is, so that Git UI can link to it. For example `{ "git.example.com": "gitlab" }`. The kinds are `github`, `gitlab`, `bitbucket` (Bitbucket Cloud), `azure` and `gitea` |

## Privacy

Git UI has no telemetry. It runs the Git on your computer, and only uses the network when you fetch, pull, push, get a pull request, clone, delete something on a remote, test a connection, let a repair download missing parts, or download other repositories or large files. Passwords inside remote addresses are hidden in the interface and in the log. When you choose to open a page on the website of your remote, your browser opens it. Git UI builds the address from your remote’s address, without any user name or password, and doesn’t contact the server itself. **Copy link** only puts the address on your clipboard.

## Development

```sh
npm install
npm run build        # then press F5 in VS Code to try it
npm run check        # types, lint, and all unit, integration and component tests
npm run test:e2e     # runs the extension inside a separate copy of VS Code
npm run package      # makes the .vsix file
```

| Folder | Contents |
|---|---|
| `src/core` | Git engine: running and parsing Git, planning actions, restore points |
| `src/shared` | Types and logic used on both sides, such as the graph layout |
| `src/host` | Answers the interface. Doesn't depend on VS Code, so tests can run it directly |
| `src/vscode` | The thin layer that connects to VS Code |
| `webview` | The interface, in React |
| `test` | Unit, integration (real Git repositories), webview and end-to-end tests |

To add an action, describe it in `src/shared/types.ts`, validate it in `src/host/validate.ts`, and plan it in `src/core/operations/planner.ts`. Preview, undo and error messages then work without extra code.

## License

MIT, see the LICENSE file. Some icons are [Codicons](https://github.com/microsoft/vscode-codicons) by Microsoft, used under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
