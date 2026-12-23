// Pure data-layer helpers operating on a snapshot shaped like
// { locations, items, categories, floorplans }. No DOM access here, so
// these are easy to reason about and reuse across components.

// Every section the item detail page can show, in the default order —
// also the fallback when config.detailPageSections is missing/invalid.
export var DETAIL_PAGE_SECTIONS = ['placements', 'floorplan', 'history', 'properties', 'attachments'];

// Turns the detailPageSections config value into the actual ordered list
// of sections to render, dropping anything not in DETAIL_PAGE_SECTIONS
// (defensive against a stale/hand-edited config value) without silently
// re-adding a section the user deliberately removed.
export function resolveDetailPageSections(sections) {
  if (!Array.isArray(sections)) return DETAIL_PAGE_SECTIONS.slice();
  return sections.filter(function (s) { return DETAIL_PAGE_SECTIONS.indexOf(s) !== -1; });
}

export function childLocations(data, parentId) {
  return data.locations.filter(function (l) {
    return (l.parent_id || null) === (parentId || null);
  });
}

export function itemsIn(data, locationId) {
  return data.items.filter(function (i) {
    return (i.location_id || null) === (locationId || null);
  });
}

export function formatBytes(bytes) {
  if (bytes == null) return '';
  if (bytes < 1024) return bytes + ' B';
  var units = ['KB', 'MB', 'GB', 'TB'];
  var value = bytes;
  var unitIndex = -1;
  do {
    value /= 1024;
    unitIndex++;
  } while (value >= 1024 && unitIndex < units.length - 1);
  return value.toFixed(value < 10 ? 1 : 0) + ' ' + units[unitIndex];
}

export function isSplit(item) {
  return !!(item.placements && item.placements.length > 0);
}

// For a split item with a default_location_id that matches one of its
// current placements, returns that placement ({ id, location_id,
// location_name, quantity }); otherwise null (including for a plain item,
// or a split item with no default set, or a default that's gone stale --
// the backend already clears default_location_id whenever that happens,
// but this stays defensive in case the frontend has a moment-stale copy).
export function defaultPlacementFor(item) {
  if (!isSplit(item) || !item.default_location_id) return null;
  return item.placements.find(function (p) { return p.location_id === item.default_location_id; }) || null;
}

// For the Overview tab's Touch view "dynamic +/- scale" option: a bigger
// on-hand quantity gets bigger quick-adjust steps, so nudging a 7450g bag
// of flour doesn't take a thousand taps. Returns a "fine" step
// (10^(digits-2)) and a "coarse" step (10^(digits-1)), each floored at 1,
// based on the number of digits in the quantity - not on its trailing
// zeros, so a step never balloons just because a number happens to be
// round (5000 and 5001 get the same steps; contrast with rounding to the
// first significant digit, which would make 5000's step 1000x bigger than
// 5001's for no meaningful reason). For single-digit quantities fine and
// coarse are equal (both 1) - callers should collapse to one +/- pair
// rather than showing four identical buttons.
// e.g. 0-9 -> {fine: 1, coarse: 1}; 100-999 -> {fine: 10, coarse: 100};
// 1000-9999 -> {fine: 100, coarse: 1000}.
export function quantityStepsFor(value) {
  var whole = Math.floor(Math.abs(value || 0));
  var digits = whole === 0 ? 1 : String(whole).length;
  return {
    fine: digits <= 2 ? 1 : Math.pow(10, digits - 2),
    coarse: digits <= 1 ? 1 : Math.pow(10, digits - 1)
  };
}

// Like itemsIn, but also surfaces split items: for each of an item's
// placements that matches this location, returns a "chip view" — a shallow
// copy of the item with actual_quantity replaced by that placement's
// quantity and a placementId set, so components can render one row per
// placement without needing to know about splitting themselves. Normal
// (unsplit) items come through unchanged, with placementId: null.
export function resolvedItemsIn(data, locationId) {
  var result = [];
  data.items.forEach(function (item) {
    if (isSplit(item)) {
      item.placements.forEach(function (p) {
        if ((p.location_id || null) === (locationId || null)) {
          var view = Object.assign({}, item, { actual_quantity: p.quantity, placementId: p.id });
          result.push(view);
        }
      });
    } else if ((item.location_id || null) === (locationId || null)) {
      result.push(Object.assign({ placementId: null }, item));
    }
  });
  return result;
}

