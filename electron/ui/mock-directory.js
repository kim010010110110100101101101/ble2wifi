'use strict';

// Localized mock-move errors. Unit tests execute this file in a bare node:vm context, so the
// fallback keeps the historical Chinese messages there when the renderer runtime is absent.
function mockDirectoryError(key) {
  const i18n = typeof window !== 'undefined' && window.i18n ? window.i18n : null;
  if (i18n) return new Error(i18n.t(key));
  const fallback = {
    'mockDirectory.sameName': '目标一级分组有同名文本',
    'mockDirectory.fileLimit': '目标一级分组已达到 32 个文件上限',
    'mockDirectory.sizeLimit': '移动后目标一级分组的文件将超过 4 MiB',
    'mockDirectory.hexOnly': '工装文本只能移动到支持 Hex 收发或没有规则的分组',
    'mockDirectory.incompatible': '两侧一级分组的匹配方式或响应格式不同，无法移动此规则',
  };
  return new Error(fallback[key] ?? key);
}

function mockGroupAt(groups, path) {
  return path.slice(1).reduce((group, index) => group?.children?.[index], groups[path[0]]);
}

function* walkMockGroups(nodes, prefix = []) {
  for (const [index, node] of nodes.entries()) {
    const path = [...prefix, index];
    yield { node, path };
    if (node.children) yield* walkMockGroups(node.children, path);
  }
}

function moveMockText(groups, from, to) {
  const origin = mockGroupAt(groups, from.path);
  const destination = mockGroupAt(groups, to.path);
  if (!origin || !destination || from.index < 0) return null;
  const isFile = from.index >= origin.rules.length;
  const key = isFile ? 'files' : 'rules';
  const sourceIndex = isFile ? from.index - origin.rules.length : from.index;
  const item = origin[key]?.[sourceIndex];
  if (!item || (to.index >= 0 && isFile !== (to.index >= destination.rules.length))) return null;
  const target = destination[key] ?? [];
  let index = to.index < 0 ? target.length : to.index - (isFile ? destination.rules.length : 0) + Number(to.after);
  if (origin === destination) {
    if (to.index < 0) return null;
    if (index > sourceIndex) index--;
    if (index === sourceIndex) return null;
  }

  const originRoot = groups[from.path[0]];
  const destRoot = groups[to.path[0]];
  let useHex = false;
  if (originRoot !== destRoot) {
    if (isFile) {
      const nodes = [...walkMockGroups([destRoot])];
      const files = nodes.flatMap(({ node }) => node.files ?? []);
      if (files.some(({ name }) => name === item.name)) throw mockDirectoryError('mockDirectory.sameName');
      if (files.length >= 32) throw mockDirectoryError('mockDirectory.fileLimit');
      const encoder = new TextEncoder();
      const bytes = files.reduce((total, file) => total + encoder.encode(file.text).byteLength, encoder.encode(item.text).byteLength);
      if (bytes > 4 * 1024 * 1024) throw mockDirectoryError('mockDirectory.sizeLimit');
      if (destRoot.matchType !== 'hex' || destRoot.responseTypes.some((type) => type !== 'hex')) {
        if (files.length || nodes.some(({ node }) => node.rules.length)) {
          throw mockDirectoryError('mockDirectory.hexOnly');
        }
        useHex = true;
      }
    } else {
      const typeAt = (root, position) => root.responseTypes[Math.min(position, root.responseTypes.length - 1)];
      if (originRoot.matchType !== destRoot.matchType ||
          item.responses.some((_, position) => typeAt(originRoot, position) !== typeAt(destRoot, position))) {
        throw mockDirectoryError('mockDirectory.incompatible');
      }
    }
  }

  origin[key].splice(sourceIndex, 1);
  target.splice(index, 0, item);
  destination[key] = target;
  if (isFile && !origin.files.length) delete origin.files;
  if (isFile && originRoot !== destRoot) {
    if (useHex) {
      destRoot.matchType = 'hex';
      destRoot.responseTypes = ['hex'];
    }
    destRoot.activeFile ??= item.name;
    if (originRoot.activeFile === item.name) {
      const fallback = [...walkMockGroups([originRoot])].flatMap(({ node }) => node.files ?? [])[0];
      if (fallback) originRoot.activeFile = fallback.name;
      else delete originRoot.activeFile;
    }
  }
  return { path: to.path, index: index + (isFile ? destination.rules.length : 0), name: item.name };
}

