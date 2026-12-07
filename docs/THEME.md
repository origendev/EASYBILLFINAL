# EasyBILL Jade theme

All brand colours live in one place: the `:root` block at the top of `css/styles.css`.

| Token | Hex | Used for |
|---|---|---|
| `--jade-deep` | #3F542B | Sidebar, mobile menu button, hover on primary buttons |
| `--jade-primary` | #687C3E | Dashboard header, primary buttons (`--accent`), key numbers |
| `--jade-soft` | #A7B58A | Secondary button borders, highlights, bubbles |
| `--jade-light` | #EDF2E6 | Page background, secondary buttons, table headers |
| `--jade-ink` | #263126 | Headings, labels, body text |

Derived: `--jade-pressed` (active state), `--jade-tint` (hover/selected surfaces), `--jade-line` (borders), plus `--jade-*-rgb` triplets for translucent tints.
To re-theme, change those values only. Status colours (`--success`, `--warning`, `--danger`, `--info`) are intentionally separate. Chart series that need distinct hues (orange, amber, teal) are kept distinct on purpose.
