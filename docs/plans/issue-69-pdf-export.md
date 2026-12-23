# Implementation Plan: Issue #69, PDF export (1.5.0)

## Overview

Printable layouts for the valuation list, the shopping list and the inventory
tree. The PDF comes from the browser's print dialog ("Save as PDF"), as for QR
labels. No PDF library.

## Relevant SPEC/ARCHITECTURE Sections

SPEC.md §6.1 (printing approach), new §6.5.

## Approach

One dialog (`public/js/app-print.js`) whose preview is what gets printed.

- Opened from "Export PDF" in the Inventory toolbar, from the bulk toolbar
  with items selected, and from the Markdown export dialog.
- With a selection, exactly the selected chips are exported and there are no
  category checkboxes. Without one, category checkboxes (none checked: all).
  The shopping list takes selected items that are short or expiring, judged on
  the whole item.
- A selected site limits all three lists.
- Valuation: an index of all items, then each item starting on its own page:
  photo, quantity and unit, categories, location(s), price paid, acquired
  date, notes, attachment names, image attachments. No expiry date, target or
  date added. PDF attachments are listed by name only.
- The index refers to item numbers. Browser printing cannot insert page
  numbers into it.

## Test Strategy

Unit tests for the selection and category filter. Manual: print to PDF in
headless Firefox and look at the pages.

## Implementation Steps

- [ ] Filter and entry helpers, shared with the CSV export
- [ ] Dialog, buttons, print CSS
- [ ] CHANGELOG, README, SPEC.md

## Files to Create/Modify

`public/js/app-print.js` (new), `public/js/helpers.js`, `public/js/app.js`,
`public/js/app-inventory-tab.js`, `public/js/app-item-modals.js`,
`public/style.css`, `test/frontend/helpers.test.mjs`, `CHANGELOG.md`,
`README.md`, `SPEC.md`
