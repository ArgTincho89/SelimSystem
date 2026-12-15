const App = {
  user: null,
  experienceKey: 'pate_experience',

  getExperience() {
    // Desktop is the default; only an explicitly remembered "mobile" choice selects the mobile experience.
    return localStorage.getItem(this.experienceKey) === 'mobile' ? 'mobile' : 'desktop';
  },

  isDesktop() {
    return this.getExperience() === 'desktop';
  },

  applyExperience() {
    document.body.classList.toggle('desktop-mode', this.isDesktop());
    const secretary = $('#navbar [data-action="secretary"]');
    if (secretary) secretary.hidden = this.user?.secretaryEnabled !== true;
    if (SecretaryChat.session && (this.user?.secretaryEnabled !== true || !SecretaryChat.current(SecretaryChat.session))) {
      SecretaryChat.close(false);
    }
  },

  setExperience(experience) {
    const selected = experience === 'desktop' ? 'desktop' : 'mobile';
    localStorage.setItem(this.experienceKey, selected);
    if (this.user) this.applyExperience();
    return selected;
  },

  async refreshAlertIndicator() {
    if (!this.user) return;
    try {
      const [accountAlerts, rentAlerts] = await Promise.all([API.accounts.alerts(), API.rentals.alerts()]);
      const item = document.querySelector('#navbar [data-route="/settings"]');
      if (item) item.classList.toggle('has-alert', accountAlerts.length + rentAlerts.length > 0);
      this.setAlertBadge((await API.getAlerts()).length);
    } catch {
      // The alert indicator is non-critical.
    }
  },

  setAlertBadge(count) {
    const item = document.querySelector('#navbar [data-route="/avisos"]');
    if (!item) return;
    item.querySelector('.nav-badge')?.remove();
    if (count > 0) item.appendChild(create('span', { className: 'nav-badge', textContent: count > 99 ? '99+' : String(count) }));
  },

  async init() {
    this.registerSW();
    this.renderNavbar();
    // Every screen render enters once (staggered blocks, counting numbers, growing bars): see utils/motion.js.
    if (typeof Motion !== 'undefined') Motion.watch($('#page-content'));

    try {
      this.user = await API.auth.me();
      try {
        const preferences = await API.accounts.settings();
        localStorage.setItem('pate_app_currency', preferences.appCurrency || 'ARS');
        localStorage.setItem('pate_locale', preferences.locale || 'es-AR');
        localStorage.setItem('pate_timezone', preferences.timezone || 'Europe/Madrid');
      } catch (error) {
        console.warn('No se pudieron cargar las preferencias financieras:', error.message);
      }
      await this.refreshAlertIndicator();
      this.applyExperience();
      if (!window.location.hash || window.location.hash === '#/login') {
        Router.navigate('/home');
      }
    } catch {
      this.user = null;
      document.body.classList.remove('desktop-mode');
      Router.navigate('/login');
    }

    Router.register('/login', () => LoginPage.render());
    Router.register('/home', (params) => {
      if (!this.user) return Router.navigate('/login');
      HomePage.render(params);
    });
    Router.register('/categories', () => {
      if (!this.user) return Router.navigate('/login');
      // Categories now live in Configuración.
      Router.navigate('/settings?section=categories');
    });
    Router.register('/avisos', (params) => {
      if (!this.user) return Router.navigate('/login');
      AlertsPage.render(params);
    });
    Router.register('/assets', async (params) => {
      if (!this.user) return Router.navigate('/login');
      await AssetsPage.render({});
      if (params.asset) await AssetsPage.showDetails(params.asset);
    });
    Router.register('/entities', () => {
      if (!this.user) return Router.navigate('/login');
      Router.navigate('/settings?section=owners');
    });
    Router.register('/obligations', (params) => {
      if (!this.user) return Router.navigate('/login');
      ObligationsPage.render({}, params.focus, params.newForAsset);
    });
    Router.register('/profile', () => {
      if (!this.user) return Router.navigate('/login');
      ProfilePage.render();
    });
    Router.register('/logs', () => {
      if (!this.user) return Router.navigate('/login');
      return LogsPage.render();
    });
    Router.register('/settings', (params) => {
      if (!this.user) return Router.navigate('/login');
      SettingsPage.render(params);
    });
    Router.register('/reset-password', (params) => LoginPage.renderReset(params));

    Router.init();
  },

  registerSW() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js')
        .then(reg => {
          navigator.serviceWorker.addEventListener('controllerchange', () => {
            window.location.reload();
          });
        })
        .catch(err => console.warn('SW registration failed:', err));
    }
  },

  renderNavbar() {
    const navbar = $('#navbar');
    navbar.className = 'navbar';
    navbar.innerHTML = `
      <a class="navbar-brand" href="#/home" aria-label="SelimSystem, ir a Inicio">
        <span class="brand-mark" aria-hidden="true"></span>
        <span class="navbar-brand-name">SelimSystem</span>
      </a>
      <div class="navbar-items">
        <button class="navbar-item" data-route="/home">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-3.5v-6h-6v6H5.5A1.5 1.5 0 0 1 4 19z"/></svg>
          <span>Inicio</span>
        </button>
        <button class="navbar-item" data-route="/avisos" aria-label="Centro de avisos">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 9.5a6 6 0 0 0-12 0c0 6-2.5 7.5-2.5 7.5h17S18 15.5 18 9.5M10.3 20.5a2 2 0 0 0 3.4 0"/></svg>
          <span>Avisos</span>
        </button>
        <button class="navbar-item" data-route="/assets">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 20.5h17M5.5 20.5V9l6.5-4.5L18.5 9v11.5M10 20.5v-5h4v5M9 11h.01M15 11h.01"/></svg>
          <span>Bienes</span>
        </button>
        <button class="navbar-item" data-route="/obligations">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17M8 14h3M8 17h6"/></svg>
          <span>Obligaciones</span>
        </button>
        <button class="navbar-item" data-route="/profile">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.8"/><path d="M4.5 20.5c.8-3.6 3.8-5.8 7.5-5.8s6.7 2.2 7.5 5.8"/></svg>
          <span>Perfil</span>
        </button>
        <button class="navbar-item" data-route="/settings">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2.2"/><circle cx="9" cy="17" r="2.2"/></svg>
          <span>Configuración</span>
        </button>
        <button class="navbar-item" type="button" data-action="secretary" aria-label="Secretario virtual" aria-haspopup="dialog" hidden>
          ${SecretaryChat.ROBOT}
          <span>Secretario virtual</span>
        </button>
        <button class="navbar-item" type="button" data-action="help" aria-label="Ayuda: abrir el asistente guiado" aria-haspopup="dialog">
          <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><path d="M9.6 9.4a2.5 2.5 0 0 1 4.8.9c0 1.7-2.4 2.2-2.4 3.7M12 17h.01"/></svg>
          <span>Ayuda</span>
        </button>
      </div>
      <div class="navbar-foot">
        <div class="theme-quick" role="group" aria-label="Apariencia">
          <button type="button" data-theme-choice="dark" aria-pressed="false" title="Tema oscuro"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/></svg><span>Oscuro</span></button>
          <button type="button" data-theme-choice="light" aria-pressed="false" title="Tema claro"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4"/></svg><span>Claro</span></button>
        </div>
      </div>
    `;

    const syncTheme = () => $$('[data-theme-choice]', navbar).forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.themeChoice === Theme.current()));
    });
    $$('[data-theme-choice]', navbar).forEach(button => on(button, 'click', () => { Theme.set(button.dataset.themeChoice); syncTheme(); }));
    if (!this.themeListener) {
      this.themeListener = true;
      document.addEventListener('themechange', syncTheme);
    }
    syncTheme();

    $$('.navbar-item', navbar).forEach(item => {
      // "Ayuda" does not navigate: it opens the floating help assistant over the current screen.
      on(item, 'click', () => {
        if (item.dataset.action === 'secretary') return SecretaryChat.open();
        if (item.dataset.action === 'help') {
          SecretaryChat.close(false);
          return HelpAssistant.open();
        }
        return Router.navigate(item.dataset.route);
      });
    });
  }
};

document.addEventListener('DOMContentLoaded', () => App.init());
