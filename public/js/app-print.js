import { html, useState, useEffect } from '../vendor/preact-htm-standalone.js';
import { useApp } from './app-core.js';
import { api } from './api.js';
import { renderMarkdown } from './markdown.js';
import { exportFilter, exportEntries, categoriesOf, buildInventoryMarkdown, buildShoppingListMarkdown, shoppingListCategories, settleLimited } from './helpers.js';

var KINDS = [['valuation', 'Valuation list'], ['shopping', 'Shopping list'], ['inventory', 'Inventory']];

function quantityText(quantity, item) {
  return quantity + (item.unit ? ' ' + item.unit : '');
}

function placeText(place, multiSite) {
  var path = place.path || 'Not stored';
  return multiSite && place.site ? place.site + ': ' + path : path;
}

function ValuationDocument({ entries, attachments, multiSite }) {
  // In the saved PDF the index links to the item's page; on screen a hash
  // change would be taken for app navigation, so scroll instead.
  function jump(e, id) {
    e.preventDefault();
    document.getElementById(id).scrollIntoView();
  }

  return html`
    <h1>Valuation list</h1>
    <p>${new Date().toLocaleDateString()} \u2014 ${entries.length} items</p>
    <table class="print-index">
      <thead><tr><th>No.</th><th>Name</th><th>Location</th><th>Quantity</th></tr></thead>
      <tbody>
        ${entries.map(function (entry, i) {
          var id = 'print-item-' + (i + 1);
          return html`
            <tr key=${entry.item.id}>
              <td>${i + 1}</td>
              <td><a href=${'#' + id} onClick=${function (e) { jump(e, id); }}>${entry.item.name}</a></td>
              <td>${entry.places.map(function (p) { return placeText(p, multiSite); }).join('; ')}</td>
              <td>${quantityText(entry.places.reduce(function (sum, p) { return sum + p.quantity; }, 0), entry.item)}</td>
            </tr>
          `;
        })}
      </tbody>
    </table>
    ${entries.map(function (entry, i) {
      var item = entry.item;
      var files = attachments[item.id];
      var images = (files || []).filter(function (f) { return /^image\//.test(f.mime_type); });
      return html`
        <article class="print-item" id=${'print-item-' + (i + 1)} key=${item.id}>
          <h2>${i + 1}. ${item.name}</h2>
          ${item.thumbnail ? html`<img class="print-photo" src=${item.thumbnail} alt="" />` : null}
          <dl>
            <dt>Categories</dt>
            <dd>${(item.categories || []).map(function (c) { return c.name; }).join(', ') || '\u2014'}</dd>
            <dt>Location</dt>
            ${entry.places.map(function (p, n) {
              return html`<dd key=${n}>${placeText(p, multiSite)}: ${quantityText(p.quantity, item)}</dd>`;
            })}
            <dt>Price paid</dt>
            <dd>${item.price_paid === null || item.price_paid === undefined ? '\u2014' : item.price_paid.toFixed(2)}</dd>
            <dt>Acquired</dt>
            <dd>${item.acquired_date || '\u2014'}</dd>
            <dt>Notes</dt>
            <dd class="print-notes">${item.notes || '\u2014'}</dd>
            <dt>Attachments</dt>
            <dd>${files === null ? 'Could not be loaded' : (files || []).map(function (f) { return f.filename; }).join(', ') || '\u2014'}</dd>
          </dl>
          ${images.map(function (f) {
            return html`<img class="print-attachment" key=${f.id} src=${api.attachmentUrl(item.id, f.id)} alt=${f.filename} />`;
          })}
        </article>
      `;
    })}
  `;
}

// Resolves once every image in the preview has loaded or failed.
function imagesSettled() {
  var images = Array.prototype.slice.call(document.querySelectorAll('.print-area img'));
  return Promise.all(images.map(function (img) {
    if (img.complete) return null;
    return new Promise(function (resolve) { img.onload = img.onerror = resolve; });
  }));
}

