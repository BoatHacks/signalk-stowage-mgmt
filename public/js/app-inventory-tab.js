import { html, useRef, useMemo } from '../vendor/preact-htm-standalone.js';
import { useApp, IconBtn } from './app-core.js';
import { LocationNode } from './app-nodes.js';
import { childLocations, filterQuery } from './helpers.js';

export function InventoryTab() {
  var app = useApp();
  var topLevel = childLocations(app.data, null).filter(function (l) { return l.type === 'storage_space'; });
  var importFileRef = useRef(null);
  var importModeRef = useRef('replace');
  var filter = useMemo(function () { return filterQuery(app.data, app.searchQuery); }, [app.data, app.searchQuery]);

  function startImport (mode) {
    importModeRef.current = mode;
    importFileRef.current && importFileRef.current.click();
  }

  function handleImportFile (e) {
    var file = e.target.files && e.target.files[0];
    var mode = importModeRef.current;
    e.target.value = ''; // allow re-selecting the same file next time
    if (!file) return;
    file.text().then(function (text) {
      var payload;
      try {
        payload = JSON.parse(text);
      } catch (err) {
        app.showToast('That file is not valid JSON.');
        return;
      }
      var itemCount = Array.isArray(payload.items) ? payload.items.length : 0;
      var locationCount = Array.isArray(payload.locations) ? payload.locations.length : 0;
      var warning = mode === 'merge'
        ? 'Merging will ADD this file\u2019s contents (' + itemCount + ' items, ' + locationCount +
          ' locations) alongside your current inventory, without deleting anything. Categories are ' +
          'matched to existing ones by name; a storage space/container with a name that already exists ' +
          'at the same level is renamed to avoid a clash. Continue?'
        : 'Importing will DELETE all current items, storage spaces, containers, and ' +
          'categories, replacing them with this file\u2019s contents (' + itemCount + ' items, ' +
          locationCount + ' locations). Floorplans and attachment files are not affected. ' +
          'This can\u2019t be undone \u2014 consider exporting a fresh backup first if you haven\u2019t already. Continue?';
      if (!confirm(warning)) return;
      app.importSnapshot(payload, mode).catch(function () {});
    });
  }

  return html`
    <section class="tab-panel active">
      <div class="toolbar">
        <${IconBtn} icon="add-cabinet" title="Add storage space" onClick=${function () { app.addStorageSpace(); }} />
        <button type="button" onClick=${function () { app.openExportModal('inventory'); }}>Export as Markdown</button>
        <button type="button" onClick=${function () { app.exportSnapshot().catch(function () {}); }}>Export to JSON</button>
        <button type="button" onClick=${app.exportCsv}>Export to CSV</button>
        <button type="button" onClick=${function () { app.openPrintExport('valuation'); }}>Export PDF</button>
        <button type="button" onClick=${function () { startImport('replace'); }}>Import from JSON</button>
        <button type="button" onClick=${function () { startImport('merge'); }}>Merge from JSON</button>
        <input ref=${importFileRef} type="file" accept="application/json,.json" hidden onChange=${handleImportFile} />
        <button type="button" onClick=${app.openPrintLabelsModal}>Print Labels</button>
        <button type="button" onClick=${app.toggleCollapseAll}>
          ${app.allCollapsed() ? 'Expand All' : 'Collapse All'}
        </button>
      </div>
      ${app.editMode && app.selectedChipKeys.size ? html`
        <div class="bulk-toolbar">
          <span class="bulk-toolbar-count">${app.selectedChipKeys.size} selected</span>
          <button type="button" disabled=${app.bulkActionPending}
                  onClick=${function () { app.openMoveModal('bulk-items', { id: 'bulk-move', name: app.selectedChipKeys.size + ' items' }); }}>
            Move
          </button>
          <button type="button" disabled=${app.bulkActionPending}
                  onClick=${function () { app.openPrintExport('valuation', app.selectedChipKeys); }}>
            Export PDF
          </button>
          <button type="button" disabled=${app.bulkActionPending} onClick=${app.openBulkCategoryModal}>
            Add category
          </button>
          <button type="button" class="danger" disabled=${app.bulkActionPending}
                  title="Delete selected items"
                  onClick=${function () { app.bulkDeleteSelection().catch(function () {}); }}>
            Delete
          </button>
          <button type="button" disabled=${app.bulkActionPending} onClick=${app.clearSelection}>
            Clear selection
          </button>
        </div>
      ` : null}
      <div class="tree">
        ${!topLevel.length ? html`<p class="hint">No storage spaces created yet.</p>` : null}
        ${filter.locationIds && !filter.locationIds.size ? html`<p class="hint">No matches for "${app.searchQuery}".</p>` : null}
        ${topLevel.map(function (loc) { return html`<${LocationNode} loc=${loc} filter=${filter} key=${loc.id} />`; })}
      </div>
    </section>
  `;
}
