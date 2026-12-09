# Design reference

The landing page and app shell follow the *style* of a 45-second screen recording of
a third-party marketing site (not affiliated with this project). Only the visual
language is reproduced: no logo, brand name, copy, imagery or other asset from that
site is used, and none of its frames are committed.

## Frames are local only

Frames sampled from the recording live in this folder as `fNNN25.jpg` (the frame at
second `NNN` + 0.25 s) plus contact sheets. They are third-party material, so
`.gitignore` excludes every image and video here; only this README is tracked. Any
extractor works, for example:

```bash
ffmpeg -ss 0.25 -i reference.mp4 -vf fps=1 -start_number 0 -q:v 3 f%03d25.jpg
```

## Visual language taken from the recording

- Near-black navy background, electric-blue glow, white-hot highlights.
- Frosted-glass cards with thin light borders; glowing pill buttons.
- Neo-grotesque sans headlines with exactly one italic serif accent word.
- Chrome on every page: top nav, bracketed segmented scroll meter with a percentage
  on the left, a small icon rail on the right, a "Scroll down" hint bottom-right.
- One fixed 3D canvas behind scroll-pinned sections.

## Tokens (re-sampled from the frames)

All colours live in `frontend/src/styles/tokens.css`; the WebGL scenes read the same
CSS variables at runtime (`frontend/src/lib/tokens.ts`).

| Token | Value | Sampled from |
|---|---|---|
| `--color-ink-900` / `--color-ink-850` | `#000312` / `#010720` | page background, dark corners |
| `--color-navy-700` | `#0a1552` | lit background centre |
| `--color-indigo-600` | `#190b84` | sparse mosaic tiles |
| `--color-blue-700` / `--color-blue-300` | `#1f3fff` / `#4f8bff` | buttons, cube faces |
| `--color-glow-300` / `--color-glow-100` | `#6fb7ff` / `#bfefff` | rims, bloom, accents |
| `--color-text` | `#f4f7ff` | headline text |

Fonts (free, Google Fonts via `next/font`): **Inter Tight** for the neo-grotesque
sans, **Instrument Serif** italic for the single accent word per headline.

## Scene map (recording time -> FedErase section)

| Recording | FedErase scene |
|---|---|
| 0-3 s | a) Hero: glass cubes drift in and assemble into one cube |
| 3-6 s | b) Three glass cards (Train together / Track contributions / Unlearn on request) |
| 6-11 s | c) Cube condenses, enlarges, splits into a row; mission text |
| 12-19 s | d) Light arcs, four-point star, white flash, warp tunnel; "How it works" |
| 27-32 s | e) Isometric cube grid with a bright centre cube (labelled decorative) |
| 32-37 s | f) Mosaic tiles, then the honesty statement |
| 37-42 s | g) Dotted globe with the real request-access form |
| 42-45 s | h) Footer with a live `GET /health` badge |

The recording's 20-27 s product-terminal segment has no counterpart: FedErase shows
its real dashboard only behind sign-in, never as a mock.

## Known differences

Kept honest and current in the Prompt 5 acceptance notes (README, "Frontend"):
the enlarged cube is a lit rounded cube rather than a flat translucent diamond; the
grid reads paler than the recording's deep blue; the right rail holds two real
actions (request access, back to top) instead of social icons, because no such
accounts exist; the nav's "Sign up" became "Request access" (there is no public
sign-up).
