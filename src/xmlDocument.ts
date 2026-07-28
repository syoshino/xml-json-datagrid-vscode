import { SaxesParser } from 'saxes';
import { EditKind, XmlContentKind, XmlNode, XmlNodePath } from './treeTypes';

export interface AttributeRange {
  name: string;
  value: string;
  valueStart: number;
  valueEnd: number;
  quoteChar: string;
  /** Span of the whole `name="value"` token, used to delete an attribute cleanly. */
  fullStart: number;
  fullEnd: number;
}

export interface ParsedElement {
  path: XmlNodePath;
  tagName: string;
  attributes: AttributeRange[];
  selfClosing: boolean;
  children: ParsedElement[];
  contentKind: XmlContentKind;
  textContent?: string;
  textRange?: { start: number; end: number };
  /** Offset of the element's leading '<'. */
  elementStart: number;
  /** Offset right after the start tag's '>' (or the whole tag's '>' for self-closing elements). */
  startTagEnd: number;
  /** Offset right after the element's closing tag (or the same as startTagEnd if self-closing). */
  elementEnd: number;
}

export interface ParseResult {
  root: ParsedElement | null;
  error?: string;
  /** A leading `<?xml ...?>` declaration, preserved verbatim by the formatter. */
  xmlDeclText?: string;
  /** True if the document has comments, processing instructions, or a doctype
   * outside the xml declaration; `computeFormatDescriptor` would silently drop
   * these, so callers should warn the user before formatting. */
  hasNonElementConstructs?: boolean;
}

export interface EditDescriptor {
  start: number;
  end: number;
  newText: string;
}

export interface EditError {
  error: string;
}

interface TextRun {
  kind: 'text';
  value: string;
  start: number;
  end: number;
}

interface CDataRun {
  kind: 'cdata';
  value: string;
}

type ContentRun = TextRun | CDataRun;

// The parser is constructed without `xmlns: true`, so at runtime tags always
// have this plain shape; saxes' generic event-handler typing doesn't resolve
// cleanly to `SaxesTagPlain` from the inferred options type, so we assert it
// locally instead of fighting the conditional type.
interface PlainSaxesTag {
  name: string;
  attributes: Record<string, string>;
  isSelfClosing: boolean;
}

interface Frame {
  el: ParsedElement;
  runs: ContentRun[];
  sawElementChild: boolean;
}

