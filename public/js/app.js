import { html, render, useState, useEffect, useRef, useCallback } from '../vendor/preact-htm-standalone.js';
import { api } from './api.js';
import { AppCtx, Toast, POLL_INTERVAL_MS } from './app-core.js';
import { SearchBox, LocateItemPopup, ThemeToggle, EditModeToggle } from './app-search.js';
import { NotStoredPanel, SplitDropPanel, LocationContentsPopup } from './app-nodes.js';
import { InventoryTab } from './app-inventory-tab.js';
import { FloorplanTab } from './app-floorplan-tab.js';
import { CategoriesTab } from './app-categories-tab.js';
import { OverviewTab } from './app-overview-tab.js';
import { StockAlertsTab } from './app-stock-alerts-tab.js';
import { StoreLogTab, buildStoreLogMarkdown } from './app-storelog-tab.js';
import { ItemPropertiesModal, CategoryModal, BulkCategoryModal, ExportModal } from './app-item-modals.js';
import { ItemDetailView } from './app-item-detail-view.js';
import { PhotoModal } from './app-photo-modal.js';
import { LocationAssignModal, MoveModal } from './app-floorplan-modals.js';
import { SplitModal } from './app-split-modal.js';
import { LabelModal, PrintLabelsModal } from './app-label-modals.js';
import { PrintExportModal } from './app-print.js';
import { SiteSwitcher, SitesModal } from './app-sites.js';
import { buildInventoryMarkdown, buildShoppingListMarkdown, shoppingListCategories, buildValuationCsv, ancestorIds, isSplit, settleLimited, visibleChipKeys, filterQuery, retainFailedKeys, filterDataBySite } from './helpers.js';
import { getPreferredTheme, applyTheme } from './theme.js';
import { parseLocationParam, parseItemParam } from './qr-label.js';
import { hashForState, parseHash } from './hash-router.js';

// Max in-flight per-item requests for bulk move/delete/categorize (#80).
var BULK_CONCURRENCY = 4;

var TABS = [
  { id: 'inventory', label: 'Inventory' },
  { id: 'floorplan', label: 'Floorplan' },
  { id: 'overview', label: 'Overview' },
  { id: 'categories', label: 'Categories' },
  { id: 'stock-alerts', label: 'Stock Alerts' },
  { id: 'storelog', label: 'Store Log' }
];
var TAB_IDS = TABS.map(function (t) { return t.id; });
var DEFAULT_TAB = 'inventory';

var EMPTY_DATA = { locations: [], items: [], categories: [], floorplans: [], sites: [] };
var ACTIVE_SITE_KEY = 'stowage.activeSite';

// Per-viewer convenience only: the server holds no notion of a selected site.
function readStoredSiteId() {
  try { return window.localStorage.getItem(ACTIVE_SITE_KEY) || null; } catch (err) { return null; }
}
function storeSiteId(id) {
  try {
    if (id) window.localStorage.setItem(ACTIVE_SITE_KEY, id);
    else window.localStorage.removeItem(ACTIVE_SITE_KEY);
  } catch (err) { /* storage unavailable (private window); the choice just won't persist */ }
}

