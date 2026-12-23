import { html, useState, useEffect, useRef } from '../vendor/preact-htm-standalone.js';
import { useApp, Icon, IconBtn } from './app-core.js';
import { renderMarkdown } from './markdown.js';
import { isSplit, formatBytes, pathToRoot } from './helpers.js';

// ---------- attachments (lives inside the Item Properties modal) ----------

export function AttachmentsSection(props) {
  var app = useApp();
  var item = props.item;
  var fileInputRef = useRef(null);
  var uploadingState = useState(false);
  var uploading = uploadingState[0], setUploading = uploadingState[1];

  function handleFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    setUploading(true);
    // Upload sequentially — simplest way to avoid hammering the server (or
    // the boat's often-modest hardware) with many parallel disk writes when
    // someone selects a big batch of files at once.
    var chain = Promise.resolve();
    files.forEach(function (file) {
      chain = chain.then(function () { return app.uploadAttachment(item.id, file); });
    });
    chain.catch(function () {}).then(function () { setUploading(false); });
  }

  var attachments = app.attachments || [];

  return html`
    <div class="form-field">
      <label>Attachments <span class="hint">(manuals, spec sheets, receipts \u2014 any file type)</span></label>
      ${app.attachmentsLoading && !attachments.length ? html`<p class="hint">Loading\u2026</p>` : null}
      ${!app.attachmentsLoading && !attachments.length ? html`<p class="hint">No attachments yet.</p>` : null}
      ${attachments.length ? html`
        <ul class="attachment-list">
          ${attachments.map(function (att) {
            return html`
              <li key=${att.id} class="attachment-row">
                <a href=${app.attachmentUrl(item.id, att.id)} target="_blank" rel="noopener noreferrer" class="attachment-link" title=${'Open "' + att.filename + '"'}>
                  <${Icon} name="attachment" title="Attachment" />
                  <span class="attachment-name">${att.filename}</span>
                  <span class="attachment-size">${formatBytes(att.size)}</span>
                </a>
                <button type="button" class="icon-btn danger" title="Remove attachment" aria-label="Remove attachment"
                        onClick=${function () { app.deleteAttachment(item.id, att.id).catch(function () {}); }}>×</button>
              </li>
            `;
          })}
        </ul>
      ` : null}
      <label class="upload-btn">
        ${uploading ? 'Uploading\u2026' : '+ Add Attachment'}
        <input ref=${fileInputRef} type="file" multiple hidden disabled=${uploading}
               onChange=${function (e) { handleFiles(e.target.files); e.target.value = ''; }} />
      </label>
    </div>
  `;
}

// ---------- item properties modal ----------

// Per-site target inputs as strings keyed by site id, from the item's stored targets.
function siteTargetInputs(item) {
  var inputs = {};
  (item.site_targets || []).forEach(function (t) { inputs[t.site_id] = String(t.target_quantity); });
  return inputs;
}

