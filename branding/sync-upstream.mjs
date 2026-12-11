#!/usr/bin/env node
/**
 * Pull the latest upstream (CyberDrain/Check) into this fork and re-apply the
 * brand overlay in one go.
 *
 *   node branding/sync-upstream.mjs                 merge upstream/main and commit
 *   node branding/sync-upstream.mjs --branch dev    merge another upstream branch
 *   node branding/sync-upstream.mjs --no-commit     leave the merge staged for review
 *
 * Conflicts in files that apply-branding.mjs edits are resolved by taking the
 * upstream version and re-applying the overlay. Conflicts anywhere else stop
 * the script so you can resolve them by hand (then run apply-branding.mjs).
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const UPSTREAM_URL = "https://github.com/CyberDrain/Check.git";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const branchArg = args.indexOf("--branch");
const branch = branchArg !== -1 ? args[branchArg + 1] : "main";
const commit = !args.includes("--no-commit");

const git = (...a) => execFileSync("git", a, { cwd: root, encoding: "utf8" }).trim();
const gitOk = (...a) => spawnSync("git", a, { cwd: root, stdio: "inherit" }).status === 0;
const die = (msg) => {
  console.error(`\n${msg}`);
  process.exit(1);
};

// Files the overlay script edits: safe to reset to upstream on conflict.
const brand = JSON.parse(fs.readFileSync(path.join(root, "branding", "brand.json"), "utf8"));
const patched = new Set([
  ...brand.manifest.files,
  brand.brandingConfig.file,
  ...brand.stylesheets.map((s) => s.file),
  ...brand.textReplacements.map((t) => t.file),
]);

if (git("status", "--porcelain")) die("Working tree is not clean. Commit or stash your changes first.");

if (!git("remote").split("\n").includes("upstream")) {
  console.log(`Adding remote "upstream" -> ${UPSTREAM_URL}`);
  git("remote", "add", "upstream", UPSTREAM_URL);
}

console.log(`Fetching upstream/${branch} ...`);
if (!gitOk("fetch", "upstream", branch)) die("git fetch failed.");

const before = git("rev-parse", "HEAD");
console.log(`Merging upstream/${branch} ...`);
const merged = gitOk("merge", "--no-ff", "--no-commit", `upstream/${branch}`);
const mergeInProgress = fs.existsSync(path.join(root, ".git", "MERGE_HEAD"));

if (!merged) {
  const conflicts = git("diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);
  if (!conflicts.length) die("git merge failed. See the output above.");
  const manual = [];
  for (const file of conflicts) {
    if (patched.has(file)) {
      console.log(`  conflict in branded file, taking upstream: ${file}`);
      git("checkout", "--theirs", "--", file);
      git("add", "--", file);
    } else {
      manual.push(file);
    }
  }
  if (manual.length) {
    die(
      "These files conflict and are not managed by the brand overlay:\n" +
        manual.map((f) => `  ${f}`).join("\n") +
        "\nResolve them, then run: node branding/apply-branding.mjs && git add -A && git commit"
    );
  }
}

console.log("\nRe-applying brand overlay ...");
const apply = spawnSync(process.execPath, [path.join(root, "branding", "apply-branding.mjs")], {
  cwd: root,
  stdio: "inherit",
});
if (apply.status !== 0) {
  die(
    "The overlay reported warnings (see above). The merge is staged but not committed.\n" +
      "Update branding/brand.json, re-run apply-branding.mjs, then commit."
  );
}
git("add", "--", ...[...patched].filter((f) => fs.existsSync(path.join(root, f))));

if (!mergeInProgress) {
  console.log("\nAlready up to date with upstream.");
  if (git("status", "--porcelain")) console.log("Overlay changes are staged; commit them when ready.");
  process.exit(0);
}

if (!commit) {
  console.log("\nMerge staged (not committed). Review with `git diff --cached`, then `git commit`.");
  process.exit(0);
}

git("commit", "--no-edit");
console.log(`\nDone: merged upstream/${branch} (${before.slice(0, 7)} -> ${git("rev-parse", "--short", "HEAD")}).`);
console.log("Load the extension unpacked and run through TESTING_GUIDE.md before pushing.");
