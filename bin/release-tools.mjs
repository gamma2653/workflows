#!/usr/bin/env node
// Versions and GitHub releases for a project that uses Changesets, or only their files.
//
//   release-tools version            `changeset version`, then `sync`
//   release-tools check              are the changesets well formed, and the versions in step?
//   release-tools sync [--check]     copy the version to the other files that hold it
//   release-tools plan               which versions still need a release (for GitHub Actions)
//   release-tools notes <version>    that version's section of CHANGELOG.md
//   release-tools publish [--tag T] [file...]
//                                    make the release T, or every one that `plan` names
//
// It works in the current folder. The settings are in package.json, all optional:
//
//   "releaseTools": {
//     "title": "My App",             // releases are called "My App 1.2.3"; default: the package's name
//     "draft": true,                 // leave the release as a draft
//     "prereleaseBelow1": true,      // mark 0.x versions as pre-releases
//     "versionIn": [                 // the other files that hold the version, and the text around it
//       { "file": "pyproject.toml", "text": "version = \"{version}\"" }
//     ]
//   }
//
// With npm workspaces, each package has its own version, changelog and settings, and its releases
// are tagged name@1.2.3. Without, there is one package, tagged v1.2.3. Only Node is needed.
//
// A project that has no use for a package.json has a release.json instead, with the name, the version
// and the same settings side by side:
//
//   { "name": "my-mod", "version": "1.2.3", "title": "My Mod", "versionIn": [] }
//
// `version` then reads .changeset/*.md itself, by the rules of Changesets, and nothing is installed.

import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

class Problem extends Error {}

const root = process.cwd();
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));

/** Whether release.json holds the version. A package.json goes first. */
const standalone = () => !existsSync(join(root, "package.json")) && existsSync(join(root, "release.json"));

/** The packages that have a version: the workspaces, or the one in the current folder. */
function packages() {
  if (standalone()) {
    const { name, version, ...releaseTools } = readJson(join(root, "release.json"));
    return [{ dir: "", tag: `v${version}`, ...describe({ name, version, releaseTools }) }];
  }
  const main = readJson(join(root, "package.json"));
  if (!main.workspaces) return [{ dir: "", tag: `v${main.version}`, ...describe(main) }];
  const dirs = main.workspaces.flatMap((entry) => {
    if (!entry.endsWith("/*")) return [entry];
    const parent = entry.slice(0, -2);
    return readdirSync(join(root, parent)).sort().map((name) => `${parent}/${name}`);
  });
  return dirs
    .filter((dir) => existsSync(join(root, dir, "package.json")))
    .map((dir) => {
      const manifest = readJson(join(root, dir, "package.json"));
      return { dir, tag: `${manifest.name}@${manifest.version}`, ...describe(manifest) };
    });
}

function describe({ name, version, releaseTools = {} }) {
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version ?? "")) throw new Problem(`${name} has no usable version: ${version}`);
  const { title = name, draft = false, prereleaseBelow1 = false, versionIn = [] } = releaseTools;
  return { name, version, title: `${title} ${version}`, draft, prerelease: version.includes("-") || (prereleaseBelow1 && version.startsWith("0.")), versionIn };
}

/** Finds the first line that starts with `text`, where {version} stands for any version. */
function versionPattern(text) {
  const parts = text.split("{version}");
  if (parts.length !== 2) throw new Problem(`"${text}" must have {version} in it once`);
  const [before, after] = parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s*"));
  return new RegExp(`^([ \\t]*${before})([0-9][0-9A-Za-z.+-]*)(${after})`, "m");
}

function sync(check) {
  const stale = [];
  const all = packages();
  for (const { dir, version, versionIn } of all) {
    for (const { file, text } of versionIn) {
      const path = join(root, dir, file);
      const label = dir ? `${dir}/${file}` : file;
      const content = readFileSync(path, "utf8");
      const found = content.match(versionPattern(text));
      if (!found) throw new Problem(`${label} has no line like: ${text}`);
      if (found[2] === version) continue;
      stale.push(`${label} has ${found[2]}, not ${version}`);
      if (!check) writeFileSync(path, content.replace(found[0], () => `${found[1]}${version}${found[3]}`));
    }
  }
  const lockPath = join(root, "package-lock.json");
  if (existsSync(lockPath)) {
    const lock = readJson(lockPath);
    const before = JSON.stringify(lock);
    for (const { dir, version } of all) {
      if (lock.packages?.[dir]) lock.packages[dir].version = version;
      if (dir === "") lock.version = version;
    }
    if (JSON.stringify(lock) !== before) {
      stale.push("package-lock.json has another version");
      if (!check) writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    }
  }
  if (check && stale.length) {
    const [source, how] = standalone() ? ["release.json", "Change them back"] : ["package.json", "Run `npm run release-tools -- sync`"];
    throw new Problem(`The versions are not in step with ${source}:\n  ${stale.join("\n  ")}\n${how}.`);
  }
  console.log(stale.length ? `Updated: ${stale.join("; ")}` : "The versions are in step.");
}

