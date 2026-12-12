# Pitch

`pitch.pdf` is exported from `pitch.html` (10 slides, 1280 × 720). Market
figures come from the DefiLlama public API and the Merkl fee page, both read on
12 December 2026; the scenario figures are assumptions, stated on slide 8.

To export again with Chrome:

```bash
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --no-pdf-header-footer --virtual-time-budget=10000 --print-to-pdf=pitch.pdf "file://$PWD/pitch.html"
```
