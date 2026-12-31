# Working on GitPlex

## Setup

You need Node.js 24 (the version that the automatic checks use) and Git 2.25 or newer.

```sh
npm install
npm run build        # then press F5 in VS Code to try it
```

`npm run watch` builds again after each change.

## Checks

| Command | What it does | About how long |
|---|---|---|
| `npm run typecheck` | Types of the extension, the interface and the tests | 10 seconds |
| `npm run lint` | ESLint | 10 seconds |
| `npm test -- --project unit --project webview` | Logic and interface, without Git or VS Code | 30 seconds |
| `npm test -- --project integration` | Real Git repositories in temporary folders | many minutes, more than an hour on a slow Windows computer |
| `npm run test:e2e` | The built extension inside a separate copy of VS Code | a few minutes |
| `npm run check` | Types, lint, and all unit, integration and interface tests with coverage | as long as the integration tests, and more |
| `npm run package` | Makes the `.vsix` file | |

The first `npm run test:e2e` downloads VS Code. On Linux without a screen, run it with `xvfb-run -a`.

To run only some tests, name a part of the file name: `npm test -- --project integration stash`. For end-to-end tests, set `GITPLEX_E2E` to a part of the name of a test.

On Windows and macOS, the automatic checks split the integration tests into four parts with `--shard=1/4` to `--shard=4/4`.

## How the code is organized

| Folder | Contents |
|---|---|
| `src/core` | Git engine: running and parsing Git, planning actions, restore points. It doesn’t use VS Code, and planning doesn’t change anything |
| `src/shared` | Types and logic used on both sides, such as the graph layout |
| `src/host` | Answers the interface. Doesn’t depend on VS Code, so tests can run it directly |
| `src/vscode` | The thin layer that connects to VS Code |
| `webview` | The interface, in React |
| `test` | Unit, integration, interface (`webview`) and end-to-end tests |

Only `src/core/git/runner.ts` starts other programs.

## How to add an action

1. Describe it in `src/shared/types.ts`, as one more kind of `OperationRequest`.
2. Validate it in `src/host/validate.ts`. Everything that comes from the interface is checked there.
3. Plan it in `src/core/operations/planner.ts`. A plan says what will happen, the Git commands, the warnings and the risk. Preview, restore points, undo and error messages then work from the plan.
4. Let people find it: add it to `webview/src/lib/actions.ts`.
5. Give it an icon, and fields if it needs a form, in `webview/src/components/OperationDialog.tsx`.
6. Add an example of it to `test/webview/dialogs.test.tsx`.

The type check names most of the places that are still missing.

## Text in the interface

- Plain words. Put the Git term in parentheses: “Put changes aside (stash)”.
- Sentence case, never all capitals.
- No emoji, no middle dots, and no arrows in labels.
- Typographic quotes “ ” and apostrophes ’.
- An error says what happened and what to do. It doesn’t apologize and isn’t vague.
- Say only what is exactly true.

Colors come only from VS Code theme variables. Dialogs are native `<dialog>` elements. Everything works with the keyboard, and the accessible name of a control contains its visible text. Comments in code say why.

## Tests that a change needs

- A plan: unit tests in `test/unit`, including when it refuses.
- Anything that runs Git: an integration test with a real repository, including undo.
- Anything on screen: a test in `test/webview`. Look at it in a narrow sidebar, and in light, dark and high contrast themes.
- Anything that connects to VS Code: a test in `test/e2e`.

A test must be able to fail. Don’t weaken or remove a test to make it pass. Tests never use your own Git settings or keys, the clipboard or the browser, and they use made-up names such as Ada and `ada@example.com`.

## The oldest Git

GitPlex promises to work with Git 2.25. Run the integration tests with it before you rely on a newer Git command or option. Ubuntu 20.04 comes with that version, so the simplest way is to do what the `oldest-git` job in `.github/workflows/ci.yml` does, in an `ubuntu:20.04` container: install `git`, `openssh-client` and `ca-certificates` with `apt-get`, install Node.js 24, then run `npm ci` and `npm test -- --project integration` on a copy of the project without `node_modules`.

## Commit messages

The first line decides the next version, and goes into the changelog. Start it with one of these, then say in plain words what’s different for the people who use GitPlex:

| Start | For | Next version after 0.1.0 |
|---|---|---|
| `feat: ` | Something new | 0.2.0 |
| `fix: ` | Something that works now | 0.1.1 |
| `perf: ` | Something that’s faster | 0.1.1 |
| `feat!: ` or `fix!: ` | Something that people have to change for | 1.0.0 |
| `docs: `, `test: `, `refactor: `, `build: `, `ci: `, `chore: ` | What nobody who uses GitPlex notices | No new version |

For example: `fix: Notice when a commit makes the same change in another file`. A commit without any of them doesn’t show up in the changelog.

## Releasing

Don’t change the version or `CHANGELOG.md` yourself. [semantic-release](https://semantic-release.gitbook.io) does both.

1. Push to `main`, and wait until CI passes.
2. On GitHub, open **Actions**, choose **Release** and then **Run workflow** on `main`. It makes the version, the changelog and the package, but publishes nothing yet.
3. On the page of that run, read what’s new, and download the package under **Artifacts**. Unpack it, install the `.vsix` file with **Extensions: Install from VSIX...**, and try it in a real project.
4. Approve the run with **Review deployments**. Only then does it push the commit and the tag of the version, publish that same package on the Marketplace, and create the release on GitHub. A version can’t be published twice, so a mistake needs a new one.

When a step after the approval fails, use **Re-run failed jobs**. It goes on with the same package, and leaves out what’s done.

To try the first part on your computer, use a separate copy of the project, because it makes a commit and a tag there: run `npm ci`, `npm ci --prefix release --ignore-scripts` and `bash release/prepare.sh --no-ci`. It doesn’t change anything on GitHub.

The Marketplace trusts `.github/workflows/publish.yml` and the `marketplace` environment by their names, so there’s no access token to look after.

The name `gitplex` and the publisher in `package.json` make up the ID of the extension. Changing one of them after the first release makes it a different extension, and nobody who installed the old one gets updates.
