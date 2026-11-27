/**
 * Lightweight zero-dependency TOML parser & serializer focused on
 * coding agent configuration files (such as Codex ~/.codex/config.toml).
 */

function stripComment(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
    } else if (inSingle) {
      if (ch === "'") {
        inSingle = false;
      }
    } else {
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === '#') return line.slice(0, i);
    }
  }
  return line;
}

function splitTablePath(header) {
  const segments = [];
  let i = 0;
  const len = header.length;

  while (i < len) {
    while (i < len && /\s/.test(header[i])) i++;
    if (i >= len) break;

    if (header[i] === '"' || header[i] === "'") {
      const quote = header[i++];
      let buf = '';
      let escaped = false;
      while (i < len) {
        const ch = header[i++];
        if (quote === '"' && escaped) {
          buf += unescapeChar(ch);
          escaped = false;
        } else if (quote === '"' && ch === '\\') {
          escaped = true;
        } else if (ch === quote) {
          break;
        } else {
          buf += ch;
        }
      }
      segments.push(buf);
      while (i < len && /\s/.test(header[i])) i++;
      if (header[i] === '.') i++;
    } else {
      let start = i;
      while (i < len && header[i] !== '.') i++;
      segments.push(header.slice(start, i).trim());
      if (header[i] === '.') i++;
    }
  }

  return segments.filter(Boolean);
}

function unescapeChar(ch) {
  switch (ch) {
    case 'n': return '\n';
    case 'r': return '\r';
    case 't': return '\t';
    case 'b': return '\b';
    case 'f': return '\f';
    case '"': return '"';
    case '\\': return '\\';
    default: return ch;
  }
}

function parseDoubleQuoted(str) {
  let out = '';
  let escaped = false;
  for (let i = 1; i < str.length - 1; i++) {
    const ch = str[i];
    if (escaped) {
      out += unescapeChar(ch);
      escaped = false;
    } else if (ch === '\\') {
      escaped = true;
    } else {
      out += ch;
    }
  }
  return out;
}

function splitTopLevel(content, delimiter = ',') {
  const parts = [];
  let buf = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let depthBracket = 0;
  let depthBrace = 0;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i];
    if (inDouble) {
      buf += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
    } else if (inSingle) {
      buf += ch;
      if (ch === "'") inSingle = false;
    } else {
      if (ch === '"') {
        inDouble = true;
        buf += ch;
      } else if (ch === "'") {
        inSingle = true;
        buf += ch;
      } else if (ch === '[') {
        depthBracket++;
        buf += ch;
      } else if (ch === ']') {
        depthBracket--;
        buf += ch;
      } else if (ch === '{') {
        depthBrace++;
        buf += ch;
      } else if (ch === '}') {
        depthBrace--;
        buf += ch;
      } else if (ch === delimiter && depthBracket === 0 && depthBrace === 0) {
        if (buf.trim() !== '') parts.push(buf.trim());
        buf = '';
      } else {
        buf += ch;
      }
    }
  }

  if (buf.trim() !== '') parts.push(buf.trim());
  return parts;
}

function findAssignmentIndex(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else {
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === '=') return i;
    }
  }
  return -1;
}

function parseValue(raw) {
  const s = raw.trim();
  if (!s) return '';
  if (s === 'true') return true;
  if (s === 'false') return false;

  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    return parseDoubleQuoted(s);
  }
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1);
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ',').map(parseValue);
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1).trim();
    const obj = {};
    if (!inner) return obj;
    for (const pair of splitTopLevel(inner, ',')) {
      const idx = findAssignmentIndex(pair);
      if (idx === -1) continue;
      const keyParts = splitTablePath(pair.slice(0, idx).trim());
      const val = parseValue(pair.slice(idx + 1));
      setNested(obj, keyParts, val);
    }
    return obj;
  }
  if (/^[+-]?\d+$/.test(s)) return Number.parseInt(s, 10);
  if (/^[+-]?\d+\.\d+$/.test(s)) return Number.parseFloat(s);
  return s;
}

function setNested(root, pathParts, value) {
  if (!pathParts.length) return;
  let cur = root;
  for (let i = 0; i < pathParts.length - 1; i++) {
    const k = pathParts[i];
    if (typeof cur[k] !== 'object' || cur[k] === null || Array.isArray(cur[k])) {
      cur[k] = {};
    }
    cur = cur[k];
  }
  cur[pathParts[pathParts.length - 1]] = value;
}

