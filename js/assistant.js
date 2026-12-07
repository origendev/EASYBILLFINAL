/* ============================================
   EASYBILL — AI Assistant (shared service, floating widget, dedicated page)
   One conversation, one backend call. The floating chat panel and the AI Assistant
   page are two views of the same `Assistant` state; neither talks to the AI itself.
   The browser only sends the chat text and the page name to the `ai-assistant`
   Supabase Edge Function. The AI key, the role check and all business-data
   lookups live there (supabase/functions/ai-assistant). The assistant is read-only.
   ============================================ */

if (window.Icons && Icons.paths) {
  Object.assign(Icons.paths, {
    'message-circle': '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
    'send': '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
    'bot': '<path d="M12 8V4H8"/><rect width="16" height="12" x="4" y="8" rx="2"/><path d="M2 14h2"/><path d="M20 14h2"/><path d="M15 13v2"/><path d="M9 13v2"/>'
  });
}

const Assistant = {
  messages: [],          // [{ role: 'user' | 'assistant', content, error? }]
  loading: false,
  draft: '',
  panelOpen: false,
  scope: null,           // "<user id>:<business id>" the conversation belongs to
  MAX_CHARS: 2000,

  PAGE_NAMES: {
    dashboard: 'Dashboard', pos: 'Point of Sale', reports: 'Sales Reports', customers: 'Customers',
    products: 'Products & Services', stocks: 'Stocks', 'barcode-generator': 'Barcode Generator',
    operations: 'Operations & Loyalty', assistant: 'AI Assistant', settings: 'Settings'
  },

  // ---------- identity / scope ----------
  currentRole() { return Cloud.user ? (Cloud.role || null) : null; },
  isManager() { return ['owner', 'manager'].includes(this.currentRole()); },
  currentScope() { return Cloud.user ? `${Cloud.user.id}:${Cloud.businessId || ''}` : 'local'; },
  storageKey() { return `easybill_assistant_${this.currentScope()}`; },

  // Conversations never cross users or businesses: reload (or clear) when the scope changes.
  ensureScope() {
    const scope = this.currentScope();
    if (this.scope === scope) return;
    this.scope = scope;
    this.messages = [];
    this.draft = '';
    this.loading = false;
    try {
      const saved = JSON.parse(sessionStorage.getItem(this.storageKey()) || '[]');
      if (Array.isArray(saved)) this.messages = saved.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string').slice(-40);
    } catch (_) { /* storage unavailable: keep the conversation in memory only */ }
  },

  save() {
    try { sessionStorage.setItem(this.storageKey(), JSON.stringify(this.messages.slice(-40))); } catch (_) { /* in-memory only */ }
  },

  currentPage() {
    const id = (typeof App !== 'undefined' && App.currentView) || 'dashboard';
    return { id, title: this.PAGE_NAMES[id] || 'EasyBILL' };
  },

  // ---------- suggestions (only things this role can actually do) ----------
  suggestions() {
    const manager = !Cloud.user || this.isManager();
    const list = manager
      ? ["Give me today's business summary.", 'Which products are low in stock?', 'What are my top-selling products?',
         'Explain how to complete a sale.', 'Show my monthly sales summary.', 'How do I add a new customer?', 'Explain how to record a purchase.']
      : ["Give me today's sales summary.", 'Which products are low in stock?', 'Explain how to complete a sale.',
         'How do I add a new customer?', 'How do I request a return?', 'How do I open and close my shift?'];
    return list;
  },

  welcomeText() {
  const role = this.currentRole();
  const scope = role === 'cashier'
    ? 'Ask how any EasyBILL screen works, or ask about sales, stock, customers and your own shifts.'
    : 'Ask how any EasyBILL screen works, or ask about sales, stock, customers, suppliers and more.';

  return `Welcome to EasyBILL AI! ${scope} I'm read-only: I never change your data, and I only show information your role (${this.roleLabel()}) is allowed to see.`;
},

  // ---------- the one backend call ----------
  async send(rawText) {
    this.ensureScope();
    const text = String(rawText || '').trim().slice(0, this.MAX_CHARS);
    if (!text || this.loading) return;
    this.messages.push({ role: 'user', content: text });
    this.draft = '';
    this.save();
    await this.ask();
  },

  async retry() {
    this.ensureScope();
    if (this.loading) return;
    while (this.messages.length && this.messages[this.messages.length - 1].error) this.messages.pop();
    if (this.messages.length && this.messages[this.messages.length - 1].role === 'user') await this.ask();
    else this.refresh();
  },

  async ask() {
    this.loading = true;
    this.refresh();
    try {
      if (!Cloud.isConfigured() || !Cloud.client || !Cloud.user || !Cloud.businessId) {
        throw this.fail('The AI Assistant needs a signed-in cloud account. Sign in to your EasyBILL business to use it.', 'signed_out');
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) throw this.fail('You are offline. Reconnect to the internet and try again.', 'offline');
      const history = this.messages.filter(m => !m.error).slice(-12).map(({ role, content }) => ({ role, content }));
      const page = this.currentPage();
      const { data, error } = await Cloud.client.functions.invoke('ai-assistant', {
        body: { business_id: Cloud.businessId, messages: history, page: page.id, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone }
      });
      if (error) throw await this.describeInvokeError(error);
      if (!data || typeof data.reply !== 'string') throw this.fail(data?.error || 'The assistant returned an unexpected response.', 'bad_response');
      if (this.scope !== this.currentScope()) return; // user switched while waiting: drop the answer
      this.messages.push({ role: 'assistant', content: data.reply });
    } catch (error) {
      if (this.scope !== this.currentScope()) return;
      this.messages.push({ role: 'assistant', content: error.userMessage || 'Something went wrong. Please try again.', error: true });
    } finally {
      this.loading = false;
      this.save();
      this.refresh();
    }
  },

  fail(message, code) { const e = new Error(message); e.userMessage = message; e.code = code; return e; },

  // Turns a supabase-js FunctionsError into a message that says what is actually wrong.
  // Previously every failure that was not a 401/404 with a JSON `error` field became
  // "Could not reach the AI service", which hid CORS, boot and deployment problems.
  async describeInvokeError(error) {
    const kind = error?.name || 'FunctionsError';
    const status = error?.context?.status;
    let body = null;
    if (typeof error?.context?.json === 'function') {
      try { body = await error.context.clone().json(); } catch (_) { /* body is not JSON */ }
    }
    // Full detail for the browser console / Electron terminal (F12 -> Console). No secrets are logged.
    console.error('[EasyBILL AI] ai-assistant call failed:', { kind, status: status ?? null, code: body?.code ?? null, message: body?.error || body?.message || error?.message });

    if (kind === 'FunctionsFetchError') {
      // The browser never got a response: offline, DNS/firewall, a CORS preflight rejection, or the
      // function is not deployed (Supabase's 404 carries no CORS headers, so the browser hides it).
      return this.fail('The AI service did not answer. This usually means the ai-assistant function is not deployed to your Supabase project, or this app\'s address is missing from its ALLOWED_ORIGINS secret (see docs/AI_ASSISTANT.md). If you are offline, reconnect and try again.', 'unreachable');
    }
    if (kind === 'FunctionsRelayError') return this.fail('Supabase could not reach the ai-assistant function. Try again in a moment.', 'relay');
    if (body?.error) return this.fail(body.error, body.code || 'error');
    if (status === 404) return this.fail('The AI service is not deployed yet. Deploy the ai-assistant Edge Function (see docs/AI_ASSISTANT.md).', 'not_deployed');
    if (status === 401) return this.fail('Your session expired or was rejected. Sign out, sign in again and retry.', 'auth');
    if (status === 403) return this.fail('You do not have access to the AI Assistant for this business.', 'forbidden');
    if (status === 429) return this.fail('You are sending messages too quickly. Wait a moment and try again.', 'rate_limited');
    if (status >= 500) return this.fail(`The AI function failed to start or crashed (HTTP ${status}${body?.code ? `, ${body.code}` : ''}). Check the function logs in the Supabase dashboard (Edge Functions -> ai-assistant -> Logs).`, 'function_error');
    return this.fail('The AI service returned an unexpected error. Please try again.', 'error');
  },

  clear() {
    this.messages = [];
    this.draft = '';
    this.loading = false;
    this.save();
    this.refresh();
  },

  // ---------- safe text formatting (escape first, then allow a few markdown shapes) ----------
  formatReply(text) {
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    const inline = s => esc(s).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`\n]+)`/g, '<code>$1</code>');
    const out = [];
    let list = null;
    const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
    for (const line of String(text).split('\n')) {
      const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
      const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (bullet || numbered) {
        const tag = bullet ? 'ul' : 'ol';
        if (list !== tag) { closeList(); out.push(`<${tag}>`); list = tag; }
        out.push(`<li>${inline((bullet || numbered)[1])}</li>`);
      } else if (!line.trim()) {
        closeList();
      } else {
        closeList();
        out.push(`<p>${inline(line)}</p>`);
      }
    }
    closeList();
    return out.join('');
  },

  messagesHtml() {
    const items = [`<div class="eb-ai-msg eb-ai-msg--bot"><div class="eb-ai-bubble">${this.formatReply(this.welcomeText())}</div></div>`];
    for (const message of this.messages) {
      if (message.role === 'user') {
        items.push(`<div class="eb-ai-msg eb-ai-msg--user"><div class="eb-ai-bubble">${this.formatReply(message.content)}</div></div>`);
      } else if (message.error) {
        items.push(`<div class="eb-ai-msg eb-ai-msg--bot"><div class="eb-ai-bubble eb-ai-bubble--error" role="alert">${this.formatReply(message.content)}<button type="button" class="eb-ai-retry" data-ai-action="retry">Try again</button></div></div>`);
      } else {
        items.push(`<div class="eb-ai-msg eb-ai-msg--bot"><div class="eb-ai-bubble">${this.formatReply(message.content)}</div></div>`);
      }
    }
    if (this.loading) items.push('<div class="eb-ai-msg eb-ai-msg--bot"><div class="eb-ai-bubble eb-ai-typing" role="status" aria-label="EasyBILL AI is thinking"><span></span><span></span><span></span><em class="eb-ai-typing-label">Thinking…</em></div></div>');
    return items.join('');
  },

  suggestionsHtml() {
    if (this.messages.length) return '';
    return `<div class="eb-ai-suggest" aria-label="Suggested questions">${this.suggestions().map(q => `<button type="button" class="eb-ai-chip" data-ai-ask="${Utils.escapeHtml(q)}">${Utils.escapeHtml(q)}</button>`).join('')}</div>`;
  },

  // ---------- views ----------
  // Re-renders only the message list / controls so typing, focus and scroll are not lost.
  refresh() {
    this.ensureScope();
    document.querySelectorAll('[data-ai-view]').forEach(root => {
      const list = root.querySelector('.eb-ai-messages');
      if (!list) return;
      const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
      list.innerHTML = this.messagesHtml();
      const suggest = root.querySelector('.eb-ai-suggest-slot');
      if (suggest) suggest.innerHTML = this.suggestionsHtml();
      const send = root.querySelector('[data-ai-action="send"]');
      if (send) { send.disabled = this.loading; send.setAttribute('aria-busy', String(this.loading)); }
      const field = root.querySelector('.eb-ai-input');
      if (field) field.placeholder = this.loading ? 'EasyBILL AI is replying…' : 'Ask your doubts…';
      root.classList.toggle('is-loading', this.loading);
      const clear = root.querySelector('[data-ai-action="clear"]');
      if (clear) clear.disabled = !this.messages.length && !this.loading;
      const pageLabel = root.querySelector('.eb-ai-context');
      if (pageLabel) pageLabel.textContent = `Viewing: ${this.currentPage().title}`;
      if (nearBottom || this.loading) list.scrollTop = list.scrollHeight;
    });
  },

  composerHtml(idSuffix) {
    return `
      <form class="eb-ai-composer" data-ai-form autocomplete="off">
        <label class="eb-ai-sr" for="eb-ai-input-${idSuffix}">Message EasyBILL AI</label>
        <textarea id="eb-ai-input-${idSuffix}" class="eb-ai-input" rows="1" maxlength="${this.MAX_CHARS}" placeholder="Ask your doubts…"></textarea>
        <button type="submit" class="eb-ai-send" data-ai-action="send" aria-label="Send message"><i data-lucide="send"></i></button>
      </form>`;
  },

  // Floating button + chat panel, created once and shown on every page.
  mountWidget() {
    if (document.getElementById('eb-ai-widget')) return;
    const widget = document.createElement('div');
    widget.id = 'eb-ai-widget';
    widget.className = 'eb-ai-widget';
    widget.innerHTML = `
      <section class="eb-ai-panel" id="eb-ai-panel" role="dialog" aria-label="EasyBILL AI chat" aria-modal="false" data-ai-view="widget" hidden>
        <header class="eb-ai-header">
          <span class="eb-ai-avatar"><i data-lucide="sparkles"></i></span>
          <div class="eb-ai-title"><strong>EasyBILL AI</strong><small class="eb-ai-context">Viewing: Dashboard</small></div>
          <button type="button" class="eb-ai-iconbtn" data-ai-action="clear" title="Clear conversation" aria-label="Clear conversation"><i data-lucide="trash-2"></i></button>
          <button type="button" class="eb-ai-iconbtn" data-ai-action="close" title="Close chat" aria-label="Close chat"><i data-lucide="x"></i></button>
        </header>
        <div class="eb-ai-messages" role="log" aria-live="polite"></div>
        <div class="eb-ai-suggest-slot"></div>
        ${this.composerHtml('widget')}
      </section>
      <button type="button" class="eb-ai-fab" id="eb-ai-fab" aria-label="Open EasyBILL AI chat" aria-controls="eb-ai-panel" aria-expanded="false" title="EasyBILL AI">
        <i data-lucide="message-circle"></i>
      </button>`;
    document.body.appendChild(widget);
    this.bind(widget);
    document.getElementById('eb-ai-fab').addEventListener('click', () => this.togglePanel());
    Icons.renderAll();
    this.refresh();
    this.syncWidgetForView(); // the first page may already be the AI Assistant page
  },

  // The floating widget and the dedicated AI Assistant page are two views of one conversation, but they
  // must never be on screen together. Called by App.navigate() for every view change, and once after the
  // widget is mounted. The conversation, draft and scope live on `Assistant`, so nothing is lost when the
  // widget hides; it simply shows the same state again when the user leaves the page.
  syncWidgetForView(view) {
    const onPage = (view || (typeof App !== 'undefined' && App.currentView)) === 'assistant';
    document.body.classList.toggle('eb-ai-on-page', onPage);
    const widget = document.getElementById('eb-ai-widget');
    if (!widget) return;
    widget.hidden = onPage;
    if (onPage && this.panelOpen) {
      this.panelOpen = false;
      const panel = document.getElementById('eb-ai-panel');
      const fab = document.getElementById('eb-ai-fab');
      if (panel) panel.hidden = true;
      if (fab) { fab.setAttribute('aria-expanded', 'false'); fab.setAttribute('aria-label', 'Open EasyBILL AI chat'); }
      document.body.classList.remove('eb-ai-open');
    }
  },

  togglePanel(force) {
    const panel = document.getElementById('eb-ai-panel');
    const fab = document.getElementById('eb-ai-fab');
    if (!panel || !fab) return;
    const open = typeof force === 'boolean' ? force : panel.hidden;
    this.ensureScope();
    this.panelOpen = open;
    panel.hidden = !open;
    fab.setAttribute('aria-expanded', String(open));
    fab.setAttribute('aria-label', open ? 'Close EasyBILL AI chat' : 'Open EasyBILL AI chat');
    document.body.classList.toggle('eb-ai-open', open);
    if (open) {
      this.refresh();
      const input = panel.querySelector('.eb-ai-input');
      if (input) { input.value = this.draft; this.autosize(input); input.focus(); }
      const list = panel.querySelector('.eb-ai-messages');
      if (list) list.scrollTop = list.scrollHeight;
    } else {
      fab.focus();
    }
  },

  autosize(input) {
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 120)}px`;
  },

  // One delegated handler set per view root (widget panel or page).
  bind(root) {
    // Keys typed in the chat must never trigger POS shortcuts (F2/F4/F8/F9, Esc) or Ctrl+K.
    root.addEventListener('keydown', event => {
      event.stopPropagation();
      if (event.key === 'Escape' && root.id === 'eb-ai-widget' && this.panelOpen) { event.preventDefault(); this.togglePanel(false); }
    });
    root.addEventListener('click', event => {
      const target = event.target.closest('[data-ai-action],[data-ai-ask]');
      if (!target || !root.contains(target)) return;
      if (target.dataset.aiAsk) { this.send(target.dataset.aiAsk); return; }
      const action = target.dataset.aiAction;
      if (action === 'close') this.togglePanel(false);
      else if (action === 'retry') this.retry();
      else if (action === 'clear') this.clear();
    });
    root.addEventListener('input', event => {
      if (!event.target.classList.contains('eb-ai-input')) return;
      this.draft = event.target.value;
      this.autosize(event.target);
      document.querySelectorAll('.eb-ai-input').forEach(other => { if (other !== event.target && other.value !== this.draft) other.value = this.draft; });
    });
    root.addEventListener('keydown', event => {
      if (event.target.classList.contains('eb-ai-input') && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        const form = event.target.closest('form');
        if (form) form.requestSubmit();
      }
    });
    root.addEventListener('submit', event => {
      if (!event.target.matches('[data-ai-form]')) return;
      event.preventDefault();
      const input = event.target.querySelector('.eb-ai-input');
      const text = input.value;
      input.value = '';
      this.autosize(input);
      this.send(text);
    });
  },

  // Dedicated AI Assistant page (rendered by App.navigate('assistant')).
  renderPage() {
    this.ensureScope();
    const content = document.getElementById('page-content');
    if (!content) return;
    content.innerHTML = `
  <div class="eb-ai-page animate-fade-in" data-ai-view="page">
    <div class="card eb-ai-page-card">

      <div class="eb-ai-page-actions" style="display: flex; justify-content: flex-end; padding: 12px 16px;">
        <button type="button" class="btn btn-secondary btn-sm" data-ai-action="clear" title="Clear conversation">
          <i data-lucide="trash-2"></i> Clear chat
        </button>
      </div>

      <div class="eb-ai-messages" role="log" aria-live="polite"></div>
      <div class="eb-ai-suggest-slot"></div>
      ${this.composerHtml('page')}
      <p class="eb-ai-context eb-ai-context--page"></p>
    </div>
  </div>`;
    const root = content.querySelector('[data-ai-view="page"]');
    this.bind(root);
    Icons.renderAll();
    this.refresh();
    const input = root.querySelector('.eb-ai-input');
    if (input && this.draft) input.value = this.draft;
  },

  roleLabel() {
    const role = this.currentRole();
    return role === 'cashier' ? 'Employee' : role ? role.charAt(0).toUpperCase() + role.slice(1) : 'local mode';
  },

  init() {
    this.ensureScope();
    this.mountWidget();
  }
};

window.Assistant = Assistant;
