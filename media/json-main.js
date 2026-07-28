(function () {
  const vscode = acquireVsCodeApi();
  const { pathKey, isPrefixPath, makeIconButton, createEditableSpan, beginInlineConfirm, copyTextToClipboard } =
    window.DataGridCommon;

  /** @type {any} */
  let tree = null;
  /** @type {Set<string>} paths (joined with '/') that are currently expanded */
  let expanded = new Set();
  let expandedSeeded = false;
  // Table view is the default for arrays of objects; this set holds paths
  // the user explicitly switched *back* to tree view, overriding that.
  /** @type {Set<string>} */
  let treeViewOverride = new Set();
  /** @type {Set<string>} `${rowPathKey}|${childLabel}` drawers open inside a table */
  let openDrawers = new Set();

  /** @type {Array<{path:(string|number)[]}>} */
  let matches = [];
  let currentMatchIndex = -1;
  /** @type {'text'|'jsonpath'|null} */
  let activeSearchKind = null;

  const gridRoot = document.getElementById('grid-root');
  const jsonPathInput = document.getElementById('jsonpath-input');
  const jsonPathStatus = document.getElementById('jsonpath-status');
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
    if (node.valueType !== 'array' || node.children.length < 2) {
      return false;
    }
    return node.children.every((c) => c.valueType === 'object');
  }

  function findChildBySegment(node, segment) {
    return node.children.find((c) => c.path[c.path.length - 1] === segment);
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
      const child = findChildBySegment(node, path[i]);
      if (!child) break;

      if (insideTableRow) {
        openDrawers.add(nodeKey + '|' + child.label);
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

  function showStatus(el, text) {
    if (el) el.textContent = text;
  }

  // ---- copy JSONPath for a node ----
  // Unlike XPath, JSONPath segments are inherently unambiguous (object keys
  // are unique among siblings, array indices are positional), so this is a
  // pure formatting step with no tree lookups needed.
  function jsonPathSegmentString(seg) {
    if (typeof seg === 'number') return `[${seg}]`;
    if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(seg)) return `.${seg}`;
    return `[${JSON.stringify(seg)}]`;
  }

  function computeJsonPathForPath(path) {
    return '$' + path.map(jsonPathSegmentString).join('');
  }

  function copyJsonPathForNode(node, button) {
    copyTextToClipboard(computeJsonPathForPath(node.path), button);
  }

  function makeDeleteButton(node) {
    const btn = makeIconButton('🗑', 'Delete', () =>
      beginInlineConfirm(`Delete "${node.label || '(root)'}"?`, btn, () => {
        vscode.postMessage({ type: 'deleteNode', path: node.path });
      })
    );
    return btn;
  }

  function makeCloneButton(node) {
    return makeIconButton('⧉', 'Clone item (duplicate as next item)', () => {
      vscode.postMessage({ type: 'cloneArrayItem', path: node.path });
    });
  }

  // ---- top-level render ----

  function render() {
    gridRoot.textContent = '';

    if (!tree) return;
    if (tree.parseError) {
      const errEl = document.createElement('div');
      errEl.className = 'parse-error';
      errEl.textContent = 'JSON parse error: ' + tree.parseError;
      gridRoot.appendChild(errEl);
      return;
    }
    if (!tree.root) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'parse-error';
      emptyEl.textContent = 'Empty document.';
      gridRoot.appendChild(emptyEl);
      return;
    }

    const matchedKeys = new Set(matches.map((m) => pathKey(m.path)));
    const currentMatchKey = currentMatchIndex >= 0 ? pathKey(matches[currentMatchIndex].path) : null;

    const frag = document.createDocumentFragment();
    renderNode(tree.root, 0, frag, matchedKeys, currentMatchKey);
    gridRoot.appendChild(frag);
  }

  function renderNode(node, depth, container, matchedKeys, currentMatchKey) {
    const key = pathKey(node.path);
    const hasChildren = node.children && node.children.length > 0;
    const isExpanded = expanded.has(key);
    const isContainer = node.valueType === 'object' || node.valueType === 'array';

    const row = document.createElement('div');
    row.className = 'row';
    row.id = 'row-' + key;
    row.dataset.depth = String(depth);
    row.style.paddingLeft = depth * 16 + 4 + 'px';

    if (matchedKeys.has(key)) {
      row.classList.add('xpath-match');
    }
    if (key === currentMatchKey) {
      row.classList.add('xpath-match-current');
    }

    const toggle = document.createElement('span');
    toggle.className = 'toggle';
    if (isContainer && hasChildren) {
      toggle.textContent = isExpanded ? '▼' : '▶';
      toggle.classList.add('has-children');
      toggle.addEventListener('click', () => {
        if (expanded.has(key)) expanded.delete(key);
        else expanded.add(key);
        saveState();
        render();
      });
    } else {
      toggle.textContent = ' ';
    }
    row.appendChild(toggle);

    const labelEl = document.createElement('span');
    labelEl.className = 'tag-name';
    labelEl.textContent = node.path.length === 0 ? '(root)' : node.label;
    row.appendChild(labelEl);

    row.appendChild(renderValueDisplay(node));
    row.appendChild(renderRowActions(node));

    container.appendChild(row);

    if (isContainer && hasChildren && isExpanded) {
      if (isTableEligible(node) && !treeViewOverride.has(key)) {
        renderChildrenTable(node, depth + 1, container, matchedKeys, currentMatchKey);
      } else {
        for (const child of node.children) {
          renderNode(child, depth + 1, container, matchedKeys, currentMatchKey);
        }
      }
    }
  }

  function renderValueDisplay(node) {
    if (node.valueType === 'object') {
      const el = document.createElement('span');
      el.className = 'text-preview readonly';
      el.textContent = `{${node.children.length}}`;
      return el;
    }
    if (node.valueType === 'array') {
      const el = document.createElement('span');
      el.className = 'text-preview readonly';
      el.textContent = `[${node.children.length}]`;
      return el;
    }
    if (node.valueType === 'null') {
      const el = document.createElement('span');
      el.className = 'text-preview readonly';
      el.textContent = 'null';
      return el;
    }
    if (node.valueType === 'string') {
      return renderStringPreview(node);
    }
    const display = String(node.scalarValue);
    return createEditableSpan(
      display,
      display,
      'attr-value',
      (newValue) => {
        node.scalarValue = node.valueType === 'number' ? Number(newValue) : newValue === 'true';
        vscode.postMessage({ type: 'edit', path: node.path, kind: node.valueType, newValue });
      },
      render
    );
  }

  function renderStringPreview(node) {
    const textEl = document.createElement('span');
    textEl.className = 'text-preview';
    textEl.tabIndex = 0;
    textEl.textContent = '"' + (node.scalarValue || '') + '"';
    textEl.addEventListener('click', () => beginStringEdit(node, textEl));
    return textEl;
  }

  function beginStringEdit(node, textEl) {
    const original = node.scalarValue || '';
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
        node.scalarValue = newValue;
        vscode.postMessage({ type: 'edit', path: node.path, kind: 'string', newValue });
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

    const copyBtn = makeIconButton('📋', 'Copy JSONPath for this node', () => copyJsonPathForNode(node, copyBtn));
    actions.appendChild(copyBtn);

    const isArrayItem = node.path.length > 0 && typeof node.path[node.path.length - 1] === 'number';

    if (node.path.length > 0) {
      actions.appendChild(makeDeleteButton(node));
    }
    if (isArrayItem) {
      actions.appendChild(makeCloneButton(node));
    }
    if (node.valueType === 'object') {
      actions.appendChild(makeIconButton('+Key', 'Add property', () => beginAddProperty(node, actions)));
    }
    if (node.valueType === 'array') {
      actions.appendChild(makeIconButton('+Item', 'Add item', () => beginAddArrayItem(node, actions)));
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

  function buildTypeSelect() {
    const select = document.createElement('select');
    select.className = 'edit-input type-select';
    for (const t of ['string', 'number', 'boolean', 'null', 'object', 'array']) {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      select.appendChild(opt);
    }
    return select;
  }

  function updateValueInputVisibility(typeSelect, valueInput) {
    const hide = typeSelect.value === 'object' || typeSelect.value === 'array' || typeSelect.value === 'null';
    valueInput.style.display = hide ? 'none' : '';
  }

  function beginAddProperty(node, actionsEl) {
    const row = actionsEl.closest('.row');
    if (!row) return;
    const depth = Number(row.dataset.depth || '0');
    const formRow = document.createElement('div');
    formRow.className = 'row inline-form';
    formRow.style.paddingLeft = (depth + 1) * 16 + 4 + 'px';

    const keyInput = document.createElement('input');
    keyInput.type = 'text';
    keyInput.className = 'edit-input attr-name-input';
    keyInput.placeholder = 'key';

    const typeSelect = buildTypeSelect();
    const valueInput = document.createElement('input');
    valueInput.type = 'text';
    valueInput.className = 'edit-input';
    valueInput.placeholder = 'value';
    typeSelect.addEventListener('change', () => updateValueInputVisibility(typeSelect, valueInput));

    function commit() {
      const key = keyInput.value.trim();
      formRow.remove();
      if (!key) return;
      vscode.postMessage({ type: 'addProperty', path: node.path, key, valueType: typeSelect.value, newValue: valueInput.value });
    }
    function handleKey(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        formRow.remove();
      }
    }
    keyInput.addEventListener('keydown', handleKey);
    valueInput.addEventListener('keydown', handleKey);

    formRow.appendChild(keyInput);
    formRow.appendChild(typeSelect);
    formRow.appendChild(valueInput);
    formRow.appendChild(makeIconButton('✓', 'Confirm', commit));
    formRow.appendChild(makeIconButton('✕', 'Cancel', () => formRow.remove()));
    row.after(formRow);
    keyInput.focus();
  }

  function beginAddArrayItem(node, actionsEl) {
    const row = actionsEl.closest('.row');
    if (!row) return;
    const depth = Number(row.dataset.depth || '0');
    const formRow = document.createElement('div');
    formRow.className = 'row inline-form';
    formRow.style.paddingLeft = (depth + 1) * 16 + 4 + 'px';

    const typeSelect = buildTypeSelect();
    const valueInput = document.createElement('input');
    valueInput.type = 'text';
    valueInput.className = 'edit-input';
    valueInput.placeholder = 'value';
    typeSelect.addEventListener('change', () => updateValueInputVisibility(typeSelect, valueInput));

    function commit() {
      formRow.remove();
      vscode.postMessage({ type: 'addArrayItem', path: node.path, valueType: typeSelect.value, newValue: valueInput.value });
    }
    function handleKey(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        formRow.remove();
      }
    }
    valueInput.addEventListener('keydown', handleKey);

    formRow.appendChild(typeSelect);
    formRow.appendChild(valueInput);
    formRow.appendChild(makeIconButton('✓', 'Confirm', commit));
    formRow.appendChild(makeIconButton('✕', 'Cancel', () => formRow.remove()));
    row.after(formRow);
    valueInput.focus();
  }

  // ---- table view for an array of objects ----

  function renderChildrenTable(node, depth, container, matchedKeys, currentMatchKey) {
    const rows = node.children;
    const columns = [];
    const seen = new Set();
    for (const rowNode of rows) {
      for (const field of rowNode.children) {
        if (!seen.has(field.label)) {
          seen.add(field.label);
          columns.push(field.label);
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
    for (const col of columns) {
      const th = document.createElement('th');
      th.textContent = col;
      headRow.appendChild(th);
    }
    const actionsHeader = document.createElement('th');
    actionsHeader.className = 'row-actions-column';
    headRow.appendChild(actionsHeader);
    thead.appendChild(headRow);
    table.appendChild(thead);

    const tbody = document.createElement('tbody');
    const totalCols = columns.length + 1;

    for (const rowNode of rows) {
      const rowKey = pathKey(rowNode.path);
      const tr = document.createElement('tr');
      if (matches.some((m) => isPrefixPath(rowNode.path, m.path))) {
        tr.classList.add('xpath-match');
      }
      if (currentMatchIndex >= 0 && isPrefixPath(rowNode.path, matches[currentMatchIndex].path)) {
        tr.classList.add('xpath-match-current');
      }

      const drawerTargets = [];
      for (const col of columns) {
        const td = document.createElement('td');
        const field = rowNode.children.find((c) => c.label === col);
        if (!field) {
          td.className = 'empty-cell';
          tr.appendChild(td);
          continue;
        }
        if (field.valueType === 'object' || field.valueType === 'array') {
          td.className = 'child-column';
          if (matches.some((m) => isPrefixPath(field.path, m.path))) {
            td.classList.add('xpath-match');
          }
          const drawerKey = rowKey + '|' + col;
          const summaryBtn = document.createElement('button');
          summaryBtn.type = 'button';
          summaryBtn.className = 'cell-summary-btn';
          summaryBtn.textContent = field.children.length > 0 ? String(field.children.length) : '•';
          summaryBtn.title = 'View details for ' + col;
          summaryBtn.addEventListener('click', () => {
            if (openDrawers.has(drawerKey)) openDrawers.delete(drawerKey);
            else openDrawers.add(drawerKey);
            render();
          });
          td.appendChild(summaryBtn);
          drawerTargets.push({ child: field, drawerKey });
        } else if (field.valueType === 'string') {
          td.appendChild(renderStringPreview(field));
        } else if (field.valueType === 'null') {
          const el = document.createElement('span');
          el.className = 'text-preview readonly';
          el.textContent = 'null';
          td.appendChild(el);
        } else {
          const display = String(field.scalarValue);
          td.appendChild(
            createEditableSpan(
              display,
              display,
              'attr-value',
              (newValue) => {
                field.scalarValue = field.valueType === 'number' ? Number(newValue) : newValue === 'true';
                vscode.postMessage({ type: 'edit', path: field.path, kind: field.valueType, newValue });
              },
              render
            )
          );
        }
        tr.appendChild(td);
      }

      const actionsTd = document.createElement('td');
      actionsTd.className = 'row-actions-column';
      const copyBtn = makeIconButton('📋', 'Copy JSONPath for this node', () => copyJsonPathForNode(rowNode, copyBtn));
      actionsTd.appendChild(copyBtn);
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

  // ---- expand/collapse all, table toggle all ----

  function collectAllExpandableKeys(node, out) {
    if ((node.valueType === 'object' || node.valueType === 'array') && node.children.length > 0) {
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
    if (isTableEligible(node)) out.add(pathKey(node.path));
    for (const child of node.children) collectAllTableEligibleKeys(child, out);
  }

  function toggleAllTableMode() {
    if (!tree || !tree.root) return;
    const eligible = new Set();
    collectAllTableEligibleKeys(tree.root, eligible);
    if (eligible.size === 0) return;
    const anyShowingAsTable = [...eligible].some((k) => !treeViewOverride.has(k));
    for (const k of eligible) {
      if (anyShowingAsTable) treeViewOverride.add(k);
      else treeViewOverride.delete(k);
    }
    saveState();
    render();
  }

  // ---- search (text + JSONPath, sharing match/navigate state) ----

  function updateMatchStatus() {
    showStatus(jsonPathStatus, '');
    showStatus(textSearchStatus, '');
    const el = activeSearchKind === 'text' ? textSearchStatus : jsonPathStatus;
    if (!el) return;
    el.textContent = matches.length === 0 ? 'No results' : `${currentMatchIndex + 1} of ${matches.length}`;
  }

  function scrollToCurrentMatch() {
    if (currentMatchIndex < 0 || currentMatchIndex >= matches.length) return;
    const key = pathKey(matches[currentMatchIndex].path);
    const el = document.getElementById('row-' + key);
    if (el) el.scrollIntoView({ block: 'center' });
  }

  function runQuery() {
    const query = jsonPathInput.value.trim();
    activeSearchKind = 'jsonpath';
    if (!query) {
      matches = [];
      currentMatchIndex = -1;
      showStatus(jsonPathStatus, '');
      render();
      return;
    }
    vscode.postMessage({ type: 'jsonPathQuery', query });
  }

  function collectTextMatches(node, needle, out) {
    let hit = node.label.toLowerCase().includes(needle);
    if (!hit && node.scalarValue !== undefined && node.scalarValue !== null) {
      hit = String(node.scalarValue).toLowerCase().includes(needle);
    }
    if (hit) out.push({ path: node.path });
    for (const child of node.children) collectTextMatches(child, needle, out);
  }

  function runTextSearch() {
    const query = textSearchInput.value.trim();
    activeSearchKind = 'text';
    if (!query || !tree || !tree.root) {
      matches = [];
      currentMatchIndex = -1;
      showStatus(textSearchStatus, '');
      render();
      return;
    }
    const found = [];
    collectTextMatches(tree.root, query.toLowerCase(), found);
    matches = found;
    currentMatchIndex = matches.length > 0 ? 0 : -1;
    for (const m of matches) revealMatchPath(m.path);
    updateMatchStatus();
    saveState();
    render();
    scrollToCurrentMatch();
  }

  function navigate(direction) {
    if (matches.length === 0) return;
    if (direction === 'next') currentMatchIndex = (currentMatchIndex + 1) % matches.length;
    else currentMatchIndex = (currentMatchIndex - 1 + matches.length) % matches.length;
    updateMatchStatus();
    render();
    scrollToCurrentMatch();
  }

  document.getElementById('jsonpath-run').addEventListener('click', runQuery);
  jsonPathInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') runQuery();
  });
  document.getElementById('jsonpath-next').addEventListener('click', () => navigate('next'));
  document.getElementById('jsonpath-prev').addEventListener('click', () => navigate('previous'));
  document.getElementById('expand-all').addEventListener('click', expandAll);
  document.getElementById('collapse-all').addEventListener('click', collapseAll);
  document.getElementById('toggle-table-view').addEventListener('click', toggleAllTableMode);
  document.getElementById('format-document').addEventListener('click', () => {
    vscode.postMessage({ type: 'formatDocument' });
  });

  textSearchInput.addEventListener('input', runTextSearch);
  textSearchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (activeSearchKind !== 'text') runTextSearch();
      else navigate(e.shiftKey ? 'previous' : 'next');
    }
  });

  window.addEventListener(
    'keydown',
    (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 'f') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.shiftKey) {
        jsonPathInput.focus();
        jsonPathInput.select();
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
      case 'jsonPathResult':
        activeSearchKind = 'jsonpath';
        matches = message.matches;
        currentMatchIndex = matches.length > 0 ? 0 : -1;
        if (message.error) {
          showStatus(jsonPathStatus, 'Error: ' + message.error);
        } else {
          for (const m of matches) revealMatchPath(m.path);
          updateMatchStatus();
        }
        saveState();
        render();
        scrollToCurrentMatch();
        break;
      case 'editRejected':
        showStatus(jsonPathStatus, 'Edit rejected: ' + message.reason);
        break;
      case 'operationError':
        showStatus(jsonPathStatus, 'Error: ' + message.reason);
        break;
      case 'editApplied':
        break;
      case 'command':
        switch (message.command) {
          case 'focusSearch':
            jsonPathInput.focus();
            jsonPathInput.select();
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