export function descendantIds(data, locationId) {
  var direct = childLocations(data, locationId).map(function (l) { return l.id; });
  var all = direct.slice();
  direct.forEach(function (id) {
    all = all.concat(descendantIds(data, id));
  });
  return all;
}

// Counts, for the collapsed view of a top-level storage space: how many
// nested storage spaces and containers it contains (at any depth), and how
// many distinct items live anywhere in that subtree (including a split
// item with only some of its placements inside the subtree — counted once,
// not once per placement).
export function subtreeSummary(data, locationId) {
  var nestedIds = descendantIds(data, locationId);
  var idSet = new Set(nestedIds);
  idSet.add(locationId);

  var spaces = 0, containers = 0;
  nestedIds.forEach(function (id) {
    var loc = data.locations.find(function (l) { return l.id === id; });
    if (!loc) return;
    if (loc.type === 'storage_space') spaces++;
    else containers++;
  });

  var itemIds = new Set();
  data.items.forEach(function (item) {
    if (isSplit(item)) {
      var inSubtree = item.placements.some(function (p) { return idSet.has(p.location_id); });
      if (inSubtree) itemIds.add(item.id);
    } else if (item.location_id && idSet.has(item.location_id)) {
      itemIds.add(item.id);
    }
  });

  return { spaces: spaces, containers: containers, items: itemIds.size };
}

export function pathToRoot(data, locationId) {
  var names = [];
  var current = data.locations.find(function (l) { return l.id === locationId; });
  while (current) {
    names.unshift(current.name);
    current = current.parent_id ? data.locations.find(function (l) { return l.id === current.parent_id; }) : null;
  }
  return names.join(' \u2192 ');
}

// The ids from the root down to (and including) locationId \u2014 the nodes
// that must be expanded for locationId to actually be visible in a
// collapsible tree. Empty array if locationId doesn't exist.
export function ancestorIds(data, locationId) {
  var ids = [];
  var current = data.locations.find(function (l) { return l.id === locationId; });
  while (current) {
    ids.unshift(current.id);
    current = current.parent_id ? data.locations.find(function (l) { return l.id === current.parent_id; }) : null;
  }
  return ids;
}

export function locationHasAnyItems(data, locId) {
  if (resolvedItemsIn(data, locId).length > 0) return true;
  return childLocations(data, locId).some(function (child) {
    return locationHasAnyItems(data, child.id);
  });
}

// Walks up from locationId to the nearest floorplan-mapped storage-space
// ancestor (inclusive) — mirrors the backend's locateFrom walk
// (plugin/routes/items.js) so the frontend can resolve floorplan targets
// without making a request first. Returns { floorplanId, svgElementId },
// or null if nothing in the chain is mapped.
function resolveFloorplanTarget(data, locationId) {
  var current = locationId ? data.locations.find(function (l) { return l.id === locationId; }) : null;
  while (current) {
    if (current.type === 'storage_space' && current.floorplan_id && current.svg_element_id) {
      return { floorplanId: current.floorplan_id, svgElementId: current.svg_element_id };
    }
    current = current.parent_id ? data.locations.find(function (l) { return l.id === current.parent_id; }) : null;
  }
  return null;
}

// True if locationId, or any storage-space ancestor of it, is mapped to a
// floorplan SVG element.
export function locationHasFloorplanMapping(data, locationId) {
  return !!resolveFloorplanTarget(data, locationId);
}

// The floorplan target(s) an item resolves to — one entry per placement
// for a split item (skipping unmapped ones), or a single-entry/empty
// array for a plain item. Used by the item detail page's Floorplan
// section to render+blink every match without a round trip to
// GET /items/:id/locate.
export function itemFloorplanTargets(data, item) {
  if (isSplit(item)) {
    return item.placements
      .map(function (p) { return resolveFloorplanTarget(data, p.location_id); })
      .filter(Boolean);
  }
  var target = resolveFloorplanTarget(data, item.location_id);
  return target ? [target] : [];
}

// True if an item (or, for a split item, any of its placements) resolves
// to a floorplan-mapped storage space — used to decide whether the item
// detail page's "Locate on floorplan" button should show.
export function itemHasFloorplanMapping(data, item) {
  return itemFloorplanTargets(data, item).length > 0;
}

