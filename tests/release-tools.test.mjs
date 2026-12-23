import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const tool = join(here, "..", "bin", "release-tools.mjs");
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

function project(t, files, fake = {}) {
  const root = mkdtempSync(join(tmpdir(), "release-tools-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, text) => {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  };
  for (const [name, text] of Object.entries(files)) write(name, text);
  const state = join(root, "fake.json");
  writeFileSync(state, JSON.stringify({ calls: [], releases: [], tags: [], ...fake }));
  return {
    root,
    write,
    read: (name) => readFileSync(join(root, name), "utf8"),
    calls: () => JSON.parse(readFileSync(state, "utf8")).calls,
    run(...args) {
      const env = {
        ...process.env,
        FAKE_COMMANDS: state,
        GITHUB_SHA: "abc123",
        GITHUB_OUTPUT: join(root, "output"),
        NODE_OPTIONS: `--import=${pathToFileURL(join(here, "fake-commands.mjs"))}`,
      };
      const { status, stdout, stderr } = spawnSync(process.execPath, [tool, ...args], { cwd: root, encoding: "utf8", env });
      return { status, stdout, stderr };
    },
  };
}

const app = (releaseTools = {}, more = {}) => json({ name: "app", version: "1.2.0", private: true, releaseTools, ...more });
const CHANGELOG = "# app\n\n## 1.2.0\n\n### Minor Changes\n\n- New.\n\n## 1.2.0-beta.1\n\n- Try.\n\n## [1.1.0] - 2026-01-31\n\n- Old.\n";

test("sync writes the version where it belongs and changes nothing else", (t) => {
  const p = project(t, {
    "package.json": app({
      versionIn: [
        { file: "pyproject.toml", text: 'version = "{version}"' },
        { file: "Mod.psd1", text: "ModuleVersion = '{version}'" },
      ],
    }),
    "pyproject.toml": '[tool.poetry]\r\nname = "app"\r\nversion = "1.1.0"\r\n[x]\r\nversion = "9.9.9"\r\n',
    "Mod.psd1": "@{\n    ModuleVersion     = '1.1.0'\n}\n",
    "package-lock.json": json({ name: "app", version: "1.1.0", packages: { "": { version: "1.1.0" }, "node_modules/x": { version: "1.1.0" } } }),
  });
  const before = p.read("pyproject.toml");
  const check = p.run("sync", "--check");
  assert.equal(check.status, 1);
  assert.match(check.stderr, /pyproject\.toml has 1\.1\.0, not 1\.2\.0/);
  assert.equal(p.read("pyproject.toml"), before);

  assert.equal(p.run("sync").status, 0);
  assert.equal(p.read("pyproject.toml"), before.replace("1.1.0", "1.2.0"));
  assert.equal(p.read("Mod.psd1"), "@{\n    ModuleVersion     = '1.2.0'\n}\n");
  const lock = JSON.parse(p.read("package-lock.json"));
  assert.deepEqual([lock.version, lock.packages[""].version, lock.packages["node_modules/x"].version], ["1.2.0", "1.2.0", "1.1.0"]);
  assert.equal(p.run("sync", "--check").status, 0);
});

test("a file without the version is an error, not a skipped file", (t) => {
  const p = project(t, { "package.json": app({ versionIn: [{ file: "a.txt", text: "version: {version}" }] }), "a.txt": "nothing\n" });
  const result = p.run("sync", "--check");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /a\.txt has no line like/);
});

test("notes takes one section, in both changelog styles", (t) => {
  const p = project(t, { "package.json": app(), "CHANGELOG.md": CHANGELOG.replaceAll("\n", "\r\n") });
  assert.equal(p.run("notes", "1.2.0").stdout, "### Minor Changes\n\n- New.\n");
  assert.equal(p.run("notes", "1.2.0-beta.1").stdout, "- Try.\n");
  assert.equal(p.run("notes", "1.1.0").stdout, "- Old.\n");
  assert.equal(p.run("notes", "3.0.0").status, 1);
});

for (const [name, changelog, fake, release] of [
  ["a version in the changelog with no release is planned", CHANGELOG, {}, true],
  ["a released version is not", CHANGELOG, { releases: ["v1.2.0"] }, false],
  ["nor is one that was only tagged", CHANGELOG, { tags: ["v1.2.0"] }, false],
  ["nor one the changelog does not have", "# app\n", {}, false],
]) {
  test(name, (t) => {
    const p = project(t, { "package.json": app(), "CHANGELOG.md": changelog }, fake);
    const result = p.run("plan");
    assert.equal(result.status, 0, result.stderr);
    assert.equal(p.read("output"), release ? "release=true\nversion=1.2.0\ntag=v1.2.0\n" : "release=false\nversion=\ntag=\n");
  });
}

test("when GitHub or git does not answer, nothing is planned", (t) => {
  for (const fake of [{ gh: "HTTP 502" }, { git: 128 }]) {
    const p = project(t, { "package.json": app(), "CHANGELOG.md": CHANGELOG }, fake);
    assert.equal(p.run("plan").status, 1);
    assert.throws(() => p.read("output"));
  }
});

test("publish makes the release with its notes, files and settings", (t) => {
  const p = project(t, { "package.json": app({ title: "My App", draft: true }), "CHANGELOG.md": CHANGELOG });
  assert.equal(p.run("publish", "--tag", "v1.2.0", "a.exe", "b c.exe").status, 0);
  assert.deepEqual(p.calls(), [
    ["gh", "release", "create", "v1.2.0", "a.exe", "b c.exe", "--title", "My App 1.2.0", "--notes-file", "### Minor Changes\n\n- New.\n", "--target", "abc123", "--draft"],
  ]);
  assert.equal(p.run("publish", "--tag", "v9.9.9").status, 1);
  assert.equal(p.calls().length, 1);
});

test("0.x is a pre-release only when asked for", (t) => {
  for (const prereleaseBelow1 of [true, false]) {
    const p = project(t, { "package.json": app({ prereleaseBelow1 }, { version: "0.3.0" }), "CHANGELOG.md": "# app\n\n## 0.3.0\n\n- A.\n" });
    p.run("publish");
    assert.equal(p.calls().at(-1).includes("--prerelease"), prereleaseBelow1);
  }
});

const CONFIG = json({ changelog: "@changesets/cli/changelog", commit: false, access: "restricted", baseBranch: "main", format: false, privatePackages: { version: true, tag: false } });
const link = (p) => symlinkSync(join(here, "..", "node_modules"), join(p.root, "node_modules"), "junction");

test("version runs Changesets and brings the other files along", (t) => {
  const p = project(t, {
    "package.json": app({ versionIn: [{ file: "v.py", text: '__version__ = "{version}"' }] }),
    "package-lock.json": json({ name: "app", version: "1.2.0", packages: { "": { name: "app", version: "1.2.0" } } }),
    "v.py": '__version__ = "1.2.0"\n',
    "CHANGELOG.md": "# Changelog\n\n## [1.2.0] - 2026-01-31\n\n- Old.\n",
    ".changeset/config.json": CONFIG,
    ".changeset/a.md": '---\n"app": minor\n---\n\nA new thing.\n',
  });
  link(p);
  const result = p.run("version");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(p.read("package.json")).version, "1.3.0");
  assert.equal(p.read("v.py"), '__version__ = "1.3.0"\n');
  assert.match(p.read("CHANGELOG.md"), /^# Changelog\n\n## 1\.3\.0\n[^]*A new thing\.[^]*## \[1\.2\.0\]/);
  assert.equal(p.run("sync", "--check").status, 0);
});

test("with workspaces each package has its own version, changelog and release", (t) => {
  const plugin = (name) => ({
    [`plugins/${name}/package.json`]: json({ name, version: "1.0.0", private: true, releaseTools: { versionIn: [{ file: "plugin.json", text: '"version": "{version}"' }] } }),
    [`plugins/${name}/plugin.json`]: json({ name, version: "1.0.0" }),
  });
  const p = project(t, {
    "package.json": json({ name: "all", private: true, workspaces: ["plugins/*"] }),
    "package-lock.json": json({ name: "all", packages: { "": { name: "all" }, "plugins/a": { version: "1.0.0" }, "plugins/b": { version: "1.0.0" } } }),
    ...plugin("a"),
    ...plugin("b"),
    ".changeset/config.json": CONFIG,
    ".changeset/x.md": '---\n"a": patch\n---\n\nFixed.\n',
  });
  link(p);
  const result = p.run("version");
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(p.read("plugins/a/plugin.json")).version, "1.0.1");
  assert.equal(JSON.parse(p.read("plugins/b/plugin.json")).version, "1.0.0");
  assert.equal(JSON.parse(p.read("package-lock.json")).packages["plugins/a"].version, "1.0.1");
  assert.equal(p.run("publish").status, 0);
  const made = p.calls().filter((call) => call[2] === "create");
  assert.deepEqual(made.map((call) => call[3]), ["a@1.0.1"]);
});
