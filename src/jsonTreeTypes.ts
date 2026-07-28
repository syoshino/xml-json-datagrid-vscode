// Shared shapes for the extension <-> JSON webview message contract.
// A path is the sequence of object keys / array indices from the root
// (root itself is `[]`), matching jsonc-parser's `getNodePath` convention.
import { WebviewCommand } from './treeTypes';

export type JsonPathSegment = string | number;
export type JsonPathArr = JsonPathSegment[];

export type JsonValueType = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';

export interface JsonWireNode {
  path: JsonPathArr;
  label: string;
  valueType: JsonValueType;
  scalarValue?: string | number | boolean | null;
  children: JsonWireNode[];
}

export interface JsonWireTree {
  root: JsonWireNode | null;
  parseError?: string;
}

export interface JsonPathMatch {
  path: JsonPathArr;
}

export interface JsonPathResultMessage {
  type: 'jsonPathResult';
  matches: JsonPathMatch[];
  query: string;
  error?: string;
}

// ---- Extension -> Webview messages ----

export type JsonExtensionToWebviewMessage =
  | { type: 'init'; tree: JsonWireTree }
  | { type: 'documentChanged'; tree: JsonWireTree }
  | JsonPathResultMessage
  | { type: 'editRejected'; path: JsonPathArr; reason: string }
  | { type: 'editApplied'; path: JsonPathArr }
  | { type: 'operationError'; reason: string }
  | { type: 'command'; command: WebviewCommand };

// ---- Webview -> Extension messages ----

export type JsonEditKind = 'string' | 'number' | 'boolean';

export type JsonWebviewToExtensionMessage =
  | { type: 'ready' }
  | { type: 'edit'; path: JsonPathArr; kind: JsonEditKind; newValue: string }
  | { type: 'jsonPathQuery'; query: string }
  | { type: 'addProperty'; path: JsonPathArr; key: string; valueType: JsonValueType; newValue: string }
  | { type: 'addArrayItem'; path: JsonPathArr; valueType: JsonValueType; newValue: string }
  | { type: 'deleteNode'; path: JsonPathArr }
  | { type: 'cloneArrayItem'; path: JsonPathArr }
  | { type: 'formatDocument' };
