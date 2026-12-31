// How semantic-release makes a version out of the commits since the last one. The workflow in
// .github/workflows/publish.yml runs it, and CONTRIBUTING.md explains how to write commits for it.

const preset = 'conventionalcommits';
const types = [
  { type: 'feat', section: 'New' },
  { type: 'fix', section: 'Fixed' },
  { type: 'perf', section: 'Faster' },
  { type: 'revert', section: 'Taken back' },
  // Nobody who uses GitPlex notices these.
  ...['build', 'chore', 'ci', 'docs', 'refactor', 'style', 'test'].map((type) => ({ type, hidden: true })),
];

export default {
  branches: ['main'],
  tagFormat: 'v${version}',
  repositoryUrl: 'https://github.com/MOhammedRiaad/GitPlex.git',
  plugins: [
    ['@semantic-release/commit-analyzer', { preset }],
    ['@semantic-release/release-notes-generator', { preset, presetConfig: { types } }],
    ['@semantic-release/changelog', { changelogFile: 'CHANGELOG.md', changelogTitle: '# Changelog' }],
    // Only changes the version in package.json and package-lock.json. This isn’t an npm package.
    ['@semantic-release/npm', { npmPublish: false }],
    ['@semantic-release/exec', { prepareCmd: 'npm run package -- --out gitplex.vsix' }],
    ['@semantic-release/git', { assets: ['CHANGELOG.md', 'package.json', 'package-lock.json'], message: 'chore(release): ${nextRelease.version}\n\n${nextRelease.notes}' }],
  ],
};