/** The section of `version` in a changelog, "" if it is empty and null if there is none. */
function section(dir, version) {
  const path = join(root, dir, "CHANGELOG.md");
  if (!existsSync(path)) return null;
  const lines = readFileSync(path, "utf8").split(/\r?\n/);
  // As Changesets writes it (## 1.2.3), or Keep a Changelog (## [1.2.3] - 2026-01-31).
  const isHeading = (line) => line.match(/^## \[?([^\]\s]+)\]?/)?.[1] === version;
  const start = lines.findIndex(isHeading);
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n").trim();
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, encoding: "utf8" });
  if (result.error) throw new Problem(`${command} could not run: ${result.error.message}`);
  return result;
}

/** Whether a release, draft or published, has this tag. Any answer but yes or no is an error. */
function isReleased(tag) {
  const release = run("gh", ["release", "view", tag, "--json", "isDraft"]);
  if (release.status === 0) return true;
  if (!release.stderr.includes("release not found")) throw new Problem(`Could not look for the release ${tag}: ${release.stderr.trim()}`);
  const ref = run("git", ["ls-remote", "--exit-code", "--tags", "origin", `refs/tags/${tag}`]);
  if (ref.status === 0) {
    console.log(`::warning::${tag} is tagged but has no release. Nothing is released for it.`);
    return true;
  }
  if (ref.status !== 2) throw new Problem(`Could not look for the tag ${tag}: ${ref.stderr.trim()}`);
  return false;
}

/** The packages whose version is in the changelog and has no release. */
function pending() {
  return packages().filter(({ dir, version, tag }) => {
    if (section(dir, version) === null) {
      console.log(`${tag}: not in the changelog, so there is nothing to release.`);
      return false;
    }
    const released = isReleased(tag);
    console.log(released ? `${tag}: released already.` : `${tag}: to be released.`);
    return !released;
  });
}

function plan() {
  const releases = pending();
  const [first] = releases;
  const lines = [
    `release=${releases.length > 0}`,
    `version=${first?.version ?? ""}`,
    `tag=${first?.tag ?? ""}`,
  ];
  console.log(lines.join("\n"));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}

