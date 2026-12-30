# release-tools

## 1.2.1

### Patch Changes

- a96f47e: A changeset whose text is a list keeps its items as they are, in the changelog of a `release.json` project and in the notes of a development build. They used to get a second dash before the first item.

## 1.2.0

### Minor Changes

- 202c1a3: Development builds: the new `dev-version` and `dev` actions make a numbered pre-release of every commit on the default branch (`v1.3.0-dev.1`, `v1.3.0-dev.2`), with the waiting changesets as its notes, and keep the newest ten.

## 1.1.0

### Minor Changes

- 769c49c: Repositories without a `package.json` can use the same changesets and version pull requests: `versions.yml` is the workflow, and a `release.json` holds the version. The new `version` and `check` actions are its parts.

## 1.0.0

### Major Changes

- The first version: the Changesets workflow, the publish action, the `release-tools` command and the local CI script.
