import { DOMParser, Document as XmldomDocument } from '@xmldom/xmldom';
import * as xpath from 'xpath';
import { XPathMatch, XmlNodePath } from './treeTypes';

export interface XPathQueryResult {
  matches: XPathMatch[];
}

export interface XPathQueryError {
  error: string;
}

// Computes the same "element-child index from root" path scheme used by the
// saxes-based tree in xmlDocument.ts, but by walking a completely independent
// xmldom DOM. Because XML documents have one canonical document order, the
// two independently-built trees always agree on this path for the same
// logical node, so results from an xpath query can be correlated to grid rows
// without ever comparing objects between the two trees.
function computeElementPath(el: Node): XmlNodePath {
  const path: number[] = [];
  let current: Node | null = el;
  while (current) {
    const parent: Node | null = current.parentNode;
    if (!parent || parent.nodeType !== 1 /* ELEMENT_NODE */) {
      break;
    }
    const siblings = parent.childNodes;
    let index = 0;
    for (let i = 0; i < siblings.length; i += 1) {
      const sibling = siblings[i];
      if (sibling === current) {
        break;
      }
      if (sibling.nodeType === 1) {
        index += 1;
      }
    }
    path.unshift(index);
    current = parent;
  }
  return path;
}

export function runXPathQuery(
  documentText: string,
  query: string,
  nsMap: Record<string, string>
): XPathQueryResult | XPathQueryError {
  let doc: XmldomDocument;
  try {
    const parser = new DOMParser({ onError: () => {} });
    doc = parser.parseFromString(documentText, 'application/xml');
  } catch (err) {
    return { error: `Failed to parse document for XPath: ${err instanceof Error ? err.message : String(err)}` };
  }

  if (!doc || !doc.documentElement) {
    return { error: 'Document has no root element.' };
  }

  let select: xpath.XPathSelect;
  try {
    select = xpath.useNamespaces(nsMap);
  } catch (err) {
    return { error: `Invalid namespace map: ${err instanceof Error ? err.message : String(err)}` };
  }

  let result: xpath.SelectReturnType;
  try {
    result = select(query, doc as unknown as Node);
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }

  if (!Array.isArray(result)) {
    return { error: 'Query must return a node-set (element or attribute matches), not a scalar value.' };
  }

  const matches: XPathMatch[] = [];
  for (const node of result) {
    if (xpath.isElement(node)) {
      matches.push({ path: computeElementPath(node) });
    } else if (xpath.isAttribute(node) && node.ownerElement) {
      matches.push({ path: computeElementPath(node.ownerElement), attrName: node.name });
    }
    // Text/comment/PI results have no corresponding grid row; skip them.
  }

  return { matches };
}