function publish(args) {
  let tag = null;
  const files = [...args];
  if (files[0] === "--tag") [, tag] = files.splice(0, 2);
  const releases = tag === null ? pending() : packages().filter((one) => one.tag === tag);
  if (tag !== null && releases.length === 0) throw new Problem(`No package has the version of the tag ${tag}`);
  if (files.length && releases.length !== 1) throw new Problem("Files can only be attached to one release: name it with --tag");
  const target = process.env.GITHUB_SHA || run("git", ["rev-parse", "HEAD"]).stdout.trim();
  const temporary = mkdtempSync(join(tmpdir(), "release-tools-"));
  try {
    for (const one of releases) {
      const notes = join(temporary, "notes.md");
      writeFileSync(notes, `${section(one.dir, one.version) || `Version ${one.version}.`}\n`);
      const flags = [...(one.draft ? ["--draft"] : []), ...(one.prerelease ? ["--prerelease"] : [])];
      const made = run("gh", ["release", "create", one.tag, ...files, "--title", one.title, "--notes-file", notes, "--target", target, ...flags]);
      if (made.status !== 0) throw new Problem(`Could not make the release ${one.tag}: ${made.stderr.trim()}`);
      console.log(`${one.tag}: ${one.draft ? "drafted" : "released"}. ${made.stdout.trim()}`);
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

const STEPS = ["patch", "minor", "major"];

/** The waiting changesets, by file name: { path, step, text }. The step is null in an empty one. */
function changesets(name) {
  const folder = join(root, ".changeset");
  if (!existsSync(folder)) return [];
  const files = readdirSync(folder).filter((file) => /\.md$/i.test(file) && !/^readme\.md$/i.test(file)).sort();
  return files.map((file) => {
    const wrong = (why) => new Problem(`.changeset/${file} ${why}`);
    const content = readFileSync(join(folder, file), "utf8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
    const parts = content.match(/^\s*---[ \t]*\n(?:([^]*?)\n)??---[ \t]*(?:\n([^]*))?$/);
    if (!parts) throw wrong("does not start with a part between two --- lines");
    let step = null;
    for (const line of (parts[1] ?? "").split("\n")) {
      if (!line.trim() || line.trim() === "{}") continue;
      const entry = line.match(/^\s*(["']?)([^"':]+)\1\s*:\s*(["']?)(\w+)\3\s*$/);
      if (!entry) throw wrong(`has a line that is not like "${name}": minor, but: ${line}`);
      if (entry[2].trim() !== name) throw wrong(`is about "${entry[2].trim()}", and there is only "${name}"`);
      if (!STEPS.includes(entry[4])) throw wrong(`has the step "${entry[4]}", not patch, minor or major`);
      if (step) throw wrong(`names "${name}" twice`);
      step = entry[4];
    }
    const text = (parts[2] ?? "").trim();
    if (step && !text) throw wrong("does not say what changed");
    return { path: join(folder, file), step, text };
  });
}

/** What `changeset version` does, for the one package of a release.json. */
function useChangesets() {
  const [{ name, version: current }] = packages();
  const waiting = changesets(name);
  const step = STEPS.findLast((one) => waiting.some((change) => change.step === one));
  if (step) {
    if (current.includes("-")) throw new Problem(`${current} is a pre-release: set the next version by hand`);
    const [major, minor, patch] = current.split(".").map(Number);
    const next = { major: `${major + 1}.0.0`, minor: `${major}.${minor + 1}.0`, patch: `${major}.${minor}.${patch + 1}` }[step];
    const parts = STEPS.toReversed().flatMap((one) => {
      const items = waiting.filter((change) => change.step === one).map(({ text }) => `- ${text.replace(/\n(?=.)/g, "\n  ")}`);
      return items.length ? [`### ${one[0].toUpperCase()}${one.slice(1)} Changes`, ...items] : [];
    });

    // The newest version goes above the others, below whatever the file starts with.
    const path = join(root, "CHANGELOG.md");
    const old = existsSync(path) ? readFileSync(path, "utf8") : `# ${name}\n`;
    const eol = old.includes("\r\n") ? "\r\n" : "\n";
    const first = old.search(/^## /m);
    const [head, tail] = first === -1 ? [old, ""] : [old.slice(0, first), old.slice(first)];
    const added = [`## ${next}`, ...parts].join("\n\n").replace(/\n/g, eol);
    writeFileSync(path, [head.trimEnd(), added, tail.trimEnd()].filter(Boolean).join(eol + eol) + eol);

    // Only the version changes, whatever the layout of the file.
    const manifest = join(root, "release.json");
    writeFileSync(manifest, readFileSync(manifest, "utf8").replace(/("version"\s*:\s*")[^"]*"/, (_, before) => `${before}${next}"`));
    console.log(`${name}: ${current} -> ${next}`);
  }
  for (const { path } of waiting) {
    rmSync(path);
    console.log(`Used up .changeset/${basename(path)}`);
  }
}

function check() {
  if (!standalone()) throw new Problem("`check` is for a project with a release.json");
  const waiting = changesets(packages()[0].name);
  console.log(`${waiting.length} changesets are waiting.`);
  sync(true);
}

function version() {
  if (standalone()) {
    useChangesets();
    sync(false);
    return;
  }
  const cli = createRequire(join(root, "package.json")).resolve("@changesets/cli/package.json");
  const bin = readJson(cli).bin;
  const entry = join(cli, "..", typeof bin === "string" ? bin : bin.changeset);
  const result = spawnSync(process.execPath, [entry, "version"], { cwd: root, stdio: "inherit" });
  if (result.status !== 0) throw new Problem("changeset version failed");
  sync(false);
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "version") version();
  else if (command === "check") check();
  else if (command === "sync") sync(args.includes("--check"));
  else if (command === "plan") plan();
  else if (command === "publish") publish(args);
  else if (command === "notes" && args.length === 1) {
    const found = packages().map(({ dir }) => section(dir, args[0])).find((text) => text !== null);
    if (found === undefined) throw new Problem(`CHANGELOG.md has no section for ${args[0]}`);
    console.log(found);
  } else throw new Problem("usage: release-tools version | check | sync [--check] | plan | notes <version> | publish [--tag <tag>] [file...]");
} catch (error) {
  if (!(error instanceof Problem)) throw error;
  console.error(error.message);
  process.exit(1);
}
