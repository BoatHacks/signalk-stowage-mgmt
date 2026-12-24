// Minimal allowlist-based sanitizer for untrusted floorplan SVG uploads.
//
// Floorplans are user-uploaded (or third-party-supplied) SVG files that get
// injected into the DOM via innerHTML for area-click/hover interaction
// (see FloorplanSvg in app-floorplan-modals.js). Raw SVG can carry <script>,
// event-handler attributes (onload/onerror/onclick/...), <foreignObject>
// HTML, and javascript:/data: URLs — all of which execute even when the
// markup is inserted via innerHTML. A floorplan only ever needs shapes,
// groups, gradients, and basic styling, so this strips everything else down
// to a conservative allowlist rather than trying to blocklist every known
// XSS vector.

var ALLOWED_TAGS = [
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'polygon', 'polyline',
  'line', 'text', 'tspan', 'defs', 'title', 'desc', 'style',
  'clippath', 'lineargradient', 'radialgradient', 'stop', 'symbol',
  'marker', 'pattern', 'image'
];

var ALLOWED_ATTRS = [
  'id', 'class', 'style', 'transform', 'd', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'points', 'viewbox',
  'xmlns', 'version', 'fill', 'fill-opacity', 'fill-rule', 'stroke',
  'stroke-width', 'stroke-opacity', 'stroke-linecap', 'stroke-linejoin',
  'stroke-dasharray', 'opacity', 'font-family', 'font-size', 'font-weight',
  'text-anchor', 'offset', 'stop-color', 'stop-opacity', 'gradientunits',
  'gradienttransform', 'preserveaspectratio', 'clip-path', 'clip-rule',
  'marker-start', 'marker-end', 'marker-mid', 'href', 'xlink:href'
];

// CSS inside <style> can't run script directly, but old/legacy engines
// supported script-like behavior via these constructs — stripped out
// wholesale rather than trying to parse CSS properly.
var UNSAFE_CSS_PATTERN = /expression\s*\(|@import|javascript:|-moz-binding|behavior\s*:/i;
var DANGEROUS_URL_PATTERN = /^\s*(javascript|data|vbscript):/i;

// href/xlink:href is permitted ONLY as an embedded raster data URI on <image>
// (floorplans are commonly traced over a plan photo). data:image/svg+xml is
// deliberately excluded — an SVG referenced this way can carry script — as are
// javascript:/vbscript:/remote URLs.
var SAFE_IMAGE_HREF_PATTERN = /^\s*data:image\/(png|jpe?g|gif|webp)[;,]/i;

function sanitizeAttributes(el) {
  Array.prototype.slice.call(el.attributes || []).forEach(function (attr) {
    var name = attr.name.toLowerCase();
    var value = attr.value || '';
    var isEventHandler = name.indexOf('on') === 0;
    var isAllowed = ALLOWED_ATTRS.indexOf(name) !== -1;
    var isHref = (name === 'href' || name === 'xlink:href');
    var isSafeImageHref = isHref && SAFE_IMAGE_HREF_PATTERN.test(value);
    var isDangerousUrl = DANGEROUS_URL_PATTERN.test(value);
    if (isEventHandler || !isAllowed || (isHref ? !isSafeImageHref : isDangerousUrl)) {
      el.removeAttribute(attr.name);
    }
  });
}

var ELEMENT_NODE = 1;
var TEXT_NODE = 3;
var CDATA_NODE = 4;

// Only elements and text survive. Comments, processing instructions and CDATA
// sections are read differently by the HTML parser behind innerHTML than by the
// XML parser used here, so markup hidden in them would become live elements.
function stripUnsafeNodes(node) {
  Array.prototype.slice.call(node.childNodes || []).forEach(function (child) {
    if (child.nodeType === TEXT_NODE) return;
    if (child.nodeType === CDATA_NODE) {
      node.replaceChild(node.ownerDocument.createTextNode(child.nodeValue), child);
      return;
    }
    if (child.nodeType !== ELEMENT_NODE) {
      node.removeChild(child);
      return;
    }
    var tag = child.tagName.toLowerCase();
    if (ALLOWED_TAGS.indexOf(tag) === -1) {
      node.removeChild(child);
      return;
    }
    sanitizeAttributes(child);
    if (tag === 'style') {
      // A stylesheet is text only; child elements are removed.
      Array.prototype.slice.call(child.children || []).forEach(function (el) { child.removeChild(el); });
      stripUnsafeNodes(child);
      if (UNSAFE_CSS_PATTERN.test(child.textContent || '')) child.textContent = '';
    } else {
      stripUnsafeNodes(child);
    }
  });
}

// Parses an SVG string, strips it down to an allowlist of safe
// elements/attributes, and returns the sanitized markup as a string — or
// null if the input doesn't parse as a valid SVG document.
export function sanitizeSvg(svgText) {
  var doc = new DOMParser().parseFromString(svgText || '', 'image/svg+xml');
  var root = doc.querySelector('svg');
  if (!root || doc.querySelector('parsererror')) return null;
  sanitizeAttributes(root);
  stripUnsafeNodes(root);
  return new XMLSerializer().serializeToString(root);
}