function parseMockEntry(button) {
  return { path: button.dataset.group.split('.').map(Number), index: Number(button.dataset.rule) };
}

function installMockDrag(catalog, canInteract, move) {
  let dragged;
  let dropTarget;
  function clearTarget() {
    dropTarget?.removeAttribute('data-mock-drop');
    dropTarget = undefined;
  }
  function endDrag() {
    clearTarget();
    dragged = undefined;
  }
  function locate(event) {
    const button = event.target.closest('button[data-group]') ?? event.target.closest('.mock-group-row')?.querySelector('.group-entry');
    if (!dragged || !button || button === dragged.button || !canInteract()) return null;
    const target = parseMockEntry(button);
    const sameGroup = button.dataset.group === dragged.button.dataset.group;
    if (target.index < 0 ? sameGroup : button.dataset.mockKind !== dragged.button.dataset.mockKind) return null;
    const rect = button.getBoundingClientRect();
    return { button, ...target, after: event.clientY >= rect.top + rect.height / 2 };
  }
  catalog.addEventListener('dragstart', (event) => {
    const button = event.target.closest('.rule-entry[draggable=true]');
    if (!button || !canInteract()) { event.preventDefault(); return; }
    dragged = { button, ...parseMockEntry(button) };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('application/x-ble2wifi-mock', 'entry');
  });
  catalog.addEventListener('dragover', (event) => {
    const target = locate(event);
    if (!target) { clearTarget(); return; }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dropTarget !== target.button) clearTarget();
    dropTarget = target.button;
    dropTarget.dataset.mockDrop = target.index < 0 ? 'inside' : target.after ? 'after' : 'before';
  });
  catalog.addEventListener('drop', (event) => {
    const target = locate(event);
    const from = dragged;
    endDrag();
    if (!target) return;
    event.preventDefault();
    move(from, target);
  });
  catalog.addEventListener('dragend', endDrag);
  catalog.addEventListener('dragleave', (event) => { if (!catalog.contains(event.relatedTarget)) clearTarget(); });
}

function installMockContextMenu(catalog, menu, canInteract, actions) {
  let anchor;
  function close(restoreFocus = false) {
    if (menu.hidden) return;
    menu.hidden = true;
    if (restoreFocus) anchor?.focus();
    anchor = undefined;
  }
  function open(event) {
    if (!canInteract()) return;
    const button = event.target.closest('button[data-group]') ?? event.target.closest('.mock-group-row')?.querySelector('.group-entry');
    if (!button) return;
    event.preventDefault();
    const items = actions(parseMockEntry(button));
    if (!items.length) return;
    const controls = items.map(([label, icon, run, disabled]) => {
      const control = document.createElement('button');
      control.type = 'button';
      control.setAttribute('role', 'menuitem');
      control.tabIndex = -1;
      control.disabled = Boolean(disabled);
      const image = document.createElement('img');
      image.className = 'icon';
      image.src = `../node_modules/lucide-static/icons/${icon}.svg`;
      image.alt = '';
      control.append(image, label);
      control.addEventListener('click', () => { close(); run(); });
      return control;
    });
    anchor = button;
    menu.replaceChildren(...controls);
    menu.hidden = false;
    const rect = button.getBoundingClientRect();
    const byKeyboard = event.type === 'keydown' || (!event.clientX && !event.clientY);
    menu.style.left = `${Math.max(4, Math.min(byKeyboard ? rect.left : event.clientX, innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(byKeyboard ? rect.bottom : event.clientY, innerHeight - menu.offsetHeight - 4))}px`;
    controls.find((control) => !control.disabled)?.focus();
  }
  catalog.addEventListener('contextmenu', open);
  catalog.addEventListener('keydown', (event) => {
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) open(event);
  });
  document.addEventListener('pointerdown', (event) => { if (!menu.contains(event.target)) close(); });
  window.addEventListener('blur', () => close());
  window.addEventListener('resize', () => close());
  catalog.addEventListener('scroll', () => close());
  menu.addEventListener('focusout', (event) => { if (event.relatedTarget && !menu.contains(event.relatedTarget)) close(); });
  menu.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      close(true);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const items = [...menu.querySelectorAll('button:enabled')];
      const index = items.indexOf(document.activeElement);
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    }
  });
}
