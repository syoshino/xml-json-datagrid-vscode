import { ParsedElement } from './xmlDocument';

// Builds a prefix -> URI map from the root element's `xmlns` / `xmlns:*`
// attributes, so namespaced XPath queries like `//ets:CheckFieldsValue` can
// be resolved without the caller having to know the document's namespaces.
export function buildNamespaceMap(root: ParsedElement): Record<string, string> {
  const map: Record<string, string> = {};
  for (const attr of root.attributes) {
    if (attr.name === 'xmlns') {
      map[''] = attr.value;
    } else if (attr.name.startsWith('xmlns:')) {
      map[attr.name.slice('xmlns:'.length)] = attr.value;
    }
  }
  return map;
}