// Matches `name="value"` / `name='value'` pairs inside an already-validated
// start-tag substring. The `d` flag gives exact substring indices for group 3
// (the raw, still-entity-encoded value) so we never need to guess offsets by
// searching for the decoded value's text (which could differ due to entities
// or appear more than once).
const ATTR_RANGE_RE = /([^\s"'=/<>]+)\s*=\s*(["'])([\s\S]*?)\2/gd;

type IndicesArray = Array<[number, number] | undefined>;

function computeAttributeRanges(
  tagText: string,
  tagStart: number,
  orderedEntries: Array<[string, string]>
): AttributeRange[] {
  const re = new RegExp(ATTR_RANGE_RE.source, ATTR_RANGE_RE.flags);
  const result: AttributeRange[] = [];
  let i = 0;
  let m: RegExpExecArray | null;
  while (i < orderedEntries.length && (m = re.exec(tagText)) !== null) {
    const indices = (m as unknown as { indices: IndicesArray }).indices;
    const valueIndices = indices[3];
    if (valueIndices) {
      const [name, decodedValue] = orderedEntries[i];
      result.push({
        name,
        value: decodedValue,
        valueStart: tagStart + valueIndices[0],
        valueEnd: tagStart + valueIndices[1],
        quoteChar: m[2],
        fullStart: tagStart + m.index,
        fullEnd: tagStart + m.index + m[0].length,
      });
    }
    i += 1;
  }
  return result;
}

function finalizeContent(frame: Frame): void {
  const { el, runs, sawElementChild } = frame;

  if (sawElementChild) {
    const hasNonWhitespace = runs.some((r) => r.kind === 'cdata' || r.value.trim().length > 0);
    el.contentKind = hasNonWhitespace ? 'mixed' : 'none';
    return;
  }

  const textRuns = runs.filter((r): r is TextRun => r.kind === 'text');
  const cdataRuns = runs.filter((r): r is CDataRun => r.kind === 'cdata');

  if (cdataRuns.length > 0 && textRuns.length > 0) {
    el.contentKind = 'mixed';
    el.textContent = runs.map((r) => r.value).join('');
    return;
  }

  if (cdataRuns.length > 0) {
    el.contentKind = 'cdata';
    el.textContent = cdataRuns.map((r) => r.value).join('');
    return;
  }

  if (textRuns.length === 1) {
    el.contentKind = 'text';
    el.textContent = textRuns[0].value;
    el.textRange = { start: textRuns[0].start, end: textRuns[0].end };
    return;
  }

  if (textRuns.length > 1) {
    // Multiple disjoint text runs with no element children between them
    // shouldn't normally happen, but treat defensively as read-only.
    el.contentKind = 'mixed';
    el.textContent = textRuns.map((r) => r.value).join('');
    return;
  }

  el.contentKind = 'none';
}

export function parseXmlDocument(text: string): ParseResult {
  const parser = new SaxesParser({ position: true });

  const stack: Frame[] = [];
  let root: ParsedElement | null = null;
  let cursor = 0;
  let pendingTagStart = 0;
  let error: string | undefined;
  let xmlDeclText: string | undefined;
  let hasNonElementConstructs = false;

  parser.on('error', (err) => {
    if (!error) {
      error = err.message;
    }
  });

  parser.on('opentagstart', () => {
    pendingTagStart = text.indexOf('<', cursor);
  });

  parser.on('opentag', (rawTag) => {
    const tag = rawTag as unknown as PlainSaxesTag;
    const tagEnd = parser.position;
    const tagText = text.slice(pendingTagStart, tagEnd);
    const orderedEntries = Object.entries(tag.attributes);
    const attributes = computeAttributeRanges(tagText, pendingTagStart, orderedEntries);

    const isRoot = stack.length === 0 && root === null;
    const parentEl = stack.length > 0 ? stack[stack.length - 1].el : null;
    const path: XmlNodePath = isRoot ? [] : [...(parentEl as ParsedElement).path, (parentEl as ParsedElement).children.length];

    const el: ParsedElement = {
      path,
      tagName: tag.name,
      attributes,
      selfClosing: tag.isSelfClosing,
      children: [],
      contentKind: 'none',
      elementStart: pendingTagStart,
      startTagEnd: tagEnd,
      elementEnd: tag.isSelfClosing ? tagEnd : -1,
    };

    if (parentEl) {
      parentEl.children.push(el);
      stack[stack.length - 1].sawElementChild = true;
    } else {
      root = el;
    }

    if (!tag.isSelfClosing) {
      stack.push({ el, runs: [], sawElementChild: false });
    }

    cursor = tagEnd;
  });

  parser.on('closetag', (rawTag) => {
    const tag = rawTag as unknown as PlainSaxesTag;
    cursor = parser.position;
    if (tag.isSelfClosing) {
      return;
    }
    const frame = stack.pop();
    if (frame) {
      frame.el.elementEnd = parser.position;
      finalizeContent(frame);
    }
  });

  parser.on('text', (value) => {
    if (stack.length === 0) {
      cursor = parser.position;
      return;
    }
    // A text run inside an element is always terminated by the '<' of the
    // next construct, which the parser has already consumed by the time
    // this handler fires (parser.position points just past it).
    const end = parser.position - 1;
    const start = cursor;
    stack[stack.length - 1].runs.push({ kind: 'text', value, start, end });
    cursor = end;
  });

  parser.on('cdata', (value) => {
    if (stack.length === 0) {
      cursor = parser.position;
      return;
    }
    stack[stack.length - 1].runs.push({ kind: 'cdata', value });
    cursor = parser.position;
  });

  parser.on('comment', () => {
    hasNonElementConstructs = true;
    cursor = parser.position;
  });
  parser.on('processinginstruction', () => {
    hasNonElementConstructs = true;
    cursor = parser.position;
  });
  parser.on('doctype', () => {
    hasNonElementConstructs = true;
    cursor = parser.position;
  });
  parser.on('xmldecl', () => {
    xmlDeclText = text.slice(0, parser.position);
    cursor = parser.position;
  });

  try {
    parser.write(text);
    parser.close();
  } catch (err) {
    return { root: null, error: err instanceof Error ? err.message : String(err) };
  }

  if (error) {
    return { root: null, error };
  }

  return { root, xmlDeclText, hasNonElementConstructs };
}

export function findNodeByPath(root: ParsedElement, path: XmlNodePath): ParsedElement | undefined {
  let current: ParsedElement = root;
  for (const idx of path) {
    const next = current.children[idx];
    if (!next) {
      return undefined;
    }
    current = next;
  }
  return current;
}

export function toWireNode(el: ParsedElement): XmlNode {
  return {
    path: el.path,
    tagName: el.tagName,
    attributes: el.attributes.map((a) => ({ name: a.name, value: a.value })),
    contentKind: el.contentKind,
    textContent: el.textContent,
    selfClosing: el.selfClosing,
    children: el.children.map(toWireNode),
  };
}

export function escapeAttributeValue(raw: string, quoteChar: string): string {
  let s = raw.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  s = quoteChar === '"' ? s.replace(/"/g, '&quot;') : s.replace(/'/g, '&apos;');
  return s;
}

export function escapeTextValue(raw: string): string {
  return raw.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const XML_NAME_RE = /^[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?$/;

export function isValidXmlName(name: string): boolean {
  return XML_NAME_RE.test(name);
}

/** Leading whitespace/newline immediately before `pos`, so callers can remove
 * an entire indented line rather than leaving a blank one behind. Never
 * consumes past a non-whitespace character, so it can't eat unrelated content. */
function leadingWhitespaceStart(text: string, pos: number): number {
  let i = pos;
  while (i > 0 && (text[i - 1] === ' ' || text[i - 1] === '\t')) {
    i -= 1;
  }
  if (i > 0 && text[i - 1] === '\n') {
    i -= 1;
    if (i > 0 && text[i - 1] === '\r') {
      i -= 1;
    }
  }
  return i;
}

/** The indentation (leading spaces/tabs) of the line containing `pos`. */
function lineIndentAt(text: string, pos: number): string {
  const lineStart = text.lastIndexOf('\n', pos - 1) + 1;
  let i = lineStart;
  while (i < pos && (text[i] === ' ' || text[i] === '\t')) {
    i += 1;
  }
  return text.slice(lineStart, i);
}

/** Detects the document's indent unit from the first indented tag, falling
 * back to two spaces for documents with no indentation to sample. */
function detectIndentUnit(text: string): string {
  const match = text.match(/\n([ \t]+)</);
  return match ? match[1] : '  ';
}

export function computeEditDescriptor(
  root: ParsedElement,
  path: XmlNodePath,
  kind: EditKind,
  attrName: string | undefined,
  newValue: string
): EditDescriptor | EditError {
  const node = findNodeByPath(root, path);
  if (!node) {
    return { error: 'Node not found at this path (document structure changed).' };
  }

  if (kind === 'attribute') {
    if (!attrName) {
      return { error: 'Missing attribute name.' };
    }
    const attr = node.attributes.find((a) => a.name === attrName);
    if (!attr) {
      return { error: `Attribute "${attrName}" not found.` };
    }
    return {
      start: attr.valueStart,
      end: attr.valueEnd,
      newText: escapeAttributeValue(newValue, attr.quoteChar),
    };
  }

  if (kind === 'text') {
    if (node.contentKind !== 'text' || !node.textRange) {
      return { error: 'This node does not have editable text content.' };
    }
    return {
      start: node.textRange.start,
      end: node.textRange.end,
      newText: escapeTextValue(newValue),
    };
  }

  return { error: `Editing kind "${kind}" is not supported yet.` };
}

export function computeInsertChildDescriptor(
  root: ParsedElement,
  text: string,
  parentPath: XmlNodePath,
  tagName: string
): EditDescriptor | EditError {
  const trimmedName = tagName.trim();
  if (!isValidXmlName(trimmedName)) {
    return { error: `"${tagName}" is not a valid XML element name.` };
  }
  const parent = findNodeByPath(root, parentPath);
  if (!parent) {
    return { error: 'Parent node not found (document structure changed).' };
  }

  const indentUnit = detectIndentUnit(text);
  const parentIndent = lineIndentAt(text, parent.elementStart);
  const childIndent = parentIndent + indentUnit;
  const newChildTag = `<${trimmedName}/>`;

  if (parent.selfClosing) {
    // Convert `<Parent .../>` into `<Parent ...>\n  <Child/>\n</Parent>`.
    return {
      start: parent.startTagEnd - 2,
      end: parent.startTagEnd,
      newText: `>\n${childIndent}${newChildTag}\n${parentIndent}</${parent.tagName}>`,
    };
  }

  return {
    start: parent.startTagEnd,
    end: parent.startTagEnd,
    newText: `\n${childIndent}${newChildTag}`,
  };
}

export function computeDeleteNodeDescriptor(root: ParsedElement, text: string, path: XmlNodePath): EditDescriptor | EditError {
  if (path.length === 0) {
    return { error: 'The root element cannot be deleted.' };
  }
  const node = findNodeByPath(root, path);
  if (!node) {
    return { error: 'Node not found (document structure changed).' };
  }
  return { start: leadingWhitespaceStart(text, node.elementStart), end: node.elementEnd, newText: '' };
}

export function computeCloneNodeDescriptor(root: ParsedElement, text: string, path: XmlNodePath): EditDescriptor | EditError {
  if (path.length === 0) {
    return { error: 'The root element cannot be cloned.' };
  }
  const node = findNodeByPath(root, path);
  if (!node) {
    return { error: 'Node not found (document structure changed).' };
  }
  const leadingStart = leadingWhitespaceStart(text, node.elementStart);
  const leadingWs = text.slice(leadingStart, node.elementStart);
  const original = text.slice(node.elementStart, node.elementEnd);
  return { start: node.elementEnd, end: node.elementEnd, newText: leadingWs + original };
}

export function computeAddAttributeDescriptor(
  root: ParsedElement,
  path: XmlNodePath,
  name: string,
  value: string
): EditDescriptor | EditError {
  const trimmedName = name.trim();
  if (!isValidXmlName(trimmedName)) {
    return { error: `"${name}" is not a valid XML attribute name.` };
  }
  const node = findNodeByPath(root, path);
  if (!node) {
    return { error: 'Node not found (document structure changed).' };
  }
  if (node.attributes.some((a) => a.name === trimmedName)) {
    return { error: `Attribute "${trimmedName}" already exists; edit it directly instead.` };
  }
  const closeLen = node.selfClosing ? 2 : 1;
  const insertPos = node.startTagEnd - closeLen;
  return { start: insertPos, end: insertPos, newText: ` ${trimmedName}="${escapeAttributeValue(value, '"')}"` };
}

export function computeDeleteAttributeDescriptor(
  root: ParsedElement,
  text: string,
  path: XmlNodePath,
  attrName: string
): EditDescriptor | EditError {
  const node = findNodeByPath(root, path);
  if (!node) {
    return { error: 'Node not found (document structure changed).' };
  }
  const attr = node.attributes.find((a) => a.name === attrName);
  if (!attr) {
    return { error: `Attribute "${attrName}" not found.` };
  }
  let start = attr.fullStart;
  let end = attr.fullEnd;
  if (text[start - 1] === ' ' || text[start - 1] === '\t') {
    start -= 1;
  } else if (text[end] === ' ' || text[end] === '\t') {
    end += 1;
  }
  return { start, end, newText: '' };
}

function serializeElement(el: ParsedElement, depth: number, unit: string): string {
  const indent = unit.repeat(depth);
  const attrsStr = el.attributes.map((a) => ` ${a.name}="${escapeAttributeValue(a.value, '"')}"`).join('');
  const openTag = `<${el.tagName}${attrsStr}`;

  if (el.children.length === 0) {
    if (el.contentKind === 'text') {
      return `${indent}${openTag}>${escapeTextValue(el.textContent ?? '')}</${el.tagName}>`;
    }
    if (el.contentKind === 'cdata') {
      return `${indent}${openTag}><![CDATA[${el.textContent ?? ''}]]></${el.tagName}>`;
    }
    if (el.contentKind === 'mixed') {
      // Best-effort: mixed-content fidelity beyond this is out of scope.
      return `${indent}${openTag}>${el.textContent ?? ''}</${el.tagName}>`;
    }
    return `${indent}${openTag}/>`;
  }

  const childrenStr = el.children.map((c) => serializeElement(c, depth + 1, unit)).join('\n');
  return `${indent}${openTag}>\n${childrenStr}\n${indent}</${el.tagName}>`;
}

/** Reformats the whole document with consistent indentation (auto-detected
 * from the document's own current style). Comments, processing instructions,
 * and doctypes are not preserved; callers should check
 * `parseResult.hasNonElementConstructs` and warn before calling this. */
export function computeFormatDescriptor(parseResult: ParseResult, text: string): EditDescriptor | EditError {
  if (!parseResult.root || parseResult.error) {
    return { error: parseResult.error ?? 'Document could not be parsed.' };
  }
  const indentUnit = detectIndentUnit(text);
  const body = serializeElement(parseResult.root, 0, indentUnit);
  const newText = (parseResult.xmlDeclText ? `${parseResult.xmlDeclText}\n` : '') + body + '\n';
  return { start: 0, end: text.length, newText };
}
