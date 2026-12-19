// Guards for the rules lint cannot enforce by itself (AGENTS.md, Project rules).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, extname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const codeExtensions = new Set([".js", ".mjs", ".cjs", ".ts", ".mts", ".cts", ".jsx", ".tsx"]);

function* codeFiles(dir = root) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* codeFiles(path);
    else if (codeExtensions.has(extname(entry.name))) yield path;
  }
}

// Built from parts, so this file does not contain the markers it looks for.
const suppressions = [
  ["eslint", "disable"],
  ["oxlint", "disable"],
  ["@ts", "ignore"],
  ["@ts", "expect-error"],
  ["@ts", "nocheck"],
].map((parts) => parts.join("-"));

// oxlint has no noInlineConfig: an inline disable comment silences a finding,
// and reportUnusedDisableDirectives only catches the unused ones.
test("code has no inline lint or type suppressions", () => {
  const found = [];
  for (const file of codeFiles()) {
    readFileSync(file, "utf8")
      .split("\n")
      .forEach((line, index) => {
        for (const marker of suppressions) {
          if (line.includes(marker)) found.push(`${relative(root, file)}:${index + 1}: ${marker}`);
        }
      });
  }
  assert.deepEqual(found, [], "fix the code, or turn the rule off in .oxlintrc.json with a reason");
});

// scripts/standard-check.sh checks ci.yml's Node pin; this covers every workflow.
test("every workflow that sets up Node reads it from .nvmrc", () => {
  const dir = join(root, ".github", "workflows");
  const workflows = readdirSync(dir).filter((name) => /\.ya?ml$/.test(name));
  assert.ok(workflows.length > 0, "found no workflows");
  for (const name of workflows) {
    const text = readFileSync(join(dir, name), "utf8");
    if (!text.includes("actions/setup-node@")) continue;
    assert.doesNotMatch(text, /^\s*node-version:/m, `${name} hard-codes node-version`);
    assert.match(text, /^\s*node-version-file:\s*\.nvmrc\s*$/m, `${name} must use node-version-file: .nvmrc`);
  }
});

// The template promises a monitor that runs with plain `node` and no install.
test("monitor.mjs has no runtime dependencies: only node: built-ins, none in package.json", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [], "package.json dependencies must stay empty");

  const source = readFileSync(join(root, "monitor.mjs"), "utf8");
  const specifiers = [
    ...source.matchAll(/\bfrom\s+["']([^"']+)["']/g),
    ...source.matchAll(/\bimport\s*\(?\s*["']([^"']+)["']/g),
  ].map((match) => match[1]);
  assert.ok(specifiers.length > 0, "found no imports in monitor.mjs");
  assert.deepEqual(
    specifiers.filter((specifier) => !specifier.startsWith("node:")),
    [],
    "monitor.mjs may import only node: built-ins",
  );
});
