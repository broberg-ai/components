# F121 — @broberg/receipt-pdf

Requested by clinic-admin #99064 (its F010.7): clinic-admin builds a `ReceiptDoc` from a Sale and offers `renderReceiptPdf` as an optional hook on the host; the package sends nothing.

## Why a new package
Discovery (21 Dec 2026): `@broberg/pdf` (lens) renders HTML with a real browser and turns a non-slide document into ONE IMAGE of the screen — no searchable text, no A4 page breaks, Playwright on the server. `@broberg/lens-svg` is Cloud Lens' internal vector step. `@broberg/media-transform/pdf` goes PDF → image. Nothing draws a text PDF from data.

## Reuse
- Discovery searched for pdf / receipt / kvittering / faktura: @broberg/pdf, @broberg/lens-svg, @broberg/media-transform (above) — none fits; lens owns @broberg/pdf and a browser-free data renderer is not its job.
- pdf-lib (already the fleet's PDF library inside @broberg/pdf) + @pdf-lib/fontkit for the embedded font.
- Amount format follows D-07a22c («DKK 19,40», separators by locale); time shown in Europe/Copenhagen (D-1994aa).

## Shape
`renderReceiptPdf(doc, { format: "a4" | "80mm", logo?, producer?, creationDate? }) → Promise<Uint8Array>`. Pure: no network, no fs, runs in Node/Bun and the browser. Embedded Liberation Sans (OFL 1.1) so æøå€ are real, selectable text. A4 paginates; 80 mm is one long page. Deterministic with fixed producer + creationDate.

## Stories
- F121.1 — the renderer, tests, README, first release (bootstrap v0.1.0 + Trusted Publisher).