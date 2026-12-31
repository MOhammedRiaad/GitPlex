#!/usr/bin/env bash
# Makes the next version without changing anything on GitHub: semantic-release pushes to a copy next to the project.
# Leaves gitplex.vsix, notes.md, and release.bundle with the commit and its tag.
set -euo pipefail
cd "$(dirname "$0")/.."

# The commit comes from the workflow, not from a person.
export GIT_AUTHOR_NAME='github-actions[bot]' GIT_AUTHOR_EMAIL='41898282+github-actions[bot]@users.noreply.github.com'
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"

address='https://github.com/MOhammedRiaad/GitPlex.git'
before="$(git rev-parse HEAD)"
copy="$(mktemp -d)/copy.git"
git clone --quiet --bare . "$copy"
# Every Git command below that asks for the address gets the copy instead.
export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0="url.$copy.insteadOf" GIT_CONFIG_VALUE_0="$address"

node release/node_modules/semantic-release/bin/semantic-release.js "$@"

if [ "$(git rev-parse HEAD)" = "$before" ]; then
  echo '::error::Nothing to release. No commit since the last version starts with “feat:”, “fix:”, “perf:” or “revert:”.'
  exit 1
fi
tag="$(git describe --tags --exact-match HEAD)"
git show --no-patch --format=%b HEAD >notes.md
git bundle create --quiet release.bundle "$before..refs/tags/$tag"
echo "tag=$tag" >>"${GITHUB_OUTPUT:-/dev/null}"
cat notes.md >>"${GITHUB_STEP_SUMMARY:-/dev/stdout}"