function App() {
  // Read once per mount: the initial tab/item come from whatever's in the
  // address bar (a bookmark, a shared link, or a page reload), everything
  // after that flows through the hashchange/state-sync effects below.
  var initialHash = parseHash(window.location.hash, TAB_IDS, DEFAULT_TAB);

  var dataState = useState(EMPTY_DATA);
  var data = dataState[0], setData = dataState[1];
  var activeSiteIdState = useState(readStoredSiteId);
  var sitesModalOpenState = useState(false);
  var loadedState = useState(false);
  var loaded = loadedState[0], setLoaded = loadedState[1];
  var tabState = useState(initialHash.tab || DEFAULT_TAB);
  var activeTab = tabState[0], setActiveTab = tabState[1];
  var themeState = useState(getPreferredTheme());
  var theme = themeState[0], setThemeState = themeState[1];
  var configState = useState({
    autoTheme: false, themeRecommendation: null, dynamicQuantityScale: false, multipleSites: false, qrLabelBaseUrl: '',
    detailPageSections: ['placements', 'floorplan', 'history', 'properties', 'attachments']
  });
  var config = configState[0], setConfig = configState[1];
  // Signal K's /skServer/loginStatus, or null until it loads or if it fails.
  var loginStatusState = useState(null);
  var loginStatus = loginStatusState[0];
  var toastState = useState(null);
  var toastMessage = toastState[0], setToastMessage = toastState[1];
  var dragActiveState = useState(false);
  var dragActive = dragActiveState[0], setDragActive = dragActiveState[1];
  var dragEntityTypeState = useState(null);
  var dragEntityType = dragEntityTypeState[0], setDragEntityType = dragEntityTypeState[1];
  var editModeState = useState(false);
  var editMode = editModeState[0], setEditMode = editModeState[1];
  var expandedChipKeyState = useState(null);
  var expandedChipKey = expandedChipKeyState[0], setExpandedChipKey = expandedChipKeyState[1];
  var selectedChipKeysState = useState(function () { return new Set(); });
  var selectedChipKeys = selectedChipKeysState[0], setSelectedChipKeys = selectedChipKeysState[1];
  var bulkCategoryModalOpenState = useState(false);
  var bulkActionPendingState = useState(false);
  var collapsedLocationIdsState = useState(function () { return new Set(); });
  var collapsedLocationIds = collapsedLocationIdsState[0], setCollapsedLocationIds = collapsedLocationIdsState[1];
  var floorplanModeState = useState('display');
  var floorplanMode = floorplanModeState[0], setFloorplanModeState = floorplanModeState[1];

  var propertiesModalItemState = useState(null);
  var attachmentsState = useState([]);
  var attachmentsLoadingState = useState(false);
  var photoModalItemState = useState(null);
  var categoryModalItemState = useState(null);
  var moveModalState = useState(null);
  var splitModalState = useState(null);
  var locationAssignSvgElementIdState = useState(null);
  var exportModalContentState = useState(null);
  // Selected category ids while the shopping list export is open, else null.
  var shoppingFilterState = useState(null);
  var exportKindState = useState(null);
  var printExportState = useState(null); // { kind, keys, categoryIds }
  var locateTargetState = useState(null);
  var locatePopupItemState = useState(null);
  var labelModalTargetState = useState(null);
  var printLabelsModalOpenState = useState(false);
  var selectedItemIdState = useState(initialHash.itemId);
  var searchQueryState = useState('');
  var locationContentsPanelState = useState(null);

  var toastTimerRef = useRef(null);
  var fetchInFlightRef = useRef(false);
  var fetchPromiseRef = useRef(null);
  var initialCollapseDoneRef = useRef(false);
  var pendingLocateLocationIdRef = useRef(null);

  useEffect(function () { applyTheme(theme); }, [theme]);

  // When the plugin's "Automatically switch theme" option is on, follow
  // its recommendation (derived server-side from environment.sun/mode)
  // instead of waiting for a manual toggle. Only acts when the
  // recommendation actually differs from the current theme, so this
  // doesn't fight a fresh manual click mid-poll-cycle for no reason — and
  // does nothing at all if the option is off or the server has no
  // recommendation yet (e.g. neither environment path is populated).
  useEffect(function () {
    if (!config.autoTheme) return;
    var recommendation = config.themeRecommendation;
    if ((recommendation === 'light' || recommendation === 'dark') && recommendation !== theme) {
      setThemeState(recommendation);
    }
  }, [config.autoTheme, config.themeRecommendation]);

  // refreshData(true) does not skip when a poll is in flight: it waits for
  // that fetch, then fetches again (post-action refresh, #78). Only a strict
  // `true` forces, so setInterval's arguments never do.
  var refreshData = useCallback(function (force) {
    if (fetchInFlightRef.current) {
      return force === true ? fetchPromiseRef.current.then(function () { return refreshData(true); }) : Promise.resolve();
    }
    fetchInFlightRef.current = true;
    fetchPromiseRef.current = Promise.all([
      api.listLocations(), api.listItems(), api.listCategories(), api.listFloorplans(), api.listSites(),
      api.getConfig().catch(function () {
        return {
          autoTheme: false, themeRecommendation: null, dynamicQuantityScale: false, multipleSites: false, qrLabelBaseUrl: '',
          detailPageSections: ['placements', 'floorplan', 'history', 'properties', 'attachments']
        };
      })
    ])
      .then(function (results) {
        setData({ locations: results[0], items: results[1], categories: results[2], floorplans: results[3], sites: results[4] });
        setConfig(results[5]);
        // The tree starts fully collapsed (#85). Set before `loaded` flips,
        // so a ?location= deep link expands only its own ancestors.
        if (!initialCollapseDoneRef.current) {
          initialCollapseDoneRef.current = true;
          setCollapsedLocationIds(new Set(results[0].map(function (l) { return l.id; })));
        }
        setLoaded(true);
      })
      .catch(function (err) { showToast(err.message); })
      .then(function () { fetchInFlightRef.current = false; });
    return fetchPromiseRef.current;
  }, []);

  useEffect(function () {
    api.getLoginStatus().then(loginStatusState[1]).catch(function () {});
  }, []);

  useEffect(function () {
    refreshData();
    var timer = setInterval(refreshData, POLL_INTERVAL_MS);
    return function () { clearInterval(timer); };
  }, [refreshData]);

  // A scanned QR label's deep link (?location=<id>) jumps to the
  // Inventory tab with that location's node (and all of its ancestors)
  // expanded — same target regardless of floorplan mapping, per SPEC.md
  // §11. Runs once data is loaded, not on every poll: the query param is
  // stripped from the URL right after handling it, so there's nothing
  // left to re-trigger on a later refresh. The actual scroll-to and
  // "what's stored there" popup (mirroring the Floorplan tab's area-click
  // popup) happen in the effect below, once the now-uncollapsed node has
  // actually rendered.
  useEffect(function () {
    if (!loaded) return;
    var locationId = parseLocationParam(window.location.search);
    if (!locationId) return;
    var ids = ancestorIds(data, locationId);
    if (ids.length) {
      // A label from another site has to switch the site view first, or its
      // node would be filtered out of the tree.
      var linked = data.locations.find(function (l) { return l.id === locationId; });
      if (linked && activeSiteIdState[0] && linked.site_id !== activeSiteIdState[0]) setActiveSiteId(linked.site_id);
      setCollapsedLocationIds(function (prev) {
        var next = new Set(prev);
        ids.forEach(function (id) { next.delete(id); });
        return next;
      });
      setActiveTab('inventory');
      pendingLocateLocationIdRef.current = locationId;
    }
    var url = new URL(window.location.href);
    url.searchParams.delete('location');
    window.history.replaceState(null, '', url);
  }, [loaded]);

  // Follows up on the effect above: once the targeted node is actually in
  // the DOM (its ancestors' collapse state has taken effect and the
  // Inventory tab is showing), scroll it into view and pop its contents.
  // Retries on every relevant re-render until the node mounts, since the
  // uncollapse from the effect above lands one render later than this one.
  useEffect(function () {
    var locationId = pendingLocateLocationIdRef.current;
    if (!locationId || activeTab !== 'inventory') return;
    var target = data.locations.find(function (l) { return l.id === locationId; });
    if (!target) { pendingLocateLocationIdRef.current = null; return; }
    var el = document.getElementById('location-node-' + locationId);
    if (!el) return;
    pendingLocateLocationIdRef.current = null;
    locationContentsPanelState[1](target);
    try {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (err) {
      // Some embedded/older browsers lack the options-object form of
      // scrollIntoView() — the popup itself must not depend on this working.
    }
  }, [activeTab, collapsedLocationIds, data, activeSiteIdState[0]]);

  // A scanned/linked item deep link (?item=<id>) opens the item detail
  // page directly — the second-external-consumer-facing deep link
  // contract (SPEC.md §6.2, alongside ?location=<id> above), and what
  // lets signalk-maintenance-tracker link straight to an item here.
  useEffect(function () {
    if (!loaded) return;
    var itemId = parseItemParam(window.location.search);
    if (!itemId) return;
    selectedItemIdState[1](itemId);
    var url = new URL(window.location.href);
    url.searchParams.delete('item');
    window.history.replaceState(null, '', url);
  }, [loaded]);

  // Hashtag navigation (issue #54): keeps the address bar's `#/<tab>` or
  // `#/items/<id>` in sync with activeTab/selectedItemId, so the browser's
  // back/forward buttons work and either state can be bookmarked. Only
  // writes the hash when it's actually stale, so this doesn't fight the
  // hashchange listener below or spam extra history entries on every
  // render.
  useEffect(function () {
    var next = hashForState(activeTab, selectedItemIdState[0], DEFAULT_TAB);
    var current = window.location.hash || '#/';
    if (current !== next) window.location.hash = next;
  }, [activeTab, selectedItemIdState[0]]);

  // The other half: a browser back/forward (or a hand-edited/pasted hash)
  // fires 'hashchange' without going through switchTab/selectItem, so this
  // is the only place those need to be applied to state directly.
  useEffect(function () {
    function onHashChange() {
      var parsed = parseHash(window.location.hash, TAB_IDS, DEFAULT_TAB);
      if (parsed.itemId) {
        selectedItemIdState[1](parsed.itemId);
      } else {
        selectedItemIdState[1](null);
        setActiveTab(parsed.tab || DEFAULT_TAB);
      }
    }
    window.addEventListener('hashchange', onHashChange);
    return function () { window.removeEventListener('hashchange', onHashChange); };
  }, []);

  // Attachments are fetched separately from the main polled dataset (only
  // while the Item Properties modal or the item detail page is open for a
  // given item), since they can be numerous/large and there's no reason
  // to carry them along on every 5s refresh of the whole app.
  function loadAttachments (itemId) {
    attachmentsLoadingState[1](true);
    return api.listAttachments(itemId)
      .then(function (list) { attachmentsState[1](list); })
      .catch(function (err) { showToast(err.message); })
      .then(function () { attachmentsLoadingState[1](false); });
  }

  useEffect(function () {
    var itemId = (propertiesModalItemState[0] && propertiesModalItemState[0].id) || selectedItemIdState[0];
    if (!itemId) { attachmentsState[1]([]); return; }
    loadAttachments(itemId);
  }, [propertiesModalItemState[0] && propertiesModalItemState[0].id, selectedItemIdState[0]]);

  function showToast(message) {
    setToastMessage(message);
    clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(function () { setToastMessage(null); }, 3000);
  }

  // ---- generic action wrappers: call the API, then refresh, surfacing errors as toasts ----
  function act(promiseFn) {
    return promiseFn().then(function (result) { return refreshData().then(function () { return result; }); })
      .catch(function (err) { showToast(err.message); throw err; });
  }

  // ---- bulk action helpers: selected chip keys are 'itemId' or 'itemId:placementId' ----
  function keysToPairs(keys) {
    return Array.from(keys).map(function (key) {
      var idx = key.indexOf(':');
      return idx === -1 ? { itemId: key, placementId: null } : { itemId: key.slice(0, idx), placementId: key.slice(idx + 1) };
    });
  }
  function keysToItemIds(keys) {
    var seen = {};
    var ids = [];
    keysToPairs(keys).forEach(function (p) {
      if (seen[p.itemId]) return;
      seen[p.itemId] = true;
      ids.push(p.itemId);
    });
    return ids;
  }
  // Runs after a settleLimited bulk action (helpers.js; Promise.allSettled needs
  // Chrome 76): refreshes once, clears the selection, and reports partial failures instead of silently dropping
  // them (a bulk op over N items can plausibly have a few fail, e.g. an
  // item deleted by someone else mid-batch).
  // targets pairs with results (see retainFailedKeys); failed ones stay
  // selected. Resolves with the success count after the refresh settles.
  function finishBulkAction(results, pastTense, verb, targets) {
    var failed = results.filter(function (r) { return r.status === 'rejected'; }).length;
    var succeeded = results.length - failed;
    return refreshData(true).then(function () {
      setSelectedChipKeys(retainFailedKeys(selectedChipKeys, targets, results));
      if (failed) showToast(pastTense + ' ' + succeeded + '/' + results.length + ' (' + failed + ' failed to ' + verb + ').');
      else showToast(pastTense + ' ' + succeeded + '.');
      bulkActionPendingState[1](false);
      return succeeded;
    });
  }

  // ---- sites (#83) ----
  var multiSite = !!config.multipleSites;
  var activeSite = multiSite
    ? (data.sites.find(function (s) { return s.id === activeSiteIdState[0]; }) || null)
    : null;
  var viewData = filterDataBySite(data, activeSite ? activeSite.id : null);

  var siteOptions = { site: activeSite, sites: multiSite ? data.sites : [] };

  function downloadFile(name, content, type) {
    var url = URL.createObjectURL(new Blob([content], { type: type }));
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function setActiveSiteId(id) {
    activeSiteIdState[1](id || null);
    storeSiteId(id);
    setSelectedChipKeys(new Set());
  }

  // Drop selected keys whose chips are not rendered (search filter, collapsed
  // ancestors, other tab) so bulk actions only touch what the user can see (#77).
  useEffect(function () {
    if (!selectedChipKeys.size) return;
    var visible = activeTab === 'inventory'
      ? visibleChipKeys(data, collapsedLocationIds, filterQuery(data, searchQueryState[0]))
      : new Set();
    var kept = Array.from(selectedChipKeys).filter(function (k) { return visible.has(k); });
    if (kept.length !== selectedChipKeys.size) setSelectedChipKeys(new Set(kept));
  }, [activeTab, collapsedLocationIds, data, searchQueryState[0], selectedChipKeys]);

  // Moving a storage space is admin-only when security is on (#87). If the
  // login status can't be read, the button shows and the server decides.
  var canMoveStorageSpaces = !loginStatus || loginStatus.authenticationRequired === false ||
    (loginStatus.status === 'loggedIn' && loginStatus.userLevel === 'admin');

  var ctx = {
    data: viewData,
    canMoveStorageSpaces: canMoveStorageSpaces,
    allData: data,
    sites: data.sites,
    multiSite: multiSite,
    activeSite: activeSite,
    setActiveSiteId: setActiveSiteId,
    sitesModalOpen: sitesModalOpenState[0],
    openSitesModal: function () { sitesModalOpenState[1](true); },
    closeSitesModal: function () { sitesModalOpenState[1](false); },
    createSite: function (body) { return act(function () { return api.createSite(body); }); },
    updateSite: function (id, body) { return act(function () { return api.updateSite(id, body); }); },
    deleteSite: function (id) {
      if (activeSiteIdState[0] === id) setActiveSiteId(null);
      return act(function () { return api.deleteSite(id); });
    },
    setSiteTarget: function (itemId, siteId, target) {
      return act(function () {
        return target === null ? api.clearSiteTarget(itemId, siteId) : api.setSiteTarget(itemId, siteId, target);
      });
    },
    // " (Shed)" for a location outside the vessel site's, empty when there is only one site.
    siteSuffix: function (loc) {
      if (!multiSite || data.sites.length < 2) return '';
      var site = data.sites.find(function (s) { return s.id === loc.site_id; });
      return site ? ' (' + site.name + ')' : '';
    },
    loaded: loaded,
    activeTab: activeTab,
    theme: theme,
    config: config,
    dragActive: dragActive,
    floorplanMode: floorplanMode,
    toastMessage: toastMessage,
    showToast: showToast,
    setDragActive: setDragActive,
    dragEntityType: dragEntityType,
    setDragEntityType: setDragEntityType,
    editMode: editMode,
    toggleEditMode: function () { setEditMode(!editMode); setExpandedChipKey(null); setSelectedChipKeys(new Set()); },
    expandedChipKey: expandedChipKey,
    toggleExpandedChip: function (key) { setExpandedChipKey(expandedChipKey === key ? null : key); },

    // ---- bulk selection (Inventory tab, item chips only, edit mode only) ----
    selectedChipKeys: selectedChipKeys,
    toggleChipSelection: function (key) {
      setSelectedChipKeys(function (prev) {
        var next = new Set(prev);
        if (next.has(key)) next.delete(key); else next.add(key);
        return next;
      });
    },
    clearSelection: function () { setSelectedChipKeys(new Set()); },
    bulkActionPending: bulkActionPendingState[0],
    bulkCategoryModalOpen: bulkCategoryModalOpenState[0],
    openBulkCategoryModal: function () { bulkCategoryModalOpenState[1](true); },
    closeBulkCategoryModal: function () { bulkCategoryModalOpenState[1](false); },
    bulkMoveSelectionTo: function (locationId) {
      var pairs = keysToPairs(selectedChipKeys);
      bulkActionPendingState[1](true);
      return settleLimited(pairs, function (p) { return p.itemId; }, function (p) {
        return p.placementId ? api.movePlacement(p.itemId, p.placementId, locationId) : api.moveItem(p.itemId, locationId);
      }, BULK_CONCURRENCY).then(function (results) { return finishBulkAction(results, 'Moved', 'move', pairs); });
    },
    bulkDeleteSelection: function () {
      var itemIds = keysToItemIds(selectedChipKeys);
      var anySplit = itemIds.some(function (id) {
        var item = data.items.find(function (i) { return i.id === id; });
        return item && isSplit(item);
      });
      var warning = anySplit ? ' Some of these items are split across multiple locations — deleting them removes all placements.' : '';
      if (!confirm('Really delete ' + itemIds.length + ' item' + (itemIds.length === 1 ? '' : 's') + '?' + warning)) return Promise.resolve();
      bulkActionPendingState[1](true);
      return settleLimited(itemIds, function (id) { return id; }, function (id) { return api.deleteItem(id); }, BULK_CONCURRENCY)
        .then(function (results) { return finishBulkAction(results, 'Deleted', 'delete', itemIds); });
    },
    bulkAddCategoryToSelection: function (categoryId) {
      var itemIds = keysToItemIds(selectedChipKeys);
      bulkActionPendingState[1](true);
      return settleLimited(itemIds, function (id) { return id; }, function (id) { return api.addItemCategory(id, categoryId); }, BULK_CONCURRENCY)
        .then(function (results) { return finishBulkAction(results, 'Categorized', 'categorize', itemIds); });
    },
    collapsedLocationIds: collapsedLocationIds,
    toggleLocationCollapse: function (id) {
      setCollapsedLocationIds(function (prev) {
        var next = new Set(prev);
        if (next.has(id)) next.delete(id); else next.add(id);
        return next;
      });
    },
    // "Collapse/Expand All" in the tabs nav: if any top-level storage space
    // is currently expanded, collapse them all; otherwise expand them all.
    toggleCollapseAll: function () {
      var allIds = data.locations.map(function (l) { return l.id; });
      var anyExpanded = allIds.some(function (id) { return !collapsedLocationIds.has(id); });
      setCollapsedLocationIds(anyExpanded ? new Set(allIds) : new Set());
    },
    allCollapsed: function () {
      var allIds = data.locations.map(function (l) { return l.id; });
      return allIds.length > 0 && allIds.every(function (id) { return collapsedLocationIds.has(id); });
    },
    setTheme: setThemeState,
    setFloorplanMode: setFloorplanModeState,
    refreshData: refreshData,

    // locations
    addStorageSpace: function (parentId) {
      var name = prompt('Name of the new storage space (e.g. "Lazarette"):');
      if (!name) return;
      var body = { name: name, type: 'storage_space', parent_id: parentId || null };
      if (!parentId && activeSite) body.site_id = activeSite.id;
      act(function () { return api.createLocation(body); }).catch(function () {});
    },
    addContainer: function (parentId) {
      var name = prompt('Name of the new container (e.g. "First Aid Box"):');
      if (!name) return;
      act(function () { return api.createLocation({ name: name, type: 'container', parent_id: parentId }); }).catch(function () {});
    },
    createLocation: function (body) { return act(function () { return api.createLocation(body); }); },
    renameLocation: function (loc) {
      var name = prompt('New name:', loc.name);
      if (!name || name === loc.name) return;
      act(function () { return api.renameLocation(loc.id, name); }).catch(function () {});
    },
    setManualSvgId: function (loc) {
      var current = loc.svg_element_id || '';
      var answer = prompt(
        'SVG element id for "' + loc.name + '" (from the floorplan\u2019s SVG source). ' +
        'Useful for areas that overlap another one on the map and can\u2019t be clicked directly. ' +
        'Leave blank to remove the mapping.',
        current
      );
      if (answer === null) return;
      var trimmed = answer.trim();
      if (trimmed === current) return;
      var floorplanId = trimmed ? (data.floorplans.length ? data.floorplans[0].id : null) : null;
      if (trimmed && !floorplanId) return showToast('Upload a floorplan first.');
      act(function () { return api.setSvgMapping(loc.id, floorplanId, trimmed || null); }).catch(function () {});
    },
    deleteLocation: function (loc) {
      if (!confirm('Really delete "' + loc.name + '"?')) return;
      act(function () { return api.deleteLocation(loc.id); }).catch(function () {});
    },
    moveContainer: function (id, parentId) { return act(function () { return api.moveLocation(id, parentId); }); },
    setSvgMapping: function (id, floorplanId, svgElementId) { return act(function () { return api.setSvgMapping(id, floorplanId, svgElementId); }); },

    // items
    addItem: function (locationId) {
      var name = prompt('Item Name:');
      if (!name) return;
      var qtyRaw = prompt('Actual Quantity:', '1');
      var actualQuantity = parseInt(qtyRaw, 10) || 1;
      act(function () { return api.createItem({ name: name, actual_quantity: actualQuantity, location_id: locationId }); }).catch(function () {});
    },
    updateItem: function (id, body) { return act(function () { return api.updateItem(id, body); }); },
    setThumbnail: function (id, thumbnail) { return act(function () { return api.setThumbnail(id, thumbnail); }); },
    moveItemTo: function (id, locationId) { return act(function () { return api.moveItem(id, locationId); }); },
    movePlacementTo: function (itemId, placementId, locationId) { return act(function () { return api.movePlacement(itemId, placementId, locationId); }); },
    setPlacementQuantity: function (itemId, placementId, quantity, note) { return act(function () { return api.setPlacementQuantity(itemId, placementId, quantity, note); }); },
    splitItem: function (itemId, body) { return act(function () { return api.splitItem(itemId, body); }); },
    addItemCategory: function (id, categoryId) { return act(function () { return api.addItemCategory(id, categoryId); }); },
    removeItemCategory: function (id, categoryId) { return act(function () { return api.removeItemCategory(id, categoryId); }); },
    deleteItem: function (item, skipConfirm) {
      if (!skipConfirm && !confirm('Really delete "' + item.name + '"?')) return;
      act(function () { return api.deleteItem(item.id); }).catch(function () {});
    },

    // categories
    createCategory: function (name) { return act(function () { return api.createCategory(name); }); },
    renameCategory: function (id, name) { return act(function () { return api.renameCategory(id, name); }); },
    deleteCategory: function (id) { return act(function () { return api.deleteCategory(id); }); },

    // floorplans
    getFloorplan: function (id) { return api.getFloorplan(id); },
    uploadFloorplan: function (name, svgContent) { return act(function () { return api.uploadFloorplan(name, svgContent); }); },
    deleteFloorplan: function (id) { return act(function () { return api.deleteFloorplan(id); }); },

    // attachments
    attachments: attachmentsState[0],
    attachmentsLoading: attachmentsLoadingState[0],
    uploadAttachment: function (itemId, file) {
      return api.uploadAttachment(itemId, file)
        .then(function () { return loadAttachments(itemId); })
        .catch(function (err) { showToast(err.message); throw err; });
    },
    deleteAttachment: function (itemId, attachmentId) {
      return api.deleteAttachment(itemId, attachmentId)
        .then(function () { return loadAttachments(itemId); })
        .catch(function (err) { showToast(err.message); throw err; });
    },
    attachmentUrl: function (itemId, attachmentId) { return api.attachmentUrl(itemId, attachmentId); },

    // modals
    propertiesModalItem: propertiesModalItemState[0],
    openPropertiesModal: function (item) { propertiesModalItemState[1](item); },
    closePropertiesModal: function () { propertiesModalItemState[1](null); },

    photoModalItem: photoModalItemState[0],
    openPhotoModal: function (item) { photoModalItemState[1](item); },
    closePhotoModal: function () { photoModalItemState[1](null); },

    categoryModalItem: categoryModalItemState[0],
    openCategoryModal: function (item) { categoryModalItemState[1](item); },
    closeCategoryModal: function () { categoryModalItemState[1](null); },

    moveModal: moveModalState[0],
    openMoveModal: function (type, entity) { moveModalState[1]({ type: type, entity: entity }); },
    closeMoveModal: function () { moveModalState[1](null); },

    splitModal: splitModalState[0],
    openSplitModal: function (item, fromLocationId) { splitModalState[1]({ item: item, fromLocationId: fromLocationId }); },
    closeSplitModal: function () { splitModalState[1](null); },

    // target is { type: 'location'|'item', entity }, mirroring openMoveModal
    // below — a single label modal now serves both a location's own actions
    // menu and an item's.
    labelModalTarget: labelModalTargetState[0],
    openLabelModal: function (entity, type) { labelModalTargetState[1]({ type: type || 'location', entity: entity }); },
    closeLabelModal: function () { labelModalTargetState[1](null); },

    printLabelsModalOpen: printLabelsModalOpenState[0],
    openPrintLabelsModal: function () { printLabelsModalOpenState[1](true); },
    closePrintLabelsModal: function () { printLabelsModalOpenState[1](false); },

    locationAssignSvgElementId: locationAssignSvgElementIdState[0],
    openLocationAssignModal: function (svgElementId) { locationAssignSvgElementIdState[1](svgElementId); },
    closeLocationAssignModal: function () { locationAssignSvgElementIdState[1](null); },

    exportModalContent: shoppingFilterState[0]
      ? buildShoppingListMarkdown(data, shoppingFilterState[0], siteOptions)
      : exportModalContentState[0],
    exportCategories: shoppingFilterState[0] ? shoppingListCategories(data, siteOptions) : [],
    exportCategoryIds: shoppingFilterState[0] || [],
    // What the print dialog should start on; null for the Store Log exports.
    exportPrintKind: shoppingFilterState[0] ? 'shopping' : exportKindState[0] === 'inventory' ? 'inventory' : null,
    toggleExportCategory: function (id) {
      shoppingFilterState[1](function (ids) {
        return ids.indexOf(id) === -1 ? ids.concat(id) : ids.filter(function (x) { return x !== id; });
      });
    },
    openExportModal: function (kind, payload) {
      exportKindState[1](kind);
      if (kind === 'shopping') { shoppingFilterState[1]([]); return; }
      var text;
      if (kind === 'storelog-individual' || kind === 'storelog-aggregate' || kind === 'storelog-target' || kind === 'storelog-splits' || kind === 'storelog-predictions') {
        text = buildStoreLogMarkdown(kind, payload);
      } else text = buildInventoryMarkdown(data);
      exportModalContentState[1](text);
    },
    printExport: printExportState[0],
    // With keys (the Inventory selection) exactly those chips are exported.
    openPrintExport: function (kind, keys, categoryIds) {
      exportModalContentState[1](null);
      shoppingFilterState[1](null);
      printExportState[1]({ kind: kind, keys: keys ? new Set(keys) : null, categoryIds: categoryIds });
    },
    closePrintExport: function () { printExportState[1](null); },
    closeExportModal: function () { exportModalContentState[1](null); shoppingFilterState[1](null); },

    getItemLog: function (start, end, itemId) {
      return api.getItemLog(start, end, itemId, itemId || !activeSite ? null : activeSite.id);
    },

    // backup / restore
    exportSnapshot: function () {
      return api.exportSnapshot().then(function (snapshot) {
        var stamp = new Date().toISOString().slice(0, 10);
        downloadFile('stowage-export-' + stamp + '.json', JSON.stringify(snapshot, null, 2), 'application/json');
      }).catch(function (err) { showToast(err.message); });
    },
    exportCsv: function () {
      var stamp = new Date().toISOString().slice(0, 10);
      // The BOM makes Excel read the file as UTF-8.
      var csv = '\ufeff' + buildValuationCsv(data, siteOptions);
      downloadFile('stowage-inventory-' + stamp + '.csv', csv, 'text/csv;charset=utf-8');
    },
    importSnapshot: function (payload, mode) {
      return act(function () { return api.importSnapshot(payload, mode); }).then(function (result) {
        var message;
        if (result.mode === 'merge') {
          message = 'Added ' + result.added.items + ' items, ' + result.added.locations +
            ' locations, ' + result.added.categories + ' categories.';
          if (result.categories_matched_existing) {
            message += ' ' + result.categories_matched_existing + ' imported categor' +
              (result.categories_matched_existing === 1 ? 'y' : 'ies') + ' matched an existing one by name.';
          }
          if (result.locations_renamed) {
            message += ' ' + result.locations_renamed + ' location(s) renamed to avoid a name clash.';
          }
        } else {
          message = 'Restored ' + result.restored.items + ' items, ' + result.restored.locations +
            ' locations, ' + result.restored.categories + ' categories.';
        }
        if (result.remapped_floorplan_mappings) {
          message += ' ' + result.remapped_floorplan_mappings + ' floorplan mapping(s) automatically matched ' +
            'to a floorplan already here.';
        }
        if (result.dropped_floorplan_mappings) {
          message += ' ' + result.dropped_floorplan_mappings + ' floorplan mapping(s) could not be restored ' +
            "(upload the matching floorplan here first, then re-import).";
        }
        showToast(message);
        return result;
      });
    },

    // search / locate
    locateTarget: locateTargetState[0],
    locatePopupItem: locatePopupItemState[0],
    closeLocatePopup: function () { locatePopupItemState[1](null); locateTargetState[1](null); },
    locateItem: function (item) {
      api.locateItem(item.id).then(function (result) {
        selectedItemIdState[1](null);
        setActiveTab('floorplan');
        var targets = result.split
          ? result.matches.map(function (m) { return { floorplanId: m.floorplan_id, svgElementId: m.svg_element_id }; })
          : [{ floorplanId: result.floorplan_id, svgElementId: result.svg_element_id }];
        locateTargetState[1](targets);
        locatePopupItemState[1](item);
      }).catch(function (err) { showToast('"' + item.name + '": ' + err.message); });
    },

    // location contents popup (Inventory tab's counterpart to the
    // Floorplan tab's area-click popup — see LocationContentsPopup)
    locationContentsPanel: locationContentsPanelState[0],
    closeLocationContentsPanel: function () { locationContentsPanelState[1](null); },

    // item detail page
    selectedItemId: selectedItemIdState[0],
    selectItem: function (id) { selectedItemIdState[1](id); },
    closeItemDetail: function () { selectedItemIdState[1](null); },

    // live-filter search query, shared between SearchBox and the
    // Inventory/Overview tabs it filters (SPEC.md §6.3)
    searchQuery: searchQueryState[0],
    setSearchQuery: searchQueryState[1]
  };

  function switchTab(id) {
    setActiveTab(id);
    selectedItemIdState[1](null);
    if (id !== 'floorplan') { locatePopupItemState[1](null); locateTargetState[1](null); }
    if (id !== 'inventory') locationContentsPanelState[1](null);
  }

  var activeTabView = null;
  if (activeTab === 'inventory') activeTabView = html`<${InventoryTab} />`;
  else if (activeTab === 'floorplan') activeTabView = html`<${FloorplanTab} />`;
  else if (activeTab === 'overview') activeTabView = html`<${OverviewTab} />`;
  else if (activeTab === 'categories') activeTabView = html`<${CategoriesTab} />`;
  else if (activeTab === 'stock-alerts') activeTabView = html`<${StockAlertsTab} />`;
  else if (activeTab === 'storelog') activeTabView = html`<${StoreLogTab} />`;

  return html`
    <${AppCtx.Provider} value=${ctx}>
      <header>
        <h1><img class="header-icon" src="assets/icons/icon-512.png" alt="Stowage Management" /><span class="header-title-text">Stowage Management</span>${config.version ? html`<span class="header-version">${config.version}</span>` : null}</h1>
        <${SiteSwitcher} />
        <${SearchBox} />
        <${EditModeToggle} />
        <${ThemeToggle} />
        <${HeaderUser} loginStatus=${loginStatus} />
      </header>

      <nav class="tabs">
        ${TABS.map(function (t) {
          return html`
            <button key=${t.id} class=${'tab-btn' + (activeTab === t.id ? ' active' : '')}
                    onClick=${function () { switchTab(t.id); }}>${t.label}</button>
          `;
        })}
      </nav>

      <main>
        ${!loaded ? html`<p class="hint">Loading…</p>` : (selectedItemIdState[0] ? html`<${ItemDetailView} />` : activeTabView)}
      </main>

      <${NotStoredPanel} />
      <${SplitDropPanel} />
      <${LocateItemPopup} />
      <${LocationContentsPopup} />
      <${Toast} />

      <${ItemPropertiesModal} />
      <${PhotoModal} />
      <${CategoryModal} />
      <${BulkCategoryModal} />
      <${LocationAssignModal} />
      <${MoveModal} />
      <${SplitModal} />
      <${ExportModal} />
      <${PrintExportModal} />
      <${LabelModal} />
      <${PrintLabelsModal} />
      <${SitesModal} />
    </${AppCtx.Provider}>
  `;
}

var USER_LEVEL_LABELS = { admin: 'Admin', readwrite: 'Read/Write', readonly: 'Read only' };

// Top right of the header: user, permission level and a Log in / Log out
// button (#88). Shows nothing when server security is off.
function HeaderUser(props) {
  var status = props.loginStatus;
  if (!status || status.authenticationRequired === false) return null;
  var loggedIn = status.status === 'loggedIn' && status.username;
  function logOut() {
    api.logout().catch(function () {}).then(function () { window.location.href = '/admin/#/login'; });
  }
  function logIn() { window.location.href = '/admin/#/login'; }
  return html`
    <div class="header-user">
      ${loggedIn ? html`
        <span class="header-user-name">${status.username} <span class="header-user-level">(${USER_LEVEL_LABELS[status.userLevel] || status.userLevel})</span></span>
        <button type="button" class="header-btn" onClick=${logOut}>Log out</button>
      ` : html`<button type="button" class="header-btn" onClick=${logIn}>Log in</button>`}
    </div>
  `;
}

render(html`<${App} />`, document.getElementById('app'));
