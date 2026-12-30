// Keyed incremental list reconciliation.
//
// The old home page did `table.innerHTML = null` every 21s and rebuilt
// everything, losing scroll position, focus and sort order. Here existing
// DOM nodes are kept and patched in place; only genuinely new keys create
// nodes and vanished keys are removed. Existing nodes are never reordered
// (sort order is a user action, not a refresh side effect).

export function reconcileList(container, items, keyFn, createEl, updateEl) {
  const existing = new Map();
  for (const child of container.children) {
    if (child.dataset && child.dataset.key !== undefined) {
      existing.set(child.dataset.key, child);
    }
  }
  const seen = new Set();
  let created = 0, updated = 0, removed = 0;
  for (const item of items) {
    const key = String(keyFn(item));
    seen.add(key);
    let el = existing.get(key);
    if (!el) {
      el = createEl(item);
      el.dataset.key = key;
      container.appendChild(el);
      created++;
    } else {
      updateEl(el, item);
      updated++;
    }
  }
  for (const [key, el] of existing) {
    if (!seen.has(key)) { el.remove(); removed++; }
  }
  return { created, updated, removed };
}

// Patch a text cell only when the rendered text actually changed.
export function setText(el, text) {
  if (el && el.textContent !== text) el.textContent = text;
}

export function setHTML(el, html) {
  if (el && el._lastHTML !== html) { el.innerHTML = html; el._lastHTML = html; }
}
