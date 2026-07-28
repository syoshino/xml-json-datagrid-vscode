import {
  Edit,
  FormattingOptions,
  Node as JsoncNode,
  ParseError,
  applyEdits as jsoncApplyEdits,
  findNodeAtLocation,
  format as jsoncFormat,
  getNodeValue,
  modify as jsoncModify,
  parseTree,
  printParseErrorCode,
} from 'jsonc-parser';
import { JsonPathArr, JsonValueType, JsonWireNode } from './jsonTreeTypes';

export interface JsonParseResult {
  root: JsoncNode | undefined;
  error?: string;
}

export interface EditResult {
  edits: Edit[];
}

export interface EditError {
  error: string;
}

export function parseJsonDocument(text: string): JsonParseResult {
  const errors: ParseError[] = [];
  const root = parseTree(text, errors, { allowTrailingComma: true, disallowComments: false });
  if (errors.length > 0) {
    const e = errors[0];
    return { root: undefined, error: `${printParseErrorCode(e.error)} at offset ${e.offset}` };
  }
  return { root };
}

function labelForIndex(index: number): string {
  return `[${index}]`;
}

export function toWireNode(node: JsoncNode, label: string, path: JsonPathArr): JsonWireNode {
  if (node.type === 'object') {
    const children = (node.children ?? []).map((propNode) => {
      const keyNode = propNode.children![0];
      const valueNode = propNode.children![1];
      const key = keyNode.value as string;
      return toWireNode(valueNode, key, [...path, key]);
    });
    return { path, label, valueType: 'object', children };
  }
  if (node.type === 'array') {
    const children = (node.children ?? []).map((itemNode, i) => toWireNode(itemNode, labelForIndex(i), [...path, i]));
    return { path, label, valueType: 'array', children };
  }
  return {
    path,
    label,
    valueType: node.type as JsonValueType,
    scalarValue: node.value,
    children: [],
  };
}

export function detectFormattingOptions(text: string): FormattingOptions {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const tabMatch = text.match(/\n(\t+)\S/);
  if (tabMatch) {
    return { tabSize: 1, insertSpaces: false, eol };
  }
  const spaceMatch = text.match(/\n( +)\S/);
  const spaceCount = spaceMatch ? spaceMatch[1].length : 2;
  return { tabSize: spaceCount, insertSpaces: true, eol };
}

function defaultValueFor(valueType: JsonValueType, rawInput: string): { value: any } | EditError {
  switch (valueType) {
    case 'string':
      return { value: rawInput };
    case 'number': {
      const n = Number(rawInput);
      if (Number.isNaN(n) || rawInput.trim() === '') {
        return { error: `"${rawInput}" is not a valid number.` };
      }
      return { value: n };
    }
    case 'boolean': {
      const lower = rawInput.trim().toLowerCase();
      if (lower !== 'true' && lower !== 'false') {
        return { error: `"${rawInput}" must be "true" or "false".` };
      }
      return { value: lower === 'true' };
    }
    case 'null':
      return { value: null };
    case 'object':
      return { value: {} };
    case 'array':
      return { value: [] };
    default:
      return { error: `Type "${valueType}" is not supported.` };
  }
}

export function computeSetScalarValue(
  text: string,
  path: JsonPathArr,
  valueType: JsonValueType,
  newInput: string
): EditResult | EditError {
  if (valueType === 'object' || valueType === 'array') {
    return { error: 'This node is not a scalar value that can be edited directly.' };
  }
  if (valueType === 'null') {
    return { error: 'A null value has no content to edit.' };
  }
  const parsed = defaultValueFor(valueType, newInput);
  if ('error' in parsed) {
    return parsed;
  }
  const edits = jsoncModify(text, path, parsed.value, { formattingOptions: detectFormattingOptions(text) });
  return { edits };
}

export function computeAddPropertyDescriptor(
  text: string,
  root: JsoncNode,
  path: JsonPathArr,
  key: string,
  valueType: JsonValueType,
  newInput: string
): EditResult | EditError {
  const trimmedKey = key.trim();
  if (!trimmedKey) {
    return { error: 'The property name cannot be empty.' };
  }
  const parentNode = findNodeAtLocation(root, path);
  if (!parentNode || parentNode.type !== 'object') {
    return { error: 'A property can only be added inside an object.' };
  }
  if (findNodeAtLocation(parentNode, [trimmedKey])) {
    return { error: `Property "${trimmedKey}" already exists.` };
  }
  const parsed = defaultValueFor(valueType, newInput);
  if ('error' in parsed) {
    return parsed;
  }
  const edits = jsoncModify(text, [...path, trimmedKey], parsed.value, {
    formattingOptions: detectFormattingOptions(text),
  });
  return { edits };
}

export function computeAddArrayItemDescriptor(
  text: string,
  root: JsoncNode,
  path: JsonPathArr,
  valueType: JsonValueType,
  newInput: string
): EditResult | EditError {
  const arrayNode = findNodeAtLocation(root, path);
  if (!arrayNode || arrayNode.type !== 'array') {
    return { error: 'An item can only be added inside an array.' };
  }
  const parsed = defaultValueFor(valueType, newInput);
  if ('error' in parsed) {
    return parsed;
  }
  const index = arrayNode.children?.length ?? 0;
  const edits = jsoncModify(text, [...path, index], parsed.value, {
    isArrayInsertion: true,
    formattingOptions: detectFormattingOptions(text),
  });
  return { edits };
}

export function computeDeleteDescriptor(text: string, path: JsonPathArr): EditResult | EditError {
  if (path.length === 0) {
    return { error: 'The root value cannot be deleted.' };
  }
  const edits = jsoncModify(text, path, undefined, { formattingOptions: detectFormattingOptions(text) });
  return { edits };
}

export function computeCloneArrayItemDescriptor(text: string, root: JsoncNode, path: JsonPathArr): EditResult | EditError {
  if (path.length === 0 || typeof path[path.length - 1] !== 'number') {
    return { error: 'Only an array item can be cloned.' };
  }
  const node = findNodeAtLocation(root, path);
  if (!node) {
    return { error: 'Node not found (the document may have changed).' };
  }
  const value = getNodeValue(node);
  const index = (path[path.length - 1] as number) + 1;
  const parentPath = path.slice(0, -1);
  const edits = jsoncModify(text, [...parentPath, index], value, {
    isArrayInsertion: true,
    formattingOptions: detectFormattingOptions(text),
  });
  return { edits };
}

export function computeFormatDescriptor(text: string): EditResult {
  const edits = jsoncFormat(text, undefined, detectFormattingOptions(text));
  return { edits };
}

export function applyEdits(text: string, edits: Edit[]): string {
  return jsoncApplyEdits(text, edits);
}