export function ItemPropertiesModal() {
  var app = useApp();
  var item = app.propertiesModalItem;

  var nameState = useState('');
  var actualState = useState(0);
  var targetState = useState('');
  var notesState = useState('');
  var expiresAtState = useState('');
  var acquiredDateState = useState('');
  var pricePaidState = useState('');
  var unitState = useState('');
  var changeNoteState = useState('');
  var noteViewState = useState('show'); // 'show' | 'edit'
  var defaultLocationState = useState('');
  var siteTargetsState = useState({});

  useEffect(function () {
    if (!item) return;
    nameState[1](item.name);
    actualState[1](item.actual_quantity);
    targetState[1](item.target_quantity === null || item.target_quantity === undefined ? '' : String(item.target_quantity));
    notesState[1](item.notes || '');
    expiresAtState[1](item.expires_at || '');
    acquiredDateState[1](item.acquired_date || '');
    pricePaidState[1](item.price_paid === null || item.price_paid === undefined ? '' : String(item.price_paid));
    unitState[1](item.unit || '');
    changeNoteState[1]('');
    noteViewState[1]('show');
    defaultLocationState[1](item.default_location_id || '');
    siteTargetsState[1](siteTargetInputs(item));
  }, [item && item.id]);

  if (!item) return null;

  var name = nameState[0], setName = nameState[1];
  var actualQty = actualState[0], setActualQty = actualState[1];
  var targetQty = targetState[0], setTargetQty = targetState[1];
  var notes = notesState[0], setNotes = notesState[1];
  var expiresAt = expiresAtState[0], setExpiresAt = expiresAtState[1];
  var acquiredDate = acquiredDateState[0], setAcquiredDate = acquiredDateState[1];
  var pricePaid = pricePaidState[0], setPricePaid = pricePaidState[1];
  var unit = unitState[0], setUnit = unitState[1];
  var changeNote = changeNoteState[0], setChangeNote = changeNoteState[1];
  var noteView = noteViewState[0], setNoteView = noteViewState[1];
  var defaultLocationId = defaultLocationState[0], setDefaultLocationId = defaultLocationState[1];
  var siteTargets = siteTargetsState[0], setSiteTargets = siteTargetsState[1];

  function save() {
    var trimmedName = (name || '').trim();
    if (!trimmedName) return app.showToast('Name is required.');
    if (pricePaid !== '' && (isNaN(parseFloat(pricePaid)) || parseFloat(pricePaid) < 0)) {
      return app.showToast('Price paid must be a non-negative number.');
    }
    var body = {
      name: trimmedName,
      target_quantity: targetQty === '' ? null : Math.max(0, parseInt(targetQty, 10) || 0),
      notes: notes || null,
      expires_at: expiresAt || null,
      acquired_date: acquiredDate || null,
      price_paid: pricePaid === '' ? null : Math.round(parseFloat(pricePaid) * 100) / 100,
      unit: unit.trim() || null,
      note: changeNote || null
    };
    if (!isSplit(item)) body.actual_quantity = Math.max(0, parseInt(actualQty, 10) || 0);
    else body.default_location_id = defaultLocationId || null;
    var targetChanges = !app.multiSite ? [] : app.sites.filter(function (s) {
      var current = (item.site_targets || []).find(function (t) { return t.site_id === s.id; });
      var wanted = (siteTargets[s.id] || '').trim();
      return wanted !== (current ? String(current.target_quantity) : '');
    });
    app.updateItem(item.id, body).then(function () {
      return targetChanges.reduce(function (chain, s) {
        var wanted = (siteTargets[s.id] || '').trim();
        return chain.then(function () {
          return app.setSiteTarget(item.id, s.id, wanted === '' ? null : Math.max(0, parseInt(wanted, 10) || 0));
        });
      }, Promise.resolve());
    }).then(app.closePropertiesModal).catch(function () {});
  }

  return html`
    <div class="modal-overlay" onClick=${function (e) { if (e.target === e.currentTarget) app.closePropertiesModal(); }}>
      <div class="modal modal-wide">
        <div class="modal-header">
          <h2>Properties for "${item.name}"</h2>
          <div class="modal-header-actions">
            <button type="button" class="primary-btn" onClick=${save}>Save</button>
            <button class="modal-close" aria-label="Close" onClick=${app.closePropertiesModal}>×</button>
          </div>
        </div>

        <div class="form-field">
          <label>Name</label>
          <input type="text" value=${name} onInput=${function (e) { setName(e.target.value); }} />
        </div>

        <div class="properties-quick-actions">
          <${IconBtn} icon="photo" title="Add photo" onClick=${function () { app.openPhotoModal(item); }} />
          <${IconBtn} icon="add-tag" title="Add category" onClick=${function () { app.openCategoryModal(item); }} />
        </div>

        <div class="form-field-row">
          <div class="form-field">
            <label>Actual Quantity</label>
            ${isSplit(item) ? html`
              <input type="text" readonly value=${'\u00d7' + item.actual_quantity + ' (split across ' + item.placements.length + ' locations)'} />
              <span class="hint">Split items' quantity can only be changed via the Split dialog.
                <button type="button" class="link-btn" onClick=${function () { app.closePropertiesModal(); app.openSplitModal(item, item.placements[0].location_id); }}>Open Split dialog</button>
              </span>
            ` : html`
              <input type="number" min="0" step="1" value=${actualQty} onInput=${function (e) { setActualQty(e.target.value); }} />
            `}
          </div>
          <div class="form-field">
            <label>Target Quantity</label>
            <input type="number" min="0" step="1" placeholder="none" value=${targetQty} onInput=${function (e) { setTargetQty(e.target.value); }} />
          </div>
          <div class="form-field">
            <label>Unit <span class="hint">(optional)</span></label>
            <input type="text" maxlength="16" placeholder="e.g. Kg, L, m" value=${unit} onInput=${function (e) { setUnit(e.target.value); }} />
          </div>
        </div>

        ${app.multiSite && app.sites.length > 1 ? html`
          <div class="form-field">
            <label>Target per site <span class="hint">(optional)</span></label>
            ${app.sites.map(function (s) {
              return html`
                <div class="site-target-row" key=${s.id}>
                  <span class="site-target-name">${s.name}</span>
                  <input type="number" min="0" step="1" aria-label=${'Target at ' + s.name}
                         placeholder=${s.is_vessel ? (targetQty === '' ? 'none' : 'item target') : 'none'}
                         value=${siteTargets[s.id] || ''}
                         onInput=${function (e) {
                           var value = e.target.value;
                           setSiteTargets(function (prev) { var next = Object.assign({}, prev); next[s.id] = value; return next; });
                         }} />
                </div>
              `;
            })}
            <span class="hint">A site's own target replaces the item target for that site. Without one, the item target applies to the vessel site only.</span>
          </div>
        ` : null}

        ${isSplit(item) ? html`
          <div class="form-field">
            <label>Default Storage Location <span class="hint">(optional)</span></label>
            <select value=${defaultLocationId} onChange=${function (e) { setDefaultLocationId(e.target.value); }}>
              <option value="">None — quick +/− edits stay disabled elsewhere</option>
              ${item.placements.filter(function (p) { return p.location_id; }).map(function (p) {
                return html`<option key=${p.location_id} value=${p.location_id}>${pathToRoot(app.allData, p.location_id) || p.location_name || 'unnamed'}</option>`;
              })}
            </select>
            <span class="hint">The quick +/− quantity editors on Overview, Categories, etc. act on the stock at
              this location — e.g. beans mostly live in the galley, but there are a few cans in the bilge too.</span>
          </div>
        ` : null}

        <div class="form-field">
          <label>Expiration Date <span class="hint">(optional)</span></label>
          <input type="date" value=${expiresAt} onInput=${function (e) { setExpiresAt(e.target.value); }} />
        </div>

        <div class="form-field-row">
          <div class="form-field">
            <label>Acquired Date <span class="hint">(optional)</span></label>
            <input type="date" value=${acquiredDate} onInput=${function (e) { setAcquiredDate(e.target.value); }} />
          </div>
          <div class="form-field">
            <label>Price Paid <span class="hint">(optional)</span></label>
            <input type="number" min="0" step="0.01" placeholder="none" value=${pricePaid}
                   onInput=${function (e) { setPricePaid(e.target.value); }} />
          </div>
        </div>

        <div class="form-field">
          <label>Reason for quantity change <span class="hint">(optional, shown in the Store Log)</span></label>
          <input type="text" placeholder="e.g. used some for repairs, restocked at the chandlery\u2026" value=${changeNote}
                 onInput=${function (e) { setChangeNote(e.target.value); }} />
        </div>

        <div class="form-field">
          <label>Notes</label>
          <div class="notes-editor-tabs">
            <button type="button" class=${'notes-editor-tab' + (noteView === 'show' ? ' active' : '')} onClick=${function () { setNoteView('show'); }}>Show</button>
            <button type="button" class=${'notes-editor-tab' + (noteView === 'edit' ? ' active' : '')} onClick=${function () { setNoteView('edit'); }}>Edit</button>
          </div>
          ${noteView === 'edit' ? html`
            <textarea class="notes-textarea" placeholder="Markdown supported: **bold**, _italic_, # headings, - lists, \`code\`, [links](url)…"
                      value=${notes} onInput=${function (e) { setNotes(e.target.value); }}></textarea>
            <div class="notes-preview-label">Preview</div>
          ` : null}
          <div class="notes-preview" dangerouslySetInnerHTML=${{ __html: renderMarkdown(notes) }}></div>
        </div>

        <${AttachmentsSection} item=${item} />
      </div>
    </div>
  `;
}

