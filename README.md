# InteractiveSMT

Open Gerber files and a pick-and-place file, then step through the parts one at a time while you hand-assemble a PCB. The current part is ringed on the board with crosshair lines, so you can find its spot fast.

No install, no build, no server. Open `index.html` in Chrome, Edge or Firefox. Everything runs locally and no file leaves your machine.

## Use

1. Drop your files anywhere on the page, or press **Open files**. You can load many at once, including the fab `.zip`.
   - **Gerber**: RS-274X copper, silk, mask, paste and outline layers. Layers are identified from X2 attributes or file names (KiCad, JLCPCB, Altium, Eagle naming). You can override the type per layer.
   - **Drill**: Excellon `.drl` / `.xln`.
   - **Pick-and-place**: KiCad `.pos` (ascii or csv), JLCPCB CPL, Altium, or any CSV/TSV with a header row. mm, mil and inch values are understood.
   - **BOM** (optional): CSV or `.xlsx` with a Designator/Reference column and a supplier part column (`Supplier Part`, `LCSC Part #`, `Mouser Part Number`...). Grouped designators (`C4,C5`, `R1-R5`) are expanded. Each part then shows its supplier part number (click it to copy), and part groups are formed per supplier part, so one group is one reel. Load it before or after the placement file.
2. Check the **Alignment** panel. Auto-align runs when both pads and parts are loaded. It tries Y-flipped and offset placement files. Use **Auto-align**, the offset fields and **Flip placement Y** if it looks off.
3. Pick a part group (for example every 10k 0603), then press **Space** after placing each part. Progress is stored in the browser and restored when you load the same placement file again.

| Key | Action |
| --- | --- |
| `Space` / `Enter` | Mark placed, go to next part |
| `←` `→` | Previous / next part in group |
| `↑` `↓` | Previous / next group |
| `U` / `Backspace` | Undo last placed |
| `S` | View top / bottom (bottom is mirrored, as if you flipped the board) |
| `F` / `Z` | Fit board / zoom to selected part |

On the board, red is the part's X axis and green its Y axis at the rotation in the file. Click any marker to select that part.

## Known limits

- Gerber step-and-repeat (`SR`), aperture blocks (`AB`) and aperture mirror/rotate/scale (`LM/LR/LS`) are not rendered. A warning appears next to the layer.
- Negative-polarity layers (`TF.FilePolarity,Negative`) are not inverted.
- Part footprints are not drawn. Parts are marked by their placement origin, and the pads come from the Gerber layers.
- Unzipping needs a browser with `DecompressionStream` (any current Chrome, Edge, Firefox or Safari).

## Development

```
node test/run.js     # parser and auto-align tests (no dependencies)
```

Files: `js/gerber.js` (Gerber + Excellon + layer detection), `js/pnp.js` (placement files), `js/bom.js` (BOM), `js/align.js` (auto-align), `js/zip.js`, `js/app.js` (UI). `test/fixture-board.js` generates a small test board.