// Case-insensitive name/notes match, the same rule SearchBox's dropdown
// results already use. Used both there and by the live-filter helper
// below, so the two behaviors can't drift apart.
export function itemMatchesQuery(item, q) {
  if (!q) return true;
  var needle = q.toLowerCase();
  if (item.name.toLowerCase().indexOf(needle) !== -1) return true;
  return !!(item.notes && item.notes.toLowerCase().indexOf(needle) !== -1);
}

// For live-filtering the Inventory tree and Overview rows (SPEC.md §6.3).
// A location "matches" either directly (its own name matches) or by
// containing a match (a descendant item or location matches) — a direct
// location match reveals its whole subtree, the same as browsing to it
// normally would, not just the path down to it. Returns the set of item
// ids to show and the set of location ids that must stay visible/expanded
// to keep every match reachable. An empty/falsy query returns null for
// both sets, meaning "show everything" — callers should treat null as
// "don't filter" rather than "filter to nothing".
export function filterQuery(data, query) {
  var q = (query || '').trim();
  if (!q) return { itemIds: null, locationIds: null };

  var itemIds = new Set();
  var locationIds = new Set();
  // Locations whose whole subtree is "inside a match" (a direct name
  // match) — distinct from locationIds, which just tracks which nodes
  // must stay visible/expanded. Using locationIds itself for this would
  // wrongly pull in unrelated siblings: reveal()ing the ancestor chain of
  // one matching item also adds that item's own location to locationIds,
  // which must NOT be read as "everything in this location is revealed".
  var revealedSubtreeIds = new Set();

  function reveal(locationId) {
    ancestorIds(data, locationId).forEach(function (id) { locationIds.add(id); });
  }
  function revealSubtree(locationId) {
    revealedSubtreeIds.add(locationId);
    descendantIds(data, locationId).forEach(function (id) { revealedSubtreeIds.add(id); });
    locationIds.add(locationId);
    descendantIds(data, locationId).forEach(function (id) { locationIds.add(id); });
  }

  data.locations.forEach(function (loc) {
    if (loc.name.toLowerCase().indexOf(q.toLowerCase()) === -1) return;
    reveal(loc.id);
    revealSubtree(loc.id);
  });

  data.items.forEach(function (item) {
    var matchedByName = itemMatchesQuery(item, q);
    if (isSplit(item)) {
      item.placements.forEach(function (p) {
        if (matchedByName || (p.location_id && revealedSubtreeIds.has(p.location_id))) {
          itemIds.add(item.id);
          if (p.location_id) reveal(p.location_id);
        }
      });
    } else if (matchedByName || (item.location_id && revealedSubtreeIds.has(item.location_id))) {
      itemIds.add(item.id);
      if (item.location_id) reveal(item.location_id);
    }
  });

  return { itemIds: itemIds, locationIds: locationIds };
}

// Whether the empty photo-frame placeholder should be shown for a photo-less
// item: only if at least one item anywhere in the inventory has a photo. If
// nobody's using photos at all, the frames just add visual clutter (issue
// #50); but once even a single item has one, the empty frame on the rest is
// useful as an affordance ("you could add a photo here too").
export function anyItemHasPhoto(items) {
  return items.some(function (item) { return !!item.thumbnail; });
}

export function isUnderstocked(item) {
  return item.target_quantity !== null && item.target_quantity !== undefined &&
    item.actual_quantity < item.target_quantity;
}

// ---------- sites (#83) ----------

// Restricts locations and items to one site; null/undefined means all
// sites and returns `data` unchanged. An item is in a site when the server
// reports stock there (item.site_quantities), a location when its
// effective site_id matches. Everything else on `data` passes through.
export function filterDataBySite(data, siteId) {
  if (!siteId) return data;
  return Object.assign({}, data, {
    locations: data.locations.filter(function (l) { return l.site_id === siteId; }),
    items: data.items.filter(function (item) {
      return (item.site_quantities || []).some(function (q) { return q.site_id === siteId; });
    })
  });
}

export function siteQuantity(item, siteId) {
  var entry = (item.site_quantities || []).find(function (q) { return q.site_id === siteId; });
  return entry ? entry.quantity : 0;
}

// The restock target that applies at a site: its own item_site_targets row
// if there is one, else the item-level target on the vessel site only.
export function siteTarget(item, site) {
  var own = (item.site_targets || []).find(function (t) { return t.site_id === site.id; });
  if (own) return own.target_quantity;
  return site.is_vessel ? item.target_quantity : null;
}