function PrintDialog({ request }) {
  var app = useApp();
  var kindState = useState(request.kind);
  var kind = kindState[0];
  var categoryState = useState(request.categoryIds || []);
  var categoryIds = categoryState[0];
  var attachmentState = useState({});
  var attachments = attachmentState[0];

  var data = app.allData;
  var sites = app.multiSite ? app.sites : [];
  var site = app.activeSite;
  var keys = request.keys;
  var include = exportFilter(data, { keys: keys, categoryIds: categoryIds, site: site, sites: sites });
  var entries = exportEntries(data, include, sites);

  var shoppingData = data;
  if (keys) {
    var selected = new Set(entries.map(function (e) { return e.item.id; }));
    shoppingData = Object.assign({}, data, { items: data.items.filter(function (i) { return selected.has(i.id); }) });
  }
  var shoppingOptions = { site: site, sites: sites };

  var categories = keys ? [] : kind === 'shopping'
    ? shoppingListCategories(data, shoppingOptions)
    : categoriesOf(exportEntries(data, exportFilter(data, { site: site, sites: sites }), sites).map(function (e) { return e.item; }));

  var missing = kind !== 'valuation' ? [] : entries.filter(function (e) { return attachments[e.item.id] === undefined; });

  useEffect(function () {
    if (!missing.length) return;
    var cancelled = false;
    var ids = missing.map(function (e) { return e.item.id; });
    settleLimited(ids, function (id) { return id; }, api.listAttachments, 4).then(function (results) {
      if (cancelled) return;
      attachmentState[1](function (known) {
        var next = Object.assign({}, known);
        results.forEach(function (r, i) { next[ids[i]] = r.status === 'fulfilled' ? r.value : null; });
        return next;
      });
    });
    return function () { cancelled = true; };
  }, [kind, categoryIds]);

  function toggle(id) {
    categoryState[1](categoryIds.indexOf(id) === -1
      ? categoryIds.concat(id)
      : categoryIds.filter(function (x) { return x !== id; }));
  }

  var markdown = kind === 'shopping' ? buildShoppingListMarkdown(shoppingData, keys ? [] : categoryIds, shoppingOptions)
    : kind === 'inventory' ? '# Inventory\n\n' + buildInventoryMarkdown(data, include)
      : null;

  return html`
    <div class="modal-overlay" onClick=${function (e) { if (e.target === e.currentTarget) app.closePrintExport(); }}>
      <div class="modal modal-wide">
        <div class="modal-header">
          <h2>Export PDF</h2>
          <button class="modal-close" aria-label="Close" onClick=${app.closePrintExport}>\u00d7</button>
        </div>
        <div class="print-controls">
          <p class="hint">Print, then choose "Save as PDF" in the print dialog.</p>
          <div class="export-categories">
            ${KINDS.map(function (k) {
              return html`
                <label key=${k[0]}>
                  <input type="radio" name="print-kind" checked=${kind === k[0]} onChange=${function () { kindState[1](k[0]); }} />
                  ${k[1]}
                </label>
              `;
            })}
          </div>
          ${keys ? html`<p class="hint">Only the selected items.</p>` : null}
          ${categories.length > 1 ? html`
            <fieldset class="export-categories">
              <legend>Only these categories (none checked: all)</legend>
              ${categories.map(function (c) {
                return html`
                  <label key=${c.id}>
                    <input type="checkbox" checked=${categoryIds.indexOf(c.id) !== -1} onChange=${function () { toggle(c.id); }} />
                    ${c.name}
                  </label>
                `;
              })}
            </fieldset>
          ` : null}
        </div>
        <div class="print-area">
          ${markdown === null
            ? html`<${ValuationDocument} entries=${entries} attachments=${attachments} multiSite=${app.multiSite} />`
            : html`<div key=${kind} dangerouslySetInnerHTML=${{ __html: renderMarkdown(markdown) }}></div>`}
        </div>
        <div class="modal-footer">
          <button type="button" class="primary-btn" disabled=${missing.length > 0}
                  onClick=${function () { imagesSettled().then(function () { window.print(); }); }}>
            ${missing.length ? 'Loading\u2026' : 'Print'}
          </button>
        </div>
      </div>
    </div>
  `;
}

export function PrintExportModal() {
  var app = useApp();
  if (!app.printExport) return null;
  return html`<${PrintDialog} request=${app.printExport} />`;
}
