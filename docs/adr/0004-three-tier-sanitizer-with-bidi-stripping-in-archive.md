---
status: accepted
---

# Three-Tier Sanitizer with Unicode Bidi Stripping in Archive Mode

`src/render/sanitize.mjs` provides three explicit **SanitizeTiers** (`transport`, `display`, `archive`), where both transcript exports (Markdown/HTML/JSON) and copy paths (`/copy`, `dsh-trail copy`) use `archive` to preserve `\t` and `\n` while still stripping ECMA-48, dangerous C0/C1, and Unicode Bidi override controls.

## Considered Options

- **Keep single-tier sanitization for `/copy` and only change exports**: Leaves `/copy code` corrupting indentation in Makefiles, Go files, and TSV snippets copied out of the TUI.
- **Disable Bidi stripping in `archive` mode**: Maximizes raw byte fidelity, but re-exposes downstream editors and HTML exports to Trojan-Source visual reordering attacks.

## Consequences

- Makefiles, tabbed code blocks, and TSV content survive `/copy` and exports intact, while ZWJ, VS15/VS16, and combining marks remain untouched and Bidi spoofing stays blocked across all three tiers.
