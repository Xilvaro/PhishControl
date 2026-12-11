# Veldwerk brand overlay

This fork re-skins upstream [CyberDrain/Check](https://github.com/CyberDrain/Check)
in Veldwerk's house style. The overlay is kept separate from upstream code, so it
can be re-applied after every upstream update.

## How it is organised

| Path | What it is | Touched by upstream? |
| --- | --- | --- |
| `branding/brand.json` | The settings: product and company name, colours, texts, and which upstream files get patched | No |
| `branding/apply-branding.mjs` | Applies `brand.json` to the upstream files (safe to run repeatedly) | No |
| `branding/sync-upstream.mjs` | Merges upstream and re-applies the overlay in one step | No |
| `images/veldwerk/` | Toolbar icons (16–128 px), square mark, wordmark (navy and white) | No |
| `styles/veldwerk/` | Overlay CSS for popup, options, blocked page and content script; bundled Open Sans | No |

`apply-branding.mjs` only makes small edits to upstream files:

- `manifest.json` / `manifest.firefox.json`: name, toolbar title, icons, and an extra content-script stylesheet
- `config/branding.json`: name, colours, logo and texts (only the values change; formatting is kept)
- `popup/popup.html`, `options/options.html`, `blocked.html`: one `<link data-brand-overlay>` before `</head>`, plus the short list of text replacements in `brand.json`

## Updating from upstream

```bash
node branding/sync-upstream.mjs
```

This adds the `upstream` remote if it's missing, fetches `upstream/main` and merges it.
If any of the files listed above conflict, it takes upstream's version and
re-applies the overlay, then commits. Conflicts in any other file stop the script
so you can resolve them by hand.

Use `--branch dev` to merge another upstream branch, or `--no-commit` to review
the merge before committing.

To do the same steps by hand:

```bash
git fetch upstream && git merge upstream/main
# on conflicts in branded files: git checkout --theirs <file>
node branding/apply-branding.mjs
```

If upstream renames or rewrites something the overlay relies on,
`apply-branding.mjs` prints a `WARNING` naming the file and the text it couldn't find,
and exits non-zero. Update the matching entry in `brand.json` and run it again.

`node branding/apply-branding.mjs --check` reports whether the overlay is fully
applied without changing anything. It exits with 1 if it isn't, so it also works in CI.

## Changing the look

- **Colours and names:** edit `branding/brand.json`, then run `node branding/apply-branding.mjs`.
- **Layout, fonts and anything else:** edit the CSS in `styles/veldwerk/`. These
  files load after upstream's CSS, so plain rules override it.
- **Logos and icons:** replace the files in `images/veldwerk/`, keeping the file names.
- **"Verified Microsoft Domain" badge:** the "Checked by <Veldwerk logo>" strip is
  added purely in CSS (`styles/veldwerk/content.css`, `#ms365-valid-badge::after`).
  Upstream's `scripts/content.js` is untouched.

Palette, taken from veldwerk.nl:

| Role | Colour |
| --- | --- |
| Navy (primary brand) | `#003366` |
| Green (call to action) | `#48A546` |
| Red (logo accent and errors) | `#D84848` |
| Light blue (surfaces) | `#EBF5FF` |

Fonts: Veldwerk's headline face *univia-pro* is a licensed Adobe Fonts typeface,
so it isn't bundled. It is used only if it's installed locally; otherwise the
bundled Open Sans is used (SIL OFL 1.1, see `styles/veldwerk/fonts/OFL.txt`).

The "Created by CyberDrain" section on the options page's About tab is left in
place on purpose, to credit the upstream authors (AGPL-3.0).

The Veldwerk name and logos are Veldwerk's trademarks.
