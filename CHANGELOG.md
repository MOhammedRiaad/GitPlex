# Changelog

## [0.2.0](https://github.com/MOhammedRiaad/GitPlex/compare/v0.1.1...v0.2.0) (2027-01-01)

### New

* Choose where a new branch starts ([638d54e](https://github.com/MOhammedRiaad/GitPlex/commit/638d54e8f304ef951ef6318c9bc2a0fad6387292))
* Reorder commits by dragging them, from a button above the graph ([56e3dff](https://github.com/MOhammedRiaad/GitPlex/commit/56e3dff5f1f9791252a43b144d6764504e0187b2))
* Right-click commits, branches and tags to see what you can do ([6312e14](https://github.com/MOhammedRiaad/GitPlex/commit/6312e14eb6ac966be58951d03a8be0a32244c235))
* Select several commits with Ctrl or Shift ([6bc650d](https://github.com/MOhammedRiaad/GitPlex/commit/6bc650d52e9d69098a60927a8c39db8022b66a88))
* Show how many files have changes on the GitPlex icon ([7863f28](https://github.com/MOhammedRiaad/GitPlex/commit/7863f28646f7558ab21088faa831e003e9ab3b01))

### Fixed

* Combine, edit and select commits more reliably ([884773a](https://github.com/MOhammedRiaad/GitPlex/commit/884773a85bbac9cd60981f6743c2e9a6677b86b2))
* Don't let a project change your previews or restore points ([04b49d1](https://github.com/MOhammedRiaad/GitPlex/commit/04b49d19f39e061e38dac3c9e1c6c53cc8ab5fb5))
* Never take the name of a branch or tag for something else ([cd0df77](https://github.com/MOhammedRiaad/GitPlex/commit/cd0df77e3f42087bcec4389a55a2eb6191a0a31f))

## [0.1.1](https://github.com/MOhammedRiaad/GitPlex/compare/v0.1.0...v0.1.1) (2026-12-31)

### Fixed

* Keep files from looking deleted after a damaged project is repaired ([35aecde](https://github.com/MOhammedRiaad/GitPlex/commit/35aecde134d7cb600e8c50565eaa1793f5c8e26a))

## 0.1.0

First version.

- Commit graph with search, details and keyboard support
- Find an action by describing what you want to do
- Show only the current branch or chosen branches and tags in the graph, or only the main line
- Open a project, branch, commit or lines of a file on GitHub, GitLab, Bitbucket Cloud, Azure DevOps, Gitea, Forgejo or Codeberg, copy the link, and start a pull request
- Create a repository, or copy one from a server
- Stage, discard, commit, amend, take back and revert
- Create, switch, rename, delete and merge branches
- Fetch, pull, push, publish and safe force push
- Preview with the exact Git command before actions that change your history or branches
- Command log with every Git command that ran
- Choose which repository to work on, when a folder has several
- Characters that can’t be seen are shown as marks, so that names and changes can’t mislead
- Keyboard use, screen reader names and announcements, and high contrast themes
- Undo and redo for actions on your computer
- Notice when you changed commits that are already pushed, and lead to a force push instead of a pull that brings them back
- Help with conflicts in merges, rebases, cherry-picks and reverts
- Stash all changes or only some files, bring them back and delete them, with undo for each
- See what's in a stash, get single files out of it, or bring it back on a new branch
- Copy a commit to the current branch (cherry-pick)
- Copy or revert only some files of a commit
- Take uncommitted changes along when you switch, merge or pull
- Edit recent commits: move, combine, rename or remove them (interactive rebase)
- Stop at an older commit to change its files, then let Git redo the newer ones
- Combine a commit and all newer ones into one (squash)
- Go back to an earlier version with a new commit
- Conflict guide that names both sides, explains each file and can use one side as a whole
- Settle conflicts place by place: one side, the other, or both
- See what a rebase or force push changed, commit by commit (range-diff)
- See which branches and versions have a commit, and whether it was reverted or copied
- Write release notes from the commits since the last version, and put them into a tag
- Search the files of any branch, tag or commit
- Update a fork from the project it came from, and send the result to your copy
- Get someone's pull request as a branch, by its number or link
- Compare two branches, tags or commits, and get single files from another version
- Add staged changes to an older commit (fixup), with a suggestion for the right one
- Put staged fixes into the commits that last changed the same lines, all at once (absorb)
- Keep ignored files that another branch would replace
- Keep changes to a shared file to yourself, such as your own settings
- Ignore files, for everyone or only on your computer, and stop tracking ones that were committed by mistake
- Move commits from the wrong branch to a new one
- Copy several commits from another branch at once
- Revert several commits at once, or everything since a commit
- Remove a file or folder from the history of all branches and tags, such as a password or a huge file, with undo
- Choose whose lines win when a merge has conflicts
- Name the people who worked on a commit with you (co-authors)
- Save any version of the project as a zip file
- Back up a project with its history into one file, and open such a file
- Change the author of a commit, or of all newer ones from the same person too
- Delete branches that are merged or gone from the remote, all at once
- Update a branch from its remote without switching to it, and choose which remote branch it belongs to
- Save commits or staged changes as a patch, and apply patches from others
- Recover earlier versions of files, and commits that no branch holds anymore
- Find files that earlier commits deleted, and bring them back
- Get the full history of a project that was downloaded without it (shallow clone)
- Stage, unstage or discard single lines
- Find the commit that broke something (bisect), one question at a time, or let a command such as your tests find it
- Take branches along that are built on commits you change, also when you pull with a rebase (stacked branches)
- Push only up to a commit, and keep newer ones on your computer
- Fix line endings, so that Git stops showing every line as changed
- Rename files and folders, also when only upper and lower case change, and mark files as programs
- Search the whole history by message, text or file, and see the history of one file
- Open branches in their own folders (worktrees)
- Download, update, add and remove repositories inside a project (submodules)
- Show only some folders of a large project (sparse checkout)
- Store large files with Git LFS, and get a warning before committing one without it
- Run checks before each commit or push (hooks), and see what a check said when it stops one
- Sign commits with an SSH or GPG key, and see whether a commit is signed
- Split a commit into two, by file or by line
- Tag commits, and push, rename or delete tags
- Add notes to commits, mark them in the graph, and send them to a remote or get them
- Say which conflicts Git solved from memory, bring one back, and forget remembered solutions
- See how many commits there were lately, who made them, and which files changed most often
- Make a commit without changes, to start an automatic build again
- Turn on settings that make Git faster in large projects
- Connect to remotes, change or remove them, and delete branches on them
- Put your commits on top of another branch (rebase)
- Move a branch to another commit, and choose what happens to the changes (reset)
- See who changed each line of a file (blame), and the history of chosen lines
- Skip commits that only changed the formatting when you look who changed a line
- Start commit messages from the project's template
- Set your name and email, and turn on helpful Git settings
- Test the connection to a remote, with an explanation when it fails
- Check a project for damage, and repair it
- Free up disk space: tidy up the history and delete ignored files
- Beginner and Expert modes
- Getting started guide
