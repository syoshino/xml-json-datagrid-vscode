// Shared shapes for the extension <-> webview message contract.
// `path` uniquely identifies an element node: the sequence of element-child
// indices from the root (root itself is `[]`). It is recomputed fresh on
// every parse/query, never cached across document edits.

export type XmlNodePath = number[];

export interface XmlAttribute {
  name: string;
  value: string;
}

export type XmlContentKind = 'none' | 'text' | 'cdata' | 'mixed';

export interface XmlNode {
  path: XmlNodePath;
  tagName: string;
  attributes: XmlAttribute[];
  contentKind: XmlContentKind;
  textContent?: string;
  selfClosing: boolean;
  children: XmlNode[];
}

export interface WireTree {
  root: XmlNode | null;
  nsMap: Record<string, string>;
  parseError?: string;
}

export interface XPathMatch {
  path: XmlNodePath;
  attrName?: string;
}

export interface XPathResultMessage {
  type: 'xpathResult';
  matches: XPathMatch[];
  query: string;
  error?: string;
}

// ---- Extension -> Webview messages ----

export type WebviewCommand =
  | 'focusSearch'
  | 'focusTextSearch'
  | 'nextMatch'
  | 'previousMatch'
  | 'expandAll'
  | 'collapseAll'
  | 'toggleTableView';

export type ExtensionToWebviewMessage =
  | { type: 'init'; tree: WireTree }
  | { type: 'documentChanged'; tree: WireTree }
  | XPathResultMessage
  | { type: 'editRejected'; path: XmlNodePath; reason: string }
  | { type: 'editApplied'; path: XmlNodePath }
  | { type: 'operationError'; reason: string }
  | { type: 'command'; command: WebviewCommand };

// ---- Webview -> Extension messages ----

export type EditKind = 'attribute' | 'text' | 'cdata';

export type WebviewToExtensionMessage =
  | { type: 'ready' }
  | {
      type: 'edit';
      path: XmlNodePath;
      kind: EditKind;
      attrName?: string;
      newValue: string;
    }
  | { type: 'xpathQuery'; query: string }
  | { type: 'insertChild'; path: XmlNodePath; tagName: string }
  | { type: 'deleteNode'; path: XmlNodePath }
  | { type: 'cloneNode'; path: XmlNodePath }
  | { type: 'addAttribute'; path: XmlNodePath; name: string; value: string }
  | { type: 'deleteAttribute'; path: XmlNodePath; attrName: string }
  | { type: 'formatDocument' };