// Understocked within a single site, or (no site) across the whole item,
// matching how the server evaluates the vessel site for notifications.
export function isUnderstockedAt(item, site) {
  if (!site) return isUnderstocked(item);
  var target = siteTarget(item, site);
  return target !== null && target !== undefined && siteQuantity(item, site.id) < target;
}

// Items a site has to do with: stock held there, or a target for it. Matches
// itemsForSite in plugin/stockAlerts.js.
export function atSite(items, site) {
  if (!site) return items;
  return items.filter(function (item) {
    return (item.site_quantities || []).some(function (q) { return q.site_id === site.id; }) ||
      (item.site_targets || []).some(function (t) { return t.site_id === site.id; });
  });
}

export var EXPIRING_WINDOW_DAYS = 14;

// Whole-days difference between today (local midnight) and a "YYYY-MM-DD"
// date string, parsed as local midnight too (avoids the classic off-by-one
// bug from parsing a bare date string as UTC).
export function daysUntil(dateStr) {
  var today = new Date();
  today.setHours(0, 0, 0, 0);
  var target = new Date(dateStr + 'T00:00:00');
  return Math.round((target - today) / (1000 * 60 * 60 * 24));
}

export function expiringStatusText(days) {
  if (days < 0) return 'Expired ' + Math.abs(days) + (Math.abs(days) === 1 ? ' day' : ' days') + ' ago';
  if (days === 0) return 'Expires today';
  return 'Expires in ' + days + (days === 1 ? ' day' : ' days');
}

export function isExpiringSoon(item) {
  return !!item.expires_at && daysUntil(item.expires_at) <= EXPIRING_WINDOW_DAYS;
}

// Turns an SVG element id like "area-navtable" into a readable default
// name: "Navtable".
export function deriveNameFromSvgElementId(svgElementId) {
  return svgElementId
    .replace(/^area[-_]?/i, '')
    .replace(/[-_]+/g, ' ')
    .trim()
    .replace(/\w\S*/g, function (w) { return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(); });
}

// ---------- markdown export builders ----------

// `view` is a resolvedItemsIn() entry: for a split item, its actual_quantity
// is already overridden to just this placement's share. The bold/understocked
// decision is still based on the item's overall total vs. target though,
// since a single placement being small doesn't mean the item as a whole is
// short on stock.
function itemMarkdownLine(view) {
  var isSplitView = view.placementId !== undefined && view.placementId !== null;
  var totalQuantity = isSplitView
    ? view.placements.reduce(function (sum, p) { return sum + p.quantity; }, 0)
    : view.actual_quantity;
  var understocked = view.target_quantity !== null && view.target_quantity !== undefined && totalQuantity < view.target_quantity;
  var qtyPart = '\u00d7' + view.actual_quantity;
  if (view.target_quantity !== null && view.target_quantity !== undefined) {
    qtyPart += ' (target ' + view.target_quantity + ')';
  }
  if (isSplitView) {
    qtyPart += ' (split item, ' + view.placements.length + ' locations)';
  }
  if (understocked) qtyPart = '**' + qtyPart + '**';
  return '- ' + view.name + ' \u2014 ' + qtyPart;
}

export function buildInventoryMarkdown(data, include) {
  var lines = [];

  function chipsIn(locationId) {
    return resolvedItemsIn(data, locationId).filter(function (view) {
      return !include || include(view, view.placementId, locationId);
    });
  }

  function hasChips(loc) {
    return chipsIn(loc.id).length > 0 || childLocations(data, loc.id).some(hasChips);
  }

  function renderLocation(loc, depth) {
    if (include && !hasChips(loc)) return;
    var headingLevel = Math.min(depth, 6);
    var marker = loc.type === 'container' ? 'C' : 'S';
    lines.push('#'.repeat(headingLevel) + ' ' + loc.name + ' *' + marker + '*');
    lines.push('');
    var items = chipsIn(loc.id);
    items.forEach(function (item) { lines.push(itemMarkdownLine(item)); });
    if (items.length) lines.push('');
    childLocations(data, loc.id).forEach(function (child) { renderLocation(child, depth + 1); });
  }

  var topLevel = childLocations(data, null).filter(function (l) { return l.type === 'storage_space'; });
  topLevel.forEach(function (loc) { renderLocation(loc, 1); });

  var orphanedContainers = childLocations(data, null).filter(function (l) { return l.type === 'container'; });
  var unassignedItems = chipsIn(null);
  if (include) orphanedContainers = orphanedContainers.filter(hasChips);
  if (orphanedContainers.length || unassignedItems.length) {
    lines.push('# Not Stored');
    lines.push('');
    orphanedContainers.forEach(function (loc) { renderLocation(loc, 2); });
    unassignedItems.forEach(function (item) { lines.push(itemMarkdownLine(item)); });
    if (unassignedItems.length) lines.push('');
  }

  return lines.join('\n').trim() + '\n';
}

