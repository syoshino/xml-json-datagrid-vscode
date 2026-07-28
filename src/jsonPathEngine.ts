import { JSONPath } from 'jsonpath-plus';
import { JsonPathArr, JsonPathMatch } from './jsonTreeTypes';

export interface JsonPathQueryResult {
  matches: JsonPathMatch[];
}

export interface JsonPathQueryError {
  error: string;
}

// Resolves a JSONPath-normalized segment list (always strings, per
// jsonpath-plus's `toPathArray`) back into our path-array convention, where
// array indices are real numbers and object keys stay strings - determined
// by walking the actual parsed value, not by guessing from the segment text.
function resolveSegments(root: unknown, segments: string[]): JsonPathArr | null {
  const path: JsonPathArr = [];
  let current: unknown = root;
  for (const seg of segments) {
    if (Array.isArray(current)) {
      const index = Number(seg);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        return null;
      }
      path.push(index);
      current = current[index];
    } else if (current !== null && typeof current === 'object') {
      if (!Object.prototype.hasOwnProperty.call(current, seg)) {
        return null;
      }
      path.push(seg);
      current = (current as Record<string, unknown>)[seg];
    } else {
      return null;
    }
  }
  return path;
}

export function runJsonPathQuery(rootValue: unknown, query: string): JsonPathQueryResult | JsonPathQueryError {
  let rawResults: unknown;
  try {
    rawResults = JSONPath({ path: query, json: rootValue as any, resultType: 'all', wrap: true });
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }

  if (!Array.isArray(rawResults)) {
    return { matches: [] };
  }

  const matches: JsonPathMatch[] = [];
  for (const result of rawResults) {
    const pathString = (result as { path: string }).path;
    const segments = JSONPath.toPathArray(pathString).slice(1); // drop leading '$'
    const resolved = resolveSegments(rootValue, segments);
    if (resolved) {
      matches.push({ path: resolved });
    }
  }
  return { matches };
}
