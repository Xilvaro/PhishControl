#!/usr/bin/env node
/**
 * Re-applies the brand overlay described in branding/brand.json on top of the
 * upstream sources. Safe to run any number of times (idempotent).
 *
 *   node branding/apply-branding.mjs          apply the overlay
 *   node branding/apply-branding.mjs --check  only report; exit 1 if not applied
 *
 * Brand-owned files (images/<id>/, styles/<id>/) are never touched by upstream,
 * so this script only has to make small, surgical edits to upstream files:
 *   - manifest name, action title, icons and content-script CSS
 *   - values in config/branding.json
 *   - one <link rel="stylesheet"> per HTML page
 *   - a short list of literal text replacements
 * JSON files are edited in place (only the changed values), so diffs against
 * upstream stay minimal and merge conflicts stay rare.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const checkOnly = process.argv.includes("--check");
const brand = JSON.parse(
  fs.readFileSync(path.join(root, "branding", "brand.json"), "utf8")
);

const results = { changed: [], ok: [], problems: [] };

// ---------------------------------------------------------------------------
// Minimal JSON scanner that records the source span of every value, so a
// single value can be replaced without reformatting the rest of the file.
// ---------------------------------------------------------------------------
function scanJson(text) {
  let i = 0;
  const ws = () => {
    while (/\s/.test(text[i])) i++;
  };
  const fail = (msg) => {
    throw new Error(`${msg} at offset ${i}`);
  };
  function value() {
    ws();
    const start = i;
    const ch = text[i];
    if (ch === "{") {
      i++;
      const members = [];
      ws();
      if (text[i] === "}") {
        i++;
        return { type: "object", start, end: i, members };
      }
      for (;;) {
        ws();
        const keyNode = value();
        if (keyNode.type !== "string") fail("Expected key");
        ws();
        if (text[i++] !== ":") fail("Expected ':'");
        const node = value();
        members.push({ key: JSON.parse(text.slice(keyNode.start, keyNode.end)), node });
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "}") { i++; break; }
        fail("Expected ',' or '}'");
      }
      return { type: "object", start, end: i, members };
    }
    if (ch === "[") {
      i++;
      const items = [];
      ws();
      if (text[i] === "]") {
        i++;
        return { type: "array", start, end: i, items };
      }
      for (;;) {
        items.push(value());
        ws();
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "]") { i++; break; }
        fail("Expected ',' or ']'");
      }
      return { type: "array", start, end: i, items };
    }
    if (ch === '"') {
      i++;
      while (text[i] !== '"') {
        if (text[i] === "\\") i++;
        i++;
        if (i >= text.length) fail("Unterminated string");
      }
      i++;
      return { type: "string", start, end: i };
    }
    const m = /^(-?\d+(\.\d+)?([eE][+-]?\d+)?|true|false|null)/.exec(text.slice(i));
    if (!m) fail("Unexpected token");
    i += m[0].length;
    return { type: "scalar", start, end: i };
  }
  const node = value();
  return node;
}

function lineIndent(text, pos) {
  const lineStart = text.lastIndexOf("\n", pos - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))[0];
}

/** Serialise `value` to sit where the old value was, matching its style. */
function serialise(value, indent, inline) {
  if (inline) {
    return JSON.stringify(value).replace(/","/g, '", "').replace(/":/g, '": ');
  }
  return JSON.stringify(value, null, 2).replace(/\n/g, `\n${indent}`);
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Set `value` at `keys` (array of object keys) in JSON `text`, creating the
 * key at the end of its parent object if missing. Returns the new text.
 */
function setJson(text, keys, value) {
  const tree = scanJson(text);
  let node = tree;
  for (let k = 0; k < keys.length; k++) {
    if (node.type !== "object") throw new Error(`${keys.slice(0, k).join(".")} is not an object`);
    const member = node.members.find((m) => m.key === keys[k]);
    if (!member) {
      // Insert new member at the end of this object.
      const remaining = keys.slice(k + 1).reduceRight((acc, key) => ({ [key]: acc }), value);
      const parentIndent = lineIndent(text, node.end - 1).length
        ? lineIndent(text, node.end - 1)
        : "";
      const indent = node.members.length
        ? lineIndent(text, node.members[0].node.start)
        : `${parentIndent}  `;
      const entry = `"${keys[k]}": ${serialise(remaining, indent, false)}`;
      if (node.members.length) {
        const last = node.members[node.members.length - 1].node;
        return `${text.slice(0, last.end)},\n${indent}${entry}${text.slice(last.end)}`;
      }
      return `${text.slice(0, node.start)}{\n${indent}${entry}\n${parentIndent}}${text.slice(node.end)}`;
    }
    node = member.node;
  }
  const current = JSON.parse(text.slice(node.start, node.end));
  if (JSON.stringify(current) === JSON.stringify(value)) return text;
  const inline = !text.slice(node.start, node.end).includes("\n") && node.type !== "object";
  const replacement = serialise(value, lineIndent(text, node.start), inline);
  return text.slice(0, node.start) + replacement + text.slice(node.end);
}

/** Deep-merge `patch` into the JSON text: only leaves (and arrays) are set. */
function mergeJson(text, patch, prefix = []) {
  for (const [key, val] of Object.entries(patch)) {
    if (key.startsWith("$")) continue;
    const keys = [...prefix, key];
    const existing = getPath(JSON.parse(text), keys);
    if (isPlainObject(val) && isPlainObject(existing)) {
      text = mergeJson(text, val, keys);
    } else {
      text = setJson(text, keys, val);
    }
  }
  return text;
}

function getPath(obj, keys) {
  return keys.reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------
function updateFile(rel, transform) {
  const abs = path.join(root, rel);
  if (!fs.existsSync(abs)) {
    results.problems.push(`${rel}: file not found (upstream may have moved it)`);
    return;
  }
  const before = fs.readFileSync(abs, "utf8");
  const after = transform(before, rel);
  if (after === before) {
    results.ok.push(rel);
    return;
  }
  results.changed.push(rel);
  if (!checkOnly) fs.writeFileSync(abs, after);
}

// ---------------------------------------------------------------------------
// 1. Manifests
// ---------------------------------------------------------------------------
const mf = brand.manifest;
for (const file of mf.files) {
  updateFile(file, (text) => {
    const json = JSON.parse(text);
    if (mf.name) text = setJson(text, ["name"], mf.name);
    if (mf.actionTitle && json.action) text = setJson(text, ["action", "default_title"], mf.actionTitle);
    if (mf.icons) {
      text = setJson(text, ["icons"], mf.icons);
      if (json.action) text = setJson(text, ["action", "default_icon"], mf.icons);
    }
    if (mf.contentCss?.length) {
      // content_scripts is an array; patch each entry's css list in place.
      const tree = scanJson(text);
      const cs = tree.members.find((m) => m.key === "content_scripts");
      if (!cs) {
        results.problems.push(`${file}: no content_scripts entry; content CSS not added`);
      } else {
        // Walk entries back-to-front so earlier spans stay valid.
        for (const entry of [...cs.node.items].reverse()) {
          const css = entry.members.find((m) => m.key === "css");
          if (!css) continue;
          const list = JSON.parse(text.slice(css.node.start, css.node.end));
          const wanted = [...list.filter((c) => !mf.contentCss.includes(c)), ...mf.contentCss];
          if (JSON.stringify(wanted) === JSON.stringify(list)) continue;
          const inline = !text.slice(css.node.start, css.node.end).includes("\n");
          text =
            text.slice(0, css.node.start) +
            serialise(wanted, lineIndent(text, css.node.start), inline) +
            text.slice(css.node.end);
        }
      }
    }
    return text;
  });
}

// ---------------------------------------------------------------------------
// 2. config/branding.json
// ---------------------------------------------------------------------------
updateFile(brand.brandingConfig.file, (text) => mergeJson(text, brand.brandingConfig.merge));

// ---------------------------------------------------------------------------
// 3. Overlay stylesheets: one <link> right before </head>
// ---------------------------------------------------------------------------
for (const { file, href } of brand.stylesheets) {
  updateFile(file, (text, rel) => {
    if (text.includes(`href="${href}"`)) return text;
    const marker = "</head>";
    const at = text.lastIndexOf(marker);
    if (at === -1) {
      results.problems.push(`${rel}: no </head> found; stylesheet not linked`);
      return text;
    }
    const indent = lineIndent(text, at);
    const tag = `  <link rel="stylesheet" href="${href}" data-brand-overlay="${brand.id}" />\n${indent}`;
    return text.slice(0, at) + tag + text.slice(at);
  });
}

// ---------------------------------------------------------------------------
// 4. Literal text replacements
// ---------------------------------------------------------------------------
for (const { file, find, replace } of brand.textReplacements) {
  updateFile(file, (text, rel) => {
    if (text.includes(find)) return text.split(find).join(replace);
    if (!text.includes(replace)) {
      results.problems.push(
        `${rel}: text not found, upstream probably changed it; update brand.json:\n    ${find}`
      );
    }
    return text;
  });
}

// ---------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------
const changed = [...new Set(results.changed)];
const verb = checkOnly ? "needs update" : "updated";
for (const f of changed) console.log(`${verb}: ${f}`);
if (!changed.length) console.log(`Brand overlay "${brand.id}" is fully applied.`);
for (const p of results.problems) console.warn(`WARNING: ${p}`);
if (results.problems.length || (checkOnly && changed.length)) process.exitCode = 1;
