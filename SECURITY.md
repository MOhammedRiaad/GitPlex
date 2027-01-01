# Security

## Report a problem

Report security problems privately: open the **Security** tab of the project and choose **Report a vulnerability**. Please don’t open a public issue for them.

## What GitPlex trusts

**The folder you open.** Git can run programs that a repository names in its settings, such as hooks, filters, a signing program or an SSH command. GitPlex therefore runs only in workspaces that you trust, and not in Restricted Mode. Trusting a folder lets these programs run, just as using Git in a terminal there would.

**Your Git and your settings.** GitPlex runs the Git on your computer (or the one in the `git.path` setting of VS Code), with your Git configuration. It takes out variables that would point Git at another repository or another program, such as `GIT_DIR`.

## What GitPlex doesn’t trust

- **Messages from its own views.** Each one is checked in `src/host/validate.ts` before anything happens. The views load nothing from the network: their content security policy allows only the files of the extension.
- **Text from repositories,** such as names, messages and file contents. It is shown as text, never as markup, and characters that can’t be seen are shown as marks.
- **Settings that a project brings along** in `.vscode/settings.json`. They can’t change the mode, which actions show a preview, or which files restore points hold.
- **The signing program that a repository names, when GitPlex only checks a signature.** It uses the one from your own or your computer’s settings. Listing your GPG keys doesn’t use it either. Making a signed commit, and testing a key before turning signing on, use the program that Git would use, including one that the repository names.

## Shells

GitPlex starts Git and other programs directly, never through a shell, so a file or branch name can’t turn into a command. Git itself uses a shell for some things:

- **Commands that you type**: the check for finding a broken commit, and checks before a commit or push (hooks). They run as you wrote them.
- **Instructions for Git that GitPlex writes itself**: steps of a rebase, such as writing a new commit message or changing an author, and stopping a check that you cancel. Paths and names in them are quoted.
- **Programs that the repository or your settings name**: hooks, filters and the like, as above.

Adding a check, or turning one on again, always shows a preview first, with what will run.

## What is stored where

- **Restore points** are stored in the repository under `refs/worktree/gitplex/`, the newest 50. They hold your commits, staged changes and files, **including files that were never committed**, but not ignored files (except ones that an action would overwrite), and not untracked files over the size limit. GitPlex never pushes them, but `git push --mirror`, `git clone --mirror` and copying the folder take them along.
- **Removing a file from the history** keeps the old commits in restore points and in Git’s own records until those expire.
- **Drafts of commit messages** are kept by VS Code as the state of the view.
- **The command log** is in VS Code’s output panel. Passwords in remote addresses are hidden in it.
- **Backups, patches and zip files** are written where you choose. They can hold anything that was committed, or for patches, staged.

GitPlex has no telemetry. The README lists when it uses the network.