export function extractSourceFromNotes(notes) {
  if (!notes) return null;
  var match = notes.match(/^\s*source:\s*(.+)$/im);
  return match ? match[1].trim() : null;
}

function categorySortKey(item) {
  var names = (item.categories || []).map(function (c) { return c.name; }).sort(function (a, b) { return a.localeCompare(b); });
  return names.length ? names[0].toLowerCase() : '\uffff';
}

function shoppingListItems(data, site) {
  // Expiring items go on the list even if they're otherwise fully
  // stocked — soon they won't be, so they need replacing. For the
  // purposes of this list they're treated as if 0 were on hand, so the
  // amount to buy is the full target (falling back to whatever's on
  // hand today if there's no target set to size the replacement by).
  var items = !site ? data.items : atSite(data.items, site).map(function (item) {
    return Object.assign({}, item, { actual_quantity: siteQuantity(item, site.id), target_quantity: siteTarget(item, site) });
  });
  var understockedItems = items.filter(isUnderstocked);
  var expiringItems = items.filter(isExpiringSoon);
  var byId = new Map();
  understockedItems.forEach(function (item) { byId.set(item.id, item); });
  expiringItems.forEach(function (item) { byId.set(item.id, item); });
  return Array.from(byId.values());
}

// One section for the selected site; with none selected and two or more
// sites, one per site (vessel first); otherwise the whole inventory.
function shoppingSections(data, options) {
  var site = options && options.site;
  var sites = (options && options.sites) || [];
  var chosen = site ? [site] : sites.length > 1 ? sites.slice().sort(function (a, b) {
    return b.is_vessel - a.is_vessel || a.name.localeCompare(b.name);
  }) : [null];
  return chosen.map(function (s) { return { site: s, items: shoppingListItems(data, s) }; });
}

// Categories that occur on the shopping list, for the export filter.
// The id '' stands for items without a category.
export function shoppingListCategories(data, options) {
  return categoriesOf([].concat.apply([], shoppingSections(data, options).map(function (section) { return section.items; })));
}

export function categoriesOf(items) {
  var names = new Map();
  var uncategorized = false;
  items.forEach(function (item) {
    if (!item.categories || !item.categories.length) uncategorized = true;
    else item.categories.forEach(function (c) { names.set(c.id, c.name); });
  });
  var list = Array.from(names, function (entry) { return { id: entry[0], name: entry[1] }; })
    .sort(function (a, b) { return a.name.localeCompare(b.name); });
  if (uncategorized) list.push({ id: '', name: 'Uncategorized' });
  return list;
}

function inCategories(item, wanted) {
  if (!item.categories || !item.categories.length) return wanted.has('');
  return item.categories.some(function (c) { return wanted.has(c.id); });
}

// Which chips (an item, or one placement of a split item) go into an export.
// keys are the Inventory tab's selection keys and take precedence over
// categoryIds; site limits to chips stored there.
export function exportFilter(data, options) {
  var keys = options.keys;
  var wanted = options.categoryIds && options.categoryIds.length ? new Set(options.categoryIds) : null;
  var site = options.site;
  var vessel = (options.sites || []).find(function (s) { return s.is_vessel; });
  var locations = new Map(data.locations.map(function (l) { return [l.id, l]; }));
  return function (item, placementId, locationId) {
    if (site) {
      var location = locations.get(locationId);
      if (((location && location.site_id) || (vessel && vessel.id)) !== site.id) return false;
    }
    if (keys) return keys.has(item.id + ':' + (placementId || ''));
    return !wanted || inCategories(item, wanted);
  };
}