// ---------- category assignment modal ----------

export function CategoryModal() {
  var app = useApp();
  var item = app.categoryModalItem;
  var newNameState = useState('');
  var newName = newNameState[0], setNewName = newNameState[1];

  useEffect(function () { setNewName(''); }, [item ? item.id : null]);

  if (!item) return null;
  var liveItem = app.data.items.find(function (i) { return i.id === item.id; }) || item;
  var assignedIds = {};
  (liveItem.categories || []).forEach(function (c) { assignedIds[c.id] = true; });

  function createCategory() {
    var name = newName.trim();
    if (!name) return;
    app.createCategory(name).then(function () { setNewName(''); }).catch(function () {});
  }

  return html`
    <div class="modal-overlay" onClick=${function (e) { if (e.target === e.currentTarget) app.closeCategoryModal(); }}>
      <div class="modal">
        <div class="modal-header">
          <h2>Categories for "${liveItem.name}"</h2>
          <button class="modal-close" aria-label="Close" onClick=${app.closeCategoryModal}>×</button>
        </div>
        <p class="hint">Click a category to assign or remove it.</p>
        <div class="category-chip-list">
          ${!app.data.categories.length ? html`<span class="category-chip-empty">No categories exist yet. Create one below.</span>` : null}
          ${app.data.categories.map(function (cat) {
            var isAssigned = !!assignedIds[cat.id];
            return html`
              <button type="button" key=${cat.id} class=${'category-chip' + (isAssigned ? ' assigned' : '')}
                      onClick=${function () {
                        var action = isAssigned ? app.removeItemCategory(item.id, cat.id) : app.addItemCategory(item.id, cat.id);
                        action.catch(function () {});
                      }}><span class="type-icon"><${Icon} name="tag" title="Category" /></span>${cat.name}</button>
            `;
          })}
        </div>
        <div class="modal-footer">
          <input type="text" placeholder="New category name" value=${newName}
                 onInput=${function (e) { setNewName(e.target.value); }}
                 onKeyDown=${function (e) { if (e.key === 'Enter') createCategory(); }} />
          <${IconBtn} icon="add-tag" title="Create new category" onClick=${createCategory} />
        </div>
      </div>
    </div>
  `;
}

