---
paths:
  - "docs/images/*.svg"
---

# Diagrams

- Valid XML (no `--` in comments), or GitHub and image viewers show nothing. Inlined via `?raw` so they follow the theme: colors only from `--vp-c-*` with fallbacks; keep the dark-mode and forced-colors blocks.
- `<style>` as a direct child of `<svg>`, rules in a prelude-less `@scope { }`: scopes to the SVG, so no root class or class prefixes. IDs are page-global, so prefix them (e.g. `dh-arrowhead`).
- Root `role="img"` + `<title>` as first element: the only text alternative (inlined, no `alt`). Say what the diagram means, not its boxes.
- Grid: canvas 720, inset 4; heads y=16, content y=36; gaps and padding 8/12/24; radii 12, 8 when nested or under 48 high; fonts 11/13/15/17. Header of 1 line: title +20, content from +40; 2 lines (also 48px cards): +14/+34, content from +48; title only: centered. Lines 16 apart. File-specific numbers in each file's line-2 comment.
- Same class names in every file. Text on a brand tint is text-1 (`.on-hub`).
- Dashed = open-ended set or not stored. Brand tint = what DataHub owns or the concept shown. Arrow = who calls whom, pointing at the service; line with dots = relation.
