# Implementation Plan: Issue #69, CSV valuation export (1.5.0)

## Overview

A downloadable CSV inventory with prices and acquisition dates, for insurance
claims. PDF and photos are out of scope for 1.5.0.

## Relevant SPEC/ARCHITECTURE Sections

SPEC.md §3 (Item fields), §6 (UI). §6 gets a short entry for the export.

## Approach

Built in the browser from data already loaded, like the Markdown exports: no
new route. `buildValuationCsv(data, options)` in `public/js/helpers.js`, and an
"Export to CSV" button in the Inventory tab toolbar that downloads
`stowage-inventory-<date>.csv`.

Columns: name, categories, site (only with multiple sites on), location path,
quantity, price paid, acquired date, expiry date, notes.

- RFC 4180 quoting, CRLF line ends, UTF-8 with a BOM so Excel reads umlauts.
- Text cells starting with `=`, `+`, `-` or `@` are prefixed with `'` so a
  spreadsheet does not run them as formulas.
- Numbers use a decimal point and no currency symbol.

## Test Strategy

`test/frontend/helpers.test.mjs`: quoting of commas, quotes and newlines,
formula prefixing, split items, missing price, site column. Manual: open the
file in LibreOffice.

## Implementation Steps

- [ ] `buildValuationCsv` and tests
- [ ] Button and download
- [ ] CHANGELOG, README, SPEC.md §6

## Files to Create/Modify

`public/js/helpers.js`, `public/js/app.js`, `public/js/app-inventory-tab.js`,
`test/frontend/helpers.test.mjs`, `CHANGELOG.md`, `README.md`, `SPEC.md`

## Decisions (2026-12-23)

- "Price paid" has no defined unit: export the column as is, no total value.
- One row per item and location.
- Comma separator, decimal point.
- With a site selected, only that site's rows. "All sites" exports everything.
