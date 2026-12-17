const storageKey = 'chat-pane-navigator.directory-appearance';
const sizes = ['', '12', '14', '16', '18', '20', '22'];
const colors = {
  theme: ['跟随主题', ''],
  blue: ['蓝色', 'light-dark(#245499, #a4c8ff)'],
  teal: ['青绿色', 'light-dark(#126353, #8adfcb)'],
  amber: ['暖橙色', 'light-dark(#8a4814, #ffca8c)'],
  custom: ['自定义', ''],
};
const spacing = {
  compact: ['紧凑', 1.3],
  normal: ['标准', 1.55],
  loose: ['宽松', 1.85],
};
const defaults = { size: '', color: 'theme', custom: '#6b90c8', spacing: 'normal' };
let appearance = defaults;

export function readAppearance(raw) {
  let settings;
  try {
    settings = JSON.parse(raw);
  } catch {
    return defaults;
  }
  if (!settings || typeof settings !== 'object') return defaults;
  return {
    size: sizes.includes(settings.size) ? settings.size : defaults.size,
    color: typeof settings.color === 'string' && Object.hasOwn(colors, settings.color)
      ? settings.color : defaults.color,
    custom: typeof settings.custom === 'string' && /^#[0-9a-f]{6}$/i.test(settings.custom)
      ? settings.custom : defaults.custom,
    spacing: typeof settings.spacing === 'string' && Object.hasOwn(spacing, settings.spacing)
      ? settings.spacing : defaults.spacing,
  };
}

export function directoryAppearance(panel, signal, onMetricsChange) {
  const doc = panel.ownerDocument;
  const view = doc.defaultView;
  try {
    appearance = readAppearance(view.localStorage.getItem(storageKey));
  } catch {
    // Keep the in-session settings if local storage is unavailable.
  }

  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'nav-appearance-button';
  button.textContent = '外观';
  button.title = '目录外观设置';
  button.setAttribute('aria-label', button.title);
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', 'cpn-directory-appearance');

  const controls = doc.createElement('div');
  controls.id = 'cpn-directory-appearance';
  controls.className = 'nav-appearance';
  controls.hidden = true;

  const choices = options => {
    const input = doc.createElement('select');
    for (const [value, title] of options) {
      const option = doc.createElement('option');
      option.value = value;
      option.textContent = title;
      input.append(option);
    }
    return input;
  };
  const field = (title, input, extra) => {
    const row = doc.createElement('div');
    const label = doc.createElement('label');
    label.textContent = title;
    label.append(input);
    row.append(label);
    if (extra) row.append(extra);
    return row;
  };
  const size = choices(sizes.map(value => [value, value ? value + ' px' : '默认']));
  const color = choices(Object.entries(colors).map(([value, [title]]) => [value, title]));
  const line = choices(Object.entries(spacing).map(([value, [title]]) => [value, title]));
  const custom = doc.createElement('input');
  custom.type = 'color';
  custom.setAttribute('aria-label', '自定义目录文字颜色');
  const reset = doc.createElement('button');
  reset.type = 'button';
  reset.textContent = '恢复默认';
  controls.append(field('字号', size), field('文字颜色', color, custom), field('行距', line), reset);

  let applied;
  function render() {
    const { size: fontSize, color: tone, custom: hex, spacing: lines } = appearance;
    size.value = fontSize;
    color.value = tone;
    custom.value = hex;
    custom.hidden = tone !== 'custom';
    line.value = lines;
    panel.style.setProperty('--nav-entry-color', tone === 'custom' ? hex : colors[tone][1]);
    panel.style.setProperty('--nav-entry-size', fontSize ? fontSize + 'px' : '');
    panel.style.setProperty('--nav-entry-line-height', String(spacing[lines][1]));
    if (!applied || applied.size !== fontSize || applied.spacing !== lines) {
      onMetricsChange((Number(fontSize) || 12.5) / 12.5 * spacing[lines][1] / spacing.normal[1]);
    }
    applied = appearance;
  }
  function save(value) {
    appearance = value;
    try {
      view.localStorage.setItem(storageKey, JSON.stringify(value));
    } catch {
      // The current directory still follows the selected appearance.
    }
    render();
  }
  for (const input of [size, color, custom, line]) {
    input.addEventListener('change', () => save({
      size: size.value, color: color.value, custom: custom.value, spacing: line.value,
    }), { signal });
  }
  reset.addEventListener('click', () => save(defaults), { signal });
  view.addEventListener('storage', event => {
    if (event.key !== storageKey && event.key !== null) return;
    try {
      const storage = view.localStorage;
      if (event.storageArea != null && event.storageArea !== storage) return;
      appearance = readAppearance(storage.getItem(storageKey));
    } catch {
      return;
    }
    render();
  }, { signal });
  const setOpen = open => {
    controls.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
  };
  button.addEventListener('click', () => setOpen(controls.hidden), { signal });
  render();
  return {
    button,
    controls,
    close() {
      if (controls.hidden) return false;
      setOpen(false);
      button.focus();
      return true;
    },
  };
}