// ---------- bulk category assignment modal (Inventory tab bulk actions) ----------

// Unlike CategoryModal, this only adds a category to every selected item —
// no toggle/remove, since the selected items can already have differing
// category sets and there's no single "assigned" state to show per chip.
export function BulkCategoryModal() {
  var app = useApp();
  var newNameState = useState('');
  var newName = newNameState[0], setNewName = newNameState[1];

  if (!app.bulkCategoryModalOpen) return null;
  var count = app.selectedChipKeys.size;

  function createCategory() {
    var name = newName.trim();
    if (!name) return;
    app.createCategory(name).then(function () { setNewName(''); }).catch(function () {});
  }

  function pick(categoryId) {
    if (app.bulkActionPending) return;
    app.bulkAddCategoryToSelection(categoryId).then(function () { app.closeBulkCategoryModal(); }).catch(function () {});
  }

  return html`
    <div class="modal-overlay" onClick=${function (e) { if (e.target === e.currentTarget) app.closeBulkCategoryModal(); }}>
      <div class="modal">
        <div class="modal-header">
          <h2>Add category to ${count} item${count === 1 ? '' : 's'}</h2>
          <button class="modal-close" aria-label="Close" onClick=${app.closeBulkCategoryModal}>×</button>
        </div>
        <p class="hint">Click a category to add it to every selected item.</p>
        <div class="category-chip-list">
          ${!app.data.categories.length ? html`<span class="category-chip-empty">No categories exist yet. Create one below.</span>` : null}
          ${app.data.categories.map(function (cat) {
            return html`
              <button type="button" key=${cat.id} class="category-chip" disabled=${app.bulkActionPending}
                      onClick=${function () { pick(cat.id); }}><span class="type-icon"><${Icon} name="tag" title="Category" /></span>${cat.name}</button>
            `;
          })}
        </div>
        <div class="modal-footer">
          <input type="text" placeholder="New category name" value=${newName}
                 onInput=${function (e) { setNewName(e.target.value); }}
                 onKeyDown=${function (e) { if (e.key === 'Enter') createCategory(); }} />
          <${IconBtn} icon="add-tag" title="Create new category" onClick=${createCategory} />
        </div>
      </div>
    </div>
  `;
}

// ---------- export as markdown modal ----------

export function ExportModal() {
  var app = useApp();
  if (!app.exportModalContent) return null;

  function copy() {
    var text = app.exportModalContent;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { app.showToast('Copied to clipboard.'); }).catch(function () {
        app.showToast('Could not copy automatically — please select and copy manually.');
      });
    } else {
      app.showToast('Clipboard API not available — please select and copy manually.');
    }
  }

  return html`
    <div class="modal-overlay" onClick=${function (e) { if (e.target === e.currentTarget) app.closeExportModal(); }}>
      <div class="modal modal-wide">
        <div class="modal-header">
          <h2>Export as Markdown</h2>
          <button class="modal-close" aria-label="Close" onClick=${app.closeExportModal}>×</button>
        </div>
        <p class="hint">Select all and copy, or use the button below.</p>
        ${app.exportCategories.length > 1 && html`
          <fieldset class="export-categories">
            <legend>Only these categories (none checked: all)</legend>
            ${app.exportCategories.map(function (c) {
              return html`
                <label key=${c.id}>
                  <input type="checkbox" checked=${app.exportCategoryIds.indexOf(c.id) !== -1}
                         onChange=${function () { app.toggleExportCategory(c.id); }} />
                  ${c.name}
                </label>
              `;
            })}
          </fieldset>
        `}
        <textarea class="notes-textarea export-textarea" readonly value=${app.exportModalContent}></textarea>
        <div class="modal-footer">
          ${app.exportPrintKind && html`
            <button type="button" onClick=${function () { app.openPrintExport(app.exportPrintKind, null, app.exportCategoryIds); }}>Export PDF</button>
          `}
          <button type="button" class="primary-btn" onClick=${copy}>Copy to Clipboard</button>
        </div>
      </div>
    </div>
  `;
}
