# Implementation Plan: #83 follow-up, site-aware shopping list (1.5.0)

## Overview

With multiple sites enabled and a site selected, the Stock Alerts tab judges
shortages by that site's quantities and targets, but
`buildShoppingListMarkdown` still uses item totals and item targets.

A second defect in the same data: `filterDataBySite` keeps only items with
stock at the site, so an item with a target for the shed and nothing in the
shed is missing from the shed's Stock Alerts tab. The server
(`itemsForSite` in `plugin/stockAlerts.js`) does include it.

## Relevant SPEC/ARCHITECTURE Sections

SPEC.md §2 (site rules), §11 (per-site targets); ARCHITECTURE.md §2.6.

## Approach

Frontend only. Add `atSite(items, site)` to `public/js/helpers.js`, mirroring
`itemsForSite`: every item with stock at the site or a target for it, with
the shopping list swaps in the site's quantity and target. Both
the Stock Alerts tab and the shopping list use it. With no site it returns the
items unchanged, so behaviour with the option off does not change.

With a site selected the list gets a `Site: <name>` line under the heading. An expiring item counts
as 0 in stock, as today, and appears on a site's list if it has stock there or
a target there. Expiry dates stay per item.

## Test Strategy

`test/frontend/helpers.test.mjs`: site quantities and targets on the list; a
target with no stock; the vessel site falling back to the item target; a split
item; no site selected gives today's output. Manual: both tabs in a browser
with two sites.

## Implementation Steps

- [ ] `atSite` and its tests
- [ ] Stock Alerts tab uses it (quantity editor still edits the real item)
- [ ] Shopping list and category options use it
- [ ] CHANGELOG, README

## Files to Create/Modify

`public/js/helpers.js`, `public/js/app.js`, `public/js/app-stock-alerts-tab.js`,
`test/frontend/helpers.test.mjs`, `CHANGELOG.md`, `README.md`

## Decisions (2026-12-23)

- Site selected: the export covers that site only.
- "All sites" with two or more sites: one section per site, vessel first, then
  shops inside it. Each site is judged by its own quantities and targets, the
  same rule as `itemsForSite`. So an item with all its stock in the shed and
  no shed target is on no site's list, even when its total is below the item
  target.
- An expiring item is listed on every site that holds it or has a target for it.
