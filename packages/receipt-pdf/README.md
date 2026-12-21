# @broberg/receipt-pdf

A receipt voucher as a **real PDF from data**: A4 (paginated) or an 80 mm till roll, with
selectable, searchable text in an embedded font (Liberation Sans — æøå€ are real text), an
optional PNG/JPEG logo, amounts as «DKK 19,40» by locale and the issue time in
Europe/Copenhagen.

- **Pure.** No browser, no network, no fs. The fonts are bundled, so the same entry runs on the
  server (Node, Bun) and in a browser bundle.
- **Prints your numbers.** The package never adds, rounds or derives an amount — `totalOre`,
  `vatBreakdown`, `lineOre` are printed exactly as given. Your sale logic stays the one source.
- **Deterministic.** The same doc with the same `producer` + `creationDate` gives byte-identical
  output (the creation date defaults to `issuedAt`), so a test can compare bytes.
- **Sends nothing.** It returns bytes; mailing, storing or downloading them is yours.

```ts
import { renderReceiptPdf } from "@broberg/receipt-pdf";

const pdf: Uint8Array = await renderReceiptPdf(
  {
    title: "Kvittering",
    issuer: { name: "Sundhedshuset ApS", address: "Vestergade 1, 8000 Aarhus C", cvr: "12345678" },
    number: "K-2026-0042",
    issuedAt: "2026-12-21T13:30:00Z", // shown as 21. december 2026 kl. 14.30
    customerName: null,
    lines: [{ text: "Massageolie", quantity: 2, unitOre: 1940, discountPct: 0, lineOre: 3880 }],
    discountOre: 0,
    totalOre: 3880,
    vatBreakdown: [{ ratePct: 25, vatOre: 776 }],
    payments: [{ label: "Kort", amountOre: 3880 }],
    changeOre: 0,
    refunds: [],
    footer: "Tak for dit køb.",
    locale: "da-DK", // or "en-GB"
  },
  { format: "a4", logo: pngOrJpegBytes }, // format "80mm" for a till roll
);
```

## Options

| option | default | |
|---|---|---|
| `format` | `"a4"` | `"a4"` flows onto more pages (each later page names the receipt; «Side n af m»); the totals block is never split. `"80mm"` is one page as tall as its content. |
| `logo` | none | PNG or JPEG bytes, scaled to fit 120×40 pt (A4) / 100×30 pt (80 mm). Anything else is refused. |
| `producer` | `"@broberg/receipt-pdf"` | PDF Producer/Creator metadata. |
| `creationDate` | `issuedAt` | PDF creation + modification date. |

Rows that are zero or empty are left out: no customer line when `customerName` is null, no
discount row when `discountOre` is 0, no change row when `changeOre` is 0, no refunds section
when `refunds` is empty.

## Refusals

An invalid doc throws `ReceiptPdfError` **before anything is drawn**, naming the field: unknown
locale or format, empty `lines`, a fractional øre amount, `discountPct` outside 0–100, an
`issuedAt` that is not a date, an issuer without name/address/CVR, a logo that is neither PNG
nor JPEG.

`formatOre(ore, locale)` and `formatIssuedAt(iso, locale)` are exported — the same formatting
the PDF uses, for a web view of the same receipt.

## Fonts

Liberation Sans Regular and Bold, © Google / Red Hat, under the SIL Open Font License 1.1
(`LICENSE-FONTS`), embedded as subsets — only the glyphs a receipt uses travel in the PDF.
