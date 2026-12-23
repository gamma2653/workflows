# workflows

What my repositories share to test, version and release themselves:

| Part | What it does |
| --- | --- |
| [`changesets.yml`](.github/workflows/changesets.yml) | A workflow to call: keeps a version pull request open while [changesets](https://changesets.dev) are waiting, and says when a version needs a release |
| [`publish`](publish/action.yml) | An action: makes that GitHub release, with notes from `CHANGELOG.md` and files attached |
| [`release-tools`](bin/release-tools.mjs) | The command behind both. Keeps the version in other files (`pyproject.toml`, a module manifest) in step with `package.json` |
| [`scripts/ci.ps1`](scripts/ci.ps1) | Runs a repository's CI on your own computer and signs the commit when it passes |

## Adding it to a repository

1. A `package.json` with the version, also in a repository that is not a Node project:

   ```json
   {
     "name": "my-app",
     "version": "1.2.0",
     "private": true,
     "scripts": {
       "changeset": "changeset",
       "release-tools": "release-tools"
     },
     "devDependencies": {
       "@changesets/cli": "^3.2.0",
       "release-tools": "https://github.com/gamma2653/workflows/releases/download/v1.0.0/release-tools-1.0.0.tgz"
     },
     "releaseTools": {
       "title": "My App",
       "versionIn": [{ "file": "pyproject.toml", "text": "version = \"{version}\"" }]
     }
   }
   ```

   The settings are explained at the top of [`release-tools.mjs`](bin/release-tools.mjs). With npm
   workspaces, each package is versioned and released by itself.

2. `.changeset/config.json`, as in [this repository](.changeset/config.json).

3. `.github/workflows/release.yml`:

   ```yaml
   name: Release
   on:
     push:
       branches: [main]
     status:
     workflow_dispatch:
   permissions: {}
   concurrency:
     group: release
     cancel-in-progress: false
   jobs:
     version:
       permissions:
         contents: write
         pull-requests: write
         statuses: read
       uses: gamma2653/workflows/.github/workflows/changesets.yml@v1
       with:
         publish: true
   ```

   To attach files, leave `publish` out and add a job that needs `version`, runs if
   `needs.version.outputs.release == 'true'`, builds them, and ends with
   `gamma2653/workflows/publish@v1`. [This repository's own](.github/workflows/release.yml) does that.

4. In the repository's settings, under Actions > General, allow GitHub Actions to create pull requests.

## A release

1. A pull request that users would notice adds a changeset: `npm run changeset`.
2. Once it is merged, the workflow opens a version pull request, or updates the one there is.
3. Merging that raises the version and writes the changelog, and the release follows once the commit
   on the default branch has passed CI. If the merge is not signed, run `./scripts/ci.ps1` on it and
   push the signature.

A version is released once: it needs a section in `CHANGELOG.md`, and no release or tag yet.

## Changing this repository

Run `./scripts/ci.ps1` before merging. The others use the workflow and the action at `v1`, which moves
with each release; `release-tools` is updated by changing the version in their `package.json`, and
`ci.ps1` with `./scripts/copy-ci.ps1 <repository>...`.