// Items with the places (location and quantity) that pass include, by name.
export function exportEntries(data, include, sites) {
  var vessel = (sites || []).find(function (s) { return s.is_vessel; });
  var locations = new Map(data.locations.map(function (l) { return [l.id, l]; }));
  var entries = [];
  data.items.forEach(function (item) {
    var all = isSplit(item)
      ? item.placements.map(function (p) { return { id: p.id, locationId: p.location_id, quantity: p.quantity }; })
      : [{ id: null, locationId: item.location_id, quantity: item.actual_quantity }];
    var places = all.filter(function (p) { return !include || include(item, p.id, p.locationId); }).map(function (p) {
      var location = locations.get(p.locationId);
      var siteId = (location && location.site_id) || (vessel && vessel.id);
      var site = (sites || []).find(function (s) { return s.id === siteId; });
      return { path: location ? pathToRoot(data, location.id) : '', site: site ? site.name : '', quantity: p.quantity };
    });
    if (places.length) entries.push({ item: item, places: places });
  });
  return entries.sort(function (a, b) { return a.item.name.localeCompare(b.item.name); });
}

// Shop headings and item lines for one section.
function pushShopGroups(lines, shoppingItems, level) {
  var groups = new Map();
  shoppingItems.forEach(function (item) {
    var shop = extractSourceFromNotes(item.notes);
    var key = shop || null;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  });

  var shopNames = Array.from(groups.keys()).filter(function (k) { return k !== null; }).sort(function (a, b) { return a.localeCompare(b); });
  var orderedKeys = groups.has(null) ? shopNames.concat([null]) : shopNames;

  orderedKeys.forEach(function (key) {
    lines.push(level + ' ' + (key === null ? 'No Shop Specified' : key));
    lines.push('');
    var items = groups.get(key).slice().sort(function (a, b) {
      return categorySortKey(a).localeCompare(categorySortKey(b)) || a.name.localeCompare(b.name);
    });
    items.forEach(function (item) {
      var expiring = isExpiringSoon(item);
      var hasTarget = item.target_quantity !== null && item.target_quantity !== undefined;
      var onHand = expiring ? 0 : item.actual_quantity;
      var needed = hasTarget ? (item.target_quantity - onHand) : item.actual_quantity;
      var line = '- ' + item.name + ' \u2014 need ' + needed;
      if (expiring) line += ' (expires ' + item.expires_at + ')';
      lines.push(line);
    });
    lines.push('');
  });
}

// categoryIds limits the list to items in any of those categories; empty or
// omitted means all items. options: { site, sites }, see shoppingSections.
export function buildShoppingListMarkdown(data, categoryIds, options) {
  var sections = shoppingSections(data, options);
  var lines = ['# Shopping List', ''];
  if (options && options.site) lines.push('Site: ' + options.site.name, '');

  if (categoryIds && categoryIds.length) {
    var wanted = new Set(categoryIds);
    var selected = shoppingListCategories(data, options).filter(function (c) { return wanted.has(c.id); });
    sections.forEach(function (section) {
      section.items = section.items.filter(function (item) { return inCategories(item, wanted); });
    });
    if (selected.length) lines.push('Categories: ' + selected.map(function (c) { return c.name; }).join(', '), '');
  }

  var filled = sections.filter(function (section) { return section.items.length; });
  if (!filled.length) {
    lines.push('Nothing needed right now.');
  } else if (sections.length > 1) {
    filled.forEach(function (section) {
      lines.push('## ' + section.site.name, '');
      pushShopGroups(lines, section.items, '###');
    });
  } else {
    pushShopGroups(lines, filled[0].items, '##');
  }

  return lines.join('\n').trim() + '\n';
}

