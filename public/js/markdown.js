// Small, dependency-free markdown-ish renderer covering the basics:
// headings, bold/italic, inline code, links, unordered/ordered lists, and
// paragraphs. Not a full CommonMark implementation — just enough for item
// notes. (Ported unchanged from the original vanilla-JS app.)

// Quotes are escaped too, because link addresses are placed inside an
// attribute.
function escapeHtml(str) {
  return (str == null ? '' : String(str))
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Web, mail and phone addresses, plus anything without a scheme.
var SAFE_LINK_PATTERN = /^(https?:|mailto:|tel:|[^:]*([\/?#]|$))/i;

export function renderMarkdown(src) {
  var escaped = escapeHtml(src || '');
  var lines = escaped.split('\n');
  var htmlLines = [];
  var inUl = false;
  var inOl = false;

  function closeLists() {
    if (inUl) { htmlLines.push('</ul>'); inUl = false; }
    if (inOl) { htmlLines.push('</ol>'); inOl = false; }
  }

  function inline(text) {
    return text
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/_([^_]+)_/g, '<em>$1</em>')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, function (match, label, url) {
        if (!SAFE_LINK_PATTERN.test(url.trim())) return match;
        return '<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + label + '</a>';
      });
  }

  for (var i = 0; i < lines.length; i++) {
    var line = lines[i].trim();
    var heading = line.match(/^(#{1,6})\s+(.*)$/);
    var ulItem = line.match(/^[-*]\s+(.*)$/);
    var olItem = line.match(/^\d+\.\s+(.*)$/);

    if (heading) {
      closeLists();
      var level = heading[1].length;
      htmlLines.push('<h' + level + '>' + inline(heading[2]) + '</h' + level + '>');
    } else if (ulItem) {
      if (!inUl) { closeLists(); htmlLines.push('<ul>'); inUl = true; }
      htmlLines.push('<li>' + inline(ulItem[1]) + '</li>');
    } else if (olItem) {
      if (!inOl) { closeLists(); htmlLines.push('<ol>'); inOl = true; }
      htmlLines.push('<li>' + inline(olItem[1]) + '</li>');
    } else if (line === '') {
      closeLists();
    } else {
      closeLists();
      htmlLines.push('<p>' + inline(line) + '</p>');
    }
  }
  closeLists();
  return htmlLines.join('\n') || '<p class="hint">Nothing to preview yet.</p>';
}

export { escapeHtml };
