// Generic, format-agnostic webview helpers shared by the XML grid (main.js)
// and JSON grid (json-main.js) UIs. Not wrapped in an IIFE on purpose - it
// exposes its API on `window.DataGridCommon` so the per-format scripts (each
// still wrapped in their own IIFE) can destructure what they need.
(function () {
  function pathKey(path) {
    return path.join('/');
  }

  /** True if `prefix` is `path` itself or one of its ancestors. */
  function isPrefixPath(prefix, path) {
    if (prefix.length > path.length) return false;
    for (let i = 0; i < prefix.length; i += 1) {
      if (prefix[i] !== path[i]) return false;
    }
    return true;
  }

  function makeIconButton(label, title, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'row-action-btn';
    btn.textContent = label;
    btn.title = title;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return btn;
  }

  // Generic click-to-edit widget: shows `displayText`, and on click swaps
  // itself for a text input seeded with `currentValue`. Enter/blur commits
  // (calling `onCommit(newValue)` only if the value actually changed and
  // then invoking `afterSettle`), Escape cancels.
  function createEditableSpan(displayText, currentValue, className, onCommit, afterSettle) {
    const span = document.createElement('span');
    span.className = className;
    span.tabIndex = 0;
    span.textContent = displayText;
    span.addEventListener('click', () => {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'edit-input';
      input.value = currentValue;
      span.replaceWith(input);
      input.focus();
      input.select();
      let settled = false;
      const commit = () => {
        if (settled) return;
        settled = true;
        const newValue = input.value;
        if (newValue !== currentValue) {
          onCommit(newValue);
        }
        if (afterSettle) afterSettle();
      };
      const cancel = () => {
        if (settled) return;
        settled = true;
        if (afterSettle) afterSettle();
      };
      input.addEventListener('blur', commit);
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancel();
        }
      });
    });
    return span;
  }

  // VS Code webviews don't reliably show native confirm()/alert() dialogs (in
  // most versions they silently no-op and return false), so destructive
  // actions use this inline confirm step instead: the trigger button turns
  // into `labelText ✓ ✕` in place.
  function beginInlineConfirm(labelText, triggerBtn, onConfirm) {
    const wrapper = document.createElement('span');
    wrapper.className = 'inline-confirm';

    const label = document.createElement('span');
    label.className = 'inline-confirm-label';
    label.textContent = labelText;
    wrapper.appendChild(label);

    wrapper.appendChild(makeIconButton('✓', 'Confirm', onConfirm));
    wrapper.appendChild(makeIconButton('✕', 'Cancel', () => wrapper.replaceWith(triggerBtn)));

    triggerBtn.replaceWith(wrapper);
  }

  function fallbackCopy(text, onDone) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
      onDone();
    } catch (err) {
      // Clipboard unavailable; nothing more we can do here.
    }
    textarea.remove();
  }

  // Copies `text` to the clipboard and, on success, briefly flashes a
  // checkmark on `button` (if given) as inline confirmation.
  function copyTextToClipboard(text, button) {
    const onCopied = () => {
      if (!button) return;
      const original = button.textContent;
      button.textContent = '✓';
      setTimeout(() => {
        button.textContent = original;
      }, 1200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onCopied, () => fallbackCopy(text, onCopied));
    } else {
      fallbackCopy(text, onCopied);
    }
  }

  window.DataGridCommon = {
    pathKey,
    isPrefixPath,
    makeIconButton,
    createEditableSpan,
    beginInlineConfirm,
    copyTextToClipboard,
  };
})();