// Text cells that start like a formula get a leading quote, so a spreadsheet
// shows them instead of running them.
function csvCell(value) {
  if (value === null || value === undefined) return '';
  var text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
  return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

// One row per item and location. sites is empty while multiple sites is off;
// site limits the rows to that site.
export function buildValuationCsv(data, options) {
  var sites = (options && options.sites) || [];
  var include = exportFilter(data, { site: options && options.site, sites: sites });
  var rows = [];
  exportEntries(data, include, sites).forEach(function (entry) {
    var item = entry.item;
    entry.places.slice().sort(function (a, b) { return a.path.localeCompare(b.path); }).forEach(function (place) {
      rows.push([
        item.name,
        (item.categories || []).map(function (c) { return c.name; }).sort().join('; ')
      ].concat(sites.length ? [place.site] : [], [
        place.path,
        place.quantity,
        item.price_paid === null || item.price_paid === undefined ? '' : item.price_paid.toFixed(2),
        item.acquired_date,
        item.expires_at,
        item.notes
      ]));
    });
  });

  var header = ['Name', 'Categories'].concat(sites.length ? ['Site'] : [],
    ['Location', 'Quantity', 'Price paid', 'Acquired', 'Expires', 'Notes']);
  return [header].concat(rows)
    .map(function (cells) { return cells.map(csvCell).join(','); })
    .join('\r\n') + '\r\n';
}

// Promise.allSettled needs Chrome 76; the MFD target is Chromium 69.
export function settleAll (promises) {
  return Promise.all(promises.map(function (p) {
    return Promise.resolve(p).then(
      function (value) { return { status: 'fulfilled', value: value } },
      function (reason) { return { status: 'rejected', reason: reason } }
    )
  }))
}

// Runs taskFn(item) for every item and resolves to {status,value|reason}
// results in input order. Items sharing a keyFn(item) run one after another;
// different keys run in parallel, at most `limit` keys in flight at once.
export function settleLimited (items, keyFn, taskFn, limit) {
  var results = new Array(items.length)
  var groups = []
  var byKey = {}
  items.forEach(function (item, index) {
    var key = String(keyFn(item, index))
    if (!Object.prototype.hasOwnProperty.call(byKey, key)) {
      byKey[key] = []
      groups.push(byKey[key])
    }
    byKey[key].push(index)
  })
  function runGroup (indexes) {
    return indexes.reduce(function (chain, index) {
      return chain.then(function () {
        var p
        try { p = Promise.resolve(taskFn(items[index], index)) } catch (e) { p = Promise.reject(e) }
        return p.then(
          function (value) { results[index] = { status: 'fulfilled', value: value } },
          function (reason) { results[index] = { status: 'rejected', reason: reason } }
        )
      })
    }, Promise.resolve())
  }
  var next = 0
  function worker () {
    if (next >= groups.length) return Promise.resolve()
    return runGroup(groups[next++]).then(worker)
  }
  var workers = []
  var count = Math.min(Math.max(1, limit || 1), groups.length)
  for (var i = 0; i < count; i++) workers.push(worker())
  return Promise.all(workers).then(function () { return results })
}

// Chip keys ('itemId:placementId', placementId empty for unsplit items) of
// every item chip the Inventory tab currently renders: items under a
// collapsed location are skipped, a search filter (filterQuery result)
// prunes locations and items as LocationNode does, and the Not Stored
// panel (unfiltered) contributes its containers and unassigned items.
export function visibleChipKeys (data, collapsedIds, filter) {
  var keys = new Set()
  function chipKey (item) { return item.id + ':' + (item.placementId || '') }
  function walk (loc, f) {
    var filtering = !!(f && f.locationIds)
    if (filtering && !f.locationIds.has(loc.id)) return
    if (!filtering && collapsedIds.has(loc.id)) return
    childLocations(data, loc.id).forEach(function (child) { walk(child, f) })
    resolvedItemsIn(data, loc.id).forEach(function (item) {
      if (f && f.itemIds && !f.itemIds.has(item.id)) return
      keys.add(chipKey(item))
    })
  }
  childLocations(data, null).forEach(function (loc) {
    if (loc.type === 'storage_space') walk(loc, filter)
    else if (loc.type === 'container') walk(loc, null)
  })
  resolvedItemsIn(data, null).forEach(function (item) { keys.add(chipKey(item)) })
  return keys
}

// Keys to leave selected after a bulk batch: those whose request rejected.
// targets[i] pairs with results[i]; a target is either {itemId, placementId}
// (move: matches that exact key) or a plain item id string (delete /
// categorize: matches every selected key of that item).
export function retainFailedKeys (selectedKeys, targets, results) {
  var failedKeys = new Set()
  var failedItemIds = new Set()
  results.forEach(function (r, i) {
    if (r.status !== 'rejected') return
    var t = targets[i]
    if (typeof t === 'string') failedItemIds.add(t)
    else failedKeys.add(t.itemId + ':' + (t.placementId || ''))
  })
  var retained = new Set()
  Array.from(selectedKeys).forEach(function (key) {
    var idx = key.indexOf(':')
    var itemId = idx === -1 ? key : key.slice(0, idx)
    if (failedKeys.has(key) || failedItemIds.has(itemId)) retained.add(key)
  })
  return retained
}
