function matchesSimple(node, selector) {
  const tag = selector.match(/^\w+/)?.[0];
  if (tag && node.tagName !== tag.toUpperCase()) return false;
  for (const [, token, name, operator, value] of selector.matchAll(
    /([.#][\w-]+)|\[([\w-]+)(?:(\*=|=)"([^"]*)")?\]/g,
  )) {
    if (token) {
      if (token[0] === '#' ? node.id !== token.slice(1) : !node.classList.contains(token.slice(1))) return false;
    } else {
      const actual = node.getAttribute(name);
      if (actual === null || (operator === '=' && actual !== value) ||
          (operator === '*=' && !actual.includes(value))) return false;
    }
  }
  return true;
}

export function box(left, top, width, height) {
  return { left, top, width, height, right: left + width, bottom: top + height };
}

class Element extends EventTarget {
  constructor(ownerDocument, tag) {
    super();
    this.ownerDocument = ownerDocument;
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.parentNode = null;
    this.children = [];
    this.dataset = {};
    this.attributes = new Map();
    this.className = '';
    this.classList = {
      add: value => this.classList.toggle(value, true),
      contains: name => this.className.split(/\s+/).includes(name),
      toggle: (name, state) => {
        const classes = new Set(this.className.split(/\s+/).filter(Boolean));
        if (state ?? !classes.has(name)) classes.add(name);
        else classes.delete(name);
        this.className = [...classes].join(' ');
      },
    };
    this.style = {
      getPropertyValue(name) { return this[name] ?? ''; },
      setProperty(name, value) { this[name] = String(value); },
      removeProperty(name) { delete this[name]; },
    };
    this.bounds = box(0, 0, 200, 32);
    this.scrollTop = 0;
    this.value = '';
    this.text = '';
  }

  get id() { return this.getAttribute('id') ?? ''; }
  set id(value) { this.setAttribute('id', value); }
  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(value) { this.toggleAttribute('hidden', value); }
  get childNodes() { return this.children; }
  get firstChild() { return this.children[0] ?? null; }
  get firstElementChild() { return this.firstChild; }
  get parentElement() { return this.parentNode; }
  get nextSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1] ?? null; }
  get previousElementSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) - 1] ?? null; }
  get isConnected() { return this.ownerDocument.documentElement?.contains(this) ?? false; }
  get offsetHeight() { return parseFloat(this.style.height) || this.bounds.height; }
  get offsetWidth() { return this.bounds.width; }
  get offsetTop() {
    const siblings = this.parentNode?.children ?? [];
    return siblings.slice(0, siblings.indexOf(this)).reduce((top, node) => top + node.offsetHeight, 0);
  }
  get clientHeight() { return this.clientSize ?? this.offsetHeight; }
  get textContent() { return this.text + this.children.map(node => node.textContent).join(''); }
  set textContent(text) {
    this.replaceChildren();
    this.text = String(text);
  }

  getAttribute(name) {
    if (name === 'class') return this.className || null;
    return this.attributes.get(name) ?? null;
  }
  hasAttribute(name) { return this.getAttribute(name) !== null; }
  setAttribute(name, value) {
    if (name === 'class') this.className = String(value);
    else this.attributes.set(name, String(value));
  }
  removeAttribute(name) { this.attributes.delete(name); }
  toggleAttribute(name, state = !this.hasAttribute(name)) {
    if (state) this.setAttribute(name, '');
    else this.removeAttribute(name);
  }

  contains(node) {
    for (; node; node = node.parentNode) if (node === this) return true;
    return false;
  }
  matches(selector) {
    return selector.split(',').some(part => {
      const parents = part.trim().split(/\s+/);
      if (!matchesSimple(this, parents.pop())) return false;
      let node = this;
      for (const ancestor of parents.reverse()) {
        node = node.parentElement?.closest(ancestor);
        if (!node) return false;
      }
      return true;
    });
  }
  closest(selector) {
    for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node;
    return null;
  }
  querySelectorAll(selector) {
    return this.children.flatMap(node => [
      ...(node.matches(selector) ? [node] : []), ...node.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }

  insert(index, nodes) {
    for (const node of nodes) {
      const old = node.parentNode === this ? this.children.indexOf(node) : -1;
      node.remove();
      if (old >= 0 && old < index) index--;
      this.children.splice(index++, 0, node);
      node.parentNode = this;
    }
  }
  append(...nodes) { this.insert(this.children.length, nodes); }
  prepend(...nodes) { this.insert(0, nodes); }
  before(...nodes) { this.parentNode.insert(this.parentNode.children.indexOf(this), nodes); }
  replaceChildren(...nodes) {
    for (const child of [...this.children]) child.remove();
    this.text = '';
    this.append(...nodes);
  }
  remove() {
    if (!this.parentNode) return;
    if (this.contains(this.ownerDocument.activeElement)) this.ownerDocument.activeElement = this.ownerDocument.body;
    this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }

  getBoundingClientRect() { return this.bounds; }
  getClientRects() { return this.isConnected && !this.closest('[hidden]') ? [this.bounds] : []; }
  scrollTo({ top }) { this.scrollTop = Math.max(0, top); }
  scrollBy({ top }) { this.scrollTo({ top: this.scrollTop + top }); }
  focus() { this.ownerDocument.activeElement = this; }
  click() { this.dispatchEvent(new Event('click')); }
}

export function makeDocument() {
  const document = new EventTarget();
  document.createElement = tag => new Element(document, tag);
  document.createElementNS = (_ns, tag) => document.createElement(tag);
  document.documentElement = document.createElement('html');
  document.body = document.createElement('body');
  document.documentElement.append(document.body);
  document.activeElement = document.body;
  document.querySelector = selector => document.documentElement.querySelector(selector);
  document.querySelectorAll = selector => document.documentElement.querySelectorAll(selector);
  document.getElementById = id => document.querySelector('#' + id);
  return document;
}

export function installGlobals(t, values) {
  for (const [name, value] of Object.entries(values)) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    });
  }
}

export function fire(target, type, fields = {}) {
  const event = new Event(type, { cancelable: true });
  for (const [key, value] of Object.entries(fields)) Object.defineProperty(event, key, { value });
  target.dispatchEvent(event);
  return event;
}
