
    /* ============================================
    EasyBILL — Supabase In-App Notifications
    Business Owner notification dropdown
    ============================================ */

    const Notifications = {
    initialized: false,
    items: [],
    loading: false,
    refreshTimer: null,
    unreadCount: null,          // exact server-side unread total (null until first fetched)
    types: { general: 'General', success: 'Success', warning: 'Warning', important: 'Important' },
    // State of the full Notifications page (sidebar item). Separate from the bell's 50-item list.
    page: { items: [], filter: 'all', type: 'all', total: 0, size: 20, loading: false, loaded: false, error: '', queued: null },

    // Initialize after Cloud authentication is complete.
    init() {
        const wrapper = document.getElementById('notification-wrapper');
        const bell = document.getElementById('notification-bell');
        const panel = document.getElementById('notification-panel');

        if (!wrapper || !bell || !panel) return;

        if (
        typeof Cloud === 'undefined' ||
        Cloud.role !== 'owner' ||
        !Cloud.client ||
        !Cloud.user
        ) {
        wrapper.hidden = true;
        this.renderNavBadge(0);
        return;
        }

        wrapper.hidden = false;

        if (this.initialized) {
        this.load();
        return;
        }

        this.initialized = true;

        bell.addEventListener('click', () => {
        this.toggle();
        });

        // Correct ID from your index.html
        const markAllButton = this.markAllEl();

        if (markAllButton) {
        markAllButton.addEventListener('click', () => {
            this.markAllAsRead();
        });
        }

        // Mark an individual notification as read.
        const list = document.getElementById('notification-list');

        if (list) {
        list.addEventListener('click', event => {
            const button = event.target.closest('[data-notification-read]');
            if (!button) return;

            this.markAsRead(button.dataset.notificationRead);
        });
        }

        document.addEventListener('click', event => {
        if (!wrapper.contains(event.target)) {
            this.close();
        }
        });

        document.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
            this.close();
        }
        });

        this.load();

        // Refresh notifications periodically while the app is open.
        if (this.refreshTimer) clearInterval(this.refreshTimer);

        this.refreshTimer = setInterval(() => {
        if (document.visibilityState === 'visible') {
            this.load();
            if (typeof App !== 'undefined' && App.currentView === 'notifications' && !document.getElementById('nbx-detail')) {
            this.loadPage({ reset: true, keep: true });
            }
        }
        }, 60000);
    },

    async load() {
        if (
        this.loading ||
        !Cloud.client ||
        !Cloud.user ||
        Cloud.role !== 'owner'
        ) return;

        this.loading = true;

        try {
        const { data, error } = await Cloud.client
            .from('notifications')
            .select('id, title, message, type, is_read, created_at, read_at')
            .eq('recipient_user_id', Cloud.user.id)
            .order('created_at', { ascending: false })
            .limit(50);

        if (error) throw error;

        this.items = data || [];
        await this.refreshUnreadCount();
        this.render();

        } catch (error) {
        console.error('[Notifications] Could not load:', error);

        const list = document.getElementById('notification-list');

        if (list && this.items.length === 0) {
            list.innerHTML = `
            <div class="notification-empty">
                <strong>Unable to load notifications</strong>
                <p>Please check your internet connection.</p>
            </div>
            `;
        }
        } finally {
        this.loading = false;
        }
    },

    render() {
        const list = document.getElementById('notification-list');
        const count = document.getElementById('notification-count');
        const summary = document.getElementById('notification-summary');

        if (!list) return;

        const unread = this.unreadValue();
        this.renderNavBadge(unread);

        if (count) {
        count.textContent = unread > 99 ? '99+' : String(unread);
        count.hidden = unread === 0;
        }

        if (summary) {
        summary.textContent = unread
            ? `${unread} unread notification${unread === 1 ? '' : 's'}`
            : "You're all caught up";
        }

        const markAllButton = this.markAllEl();

        if (markAllButton) {
        markAllButton.disabled = unread === 0;
        }

        if (this.items.length === 0) {
        list.innerHTML = `
            <div class="notification-empty">
            <i data-lucide="bell-ring"></i>
            <strong>No notifications yet</strong>
            <p>New business updates will appear here.</p>
            </div>
        `;
        } else {
        list.innerHTML = this.items.map(item => {
            const date = new Date(item.created_at);
            const validDate = !Number.isNaN(date.getTime());

            const type = [
            'general',
            'success',
            'warning',
            'important'
            ].includes(item.type) ? item.type : 'general';

            return `
            <article class="notification-item ${item.is_read ? '' : 'unread'}">
                <div class="notification-item-content">
                <strong>${this.escapeHTML(item.title)}</strong>

                <p>${this.escapeHTML(item.message)}</p>

                <small>
                    ${validDate ? this.escapeHTML(date.toLocaleString()) : ''}
                </small>

                ${
                    item.is_read
                    ? ''
                    : `
                        <button
                        type="button"
                        class="notification-mark-one"
                        data-notification-read="${this.escapeHTML(item.id)}"
                        >
                        Mark as read
                        </button>
                    `
                }
                </div>

                <span class="notification-type notification-type-${type}">
                ${this.escapeHTML(type)}
                </span>
            </article>
            `;
        }).join('');
        }

        if (window.lucide) {
        window.lucide.createIcons();
        }
    },

    async markAsRead(id) {
        if (!Cloud.client || !id) return false;

        try {
        const { data, error } = await Cloud.client.rpc(
            'mark_notification_read',
            { p_notification_id: id }
        );

        if (error) throw error;
        if (data === false) throw new Error('Notification was not found for this account.');

        const bellItem = this.items.find(n => n.id === id);
        const pageItem = this.page.items.find(n => n.id === id);
        const wasUnread = [bellItem, pageItem].some(n => n && !n.is_read);
        const readAt = new Date().toISOString();
        [bellItem, pageItem].forEach(n => { if (n) { n.is_read = true; n.read_at = n.read_at || readAt; } });
        if (wasUnread && this.unreadCount != null) this.unreadCount = Math.max(0, this.unreadCount - 1);

        this.render();
        this.refreshUnreadCount();          // reconcile with the database (async, non-blocking)
        return true;
        } catch (error) {
        console.error('[Notifications] Mark as read failed:', error);
        this.showError('Could not mark notification as read.');
        return false;
        }
    },

    async markAllAsRead() {
        const unreadItems = this.items.filter(item => !item.is_read);

        if (!unreadItems.length || !Cloud.client) return;

        const button = this.markAllEl();

        if (button) button.disabled = true;

        try {
        const results = await Promise.all(
            unreadItems.map(item =>
            Cloud.client.rpc('mark_notification_read', {
                p_notification_id: item.id
            })
            )
        );

        const failed = results.find(result => result.error);

        if (failed) throw failed.error;

        this.items.forEach(item => {
            item.is_read = true;
            item.read_at = new Date().toISOString();
        });
        this.page.items.forEach(item => { item.is_read = true; });
        if (this.unreadCount != null) this.unreadCount = Math.max(0, this.unreadCount - unreadItems.length);

        this.render();
        this.refreshUnreadCount();
        if (document.getElementById('nbx-list')) this.renderPageList();

        } catch (error) {
        console.error('[Notifications] Mark all failed:', error);
        this.showError('Could not mark all notifications as read.');
        await this.load();
        } finally {
        if (button) button.disabled = false;
        }
    },

    /* ---------------------------------------------------------------
       Unread count + sidebar badge (shared by the bell and the page)
    --------------------------------------------------------------- */
    renderIcons() {
        if (typeof Icons !== 'undefined' && Icons.renderAll) Icons.renderAll();
        else if (window.lucide) window.lucide.createIcons();
    },

    markAllEl() {
        // index.html ships the button as #mark-all-read; keep the old id working too.
        return document.getElementById('mark-all-read') || document.getElementById('notification-mark-all');
    },

    unreadValue() {
        return this.unreadCount != null
            ? this.unreadCount
            : this.items.filter(item => !item.is_read).length;
    },

    async refreshUnreadCount() {
        if (!Cloud.client || !Cloud.user || Cloud.role !== 'owner') return;
        try {
        const { count, error } = await Cloud.client
            .from('notifications')
            .select('id', { count: 'exact', head: true })
            .eq('recipient_user_id', Cloud.user.id)
            .eq('is_read', false);
        if (error) throw error;
        this.unreadCount = count || 0;
        this.render();
        } catch (error) {
        console.warn('[Notifications] Could not refresh unread count:', error);
        }
    },

    renderNavBadge(unread) {
        document.querySelectorAll('[data-notification-badge]').forEach(badge => {
        badge.textContent = unread > 99 ? '99+' : String(unread);
        badge.hidden = !unread;
        });
    },

    /* ---------------------------------------------------------------
       Notifications page (sidebar → Notifications)
       Reads the same public.notifications rows as the bell. Row Level
       Security limits every query to the signed-in owner's own rows.
    --------------------------------------------------------------- */
    typeKey(type) {
        return Object.prototype.hasOwnProperty.call(this.types, type) ? type : 'general';
    },

    typeLabel(type) {
        const raw = String(type || 'general');
        return this.types[raw] || (raw.charAt(0).toUpperCase() + raw.slice(1).replace(/[_-]+/g, ' '));
    },

    formatDate(value, long) {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return '';
        return date.toLocaleString(undefined, long
            ? { dateStyle: 'long', timeStyle: 'short' }
            : { dateStyle: 'medium', timeStyle: 'short' });
    },

    renderPage() {
        const root = document.getElementById('page-content');
        if (!root) return;

        if (typeof Cloud === 'undefined' || Cloud.role !== 'owner' || !Cloud.client || !Cloud.user) {
        root.innerHTML = `
            <div class="info-banner" role="status">
            <span class="info-banner-icon" aria-hidden="true"><i data-lucide="info"></i></span>
            <p class="info-banner-text">Notifications from EasyBILL are available to the business owner.</p>
            </div>`;
        this.renderIcons();
        return;
        }

        const page = this.page;
        page.items = [];
        page.total = 0;
        page.loaded = false;
        page.error = '';

        // data-view-only keeps these controls usable when a company is in read-only mode
        // (reading and marking notices as read never changes business data).
        root.innerHTML = `
        <div class="nbx" data-view-only>
            <div class="nbx-toolbar">
            <div class="nbx-tabs" role="tablist" aria-label="Filter notifications">
                <button type="button" class="nbx-tab ${page.filter === 'all' ? 'active' : ''}" data-nbx-filter="all" role="tab">All</button>
                <button type="button" class="nbx-tab ${page.filter === 'unread' ? 'active' : ''}" data-nbx-filter="unread" role="tab">
                Unread <span class="nbx-tab-count" data-notification-badge hidden>0</span>
                </button>
            </div>
            <select class="nbx-select" id="nbx-type" aria-label="Filter by type">
                <option value="all">All types</option>
                ${Object.keys(this.types).map(k => `<option value="${k}" ${page.type === k ? 'selected' : ''}>${this.escapeHTML(this.types[k])}</option>`).join('')}
            </select>
            <div class="nbx-toolbar-actions">
                <button type="button" class="btn btn-secondary btn-sm" id="nbx-refresh"><i data-lucide="refresh-cw"></i> Refresh</button>
                <button type="button" class="btn btn-secondary btn-sm" id="nbx-mark-all"><i data-lucide="check-check"></i> Mark all as read</button>
            </div>
            </div>
            <p class="nbx-summary" id="nbx-summary" aria-live="polite"></p>
            <div class="nbx-list" id="nbx-list"><div class="nbx-state">Loading notifications…</div></div>
            <div class="nbx-more" id="nbx-more" hidden>
            <button type="button" class="btn btn-secondary" id="nbx-load-more">Load more</button>
            </div>
        </div>`;

        const wrap = root.querySelector('.nbx');
        wrap.addEventListener('click', event => {
        const filter = event.target.closest('[data-nbx-filter]');
        if (filter) { this.setPageFilter(filter.dataset.nbxFilter); return; }
        if (event.target.closest('#nbx-refresh')) { this.loadPage({ reset: true }); this.refreshUnreadCount(); return; }
        if (event.target.closest('#nbx-mark-all')) { this.markAllPage(); return; }
        if (event.target.closest('#nbx-load-more')) { this.loadPage({ reset: false }); return; }
        if (event.target.closest('[data-nbx-retry]')) { this.loadPage({ reset: true }); return; }
        const row = event.target.closest('[data-nbx-open]');
        if (row) this.openDetail(row.dataset.nbxOpen);
        });
        wrap.addEventListener('keydown', event => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const row = event.target.closest('[data-nbx-open]');
        if (!row) return;
        event.preventDefault();
        this.openDetail(row.dataset.nbxOpen);
        });
        wrap.querySelector('#nbx-type').addEventListener('change', event => {
        page.type = event.target.value;
        this.loadPage({ reset: true });
        });

        this.renderIcons();
        this.loadPage({ reset: true });
        this.refreshUnreadCount();
    },

    setPageFilter(filter) {
        if (this.page.filter === filter) return;
        this.page.filter = filter;
        document.querySelectorAll('[data-nbx-filter]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.nbxFilter === filter);
        });
        this.loadPage({ reset: true });
    },

    /* reset: replace the list (first page, or the number of rows already loaded when `keep`);
       otherwise append the next page. */
    async loadPage({ reset = true, keep = false } = {}) {
        const page = this.page;
        if (!Cloud.client || !Cloud.user || Cloud.role !== 'owner') return;
        if (page.loading) {
        // A filter changed while a request was running: remember it and run it as soon as that one ends.
        if (reset) page.queued = { reset: true, keep };
        return;
        }
        page.loading = true;
        page.error = '';

        const from = reset ? 0 : page.items.length;
        const to = reset
            ? Math.max(page.size, keep ? page.items.length : 0) - 1
            : from + page.size - 1;

        this.setPageBusy(true);

        try {
        let query = Cloud.client
            .from('notifications')
            .select('id, title, message, type, is_read, created_at, read_at', { count: 'exact' })
            .eq('recipient_user_id', Cloud.user.id)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false });

        if (page.filter === 'unread') query = query.eq('is_read', false);
        if (page.type !== 'all') query = query.eq('type', page.type);

        const { data, count, error } = await query.range(from, to);
        if (error) throw error;

        page.items = reset ? (data || []) : page.items.concat(data || []);
        page.total = count != null ? count : page.items.length;
        page.loaded = true;
        } catch (error) {
        console.error('[Notifications] Could not load page:', error);
        page.error = 'Unable to load notifications. Please check your connection and try again.';
        } finally {
        page.loading = false;
        this.setPageBusy(false);
        const queued = page.queued;
        page.queued = null;
        if (queued) this.loadPage(queued);
        else this.renderPageList();
        }
    },

    setPageBusy(busy) {
        ['nbx-refresh', 'nbx-load-more'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.disabled = busy;
        });
    },

    renderPageList() {
        const list = document.getElementById('nbx-list');
        if (!list) return;                       // user navigated away while loading
        const page = this.page;
        const summary = document.getElementById('nbx-summary');
        const more = document.getElementById('nbx-more');
        const markAll = document.getElementById('nbx-mark-all');
        const unread = this.unreadValue();

        if (markAll) markAll.disabled = unread === 0;
        if (summary) {
        summary.textContent = page.error ? '' : (unread
            ? `${unread} unread notification${unread === 1 ? '' : 's'}`
            : "You're all caught up");
        }
        if (more) more.hidden = !(page.loaded && page.items.length < page.total);

        if (page.error && !page.items.length) {
        list.innerHTML = `
            <div class="nbx-state">
            <i data-lucide="wifi-off"></i>
            <strong>Couldn't load notifications</strong>
            <p>${this.escapeHTML(page.error)}</p>
            <button type="button" class="btn btn-secondary btn-sm" data-nbx-retry>Try again</button>
            </div>`;
        } else if (!page.items.length) {
        const filtered = page.filter !== 'all' || page.type !== 'all';
        list.innerHTML = `
            <div class="nbx-state">
            <i data-lucide="bell-ring"></i>
            <strong>${filtered ? 'No matching notifications' : 'No notifications yet'}</strong>
            <p>${filtered ? 'Try a different filter.' : 'Announcements and updates from EasyBILL will appear here.'}</p>
            </div>`;
        } else {
        list.innerHTML = page.items.map(item => {
            const key = this.typeKey(item.type);
            return `
            <div class="nbx-item ${item.is_read ? 'is-read' : 'is-unread'}" role="button" tabindex="0"
                data-nbx-open="${this.escapeHTML(item.id)}"
                aria-label="${this.escapeHTML(item.title)} — ${item.is_read ? 'read' : 'unread'}">
                <span class="nbx-dot" aria-hidden="true"></span>
                <div class="nbx-body">
                <div class="nbx-head">
                    <strong class="nbx-title">${this.escapeHTML(item.title)}</strong>
                    <span class="nbx-type nbx-type-${key}">${this.escapeHTML(this.typeLabel(item.type))}</span>
                </div>
                <p class="nbx-preview">${this.escapeHTML(item.message)}</p>
                <div class="nbx-meta">
                    <time datetime="${this.escapeHTML(item.created_at)}">${this.escapeHTML(this.formatDate(item.created_at))}</time>
                    <span class="nbx-status">${item.is_read ? 'Read' : 'Unread'}</span>
                </div>
                </div>
            </div>`;
        }).join('');
        }

        this.renderIcons();
    },

    async openDetail(id) {
        const item = this.page.items.find(n => n.id === id);
        if (!item) return;
        this.closeDetail();

        const key = this.typeKey(item.type);
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay active nbx-overlay';
        overlay.id = 'nbx-detail';
        overlay.setAttribute('data-view-only', '');
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', 'nbx-detail-title');
        overlay.innerHTML = `
        <div class="modal nbx-detail">
            <div class="modal-header">
            <div>
                <h3 class="modal-title" id="nbx-detail-title">${this.escapeHTML(item.title)}</h3>
                <p class="modal-kicker">
                <span class="nbx-type nbx-type-${key}">${this.escapeHTML(this.typeLabel(item.type))}</span>
                <span class="nbx-detail-date">${this.escapeHTML(this.formatDate(item.created_at, true))}</span>
                </p>
            </div>
            <button class="modal-close" type="button" data-nbx-close aria-label="Close"><i data-lucide="x"></i></button>
            </div>
            <div class="modal-body"><div class="nbx-detail-message">${this.escapeHTML(item.message)}</div></div>
            <div class="modal-footer"><button class="btn btn-primary" type="button" data-nbx-close>Close</button></div>
        </div>`;
        overlay.addEventListener('click', event => {
        if (event.target === overlay || event.target.closest('[data-nbx-close]')) this.closeDetail();
        });
        this._detailKey = event => { if (event.key === 'Escape') this.closeDetail(); };
        document.addEventListener('keydown', this._detailKey);
        document.body.appendChild(overlay);
        this.renderIcons();
        const closeBtn = overlay.querySelector('.btn-primary');
        if (closeBtn) closeBtn.focus();

        // Opening a notification marks it as read (stored in the database via the existing RPC).
        if (!item.is_read) {
        await this.markAsRead(id);
        this.renderPageList();
        // With the "Unread" filter active the row is no longer unread; leave it visible
        // until the next refresh so the list does not jump while the person is reading.
        }
    },

    closeDetail() {
        const overlay = document.getElementById('nbx-detail');
        if (overlay) overlay.remove();
        if (this._detailKey) {
        document.removeEventListener('keydown', this._detailKey);
        this._detailKey = null;
        }
    },

    async markAllPage() {
        const button = document.getElementById('nbx-mark-all');
        if (!Cloud.client || !Cloud.user || (button && button.disabled)) return;
        if (button) button.disabled = true;

        try {
        const { data, error } = await Cloud.client
            .from('notifications')
            .select('id')
            .eq('recipient_user_id', Cloud.user.id)
            .eq('is_read', false)
            .limit(1000);
        if (error) throw error;

        const ids = (data || []).map(row => row.id);
        for (let i = 0; i < ids.length; i += 10) {
            const results = await Promise.all(ids.slice(i, i + 10).map(id =>
            Cloud.client.rpc('mark_notification_read', { p_notification_id: id })));
            const failed = results.find(result => result.error);
            if (failed) throw failed.error;
        }
        this.showSuccess(ids.length ? 'All notifications marked as read.' : 'Nothing to mark.');
        } catch (error) {
        console.error('[Notifications] Mark all (page) failed:', error);
        this.showError('Could not mark all notifications as read.');
        }

        await Promise.all([this.refreshUnreadCount(), this.load()]);
        await this.loadPage({ reset: true, keep: true });
    },

    showSuccess(message) {
        if (typeof Utils !== 'undefined' && typeof Utils.toast === 'function') Utils.toast(message, 'success');
    },

    escapeHTML(value) {
        const element = document.createElement('div');
        element.textContent = String(value ?? '');
        return element.innerHTML;
    },

    showError(message) {
        if (typeof Utils !== 'undefined' && typeof Utils.toast === 'function') {
        Utils.toast(message, 'error');
        } else {
        console.error(message);
        }
    },

    toggle() {
        const panel = document.getElementById('notification-panel');

        if (!panel) return;

        if (panel.hidden) {
        this.open();
        } else {
        this.close();
        }
    },

    open() {
        const panel = document.getElementById('notification-panel');
        const bell = document.getElementById('notification-bell');

        if (!panel || !bell) return;

        panel.hidden = false;
        bell.setAttribute('aria-expanded', 'true');

        this.load();
    },

    close() {
        const panel = document.getElementById('notification-panel');
        const bell = document.getElementById('notification-bell');

        if (!panel || !bell) return;

        panel.hidden = true;
        bell.setAttribute('aria-expanded', 'false');
    }
    };
