export function escapeHtml(value) {
  return String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

export function renderInline(text) {
  const codeSpans = [];
  let s = escapeHtml(text);
  s = s.replace(/`([^`]+)`/g, (_, code) => {
    codeSpans.push(code);
    return `\u0000CODE${codeSpans.length - 1}\u0000`;
  });
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
    return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => `<code>${codeSpans[Number(idx)]}</code>`);
  return s;
}

function splitTableRow(row) {
  let s = String(row || '').trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|')) s = s.slice(0, -1);
  return s.split('|').map((c) => c.trim());
}

function isTableSeparator(line) {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function isBlockStart(lines, i) {
  const line = lines[i];
  if (!line || !line.trim()) return true;
  if (/^\s*```/.test(line)) return true;
  if (/^#{1,4}\s+/.test(line)) return true;
  if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) return true;
  if (/^\s*>\s?/.test(line)) return true;
  if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) return true;
  if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) return true;
  return false;
}

function buildListHtml(items) {
  const baseIndent = items[0].indent;
  let html = '';
  const stack = [];
  for (const item of items) {
    const tag = item.ordered ? 'ol' : 'ul';
    if (!stack.length) {
      html += `<${tag}>`;
      stack.push({ indent: baseIndent, tag });
    } else if (item.indent > stack[stack.length - 1].indent) {
      html += `<${tag}>`;
      stack.push({ indent: item.indent, tag });
    } else {
      while (stack.length > 1 && item.indent < stack[stack.length - 1].indent) {
        const top = stack.pop();
        html += `</li></${top.tag}>`;
      }
      if (item.ordered !== (stack[stack.length - 1].tag === 'ol')) {
        // 리스트 종류가 바뀌면 현재 리스트를 닫고 새로 연다
        const top = stack.pop();
        html += `</li></${top.tag}><${tag}>`;
        stack.push({ indent: item.indent, tag });
      } else {
        html += '</li>';
      }
    }
    const plain = item.text.replace(/\*\*|__|`/g, '');
    const repro = plain.match(/^재현\s*키워드\s*[:：]\s*(.+)$/);
    if (repro) {
      html += `<li class="repro"><span class="repro-label">재현 키워드</span><span class="repro-value">${renderInline(repro[1])}</span>`;
    } else {
      html += `<li>${renderInline(item.text)}`;
    }
  }
  while (stack.length) {
    const top = stack.pop();
    html += `</li></${top.tag}>`;
  }
  return html;
}

export function renderMarkdown(markdown) {
  const lines = String(markdown || '')
    .replace(/\r\n?/g, '\n')
    .split('\n');
  let html = '';
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    if (/^\s*```/.test(line)) {
      const code = [];
      i += 1;
      while (i < lines.length && !/^\s*```/.test(lines[i])) {
        code.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      html += `<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`;
      continue;
    }
    const heading = line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const level = heading[1].length;
      html += `<h${level}>${renderInline(heading[2])}</h${level}>`;
      i += 1;
      continue;
    }
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) {
      html += '<hr>';
      i += 1;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      const aligns = splitTableRow(lines[i + 1]).map((c) => {
        if (/^:-+:$/.test(c)) return 'center';
        if (/^-+:$/.test(c)) return 'right';
        return 'left';
      });
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      let table = '<div class="md-table-wrap"><table><thead><tr>';
      headers.forEach((h, idx) => {
        table += `<th style="text-align:${aligns[idx] || 'left'}">${renderInline(h)}</th>`;
      });
      table += '</tr></thead><tbody>';
      for (const row of rows) {
        table += '<tr>';
        headers.forEach((_, idx) => {
          table += `<td style="text-align:${aligns[idx] || 'left'}">${renderInline(row[idx] || '')}</td>`;
        });
        table += '</tr>';
      }
      table += '</tbody></table></div>';
      html += table;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const quote = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      html += `<blockquote>${quote.map(renderInline).join('<br>')}</blockquote>`;
      continue;
    }
    if (/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) {
      const items = [];
      const baseIndent = line.match(/^\s*/)[0].length;
      while (i < lines.length) {
        const l = lines[i];
        if (!l.trim()) {
          const next = lines[i + 1];
          if (next && /^\s*(?:[-*+]|\d+[.)])\s+/.test(next) && next.match(/^\s*/)[0].length >= baseIndent) {
            i += 1;
            continue;
          }
          break;
        }
        const m = l.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)$/);
        if (!m || m[1].length < baseIndent) break;
        items.push({ indent: m[1].length, ordered: /\d/.test(m[2]), text: m[3] });
        i += 1;
      }
      html += buildListHtml(items);
      continue;
    }
    const para = [];
    while (i < lines.length && !isBlockStart(lines, i)) {
      para.push(lines[i].trim());
      i += 1;
    }
    if (para.length) html += `<p>${para.map(renderInline).join('<br>')}</p>`;
    else i += 1;
  }
  return html;
}

export function stripMarkdown(markdown) {
  return String(markdown || '')
    .replace(/\r\n?/g, '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .split('\n')
    .filter((line) => !/^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line))
    .map((line) =>
      line
        .replace(/^\s*#{1,6}\s*/, '')
        .replace(/^\s*>\s?/, '')
        .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, '')
        .replace(/\*\*|__|`/g, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/\|/g, ' ')
    )
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}
