(() => {
  if (globalThis.memorControlHints) return;
  const controls = 'button, [role="button"], [role="menuitem"], [role="link"], a[href], [tabindex="0"]';
  const tooltipSelector = '[role="tooltip"], [data-testid*="tooltip" i], [data-popper-placement][id]';
  const cached = new WeakMap();
  let hovered;
  const text = (node) => (node.innerText || node.textContent || '').trim().replace(/\s+/g, ' ');
  const visible = (node) => node.getClientRects().length > 0 &&
    node.checkVisibility?.({ checkVisibilityCSS: true, checkOpacity: true }) !== false;
  const tooltips = () => [...document.querySelectorAll(tooltipSelector)].filter(visible);
  const findControl = (path) => path.find((node) => node?.matches?.(controls)) ||
    path.find((node) => node?.matches?.('svg'));

  document.addEventListener('pointerover', (event) => {
    if (!event.isTrusted || event.pointerType === 'touch') return;
    const control = findControl(event.composedPath());
    if (hovered?.control === control) return;
    hovered = control && { control, before: new Map(tooltips().map((node) => [node, text(node)])) };
  }, true);

  function remember(event) {
    if (!event.isTrusted || !hovered || !event.composedPath?.().includes(hovered.control)) return null;
    const { control, before } = hovered;
    const plausible = new Set(tooltips().flatMap((node) => {
      const name = text(node);
      if (!name || name.length > 70 || before.get(node) === name) return [];
      const rect = node.getBoundingClientRect();
      const distance = Math.hypot(Math.max(rect.left - event.clientX, event.clientX - rect.right, 0),
        Math.max(rect.top - event.clientY, event.clientY - rect.bottom, 0));
      return distance <= 80 ? [name] : [];
    }));
    if (plausible.size === 1) cached.set(control, { name: plausible.values().next().value, expires: Date.now() + 6500 });
    return label(control) ? control : null;
  }

  function label(control) {
    if (!control) return '';
    const root = control.getRootNode?.() || document;
    for (const id of control.getAttribute('aria-describedby')?.split(/\s+/) || []) {
      const tooltip = root.getElementById?.(id);
      if (tooltip?.matches?.('[role="tooltip"]')) {
        const name = text(tooltip);
        if (name && name.length <= 70) return name;
      }
    }
    const hint = cached.get(control);
    return hint?.expires >= Date.now() ? hint.name : '';
  }
  document.addEventListener('click', remember, true);
  globalThis.memorControlHints = { label, remember };
})();
