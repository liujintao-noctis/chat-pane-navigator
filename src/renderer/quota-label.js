const selector = 'button[data-cpn-quota-label][data-cpn-quota-thread]';

function topic(button) {
  const { cpnQuotaLabel: hostId, cpnQuotaThread: threadId } = button.dataset;
  const visible = [...document.querySelectorAll('[data-cpn-active-topic]')].some(view =>
    view.dataset.cpnActiveTopic === threadId && (view.dataset.cpnQuotaHost ?? 'local') === hostId);
  return visible ? { hostId, threadId } : null;
}

export function enableQuotaLabel(opening) {
  const api = window.cpnQuotaSource;
  if (!api?.openMenu || !api.readAccount) return;
  let active;
  let tooltip;
  let timer;

  function hide() {
    clearTimeout(timer);
    active?.removeAttribute('aria-describedby');
    active = null;
    tooltip?.remove();
    tooltip = null;
  }

  function position(button, panel) {
    const { left, top, bottom } = button.getBoundingClientRect();
    panel.style.left = `${Math.max(8, Math.min(left, window.innerWidth - panel.offsetWidth - 8))}px`;
    const below = bottom + 8;
    panel.style.top = `${below + panel.offsetHeight < window.innerHeight - 8 ? below :
      Math.max(8, top - panel.offsetHeight - 8)}px`;
  }

  async function show(button) {
    const ref = topic(button);
    if (!ref || active !== button || !button.isConnected || !button.getClientRects().length) return;
    const panel = tooltip = document.createElement('div');
    panel.id = 'cpn-quota-tooltip';
    panel.className = 'cpn-quota-tooltip local-chat-ui';
    panel.setAttribute('role', 'tooltip');
    const cn = document.documentElement.lang.startsWith('zh');
    const source = document.createElement('strong');
    source.textContent = ref.hostId === 'local' ? (cn ? '独立桌面账号' : 'Independent desktop account') :
      (cn ? '主 CLI 账号' : 'Main CLI account');
    const identity = document.createElement('div');
    identity.textContent = cn ? '正在读取账号…' : 'Reading account…';
    panel.append(source, identity);
    document.body.append(panel);
    button.setAttribute('aria-describedby', panel.id);
    position(button, panel);
    const account = await api.readAccount(ref.threadId, ref.hostId).catch(() => null);
    if (panel !== tooltip) return;
    const visible = topic(button);
    if (!button.isConnected || visible?.threadId !== ref.threadId || visible?.hostId !== ref.hostId) return hide();
    const plan = account?.plan?.replaceAll('_', ' ').replace(/^./, letter => letter.toUpperCase());
    identity.textContent = account?.type === 'apiKey' ? (cn ? 'API 密钥登录' : 'API key sign-in') :
      [account?.email, plan].filter(Boolean).join(' · ') || (cn ? '暂时无法读取账号信息' : 'Account information unavailable');
    position(button, panel);
  }

  const enter = event => {
    const button = event.target.closest?.(selector);
    if (!button || active === button) return;
    hide();
    active = button;
    timer = setTimeout(() => show(button), 230);
  };
  const leave = event => {
    if (active && active.contains(event.target) && !active.contains(event.relatedTarget)) hide();
  };
  document.addEventListener('pointerover', enter);
  document.addEventListener('pointerout', leave);
  document.addEventListener('focusin', enter);
  document.addEventListener('focusout', leave);
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide(); });
  document.addEventListener('click', event => {
    const button = event.target.closest?.(selector);
    if (!button) return;
    event.stopPropagation();
    hide();
    const ref = topic(button);
    if (ref) {
      opening?.(button);
      api.openMenu(ref.threadId, ref.hostId, document.documentElement.lang).catch(() => {});
    }
  }, true);
  window.addEventListener('cpn-reading-reference', hide);
  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);
  return hide;
}
