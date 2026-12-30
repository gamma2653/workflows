// Loaded into release-tools by the tests: answers gh and git from the file FAKE_COMMANDS names, and
// writes down what was asked. Every other command runs as usual.
import childProcess from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const real = childProcess.spawnSync;
childProcess.spawnSync = (command, args, options) => {
  if (command !== "gh" && command !== "git") return real(command, args, options);
  const state = JSON.parse(readFileSync(process.env.FAKE_COMMANDS, "utf8"));
  const notes = args.indexOf("--notes-file");
  state.calls.push([command, ...args.map((arg, i) => (notes >= 0 && i === notes + 1 ? readFileSync(arg, "utf8") : arg))]);
  writeFileSync(process.env.FAKE_COMMANDS, JSON.stringify(state));
  const answer = (status, stderr = "", stdout = "") => ({ status, stdout, stderr });
  // A pattern lists the tags it matches, as `git ls-remote` does.
  if (command === "git" && args.at(-1).endsWith("*") && state.git === undefined) {
    const start = args.at(-1).slice("refs/tags/".length, -1);
    return answer(0, "", state.tags.filter((tag) => tag.startsWith(start)).map((tag) => `0000\trefs/tags/${tag}\n`).join(""));
  }
  if (command === "gh" && args[1] === "list") return state.gh ? answer(1, state.gh) : answer(0, "", JSON.stringify(state.listed ?? []));
  if (command === "git") return answer(state.git ?? (state.tags.includes(args.at(-1).replace("refs/tags/", "")) ? 0 : 2), "git said no");
  if (args[1] === "view") return state.gh ? answer(1, state.gh) : state.releases.includes(args[2]) ? answer(0) : answer(1, "release not found");
  return answer(0);
};
syncBuiltinESMExports();