function getOrCreateTable(root, pathParts) {
  let cur = root;
  for (const k of pathParts) {
    if (typeof cur[k] !== 'object' || cur[k] === null || Array.isArray(cur[k])) {
      cur[k] = {};
    }
    cur = cur[k];
  }
  return cur;
}

function countUnclosedBrackets(text) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let brackets = 0;
  let braces = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inDouble) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else {
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === '[') brackets++;
      else if (ch === ']') brackets--;
      else if (ch === '{') braces++;
      else if (ch === '}') braces--;
    }
  }
  return brackets > 0 || braces > 0;
}

export function parseToml(source) {
  const root = {};
  let currentTable = root;
  const lines = source.replace(/^\uFEFF/, '').split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const cleaned = stripComment(lines[i]).trim();
    if (!cleaned) continue;

    if (cleaned.startsWith('[[') && cleaned.endsWith(']]')) {
      const header = cleaned.slice(2, -2).trim();
      const parts = splitTablePath(header);
      if (parts.length) {
        const parent = getOrCreateTable(root, parts.slice(0, -1));
        const leaf = parts[parts.length - 1];
        if (!Array.isArray(parent[leaf])) parent[leaf] = [];
        const entry = {};
        parent[leaf].push(entry);
        currentTable = entry;
      }
      continue;
    }

    if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
      const header = cleaned.slice(1, -1).trim();
      const parts = splitTablePath(header);
      currentTable = getOrCreateTable(root, parts);
      continue;
    }

    const eqIdx = findAssignmentIndex(cleaned);
    if (eqIdx === -1) continue;

    const rawKey = cleaned.slice(0, eqIdx).trim();
    let rawVal = cleaned.slice(eqIdx + 1).trim();

    while (countUnclosedBrackets(rawVal) && i + 1 < lines.length) {
      i++;
      const nextPart = stripComment(lines[i]).trim();
      if (nextPart) rawVal += ' ' + nextPart;
    }

    const keyParts = splitTablePath(rawKey);
    setNested(currentTable, keyParts, parseValue(rawVal));
  }

  return root;
}

function formatTomlKey(key) {
  return /^[A-Za-z0-9_-]+$/.test(key) ? key : JSON.stringify(key);
}

function formatTomlString(str) {
  if (!str.includes("'") && !str.includes('\n') && !str.includes('\r') && str.includes('\\')) {
    return `'${str}'`;
  }
  return JSON.stringify(str);
}

export function serializeCodexMcpServers(mcpServers) {
  const blocks = [];
  for (const [name, cfg] of Object.entries(mcpServers)) {
    const lines = [`[mcp_servers.${formatTomlKey(name)}]`];
    if (cfg.command) lines.push(`command = ${formatTomlString(cfg.command)}`);
    if (Array.isArray(cfg.args)) {
      const items = cfg.args.map((a) => formatTomlString(String(a))).join(', ');
      lines.push(`args = [${items}]`);
    }
    if (cfg.cwd) lines.push(`cwd = ${formatTomlString(cfg.cwd)}`);
    if (cfg.url) lines.push(`url = ${formatTomlString(cfg.url)}`);
    if (cfg.disabled === true) lines.push('enabled = false');

    if (cfg.env && Object.keys(cfg.env).length > 0) {
      lines.push('');
      lines.push(`[mcp_servers.${formatTomlKey(name)}.env]`);
      for (const [ek, ev] of Object.entries(cfg.env)) {
        lines.push(`${formatTomlKey(ek)} = ${formatTomlString(String(ev))}`);
      }
    }

    if (cfg.headers && Object.keys(cfg.headers).length > 0) {
      lines.push('');
      lines.push(`[mcp_servers.${formatTomlKey(name)}.http_headers]`);
      for (const [hk, hv] of Object.entries(cfg.headers)) {
        lines.push(`${formatTomlKey(hk)} = ${formatTomlString(String(hv))}`);
      }
    }

    blocks.push(lines.join('\n'));
  }
  return blocks.join('\n\n') + (blocks.length ? '\n' : '');
}
