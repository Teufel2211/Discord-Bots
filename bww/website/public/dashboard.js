(() => {
  const cache = new Map();
  const pending = new Map();
  const TTL = 20000;
  let activeRequest = 0;

  const getCached = url => {
    const item = cache.get(url);
    if (!item || Date.now() - item.time > TTL) {
      cache.delete(url);
      return null;
    }
    return item.html;
  };

  function requestPage(url) {
    if (pending.has(url)) return pending.get(url);
    const task = fetch(url, {
      credentials: 'same-origin',
      headers: { 'X-Requested-With': 'dashboard-nav' }
    })
      .then(response => {
        if (response.redirected && new URL(response.url).pathname === '/login') {
          window.location.href = '/login';
          throw new Error('Session abgelaufen');
        }
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.text();
      })
      .then(html => {
        cache.set(url, { html, time: Date.now() });
        return html;
      })
      .finally(() => pending.delete(url));
    pending.set(url, task);
    return task;
  }

  function syncNavigation(url) {
    const pathname = new URL(url, location.href).pathname;
    document.querySelectorAll('.primary-nav a').forEach(link => {
      const active = new URL(link.href, location.href).pathname === pathname;
      link.classList.toggle('active', active);
      link.setAttribute('aria-current', active ? 'page' : 'false');
      const current = link.querySelector('.nav-current');
      if (active && !current) {
        const marker = document.createElement('i');
        marker.className = 'nav-current';
        link.append(marker);
      } else if (!active && current) {
        current.remove();
      }
    });
  }

  async function load(url, push = true) {
    const id = ++activeRequest;
    document.body.classList.add('page-loading');
    try {
      const html = getCached(url) || await requestPage(url);
      if (id !== activeRequest) return;
      const parsed = new DOMParser().parseFromString(html, 'text/html');
      const nextMain = parsed.querySelector('.app-main');
      if (!nextMain) {
        window.location.href = url;
        return;
      }
      document.querySelector('.app-main')?.replaceWith(nextMain);
      document.title = parsed.title || document.title;
      syncNavigation(url);
      if (push) history.pushState({ url }, '', url);
      window.scrollTo({ top: 0, behavior: 'auto' });
    } catch (error) {
      if (error.message !== 'Session abgelaufen') {
        console.error('[BWW Dashboard] Navigation fehlgeschlagen:', error);
        window.location.href = url;
      }
    } finally {
      if (id === activeRequest) document.body.classList.remove('page-loading');
    }
  }

  function prefetch(url) {
    if (getCached(url) || pending.has(url)) return;
    requestPage(url).catch(() => {});
  }

  document.addEventListener('pointerover', event => {
    const link = event.target.closest('.primary-nav a');
    if (link) prefetch(link.href);
  });

  document.addEventListener('focusin', event => {
    const link = event.target.closest('.primary-nav a');
    if (link) prefetch(link.href);
  });

  document.addEventListener('click', event => {
    const link = event.target.closest('.primary-nav a');
    if (!link || event.defaultPrevented || event.button !== 0 ||
        event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const url = new URL(link.href, location.href);
    if (url.origin !== location.origin) return;
    event.preventDefault();
    load(url.pathname + url.search);
  });

  document.addEventListener('input', event => {
    if (event.target.matches('[data-settings-search]')) {
      const query = event.target.value.trim().toLocaleLowerCase('de');
      document.querySelectorAll('[data-settings-section]').forEach(section => {
        const searchable = (section.textContent || '').toLocaleLowerCase('de');
        const match = !query || searchable.includes(query);
        section.classList.toggle('is-hidden', !match);
        if (query && match) section.open = true;
      });
    }
    if (event.target.matches('[data-role-search]')) {
      const query = event.target.value.trim().toLocaleLowerCase('de');
      const field = event.target.closest('.settings-role-field');
      field?.querySelectorAll('.settings-role-option').forEach(option => {
        option.classList.toggle('is-hidden', !option.textContent.toLocaleLowerCase('de').includes(query));
      });
    }
  });

  document.addEventListener('change', event => {
    if (event.target.matches('.settings-role-option input[type="checkbox"]')) {
      const field = event.target.closest('.settings-role-field');
      const count = field?.querySelectorAll('.settings-role-option input:checked').length || 0;
      const label = field?.querySelector('.settings-field-heading small');
      if (label) label.textContent = count + ' ausgewählt';
    }
  });

  document.addEventListener('submit', event => {
    const form = event.target;
    if (!(form instanceof HTMLFormElement) || form.method.toLowerCase() !== 'post') return;
    const submit = form.querySelector('button[type="submit"],button:not([type])');
    if (!submit || submit.disabled) return;
    submit.dataset.originalLabel = submit.textContent;
    submit.disabled = true;
    submit.classList.add('is-loading');
    submit.textContent = 'Wird verarbeitet …';
  });

  window.addEventListener('popstate', () => load(location.pathname + location.search, false));
  syncNavigation(location.pathname);
})();