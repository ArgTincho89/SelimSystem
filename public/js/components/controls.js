// Own selectors and calendars over the native controls (progressive enhancement).
// The native <select> / <input type="date"> stays in the DOM as the source of truth: its value, its "change" and
// "input" events, required validation and every existing handler keep working untouched. The enhanced control
// only mirrors it and writes back through it. Controls are discovered automatically (MutationObserver).
const Controls = {
  seq: 0,
  open: null,

  init() {
    if (this.started || typeof document === 'undefined') return;
    this.started = true;
    this.patchSelectValue();
    this.scan(document.body);
    new MutationObserver(records => {
      records.forEach(record => record.addedNodes.forEach(node => {
        if (node.nodeType === 1) this.scan(node);
      }));
    }).observe(document.body, { childList: true, subtree: true });
    document.addEventListener('pointerdown', event => {
      if (this.open && !this.open.wrapper.contains(event.target) && !this.open.popover.contains(event.target)) this.close();
    }, true);
    window.addEventListener('resize', () => this.close());
    document.addEventListener('scroll', event => {
      if (this.open && !this.open.popover.contains(event.target)) this.position(this.open);
    }, true);
  },

  scan(root) {
    const selects = root.matches?.('select') ? [root] : [...(root.querySelectorAll?.('select') || [])];
    selects.forEach(select => this.enhanceSelect(select));
    const dates = root.matches?.('input[type="date"]') ? [root] : [...(root.querySelectorAll?.('input[type="date"]') || [])];
    dates.forEach(input => this.enhanceDate(input));
  },

  // Programmatic `select.value = x` / `selectedIndex = n` fire no event: mirror them too.
  patchSelectValue() {
    const proto = HTMLSelectElement.prototype;
    ['value', 'selectedIndex'].forEach(property => {
      const descriptor = Object.getOwnPropertyDescriptor(proto, property);
      if (!descriptor || !descriptor.set) return;
      Object.defineProperty(proto, property, {
        configurable: true,
        enumerable: descriptor.enumerable,
        get() { return descriptor.get.call(this); },
        set(value) {
          descriptor.set.call(this, value);
          if (this.__control) Controls.syncSelect(this.__control);
        }
      });
    });
  },

  // ---------------- Select ----------------

  enhanceSelect(select) {
    if (select.__control || select.multiple || select.size > 1 || select.dataset.native !== undefined) return;
    const id = `cs-${++this.seq}`;
    const wrapper = document.createElement('span');
    wrapper.className = 'cs';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `cs-button ${select.className}`.replace(/\bform-control\b/, 'form-control');
    if (!button.classList.contains('form-control')) button.classList.add('form-control');
    button.setAttribute('role', 'combobox');
    button.setAttribute('aria-haspopup', 'listbox');
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-controls', `${id}-list`);
    button.innerHTML = '<span class="cs-value"></span><svg class="cs-chevron" aria-hidden="true" viewBox="0 0 16 16"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    select.parentNode.insertBefore(wrapper, select);
    wrapper.append(select, button);
    select.classList.add('cs-native');
    select.tabIndex = -1;
    select.setAttribute('aria-hidden', 'true');

    const control = { select, wrapper, button, id, kind: 'select', popover: null };
    select.__control = control;
    if (select.style.width) wrapper.style.width = select.style.width;
    if (select.style.flex) wrapper.style.flex = select.style.flex;

    this.labelButton(control);
    select.addEventListener('change', () => this.syncSelect(control));
    select.addEventListener('focus', () => button.focus());
    // Style-only changes (FitText resizing the font, for example) refresh the button but never repaint an open
    // list: repainting replaces the option under the pointer and the click is lost.
    new MutationObserver(records => {
      const styleOnly = records.every(record => record.type === 'attributes' && record.attributeName === 'style');
      this.syncSelect(control, { repaint: !styleOnly });
      this.labelButton(control);
    }).observe(select, { childList: true, subtree: true, attributes: true, characterData: true, attributeFilter: ['disabled', 'style', 'hidden', 'aria-label', 'required', 'class', 'label', 'selected'] });

    button.addEventListener('click', () => (this.open?.select === select ? this.close() : this.openSelect(control)));
    button.addEventListener('keydown', event => this.selectKeydown(control, event));
    this.syncSelect(control);
  },

  labelButton(control) {
    const { select, button } = control;
    const ariaLabel = select.getAttribute('aria-label');
    if (ariaLabel) button.setAttribute('aria-label', ariaLabel);
    if (select.id) {
      const labels = [...document.querySelectorAll(`label[for="${CSS.escape(select.id)}"]`)];
      if (labels.length) {
        labels.forEach(label => {
          if (!label.id) label.id = `${select.id}-label`;
          if (!label.__csBound) {
            label.__csBound = true;
            label.addEventListener('click', event => { event.preventDefault(); button.focus(); });
          }
        });
        button.setAttribute('aria-labelledby', labels.map(label => label.id).join(' '));
      }
    }
    const wrappedLabel = select.closest('label');
    if (wrappedLabel && !button.getAttribute('aria-label') && !button.getAttribute('aria-labelledby')) {
      button.setAttribute('aria-label', (wrappedLabel.textContent || '').trim());
    }
  },

  syncSelect(control, { repaint = true } = {}) {
    const { select, button, wrapper } = control;
    const option = select.options[select.selectedIndex];
    const text = option ? option.text.trim() : '';
    const value = button.querySelector('.cs-value');
    value.textContent = text || ' ';
    value.classList.toggle('is-placeholder', !option || option.value === '');
    button.disabled = select.disabled;
    button.classList.toggle('is-invalid', select.classList.contains('is-invalid') || select.getAttribute('aria-invalid') === 'true');
    const hidden = select.hidden || select.style.display === 'none' || select.classList.contains('hidden');
    wrapper.hidden = hidden;
    if (repaint && control.popover && this.open === control) this.renderOptions(control);
  },

  options(select) {
    const list = [];
    [...select.children].forEach(child => {
      if (child.tagName === 'OPTGROUP') {
        list.push({ group: child.label });
        [...child.children].forEach(option => list.push({ option, inGroup: true }));
      } else if (child.tagName === 'OPTION') {
        list.push({ option: child });
      }
    });
    return list;
  },

  openSelect(control) {
    this.close();
    const { select, button, id } = control;
    if (select.disabled) return;
    const popover = document.createElement('div');
    popover.className = 'cs-popover';
    popover.id = `${id}-pop`;
    const count = select.options.length;
    if (count > 9) {
      const search = document.createElement('input');
      search.type = 'search';
      search.className = 'cs-search';
      search.placeholder = 'Buscar';
      search.setAttribute('aria-label', 'Buscar opción');
      search.setAttribute('aria-controls', `${id}-list`);
      search.addEventListener('input', () => { control.filter = search.value; this.renderOptions(control); });
      search.addEventListener('keydown', event => this.selectKeydown(control, event, true));
      popover.appendChild(search);
      control.search = search;
    } else {
      control.search = null;
    }
    const list = document.createElement('ul');
    list.className = 'cs-list';
    list.id = `${id}-list`;
    list.setAttribute('role', 'listbox');
    list.tabIndex = -1;
    popover.appendChild(list);
    control.popover = popover;
    control.list = list;
    control.filter = '';
    control.active = Math.max(0, select.selectedIndex);
    (button.closest('.modal-overlay, .help-window') || document.body).appendChild(popover);
    this.open = control;
    button.setAttribute('aria-expanded', 'true');
    control.wrapper.classList.add('is-open');
    this.renderOptions(control);
    this.position(control);
    popover.classList.add('is-entering');
    requestAnimationFrame(() => popover.classList.remove('is-entering'));
    if (control.search) control.search.focus();
    this.scrollActive(control);
  },

  renderOptions(control) {
    const { select, list, button } = control;
    if (!list) return;
    const filter = (control.filter || '').trim().toLowerCase();
    list.replaceChildren();
    let visibleIndex = 0;
    control.visible = [];
    this.options(select).forEach(entry => {
      if (entry.group !== undefined) {
        if (filter) return;
        const head = document.createElement('li');
        head.className = 'cs-group';
        head.setAttribute('role', 'presentation');
        head.textContent = entry.group;
        list.appendChild(head);
        return;
      }
      const option = entry.option;
      if (option.hidden) return; // Hidden options are not offered, like in the native select.
      const raw = option.text;
      if (filter && !raw.toLowerCase().includes(filter)) return;
      const indexInSelect = [...select.options].indexOf(option);
      const item = document.createElement('li');
      const depthMatch = /^(\s*)(└\s*)?/.exec(raw);
      const depth = (depthMatch[2] ? 1 : 0) + (entry.inGroup ? 1 : 0);
      item.className = `cs-option${option.disabled ? ' is-disabled' : ''}${option.value === '' ? ' is-placeholder' : ''}`;
      item.id = `${control.id}-opt-${indexInSelect}`;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(indexInSelect === select.selectedIndex));
      if (option.disabled) item.setAttribute('aria-disabled', 'true');
      item.style.setProperty('--depth', String(depth));
      item.innerHTML = '<svg class="cs-check" aria-hidden="true" viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      item.appendChild(document.createTextNode(raw.replace(/^\s*└\s*/, '').trim() || ' '));
      item.addEventListener('pointerenter', () => { control.active = indexInSelect; this.markActive(control); });
      item.addEventListener('click', () => { if (!option.disabled) this.choose(control, indexInSelect); });
      list.appendChild(item);
      control.visible.push(indexInSelect);
      visibleIndex += 1;
    });
    if (!visibleIndex) {
      const none = document.createElement('li');
      none.className = 'cs-empty';
      none.textContent = 'Sin resultados';
      list.appendChild(none);
    }
    if (!control.visible.includes(control.active)) control.active = control.visible[0] ?? -1;
    this.markActive(control);
    button.setAttribute('aria-activedescendant', control.active >= 0 ? `${control.id}-opt-${control.active}` : '');
  },

  markActive(control) {
    control.list?.querySelectorAll('.cs-option').forEach(item => {
      item.classList.toggle('is-active', item.id === `${control.id}-opt-${control.active}`);
    });
    const descendant = control.active >= 0 ? `${control.id}-opt-${control.active}` : '';
    control.button.setAttribute('aria-activedescendant', descendant);
    control.search?.setAttribute('aria-activedescendant', descendant);
  },

  scrollActive(control) {
    const active = control.list?.querySelector('.cs-option.is-active');
    if (active) active.scrollIntoView({ block: 'nearest' });
  },

  choose(control, index) {
    const { select, button } = control;
    const changed = select.selectedIndex !== index;
    select.selectedIndex = index;
    this.close();
    button.focus();
    if (changed) {
      select.dispatchEvent(new Event('input', { bubbles: true }));
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }
    this.syncSelect(control);
  },

  move(control, delta) {
    const visible = control.visible || [];
    if (!visible.length) return;
    let position = visible.indexOf(control.active);
    for (let step = 0; step < visible.length; step += 1) {
      position = Math.min(visible.length - 1, Math.max(0, position + delta));
      const option = control.select.options[visible[position]];
      if (!option.disabled) break;
    }
    control.active = visible[position];
    this.markActive(control);
    this.scrollActive(control);
  },

  selectKeydown(control, event, fromSearch = false) {
    const isOpen = this.open === control;
    const key = event.key;
    if (!isOpen) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(key)) {
        event.preventDefault();
        this.openSelect(control);
      } else if (key.length === 1 && /\S/.test(key)) {
        this.typeahead(control, key, false);
      }
      return;
    }
    if (key === 'ArrowDown') { event.preventDefault(); this.move(control, 1); }
    else if (key === 'ArrowUp') { event.preventDefault(); this.move(control, -1); }
    else if (key === 'Home' && !fromSearch) { event.preventDefault(); control.active = control.visible[0]; this.markActive(control); this.scrollActive(control); }
    else if (key === 'End' && !fromSearch) { event.preventDefault(); control.active = control.visible[control.visible.length - 1]; this.markActive(control); this.scrollActive(control); }
    else if (key === 'Enter' || (key === ' ' && !fromSearch)) { event.preventDefault(); if (control.active >= 0) this.choose(control, control.active); }
    else if (key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.close(); control.button.focus(); }
    else if (key === 'Tab') { this.close(); }
    else if (!fromSearch && key.length === 1 && /\S/.test(key)) { this.typeahead(control, key, true); }
  },

  typeahead(control, key, isOpen) {
    clearTimeout(control.typeTimer);
    control.typed = `${control.typed || ''}${key.toLowerCase()}`;
    control.typeTimer = setTimeout(() => { control.typed = ''; }, 700);
    const options = [...control.select.options];
    const match = options.findIndex(option => !option.disabled && option.text.replace(/^\s*└\s*/, '').trim().toLowerCase().startsWith(control.typed));
    if (match < 0) return;
    if (isOpen) { control.active = match; this.markActive(control); this.scrollActive(control); }
    else this.choose(control, match);
  },

  // ---------------- Date ----------------

  MONTHS: ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'],
  WEEKDAYS: ['L', 'M', 'X', 'J', 'V', 'S', 'D'],

  enhanceDate(input) {
    if (input.__control || input.dataset.native !== undefined) return;
    const id = `cd-${++this.seq}`;
    const wrapper = document.createElement('span');
    wrapper.className = 'cd';
    input.parentNode.insertBefore(wrapper, input);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cd-button';
    button.setAttribute('aria-label', 'Abrir calendario');
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/></svg>';
    wrapper.append(input, button);
    input.classList.add('cd-input');
    const control = { input, wrapper, button, id, kind: 'date', popover: null };
    input.__control = control;
    if (input.style.width) wrapper.style.width = input.style.width;
    const syncVisibility = () => {
      wrapper.hidden = input.hidden || input.style.display === 'none';
      button.disabled = input.disabled || input.readOnly;
    };
    new MutationObserver(syncVisibility).observe(input, { attributes: true, attributeFilter: ['style', 'hidden', 'disabled', 'readonly'] });
    syncVisibility();
    // The native picker would open on click in some browsers: our calendar replaces it.
    // On touch screens tapping the field opens our calendar, as the native picker did.
    input.addEventListener('click', event => {
      if (typeof input.showPicker !== 'function') return;
      event.preventDefault();
      if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches && !input.disabled && !input.readOnly && this.open !== control) this.openDate(control);
    });
    input.addEventListener('keydown', event => {
      if (event.key === 'ArrowDown' && event.altKey) { event.preventDefault(); this.openDate(control); }
    });
    button.addEventListener('click', () => (this.open === control ? this.close() : this.openDate(control)));
  },

  parseISO(value) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value || '');
    return match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : null;
  },

  iso(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  },

  openDate(control) {
    this.close();
    const { input, button, id } = control;
    if (input.disabled || input.readOnly) return;
    const selected = this.parseISO(input.value);
    const today = new Date();
    control.view = new Date((selected || today).getFullYear(), (selected || today).getMonth(), 1);
    control.focusDate = selected || new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const popover = document.createElement('div');
    popover.className = 'cs-popover cd-popover';
    popover.id = `${id}-pop`;
    popover.setAttribute('role', 'dialog');
    popover.setAttribute('aria-label', 'Elegir fecha');
    control.popover = popover;
    (button.closest('.modal-overlay, .help-window') || document.body).appendChild(popover);
    this.open = control;
    button.setAttribute('aria-expanded', 'true');
    this.renderCalendar(control, true);
    this.position(control);
    popover.classList.add('is-entering');
    requestAnimationFrame(() => popover.classList.remove('is-entering'));
  },

  renderCalendar(control, focus = true) {
    const { popover, input } = control;
    const view = control.view;
    const selected = this.parseISO(input.value);
    const min = this.parseISO(input.min);
    const max = this.parseISO(input.max);
    const today = this.iso(new Date());
    popover.replaceChildren();
    popover.addEventListener('keydown', control.keyHandler || (control.keyHandler = event => this.dateKeydown(control, event)));

    const head = document.createElement('div');
    head.className = 'cd-head';
    const prev = document.createElement('button');
    prev.type = 'button';
    prev.className = 'cd-nav';
    prev.setAttribute('aria-label', 'Mes anterior');
    prev.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M10 3.5L5.5 8l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const next = prev.cloneNode(true);
    next.setAttribute('aria-label', 'Mes siguiente');
    next.innerHTML = '<svg aria-hidden="true" viewBox="0 0 16 16"><path d="M6 3.5L10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    const title = document.createElement('div');
    title.className = 'cd-title';
    title.setAttribute('aria-live', 'polite');
    title.textContent = `${this.MONTHS[view.getMonth()]} ${view.getFullYear()}`;
    prev.addEventListener('click', () => { control.view = new Date(view.getFullYear(), view.getMonth() - 1, 1); this.renderCalendar(control, false); });
    next.addEventListener('click', () => { control.view = new Date(view.getFullYear(), view.getMonth() + 1, 1); this.renderCalendar(control, false); });
    head.append(prev, title, next);
    popover.appendChild(head);

    const grid = document.createElement('div');
    grid.className = 'cd-grid';
    grid.setAttribute('role', 'grid');
    this.WEEKDAYS.forEach(day => {
      const cell = document.createElement('span');
      cell.className = 'cd-weekday';
      cell.textContent = day;
      cell.setAttribute('aria-hidden', 'true');
      grid.appendChild(cell);
    });
    const firstWeekday = (view.getDay() + 6) % 7;
    const start = new Date(view.getFullYear(), view.getMonth(), 1 - firstWeekday);
    let focusTarget = null;
    for (let i = 0; i < 42; i += 1) {
      const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const value = this.iso(date);
      const day = document.createElement('button');
      day.type = 'button';
      day.className = 'cd-day';
      day.textContent = String(date.getDate());
      day.dataset.date = value;
      day.setAttribute('aria-label', date.toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
      if (date.getMonth() !== view.getMonth()) day.classList.add('is-outside');
      if (value === today) day.classList.add('is-today');
      if (selected && value === this.iso(selected)) { day.classList.add('is-selected'); day.setAttribute('aria-pressed', 'true'); }
      const disabled = (min && date < min) || (max && date > max);
      if (disabled) day.disabled = true;
      const isFocus = control.focusDate && value === this.iso(control.focusDate);
      day.tabIndex = isFocus ? 0 : -1;
      if (isFocus) focusTarget = day;
      day.addEventListener('click', () => this.chooseDate(control, value));
      grid.appendChild(day);
    }
    popover.appendChild(grid);

    const foot = document.createElement('div');
    foot.className = 'cd-foot';
    const todayButton = document.createElement('button');
    todayButton.type = 'button';
    todayButton.className = 'btn btn-sm btn-ghost';
    todayButton.textContent = 'Hoy';
    todayButton.addEventListener('click', () => this.chooseDate(control, today));
    foot.appendChild(todayButton);
    if (!input.required && input.value) {
      const clear = document.createElement('button');
      clear.type = 'button';
      clear.className = 'btn btn-sm btn-ghost';
      clear.textContent = 'Borrar fecha';
      clear.addEventListener('click', () => this.chooseDate(control, ''));
      foot.appendChild(clear);
    }
    popover.appendChild(foot);
    if (focus || popover.contains(document.activeElement) === false) (focusTarget || grid.querySelector('.cd-day:not(.is-outside)'))?.focus({ preventScroll: true });
  },

  dateKeydown(control, event) {
    const steps = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      this.close();
      control.button.focus();
      return;
    }
    if (event.key === 'Tab') {
      const focusables = [...control.popover.querySelectorAll('button:not([disabled])')].filter(button => button.tabIndex !== -1);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
      event.stopPropagation();
      return;
    }
    if (!(event.key in steps) && event.key !== 'PageUp' && event.key !== 'PageDown') return;
    if (!document.activeElement?.classList.contains('cd-day')) return;
    event.preventDefault();
    const current = this.parseISO(document.activeElement.dataset.date);
    let nextDate;
    if (event.key === 'PageUp') nextDate = new Date(current.getFullYear(), current.getMonth() - 1, current.getDate());
    else if (event.key === 'PageDown') nextDate = new Date(current.getFullYear(), current.getMonth() + 1, current.getDate());
    else nextDate = new Date(current.getFullYear(), current.getMonth(), current.getDate() + steps[event.key]);
    control.focusDate = nextDate;
    control.view = new Date(nextDate.getFullYear(), nextDate.getMonth(), 1);
    this.renderCalendar(control, true);
  },

  chooseDate(control, value) {
    const { input, button } = control;
    const changed = input.value !== value;
    input.value = value;
    this.close();
    button.focus();
    if (changed) {
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  },

  // ---------------- Shared popover ----------------

  position(control) {
    const { popover } = control;
    const anchor = control.kind === 'date' ? control.wrapper : control.button;
    if (!popover || !anchor) return;
    const rect = anchor.getBoundingClientRect();
    const viewportH = window.innerHeight;
    const viewportW = window.innerWidth;
    const width = control.kind === 'date' ? Math.min(300, viewportW - 16) : Math.max(rect.width, Math.min(260, viewportW - 16));
    popover.style.width = `${Math.min(width, viewportW - 16)}px`;
    const height = popover.offsetHeight;
    const below = viewportH - rect.bottom;
    // A calendar cannot scroll, so it needs its full height; a list can shrink to a scrolling box.
    const needed = control.kind === 'date' ? height : Math.min(height, 320);
    const placeAbove = below < needed + 12 && rect.top > below;
    const top = placeAbove ? Math.max(8, rect.top - height - 6) : Math.min(viewportH - height - 8, rect.bottom + 6);
    const left = Math.min(Math.max(8, rect.left), viewportW - popover.offsetWidth - 8);
    popover.style.top = `${Math.max(8, top)}px`;
    popover.style.left = `${left}px`;
    popover.style.maxHeight = `${Math.max(180, (placeAbove ? rect.top : below) - 18)}px`;
    popover.dataset.placement = placeAbove ? 'top' : 'bottom';
    if (rect.bottom < 0 || rect.top > viewportH) this.close();
  },

  close() {
    const control = this.open;
    if (!control) return;
    this.open = null;
    control.popover?.remove();
    control.popover = null;
    control.list = null;
    control.button.setAttribute('aria-expanded', 'false');
    control.button.removeAttribute('aria-activedescendant');
    control.wrapper.classList.remove('is-open');
  }
};

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => Controls.init());
  else Controls.init();
}
