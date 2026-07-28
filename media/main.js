(function () {
  const vscode = acquireVsCodeApi();
  const { pathKey, isPrefixPath, makeIconButton, createEditableSpan, beginInlineConfirm, copyTextToClipboard } =
    window.DataGridCommon;

  /** @type {any} */
  let tree = null;
  /** @type {Set<string>} paths (joined with '/') that are currently expanded */
  let expanded = new Set();
  let expandedSeeded = false;
  // Table view is the default whenever a node's children all share the same
  // tag name; this set holds paths the user explicitly switched *back* to
  // tree view, overriding that default.
  /** @type {Set<string>} */
  let treeViewOverride = new Set();
  /** @type {Set<string>} `${rowPathKey}|${childTagName}` drawers currently open inside a table */
  let openDrawers = new Set();

  /** @type {Array<{path:number[], attrName?:string}>} */
  let matches = [];
  let currentMatchIndex = -1;
  /** @type {'text'|'xpath'|null} which search box produced the current `matches` */
  let activeSearchKind = null;

  const gridRoot = document.getElementById('grid-root');
  const xpathInput = document.getElementById('xpath-input');
  const xpathStatus = document.getElementById('xpath-status');
  const textSearchInput = document.getElementById('text-search-input');
  const textSearchStatus = document.getElementById('text-search-status');

  const priorState = vscode.getState();
  if (priorState) {
    if (Array.isArray(priorState.expandedPaths)) {
      expanded = new Set(priorState.expandedPaths);
      expandedSeeded = true;
    }
    if (Array.isArray(priorState.treeOverridePaths)) {
      treeViewOverride = new Set(priorState.treeOverridePaths);
    }
  }

  function saveState() {
    vscode.setState({ expandedPaths: [...expanded], treeOverridePaths: [...treeViewOverride] });
  }

  function seedExpandedIfNeeded() {
    if (expandedSeeded || !tree || !tree.root) {
      return;
    }
    expanded.add(pathKey(tree.root.path));
    expandedSeeded = true;
  }

  function isTableEligible(node) {
    if (!node.children || node.children.length < 2) {
      return false;
    }
    const firstTag = node.children[0].tagName;
    return node.children.every((c) => c.tagName === firstTag);
  }

  // Makes a search match visible: expands every ancestor rendered as a
  // normal tree row, and - for ancestors rendered as a table row (whose own
  // children only show inside a per-column "detail drawer") - opens the
  // specific column drawer the match is nested under.
  function revealMatchPath(path) {
    if (!tree || !tree.root) return;
    let node = tree.root;
    let insideTableRow = false;
    for (let i = 0; i < path.length; i += 1) {
      const nodeKey = pathKey(node.path);
      const child = node.children[path[i]];
      if (!child) break;

      if (insideTableRow) {
        openDrawers.add(nodeKey + '|' + child.tagName);
        insideTableRow = false;
      } else {
        expanded.add(nodeKey);
        if (isTableEligible(node) && !treeViewOverride.has(nodeKey)) {
          insideTableRow = true;
        }
      }
      node = child;
    }
  }

  function showStatus(text) {
    if (xpathStatus) {
      xpathStatus.textContent = text;
    }
  }

  // ---- copy XPath for a node ----

  // Wraps `value` in whichever XPath string-literal quote it doesn't itself
  // contain. Returns null if the value contains both quote characters (rare),
  // signaling the caller to fall back to a positional predicate instead.
  function quoteForXPath(value) {
    if (!value.includes("'")) return `'${value}'`;
    if (!value.includes('"')) return `"${value}"`;
    return null;
  }

  // Builds one `Tag`, `Tag[@Attr='value']`, or `Tag[N]` path segment for
  // `node`, disambiguating it from same-tag siblings under `parent` by
  // preferring a human-readable ID/Name attribute predicate (matching how
  // the user already writes XPath by hand) and falling back to a 1-based
  // positional index only when no attribute uniquely identifies it.
  function buildXPathSegment(parent, node) {
    const sameTagSiblings = parent.children.filter((c) => c.tagName === node.tagName);
    if (sameTagSiblings.length === 1) {
      return node.tagName;
    }
    for (const attrName of ['ID', 'Name']) {
      const attr = node.attributes.find((a) => a.name === attrName);
      if (!attr || attr.value === '') continue;
      const quoted = quoteForXPath(attr.value);
      if (!quoted) continue;
      const isUnique = sameTagSiblings.every((sibling) => {
        if (sibling === node) return true;
        const siblingAttr = sibling.attributes.find((a) => a.name === attrName);
        return !siblingAttr || siblingAttr.value !== attr.value;
      });
      if (isUnique) {
        return `${node.tagName}[@${attrName}=${quoted}]`;
      }
    }
    return `${node.tagName}[${sameTagSiblings.indexOf(node) + 1}]`;
  }

  function computeXPathForPath(path) {
    if (!tree || !tree.root) return null;
    const segments = [tree.root.tagName];
    let node = tree.root;
    for (let i = 0; i < path.length; i += 1) {
      const parent = node;
      node = parent.children[path[i]];
      if (!node) return null;
      segments.push(buildXPathSegment(parent, node));
    }
    return '/' + segments.join('/');
  }

  function makeDeleteButton(node) {
    const btn = makeIconButton('🗑', 'Delete node', () =>
      beginInlineConfirm(`Delete "${node.tagName}"?`, btn, () => {
        vscode.postMessage({ type: 'deleteNode', path: node.path });
      })
    );
    return btn;
  }

  function makeCloneButton(node) {
    return makeIconButton('⧉', 'Clone node (duplicate as next sibling)', () => {
      vscode.postMessage({ type: 'cloneNode', path: node.path });
    });
  }

  function copyXPathForNode(node, button) {
    const xpath = computeXPathForPath(node.path);
    if (!xpath) return;
    copyTextToClipboard(xpath, button);
  }

  // ---- top-level render ----

  function render() {
    gridRoot.textContent = '';

    if (!tree) {
      return;
    }
    if (tree.parseError) {
      const errEl = document.createElement('div');
      errEl.className = 'parse-error';
      errEl.textContent = 'XML parse error: ' + tree.parseError;
      gridRoot.appendChild(errEl);
      return;
    }
    if (!tree.root) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'parse-error';
      emptyEl.textContent = 'Document has no root element.';
      gridRoot.appendChild(emptyEl);
      return;
    }

    const matchedKeys = new Map();
    matches.forEach((m, i) => {
      const key = pathKey(m.path);
      if (!matchedKeys.has(key)) {
        matchedKeys.set(key, []);
      }
      matchedKeys.get(key).push(i);
    });
    const currentMatchKey = currentMatchIndex >= 0 ? pathKey(matches[currentMatchIndex].path) : null;

    const frag = document.createDocumentFragment();
    renderNode(tree.root, 0, frag, matchedKeys, currentMatchKey);
    gridRoot.appendChild(frag);
  }

  function renderNode(node, depth, container, matchedKeys, currentMatchKey) {
    const key = pathKey(node.path);
    const hasChildren = node.children && node.children.length > 0;
    const isExpanded = expanded.has(key);

    const row = document.createElement('div');
    row.className = 'row';
    row.id = 'row-' + key;
    row.dataset.depth = String(depth);
    row.style.paddingLeft = depth * 16 + 4 + 'px';

    const matchIndices = matchedKeys.get(key);
    if (matchIndices && matchIndices.length > 0) {
      row.classList.add('xpath-match');
    }
    if (key === currentMatchKey) {
      row.classList.add('xpath-match-current');
    }

    const toggle = document.createElement('span');
    toggle.className = 'toggle';
    if (hasChildren) {
      toggle.textContent = isExpanded ? '▼' : '▶';
      toggle.classList.add('has-children');
      toggle.addEventListener('click', () => {
        if (expanded.has(key)) {
          expanded.delete(key);
        } else {
          expanded.add(key);
        }
        saveState();
        render();
      });
    } else {
      toggle.textContent = ' ';
    }
    row.appendChild(toggle);

    const tagEl = document.createElement('span');
    tagEl.className = 'tag-name';
    tagEl.textContent = node.tagName;
    row.appendChild(tagEl);

    for (const attr of node.attributes) {
      row.appendChild(renderAttributeChip(node, attr));
    }

    if (node.contentKind === 'text') {
      row.appendChild(renderTextPreview(node));
    } else if (node.contentKind === 'cdata') {
      const cdataEl = document.createElement('span');
      cdataEl.className = 'text-preview readonly';
      cdataEl.textContent = 'CDATA: ' + (node.textContent || '');
      row.appendChild(cdataEl);
    } else if (node.contentKind === 'mixed') {
      const mixedEl = document.createElement('span');
      mixedEl.className = 'text-preview readonly';
      mixedEl.textContent = '(mixed content, read-only)';
      row.appendChild(mixedEl);
    }

    row.appendChild(renderRowActions(node));

    container.appendChild(row);

    if (hasChildren && isExpanded) {
      if (isTableEligible(node) && !treeViewOverride.has(key)) {
        renderChildrenTable(node, depth + 1, container, matchedKeys, currentMatchKey);
      } else {
        for (const child of node.children) {
          renderNode(child, depth + 1, container, matchedKeys, currentMatchKey);
        }
      }
    }
  }

  function renderAttributeChip(node, attr) {
    const wrapper = document.createElement('span');
    wrapper.className = 'attr';

    const nameEl = document.createElement('span');
    nameEl.className = 'attr-name';
    nameEl.textContent = attr.name + '=';
    wrapper.appendChild(nameEl);

    const valueEl = createEditableSpan(
      '"' + attr.value + '"',
      attr.value,
      'attr-value',
      (newValue) => {
        attr.value = newValue;
        vscode.postMessage({ type: 'edit', path: node.path, kind: 'attribute', attrName: attr.name, newValue });
      },
      render
    );
    wrapper.appendChild(valueEl);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'attr-delete-btn';
    delBtn.textContent = '×';
    delBtn.title = 'Remove attribute';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      vscode.postMessage({ type: 'deleteAttribute', path: node.path, attrName: attr.name });
    });
    wrapper.appendChild(delBtn);

    return wrapper;
  }

  function renderTextPreview(node) {
    const textEl = document.createElement('span');
    textEl.className = 'text-preview';
    textEl.tabIndex = 0;
    textEl.textContent = node.textContent || ' (empty) ';
    textEl.addEventListener('click', () => beginTextEdit(node, textEl));
    return textEl;
  }

  function beginTextEdit(node, textEl) {
    const original = node.textContent || '';
    let multiline = original.includes('\n') || original.length > 60;
    let settled = false;
    let togglePending = false;
    let inputEl;

    const wrapper = document.createElement('span');
    wrapper.className = 'text-edit-wrapper';

    const toggleBtn = makeIconButton(multiline ? '1L' : 'ML', 'Toggle single-line / multi-line editing', () => {
      const value = inputEl.value;
      multiline = !multiline;
      const newEl = buildWidget(multiline, value);
      wrapper.replaceChild(newEl, inputEl);
      inputEl = newEl;
      inputEl.focus();
      toggleBtn.textContent = multiline ? '1L' : 'ML';
      togglePending = false;
    });
    toggleBtn.addEventListener('mousedown', (e) => {
      e.preventDefault();
      togglePending = true;
    });

    function commit() {
      if (settled) return;
      settled = true;
      const newValue = inputEl.value;
      if (newValue !== original) {
        node.textContent = newValue;
        vscode.postMessage({ type: 'edit', path: node.path, kind: 'text', newValue });
      }
      render();
    }
    function cancel() {
      if (settled) return;
      settled = true;
      render();
    }

    function buildWidget(isMultiline, value) {
      const el = document.createElement(isMultiline ? 'textarea' : 'input');
      el.className = 'edit-input' + (isMultiline ? ' edit-textarea' : '');
      if (!isMultiline) {
        el.type = 'text';
      } else {
        el.rows = Math.min(10, Math.max(2, value.split('\n').length + 1));
      }
      el.value = value;
      el.addEventListener('blur', () => {
        if (!togglePending) commit();
      });
      el.addEventListener('keydown', (e) => {
        if (!isMultiline && e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (isMultiline && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancel();
        }
      });
      return el;
    }

    inputEl = buildWidget(multiline, original);
    wrapper.appendChild(inputEl);
    wrapper.appendChild(toggleBtn);

    textEl.replaceWith(wrapper);
    inputEl.focus();
    if (inputEl.select) inputEl.select();
  }

  function renderRowActions(node) {
    const actions = document.createElement('span');
    actions.className = 'row-actions';

    const copyXPathBtn = makeIconButton('📋', 'Copy XPath for this node', () => copyXPathForNode(node, copyXPathBtn));
    actions.appendChild(copyXPathBtn);

    if (node.path.length > 0) {
      actions.appendChild(makeDeleteButton(node));
    }

    actions.appendChild(makeIconButton('+El', 'Add child element', () => beginInsertChild(node, actions)));
    actions.appendChild(makeIconButton('+Attr', 'Add attribute', () => beginAddAttribute(node, actions)));

    if (node.path.length > 0) {
      actions.appendChild(makeCloneButton(node));
    }

    if (isTableEligible(node)) {
      const key = pathKey(node.path);
      const inTable = !treeViewOverride.has(key);
      actions.appendChild(
        makeIconButton(inTable ? '≡' : '▦', 'Toggle tree / table view', () => {
          if (treeViewOverride.has(key)) {
            treeViewOverride.delete(key);
          } else {
            treeViewOverride.add(key);
          }
          expanded.add(key);
          saveState();
          render();
        })
      );
    }

    return actions;
  }

  function beginInsertChild(node, actionsEl) {
    const row = actionsEl.closest('.row');
    if (!row) return;
    const depth = Number(row.dataset.depth || '0');
    const formRow = document.createElement('div');
    formRow.className = 'row inline-form';
    formRow.style.paddingLeft = (depth + 1) * 16 + 4 + 'px';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'edit-input';
    input.placeholder = 'element name';

    function commit() {
      const tagName = input.value.trim();
      formRow.remove();
      if (!tagName) return;
      vscode.postMessage({ type: 'insertChild', path: node.path, tagName });
    }

    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        formRow.remove();
      }
    });

    formRow.appendChild(input);
    formRow.appendChild(makeIconButton('✓', 'Confirm', commit));
    formRow.appendChild(makeIconButton('✕', 'Cancel', () => formRow.remove()));
    row.after(formRow);
    input.focus();
  }

  function beginAddAttribute(node, actionsEl) {
    const row = actionsEl.closest('.row');
    if (!row) return;

    const wrapper = document.createElement('span');
    wrapper.className = 'attr inline-attr-form';

    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.className = 'edit-input attr-name-input';
    nameInput.placeholder = 'name';

    const valueInput = document.createElement('input');
    valueInput.type = 'text';
    valueInput.className = 'edit-input';
    valueInput.placeholder = 'value';

    function commit() {
      const name = nameInput.value.trim();
      wrapper.remove();
      if (!name) return;
      vscode.postMessage({ type: 'addAttribute', path: node.path, name, value: valueInput.value });
    }
    function handleKey(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        wrapper.remove();
      }
    }
    nameInput.addEventListener('keydown', handleKey);
    valueInput.addEventListener('keydown', handleKey);

    wrapper.appendChild(nameInput);
    wrapper.appendChild(valueInput);
    wrapper.appendChild(makeIconButton('✓', 'Confirm', commit));
    wrapper.appendChild(makeIconButton('✕', 'Cancel', () => wrapper.remove()));

    row.insertBefore(wrapper, actionsEl);
    nameInput.focus();
  }

  // ---- table view for a homogeneous group of sibling nodes ----

  function renderChildrenTable(node, depth, container, matchedKeys, currentMatchKey) {
    const rows = node.children;
    const attrColumns = [];
    const attrSeen = new Set();
    const childColumns = [];
    const childSeen = new Set();
    const hasTextColumn = rows.some((r) => r.contentKind === 'text' || r.contentKind === 'cdata');

    for (const rowNode of rows) {
      for (const attr of rowNode.attributes) {
        if (!attrSeen.has(attr.name)) {
          attrSeen.add(attr.name);
          attrColumns.push(attr.name);
        }
      }
      for (const child of rowNode.children) {
        if (!childSeen.has(child.tagName)) {
          childSeen.add(child.tagName);
          childColumns.push(child.tagName);
        }
      }
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'table-wrapper';
    wrapper.style.paddingLeft = depth * 16 + 4 + 'px';

    const table = document.createElement('table');
    table.className = 'node-table';

    const thead = document.createElement('thead');
    const headRow = document.createElement('tr');
    for (const col of attrColumns) {
      const th = document.createElement('th');
      th.textContent = col;
      headRow.appendChild(th);
    }
    if (hasTextColumn) {
      const th = document.createElement('th');
      th.textContent = 'Text';
      headRow.appendChild(th);
    }
    for (const col of childColumns) {
      const th = document.createElement('th');
      th.textContent = col;
      th.className = 'child-column';
      headRow.appendChild(th);
    }
    const actionsHeader = document.createElement('th');
    actionsHeader.className = 'row-actions-column';
    headRow.appendChild(actionsHeader);
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    const totalCols = attrColumns.length + (hasTextColumn ? 1 : 0) + childColumns.length + 1;

    for (const rowNode of rows) {
      const rowKey = pathKey(rowNode.path);
      const tr = document.createElement('tr');
      // A row can contain a match nested several levels deep (e.g. inside a
      // still-closed column drawer), not just on the row itself, so highlight
      // based on the whole subtree - same idea as expanding ancestors in the
      // tree view.
      if (matches.some((m) => isPrefixPath(rowNode.path, m.path))) {
        tr.classList.add('xpath-match');
      }
      if (currentMatchIndex >= 0 && isPrefixPath(rowNode.path, matches[currentMatchIndex].path)) {
        tr.classList.add('xpath-match-current');
      }

      for (const col of attrColumns) {
        const td = document.createElement('td');
        const attr = rowNode.attributes.find((a) => a.name === col);
        if (attr) {
          td.appendChild(
            createEditableSpan(
              attr.value,
              attr.value,
              'attr-value',
              (newValue) => {
                attr.value = newValue;
                vscode.postMessage({ type: 'edit', path: rowNode.path, kind: 'attribute', attrName: attr.name, newValue });
              },
              render
            )
          );
        } else {
          td.className = 'empty-cell';
        }
        tr.appendChild(td);
      }

      if (hasTextColumn) {
        const td = document.createElement('td');
        if (rowNode.contentKind === 'text') {
          td.appendChild(renderTextPreview(rowNode));
        } else if (rowNode.contentKind === 'cdata') {
          const cdataEl = document.createElement('span');
          cdataEl.className = 'text-preview readonly';
          cdataEl.textContent = 'CDATA: ' + (rowNode.textContent || '');
          td.appendChild(cdataEl);
        } else {
          td.className = 'empty-cell';
        }
        tr.appendChild(td);
      }

      const drawerTargets = [];
      for (const col of childColumns) {
        const td = document.createElement('td');
        td.className = 'child-column';
        const child = rowNode.children.find((c) => c.tagName === col);
        if (child) {
          const drawerKey = rowKey + '|' + col;
          if (matches.some((m) => isPrefixPath(child.path, m.path))) {
            td.classList.add('xpath-match');
          }
          const summaryBtn = document.createElement('button');
          summaryBtn.type = 'button';
          summaryBtn.className = 'cell-summary-btn';
          summaryBtn.textContent = child.children.length > 0 ? String(child.children.length) : '•';
          summaryBtn.title = 'View details for ' + col;
          summaryBtn.addEventListener('click', () => {
            if (openDrawers.has(drawerKey)) {
              openDrawers.delete(drawerKey);
            } else {
              openDrawers.add(drawerKey);
            }
            render();
          });
          td.appendChild(summaryBtn);
          drawerTargets.push({ child, drawerKey });
        } else {
          td.classList.add('empty-cell');
        }
        tr.appendChild(td);
      }

      const actionsTd = document.createElement('td');
      actionsTd.className = 'row-actions-column';
      const copyXPathBtn = makeIconButton('📋', 'Copy XPath for this node', () => copyXPathForNode(rowNode, copyXPathBtn));
      actionsTd.appendChild(copyXPathBtn);
      actionsTd.appendChild(makeDeleteButton(rowNode));
      actionsTd.appendChild(makeCloneButton(rowNode));
      tr.appendChild(actionsTd);

      tbody.appendChild(tr);

      for (const { child, drawerKey } of drawerTargets) {
        if (!openDrawers.has(drawerKey)) continue;
        const drawerRow = document.createElement('tr');
        drawerRow.className = 'drawer-row';
        const drawerTd = document.createElement('td');
        drawerTd.colSpan = totalCols;
        const drawerContainer = document.createElement('div');
        drawerContainer.className = 'drawer-content';
        renderNode(child, 0, drawerContainer, matchedKeys, currentMatchKey);
        drawerTd.appendChild(drawerContainer);
        drawerRow.appendChild(drawerTd);
        tbody.appendChild(drawerRow);
      }
    }

    table.appendChild(tbody);
    wrapper.appendChild(table);
    container.appendChild(wrapper);
  }

  // ---- expand/collapse all ----

  function collectAllExpandableKeys(node, out) {
    if (node.children && node.children.length > 0) {
      out.add(pathKey(node.path));
      for (const child of node.children) {
        collectAllExpandableKeys(child, out);
      }
    }
  }

  function expandAll() {
    if (!tree || !tree.root) return;
    const all = new Set();
    collectAllExpandableKeys(tree.root, all);
    expanded = all;
    saveState();
    render();
  }

  function collapseAll() {
    expanded = new Set();
    saveState();
    render();
  }

  function collectAllTableEligibleKeys(node, out) {
    if (isTableEligible(node)) {
      out.add(pathKey(node.path));
    }
    for (const child of node.children) {
      collectAllTableEligibleKeys(child, out);
    }
  }

  // Flips every table-eligible group at once between table and tree view -
  // the keyboard/toolbar equivalent of clicking each row's ▦/≡ button.
  function toggleAllTableMode() {
    if (!tree || !tree.root) return;
    const eligible = new Set();
    collectAllTableEligibleKeys(tree.root, eligible);
    if (eligible.size === 0) return;
    const anyShowingAsTable = [...eligible].some((key) => !treeViewOverride.has(key));
    for (const key of eligible) {
      if (anyShowingAsTable) {
        treeViewOverride.add(key);
      } else {
        treeViewOverride.delete(key);
      }
    }
    saveState();
    render();
  }

  // ---- search (two independent modes sharing the same match/navigate state) ----

  function updateMatchStatus() {
    xpathStatus.textContent = '';
    textSearchStatus.textContent = '';
    const el = activeSearchKind === 'text' ? textSearchStatus : xpathStatus;
    if (!el) return;
    el.textContent = matches.length === 0 ? 'No results' : `${currentMatchIndex + 1} of ${matches.length}`;
  }

  function scrollToCurrentMatch() {
    if (currentMatchIndex < 0 || currentMatchIndex >= matches.length) return;
    const key = pathKey(matches[currentMatchIndex].path);
    const el = document.getElementById('row-' + key);
    if (el) {
      el.scrollIntoView({ block: 'center' });
    }
  }

  function runQuery() {
    const query = xpathInput.value.trim();
    activeSearchKind = 'xpath';
    if (!query) {
      matches = [];
      currentMatchIndex = -1;
      showStatus('');
      render();
      return;
    }
    vscode.postMessage({ type: 'xpathQuery', query });
  }

  // Plain-text search across tag names, attribute names/values, and element
  // text content - no XPath knowledge required. Runs entirely client-side
  // since the full tree is already loaded in the webview.
  function collectTextMatches(node, needle, out) {
    let hit = node.tagName.toLowerCase().includes(needle);
    if (!hit) {
      hit = node.attributes.some((a) => a.name.toLowerCase().includes(needle) || a.value.toLowerCase().includes(needle));
    }
    if (!hit && node.textContent) {
      hit = node.textContent.toLowerCase().includes(needle);
    }
    if (hit) {
      out.push({ path: node.path });
    }
    for (const child of node.children) {
      collectTextMatches(child, needle, out);
    }
  }

  function runTextSearch() {
    const query = textSearchInput.value.trim();
    activeSearchKind = 'text';
    if (!query || !tree || !tree.root) {
      matches = [];
      currentMatchIndex = -1;
      textSearchStatus.textContent = '';
      render();
      return;
    }
    const found = [];
    collectTextMatches(tree.root, query.toLowerCase(), found);
    matches = found;
    currentMatchIndex = matches.length > 0 ? 0 : -1;
    for (const m of matches) {
      revealMatchPath(m.path);
    }
    updateMatchStatus();
    saveState();
    render();
    scrollToCurrentMatch();
  }

  function navigate(direction) {
    if (matches.length === 0) return;
    if (direction === 'next') {
      currentMatchIndex = (currentMatchIndex + 1) % matches.length;
    } else {
      currentMatchIndex = (currentMatchIndex - 1 + matches.length) % matches.length;
    }
    updateMatchStatus();
    render();
    scrollToCurrentMatch();
  }

  document.getElementById('xpath-run').addEventListener('click', runQuery);
  xpathInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      runQuery();
    }
  });
  document.getElementById('xpath-next').addEventListener('click', () => navigate('next'));
  document.getElementById('xpath-prev').addEventListener('click', () => navigate('previous'));
  document.getElementById('expand-all').addEventListener('click', expandAll);
  document.getElementById('collapse-all').addEventListener('click', collapseAll);
  document.getElementById('toggle-table-view').addEventListener('click', toggleAllTableMode);
  document.getElementById('format-document').addEventListener('click', () => {
    vscode.postMessage({ type: 'formatDocument' });
  });

  // Live filter-as-you-type; Enter/Shift+Enter just move to the next/previous
  // match, matching typical "find" behavior.
  textSearchInput.addEventListener('input', runTextSearch);
  textSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (activeSearchKind !== 'text') {
        runTextSearch();
      } else {
        navigate(e.shiftKey ? 'previous' : 'next');
      }
    }
  });

  // Ctrl+F focuses plain-text search; Ctrl+Shift+F focuses XPath search -
  // both intercepted here so they don't fall through to VS Code's native
  // "find in webview" text search.
  window.addEventListener(
    'keydown',
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'f') {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) {
        xpathInput.focus();
        xpathInput.select();
      } else {
        textSearchInput.focus();
        textSearchInput.select();
      }
    },
    true
  );

  window.addEventListener('message', (event) => {
    const message = event.data;
    switch (message.type) {
      case 'init':
        tree = message.tree;
        seedExpandedIfNeeded();
        render();
        break;
      case 'documentChanged':
        tree = message.tree;
        seedExpandedIfNeeded();
        render();
        break;
      case 'xpathResult':
        activeSearchKind = 'xpath';
        matches = message.matches;
        currentMatchIndex = matches.length > 0 ? 0 : -1;
        if (message.error) {
          showStatus('Error: ' + message.error);
        } else {
          for (const m of matches) {
            revealMatchPath(m.path);
          }
          updateMatchStatus();
        }
        saveState();
        render();
        scrollToCurrentMatch();
        break;
      case 'editRejected':
        showStatus('Edit rejected: ' + message.reason);
        break;
      case 'operationError':
        showStatus('Error: ' + message.reason);
        break;
      case 'editApplied':
        break;
      case 'command':
        switch (message.command) {
          case 'focusSearch':
            xpathInput.focus();
            xpathInput.select();
            break;
          case 'focusTextSearch':
            textSearchInput.focus();
            textSearchInput.select();
            break;
          case 'nextMatch':
            navigate('next');
            break;
          case 'previousMatch':
            navigate('previous');
            break;
          case 'expandAll':
            expandAll();
            break;
          case 'collapseAll':
            collapseAll();
            break;
          case 'toggleTableView':
            toggleAllTableMode();
            break;
          default:
            break;
        }
        break;
      default:
        break;
    }
  });

  vscode.postMessage({ type: 'ready' });
})();
