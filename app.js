import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  aggregateMonthlyItems,
  commitmentBand,
  commitmentPercentage,
  monthKeysBetween,
  sumMonthlyTotals
} from './analytics.mjs';
import { carriedAmountCents, carriesIntoNextMonth } from './monthly-carry.mjs';
import { monthStory } from './month-report.mjs';

const cfg = window.SUPABASE_CONFIG;
const sb = createClient(cfg.url, cfg.publishableKey, {
  auth: {
    flowType: 'pkce',
    autoRefreshToken: true,
    persistSession: true,
    storage: window.localStorage
  }
});

/* ---------------- Constantes e utilidades ---------------- */

const GROUPS = [
  { key: 'income', type: 'income', label: 'Receitas', icon: '💰', addLabel: 'Adicionar receita' },
  { key: 'fixed', type: 'expense', label: 'Gastos fixos', icon: '🏠', addLabel: 'Adicionar gasto fixo' },
  { key: 'variable', type: 'expense', label: 'Gastos variáveis', icon: '🛒', addLabel: 'Adicionar gasto variável' },
  { key: 'additional', type: 'expense', label: 'Gastos adicionais', icon: '✨', addLabel: 'Adicionar gasto adicional' }
];

const brl = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const compactBrl = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  notation: 'compact',
  maximumFractionDigits: 1
});
const money = cents => brl.format((Number(cents) || 0) / 100);
const compactMoney = cents => compactBrl.format((Number(cents) || 0) / 100);
const percentage = value => `${value.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
const ANALYSIS_GROUPS = [
  { key: 'incomeCents', label: 'Receitas', color: '#21865e' },
  { key: 'fixedCents', label: 'Gastos fixos', color: '#5478bd' },
  { key: 'variableCents', label: 'Gastos variáveis', color: '#db9a27' },
  { key: 'additionalCents', label: 'Gastos adicionais', color: '#9364bd' }
];
const EXPENSE_GROUPS = ANALYSIS_GROUPS.slice(1);

const initialMonthKey = savedMonthKey();
const state = {
  user: null,
  membership: null,
  items: [],
  recurring: new Map(),
  monthKey: initialMonthKey,
  activeView: 'month',
  analyticsMode: 'month',
  analyticsYear: Number(initialMonthKey.slice(0, 4)),
  analyticsStart: `${initialMonthKey.slice(0, 4)}-01-01`,
  analyticsEnd: initialMonthKey,
  analyticsData: null,
  analyticsRows: [],
  analyticsLoading: false,
  analyticsError: '',
  analyticsRequestId: 0,
  openAddGroup: null,
  openingUserId: null,
  reminders: { enabled: false, name: '', supported: false },
  closedMonths: new Set(),
  busy: false,
  authLinkFlow: null,
  completingPasswordSetup: false
};

const $ = id => document.getElementById(id);
const authScreen = $('auth-screen');
const householdScreen = $('household-screen');
const appEl = $('app');
const groupsEl = $('groups');
const toastEl = $('toast');

function esc(value) {
  return String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function currentMonthKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
}

function savedMonthKey() {
  try {
    const saved = window.localStorage.getItem('casa-em-dia-control-month');
    return /^\d{4}-(0[1-9]|1[0-2])-01$/.test(saved ?? '') ? saved : currentMonthKey();
  } catch {
    return currentMonthKey();
  }
}

function persistMonthKey() {
  try {
    window.localStorage.setItem('casa-em-dia-control-month', state.monthKey);
  } catch {
    // Local storage may be unavailable in private browsing.
  }
}

function shiftMonth(key, delta) {
  const [year, month] = key.split('-').map(Number);
  const date = new Date(year, month - 1 + delta, 1);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-01`;
}

function monthLabel(key) {
  const [year, month] = key.split('-').map(Number);
  return new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(new Date(year, month - 1, 1));
}

function parseCents(raw) {
  let text = String(raw ?? '').trim().replace(/^R\$\s*/i, '').trim();
  if (!text) return null;
  if (text.includes(',')) {
    if (!/^\d+(?:\.\d{3})*,\d{1,2}$/.test(text)) return null;
    text = text.replace(/\./g, '').replace(',', '.');
  } else if (text.includes('.')) {
    if (/^\d{1,3}(?:\.\d{3})+$/.test(text)) {
      text = text.replace(/\./g, '');
    } else if (!/^\d+\.\d{1,2}$/.test(text)) {
      return null;
    }
  } else if (!/^\d+$/.test(text)) {
    return null;
  }
  const value = Number(text);
  const cents = Math.round(value * 100);
  return Number.isFinite(value) && value >= 0 && Number.isSafeInteger(cents) ? cents : null;
}

function centsInputValue(cents) {
  if (cents == null) return '';
  return (cents / 100).toFixed(2).replace('.', ',');
}

function percentOf(part, whole) {
  if (!whole) return '—';
  return `${(part / whole * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
}

let toastTimer;
function toast(message, isError = false) {
  toastEl.textContent = message;
  toastEl.classList.toggle('error', isError);
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, isError ? 4500 : 2200);
}

/* ---------------- Modal ---------------- */

function closeModal() {
  $('modal').hidden = true;
  $('modal-actions').replaceChildren();
}

function openModal({ title, text, actions }) {
  $('modal-title').textContent = title;
  $('modal-text').textContent = text || '';
  const list = $('modal-actions');
  list.replaceChildren();
  for (const action of actions) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'modal-btn'
      + (action.primary ? ' primary' : '')
      + (action.danger ? ' danger' : '')
      + (action.ghost ? ' ghost' : '');
    button.textContent = action.label;
    button.addEventListener('click', () => {
      closeModal();
      action.onClick?.();
    });
    list.append(button);
  }
  $('modal').hidden = false;
}

$('modal').addEventListener('click', event => {
  if (event.target === $('modal')) closeModal();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    closeModal();
    closeInviteDialog();
  }
});

/* ---------------- Autenticação ---------------- */

function authMessage(message, isError = false) {
  const el = $('auth-message');
  el.textContent = message;
  el.classList.toggle('error', isError);
}

function showAuth(card = 'login') {
  authScreen.hidden = false;
  householdScreen.hidden = true;
  appEl.hidden = true;
  $('auth-loading').hidden = true;
  $('login-form').hidden = card !== 'login';
  $('auth-link-form').hidden = card !== 'link';
  $('password-setup-form').hidden = card !== 'password';
  document.querySelector('.auth-links').hidden = card !== 'login';
  $('auth-sub').textContent = card === 'password'
    ? 'Defina uma senha segura para continuar.'
    : card === 'link'
      ? state.authLinkFlow === 'first-access'
        ? 'Informe o e-mail que recebeu o convite.'
        : 'Enviaremos um link seguro para o seu e-mail.'
      : 'Entre com seu e-mail e senha.';
  if (card === 'login') authMessage('');
  if (card === 'password') authMessage('Escolha uma senha com pelo menos 12 caracteres.');
}

function showAuthLoading() {
  authScreen.hidden = false;
  householdScreen.hidden = true;
  appEl.hidden = true;
  $('auth-loading').hidden = false;
  $('login-form').hidden = true;
  $('auth-link-form').hidden = true;
  $('password-setup-form').hidden = true;
  document.querySelector('.auth-links').hidden = true;
  $('auth-sub').textContent = 'Verificando sua sessão…';
  authMessage('');
}

function showApp() {
  authScreen.hidden = true;
  householdScreen.hidden = true;
  appEl.hidden = false;
  $('brand-sub').textContent = state.membership?.email || 'Receitas e despesas';
  $('open-invite').hidden = state.membership?.role !== 'owner';
  syncView();
}

function syncView() {
  const isAnalytics = state.activeView === 'analytics';
  $('tab-month').setAttribute('aria-selected', String(!isAnalytics));
  $('tab-analytics').setAttribute('aria-selected', String(isAnalytics));
  $('monthbar').hidden = isAnalytics;
  $('month-actions').hidden = isAnalytics;
  $('month-view').hidden = isAnalytics;
  $('analytics-view').hidden = !isAnalytics;
  syncExportButtons();
}

function syncExportButtons() {
  const isAnalytics = state.activeView === 'analytics';
  const monthMode = state.analyticsMode === 'month';
  $('export-pdf').hidden = !isAnalytics || (monthMode && !state.closedMonths.has(state.monthKey));
}

async function loadClosures() {
  state.closedMonths = new Set();
  if (!state.membership) return;
  const { data, error } = await sb.from('monthly_closures')
    .select('month_start')
    .eq('household_id', state.membership.household_id);
  if (error) {
    console.error('Could not load closed months:', error.message);
    return;
  }
  state.closedMonths = new Set((data || []).map(row => row.month_start));
}

async function markMonthClosed(monthKey) {
  const { error } = await sb.from('monthly_closures').upsert({
    household_id: state.membership.household_id,
    month_start: monthKey,
    closed_by: state.user.id,
    closed_at: new Date().toISOString()
  }, { onConflict: 'household_id,month_start' });
  if (error) {
    console.error('Could not mark the month as closed:', error.message);
    return;
  }
  state.closedMonths.add(monthKey);
}

function clearAnalyticsState() {
  state.analyticsRequestId += 1;
  state.analyticsData = null;
  state.analyticsRows = [];
  state.analyticsLoading = false;
  state.analyticsError = '';
  state.activeView = 'month';
  syncView();
}

function setActiveView(view, refresh = true) {
  state.activeView = view;
  syncView();
  renderAnalytics();
  return view === 'analytics' && refresh ? loadAnalyticsData() : Promise.resolve(true);
}

async function onSession(session) {
  if (!session?.user) {
    state.user = null;
    state.membership = null;
    state.items = [];
    state.recurring.clear();
    clearAnalyticsState();
    showAuth('login');
    return;
  }
  if (state.user?.id === session.user.id && state.membership) {
    showApp();
    return;
  }
  if (state.openingUserId === session.user.id) return;
  state.openingUserId = session.user.id;
  state.user = session.user;

  authScreen.hidden = false;
  appEl.hidden = true;
  authMessage('Abrindo sua casa…');

  try {
    const { data: membership, error } = await sb
      .from('household_members')
      .select('household_id, role, email')
      .eq('user_id', session.user.id)
      .maybeSingle();

    if (error) {
      console.error('Could not verify household membership:', error.message);
      authMessage('Não foi possível verificar sua casa. Confira a internet e tente novamente.', true);
      return;
    }

    if (!membership) {
      state.membership = null;
      clearAnalyticsState();
      authScreen.hidden = true;
      householdScreen.hidden = false;
      appEl.hidden = true;
      $('household-message').textContent = '';
      return;
    }

    state.membership = membership;
    await loadRecurring();
    await loadMonth();
    await loadClosures();
    showApp();
    void loadReminders();
  } finally {
    state.openingUserId = null;
  }
}

async function loadRecurring() {
  const { data, error } = await sb
    .from('recurring_items')
    .select('id, title, amount_cents, amount_behavior, active, starts_month, ends_month')
    .eq('household_id', state.membership.household_id);
  if (error) {
    console.error('Could not load recurring items:', error.message);
    toast('Não foi possível carregar os itens que se repetem.', true);
    return;
  }
  state.recurring = new Map((data || []).map(item => [item.id, item]));
}

function passwordSetupUrl(flow) {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('mode', flow);
  return url.toString();
}

function passwordSetupMode() {
  const search = new URLSearchParams(window.location.search);
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ''));
  const mode = search.get('mode');
  if (['first-access', 'invite', 'reset-password'].includes(mode)) return mode;
  if (mode === 'set-password') return 'invite';
  if (['invite', 'recovery'].includes(search.get('type') || hash.get('type'))) {
    return search.get('type') || hash.get('type');
  }
  return null;
}

async function boot() {
  showAuthLoading();
  const { data, error } = await sb.auth.getSession();
  if (error) {
    console.error('Could not read Supabase session:', error.message);
    authMessage('Não foi possível verificar sua sessão. Confira a conexão e tente novamente.', true);
    return;
  }

  const setupMode = passwordSetupMode();
  if (setupMode && data.session?.user) {
    showAuth('password');
  } else {
    await onSession(data.session);
  }
  sb.auth.onAuthStateChange((event, session) => {
    if (state.completingPasswordSetup || event === 'INITIAL_SESSION' || event === 'TOKEN_REFRESHED') return;
    if (event === 'PASSWORD_RECOVERY') {
      showAuth('password');
      return;
    }
    queueMicrotask(() => {
      onSession(session).catch(error => {
        console.error(error);
        toast('Não foi possível abrir os dados da casa.', true);
      });
    });
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.membership && !state.busy) {
      loadMonth().catch(error => {
        console.error('Could not refresh the visible month:', error);
        toast('Não foi possível atualizar o mês.', true);
      });
    }
  });
}

$('login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const email = $('login-email').value.trim();
  const password = $('login-password').value;
  authMessage('Entrando…');
  let result;
  try {
    result = await sb.auth.signInWithPassword({ email, password });
  } catch (error) {
    console.error('Could not sign in:', error);
    authMessage('Não foi possível conectar agora. Tente novamente.', true);
    return;
  }
  const { data, error } = result;
  if (error) {
    authMessage(
      /invalid login credentials/i.test(error.message)
        ? 'E-mail ou senha incorretos.'
        : 'Não foi possível entrar agora. Tente novamente.',
      true
    );
    return;
  }
  $('login-password').value = '';
  await onSession(data.session);
});

function showAuthLinkRequest(flow) {
  state.authLinkFlow = flow;
  $('auth-link-email').value = $('login-email').value.trim().toLowerCase();
  $('send-auth-link').textContent = flow === 'first-access'
    ? 'Enviar link de ativação'
    : 'Enviar link de redefinição';
  showAuth('link');
  authMessage('');
  $('auth-link-email').focus();
}

$('request-first-access').addEventListener('click', () => showAuthLinkRequest('first-access'));
$('request-password-reset').addEventListener('click', () => showAuthLinkRequest('reset-password'));
$('back-to-login').addEventListener('click', () => showAuth('login'));

$('auth-link-form').addEventListener('submit', async event => {
  event.preventDefault();
  const email = $('auth-link-email').value.trim().toLowerCase();
  const flow = state.authLinkFlow || 'reset-password';
  $('send-auth-link').disabled = true;
  authMessage('Solicitando o link…');
  let error;
  try {
    ({ error } = await sb.auth.resetPasswordForEmail(email, {
      redirectTo: passwordSetupUrl(flow)
    }));
  } catch (requestError) {
    console.error('Could not request password setup link:', requestError);
    $('send-auth-link').disabled = false;
    authMessage('Não foi possível conectar ao serviço de e-mail. Tente novamente.', true);
    return;
  }
  $('send-auth-link').disabled = false;
  if (error) {
    console.error('Could not request password setup link:', error.message);
    authMessage('Não foi possível enviar o link. Confira a conexão e tente novamente.', true);
    return;
  }
  authMessage(flow === 'first-access'
    ? 'Se este e-mail já foi convidado, enviaremos um link para definir sua senha.'
    : 'Se este e-mail tiver conta, enviaremos um link para redefinir sua senha.');
});

$('password-setup-form').addEventListener('submit', async event => {
  event.preventDefault();
  const password = $('new-password').value;
  const confirmation = $('confirm-new-password').value;
  if (password.length < 12) {
    authMessage('A senha precisa ter pelo menos 12 caracteres.', true);
    return;
  }
  if (password !== confirmation) {
    authMessage('As senhas não conferem.', true);
    return;
  }
  state.completingPasswordSetup = true;
  authMessage('Salvando a senha…');
  let result;
  try {
    result = await sb.auth.updateUser({ password });
  } catch (error) {
    console.error('Could not set account password:', error);
    authMessage('Não foi possível salvar a senha. Tente novamente.', true);
    return;
  } finally {
    state.completingPasswordSetup = false;
  }
  const { data, error } = result;
  if (error) {
    console.error('Could not set account password:', error.message);
    authMessage('Não foi possível salvar a senha. Tente novamente.', true);
    return;
  }
  $('password-setup-form').reset();
  authMessage('');
  const cleanUrl = new URL(window.location.href);
  cleanUrl.search = '';
  cleanUrl.hash = '';
  history.replaceState({}, document.title, cleanUrl.toString());
  await onSession(data.user ? { user: data.user } : (await sb.auth.getSession()).data.session);
});

$('household-form').addEventListener('submit', async event => {
  event.preventDefault();
  const name = $('household-name').value.trim();
  let error;
  try {
    ({ error } = await sb.rpc('create_household', { household_name: name }));
  } catch (requestError) {
    console.error('Could not create the household:', requestError);
    $('household-message').textContent = 'Não foi possível criar a casa agora. Tente novamente.';
    $('household-message').classList.add('error');
    return;
  }
  if (error) {
    console.error('Could not create the household:', error.message);
    $('household-message').textContent = /já pertence/i.test(error.message)
      ? 'Esta conta já pertence a uma casa. Recarregue a página.'
      : 'Não foi possível criar a casa agora. Tente novamente.';
    $('household-message').classList.add('error');
    return;
  }
  $('household-message').classList.remove('error');
  const { data } = await sb.auth.getSession();
  await onSession(data.session);
});

async function signOut() {
  let error;
  try {
    ({ error } = await sb.auth.signOut());
  } catch (requestError) {
    console.error('Could not sign out:', requestError);
    toast('Não foi possível sair da conta. Tente novamente.', true);
    return;
  }
  if (error) {
    console.error('Could not sign out:', error.message);
    toast('Não foi possível sair da conta. Tente novamente.', true);
    return;
  }
  state.user = null;
  state.membership = null;
  state.items = [];
  state.recurring.clear();
  state.reminders = { enabled: false, name: '', supported: pushSupported };
  state.closedMonths = new Set();
  clearAnalyticsState();
  $('reminder-card').hidden = true;
  showAuth('login');
}

$('signout').addEventListener('click', signOut);
$('signout-empty').addEventListener('click', signOut);

function closeInviteDialog() {
  $('invite-dialog').hidden = true;
  $('invite-form').reset();
  $('invite-message').textContent = '';
  $('invite-message').classList.remove('error');
}

$('open-invite').addEventListener('click', () => {
  $('invite-dialog').hidden = false;
  $('invite-email').focus();
});
$('close-invite').addEventListener('click', closeInviteDialog);
$('invite-dialog').addEventListener('click', event => {
  if (event.target === $('invite-dialog')) closeInviteDialog();
});
$('invite-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (state.membership?.role !== 'owner') {
    $('invite-message').textContent = 'Somente o responsável pode convidar alguém.';
    $('invite-message').classList.add('error');
    return;
  }

  const button = $('send-invite');
  button.disabled = true;
  $('invite-message').textContent = 'Enviando convite…';
  $('invite-message').classList.remove('error');
  const email = $('invite-email').value.trim().toLowerCase();
  let result;
  try {
    result = await sb.functions.invoke('manage-household-member', {
      body: { email }
    });
  } catch (error) {
    console.error('Could not invite household member:', error);
    $('invite-message').textContent = 'Não foi possível enviar o convite. Tente novamente.';
    $('invite-message').classList.add('error');
    button.disabled = false;
    return;
  }
  const { data, error } = result;
  button.disabled = false;
  if (error || data?.error) {
    console.error('Could not invite household member:', error?.message ?? data?.error);
    $('invite-message').textContent = data?.error ?? 'Não foi possível enviar o convite. Tente novamente.';
    $('invite-message').classList.add('error');
    return;
  }

  closeInviteDialog();
  toast(data?.message ?? 'Convite enviado.');
});

/* ---------------- Dados do mês ---------------- */

async function loadMonth() {
  if (!state.membership) return;
  const householdId = state.membership.household_id;

  if (state.monthKey >= currentMonthKey()) {
    const { error } = await sb.rpc('ensure_monthly_control_items', { target_month_start: state.monthKey });
    if (error) {
      console.error('Could not prepare recurring monthly items:', error.message);
      toast('Não foi possível preparar os itens que se repetem.', true);
    }
  }

  const { data, error } = await sb
    .from('monthly_control_items')
    .select('id, month_start, item_name, transaction_type, control_group, amount_cents, recurring_item_id, is_skipped, income_behavior, is_paid, paid_at, paid_by')
    .eq('household_id', householdId)
    .eq('month_start', state.monthKey)
    .order('created_at', { ascending: true })
    .order('item_name', { ascending: true });

  if (error) {
    toast('Não foi possível carregar o mês. Confira a conexão.', true);
    console.error(error);
    return;
  }

  state.items = (data || []).filter(item => !item.is_skipped);
  render();
  if (state.activeView === 'analytics') void loadAnalyticsData();
}

function monthItems(groupKey) {
  return state.items.filter(item => item.control_group === groupKey);
}

function totalOf(groupKey) {
  return monthItems(groupKey).reduce((sum, item) => sum + (Number(item.amount_cents) || 0), 0);
}

function incomeTotal() {
  return totalOf('income');
}

function expenseTotal() {
  return ['fixed', 'variable', 'additional'].reduce((sum, key) => sum + totalOf(key), 0);
}

/* ---------------- Renderização ---------------- */

function render() {
  $('month-label').textContent = monthLabel(state.monthKey);
  $('copy-previous').hidden = state.items.length > 0;

  const income = incomeTotal();
  const expense = expenseTotal();
  const balance = income - expense;

  $('k-income').textContent = money(income);
  $('k-expense').textContent = money(expense);
  $('k-balance').textContent = money(balance);
  $('k-balance').className = balance < 0 ? 'neg' : '';
  $('k-percent').textContent = percentOf(expense, income);
  $('k-percent').className = !income ? '' : expense > income ? 'neg' : '';

  groupsEl.innerHTML = GROUPS.map(buildGroup).join('');
  syncView();
  renderAnalytics();
}

function inputMonthKey(value) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) {
    throw new RangeError('Escolha um mês válido.');
  }
  return `${value}-01`;
}

function analyticsRange() {
  if (state.analyticsMode === 'month') {
    return {
      startMonth: shiftMonth(state.monthKey, -5),
      endMonth: state.monthKey,
      focusMonth: state.monthKey
    };
  }
  if (state.analyticsMode === 'year') {
    const year = Number(state.analyticsYear);
    if (!Number.isInteger(year) || year < 2000 || year > 2100) {
      throw new RangeError('Informe um ano entre 2000 e 2100.');
    }
    return {
      startMonth: `${year}-01-01`,
      endMonth: `${year}-12-01`,
      focusMonth: null
    };
  }

  const startMonth = inputMonthKey(state.analyticsStart.slice(0, 7));
  const endMonth = inputMonthKey(state.analyticsEnd.slice(0, 7));
  if (startMonth > endMonth) {
    throw new RangeError('O início do período deve ser igual ou anterior ao final.');
  }
  monthKeysBetween(startMonth, endMonth);
  return { startMonth, endMonth, focusMonth: null };
}

async function fetchAnalyticsItems(startMonth, endMonth) {
  const pageSize = 1000;
  const rows = [];
  let offset = 0;

  while (true) {
    const { data, error } = await sb
      .from('monthly_control_items')
      .select('id, month_start, item_name, transaction_type, control_group, amount_cents, is_skipped')
      .eq('household_id', state.membership.household_id)
      .gte('month_start', startMonth)
      .lte('month_start', endMonth)
      .order('month_start', { ascending: true })
      .order('id', { ascending: true })
      .range(offset, offset + pageSize - 1);

    if (error) throw new Error(`Could not load analytics rows: ${error.message}`);
    rows.push(...(data || []));
    if ((data || []).length < pageSize) return rows;
    offset += pageSize;
  }
}

async function loadAnalyticsData() {
  if (!state.membership) return false;

  const requestId = ++state.analyticsRequestId;
  state.analyticsLoading = true;
  state.analyticsError = '';
  state.analyticsData = null;
  state.analyticsRows = [];
  renderAnalytics();

  try {
    const { startMonth, endMonth } = analyticsRange();
    const rows = await fetchAnalyticsItems(startMonth, endMonth);
    const data = aggregateMonthlyItems(rows, startMonth, endMonth);
    if (state.analyticsMode !== 'month') sumMonthlyTotals(data);
    if (requestId !== state.analyticsRequestId) return false;
    state.analyticsData = data;
    state.analyticsRows = rows;
    state.analyticsLoading = false;
    renderAnalytics();
    return true;
  } catch (error) {
    if (requestId !== state.analyticsRequestId) return false;
    const filterError = error instanceof RangeError
      && /^(Informe um ano entre|Escolha um mês válido\.|O início do período)/.test(error.message);
    if (!filterError) console.error('Could not load Casa em Dia analytics:', error);
    state.analyticsLoading = false;
    state.analyticsError = filterError
      ? error.message
      : 'Não foi possível carregar as análises. Confira a conexão e tente novamente.';
    renderAnalytics();
    return false;
  }
}

function analyticsPeriodLabel() {
  if (state.analyticsMode === 'month') return monthLabel(state.monthKey);
  if (state.analyticsMode === 'year') return String(state.analyticsYear || '');
  if (state.analyticsStart && state.analyticsEnd) {
    return `${monthLabel(state.analyticsStart)} a ${monthLabel(state.analyticsEnd)}`;
  }
  return 'Período selecionado';
}

function renderAnalyticsControls() {
  $('analysis-mode').value = state.analyticsMode;
  $('analysis-month').value = state.monthKey.slice(0, 7);
  $('analysis-year').value = state.analyticsYear;
  $('analysis-start').value = state.analyticsStart.slice(0, 7);
  $('analysis-end').value = state.analyticsEnd.slice(0, 7);
  $('analysis-month-filter').hidden = state.analyticsMode !== 'month';
  $('analysis-year-filter').hidden = state.analyticsMode !== 'year';
  $('analysis-range-filter').hidden = state.analyticsMode !== 'range';
}

function renderAnalytics() {
  if (!$('analysis-mode')) return;
  renderAnalyticsControls();
  const periodLabel = analyticsPeriodLabel();
  $('analysis-title').textContent = `Análises · ${periodLabel}`;

  const months = state.analyticsData || [];
  const selectedMonth = months.find(month => month.monthKey === state.monthKey);
  const totals = state.analyticsMode === 'month'
    ? selectedMonth || null
    : state.analyticsData ? sumMonthlyTotals(months) : null;
  const income = totals?.incomeCents ?? 0;
  const expense = totals?.expenseCents ?? 0;
  const balance = totals?.balanceCents ?? 0;
  const commitment = commitmentPercentage(expense, income);
  const band = commitmentBand(commitment);

  $('analysis-income').textContent = money(income);
  $('analysis-expense').textContent = money(expense);
  $('analysis-balance').textContent = money(balance);
  $('analysis-balance').className = balance < 0 ? 'neg' : '';
  $('analysis-percent').textContent = commitment == null ? '—' : percentage(commitment);
  $('analysis-percent').className = band.key;
  $('commitment-badge').textContent = band.label;
  $('commitment-badge').className = `commitment-badge ${band.key}`;
  $('commitment-marker').hidden = commitment == null;

  const meter = $('commitment-meter');
  if (commitment == null) {
    meter.setAttribute('aria-valuenow', '0');
    meter.setAttribute('aria-valuetext', 'Não calculável: nenhuma receita informada.');
    $('commitment-message').textContent = totals?.hasData
      ? 'Há valores informados, mas nenhuma receita registrada para calcular o percentual.'
      : 'Sem valores preenchidos neste período. Não é possível calcular o percentual.';
  } else {
    const markerPosition = Math.min(commitment, 100);
    $('commitment-marker').style.left = `${markerPosition}%`;
    meter.setAttribute('aria-valuenow', String(markerPosition));
    meter.setAttribute('aria-valuetext', `${percentage(commitment)} das receitas lançadas.`);
    $('commitment-message').textContent = commitment > 100
      ? `${percentage(commitment)} das receitas lançadas; as despesas ultrapassam as receitas.`
      : `${percentage(commitment)} das receitas lançadas no período.`;
  }

  const status = $('analysis-status');
  status.classList.toggle('error', Boolean(state.analyticsError));
  if (state.analyticsError) {
    status.textContent = state.analyticsError;
  } else if (state.analyticsLoading) {
    status.textContent = 'Carregando os valores do período…';
  } else if (!totals?.hasData) {
    status.textContent = `Nenhum valor preenchido em ${periodLabel}. Meses sem registros são exibidos como sem dado, não como zero.`;
  } else if (state.analyticsMode === 'month') {
    status.textContent = 'Indicadores calculados a partir dos valores informados no controle mensal.';
  } else if (totals.monthsWithData < months.length) {
    status.textContent = `Há valores em ${totals.monthsWithData} de ${months.length} meses. Os demais aparecem como sem dado.`;
  } else {
    status.textContent = 'Indicadores calculados a partir dos valores informados no controle mensal.';
  }

  $('analysis-month-details').hidden = state.analyticsMode !== 'month';
  $('analysis-period-details').hidden = state.analyticsMode === 'month';
  renderAnalyticsCharts(months, totals, selectedMonth);
  renderMonthStory(months, selectedMonth);
  if (state.analyticsMode === 'month') {
    $('analysis-items').innerHTML = buildMonthItemReport();
  } else {
    $('analysis-month-rows').innerHTML = buildPeriodRows(months);
    $('analysis-month-totals').innerHTML = totals?.hasData
      ? `<tr><th scope="row">Total do período</th><td>${money(income)}</td><td>${money(expense)}</td><td>${money(balance)}</td><td>${totals.monthsWithData} meses</td></tr>`
      : '';
  }
  syncExportButtons();
}

function monthItemsOf(monthKey) {
  return state.analyticsRows.filter(row => row.month_start === monthKey);
}

function renderMonthStory(months, selectedMonth) {
  const card = $('analysis-story');
  const ranking = $('analysis-top-expenses');
  const actions = $('analysis-report-actions');
  const hint = $('analysis-report-hint');
  if (!card || !ranking || !actions || !hint) return;
  const monthMode = state.analyticsMode === 'month';
  const closed = state.closedMonths.has(state.monthKey);
  card.hidden = !monthMode;
  ranking.hidden = !monthMode;
  actions.hidden = !monthMode || !closed;
  hint.hidden = !monthMode || closed;
  if (!monthMode) return;

  const index = months.findIndex(month => month.monthKey === state.monthKey);
  const previous = index > 0 ? months[index - 1] : null;
  const story = monthStory({
    month: selectedMonth,
    items: monthItemsOf(state.monthKey),
    previous,
    label: monthLabel(state.monthKey),
    previousLabel: previous ? monthLabel(previous.monthKey) : ''
  });

  const lead = $('analysis-story-lead');
  lead.textContent = story.sentences[0] ?? '';
  lead.className = story.hasData && story.balanceCents < 0 ? 'story-lead neg' : 'story-lead';
  $('analysis-story-points').innerHTML = story.hasData
    ? story.sentences.slice(1).map(sentence => `<li>${esc(sentence)}</li>`).join('')
    : '';

  const top = $('analysis-top-list');
  if (!story.topExpenses.length) {
    top.innerHTML = '<li class="story-empty">Nenhuma despesa informada neste mês.</li>';
    return;
  }
  const max = story.topExpenses[0].cents || 1;
  top.innerHTML = story.topExpenses.map(item => `
    <li class="rank-item">
      <span class="rank-name">${esc(item.name)}</span>
      <span class="rank-value">${money(item.cents)}</span>
      <span class="rank-meta"><span class="rank-bar"><span style="width:${Math.max(4, Math.round(item.cents / max * 100))}%"></span></span>${esc(item.groupLabel)}</span>
    </li>`).join('');
}

function buildMonthItemReport() {
  const rows = GROUPS.map(group => {
    const items = state.items.filter(item => item.control_group === group.key && !item.is_skipped);
    if (!items.length) return '';
    const entries = items.map(item => `
      <tr>
        <td>${esc(item.item_name)}</td>
        <td>${item.amount_cents == null ? '<span class="muted">A definir</span>' : money(item.amount_cents)}</td>
      </tr>`).join('');
    return `<tr class="report-group"><td colspan="2">${esc(group.label)} · ${money(totalOf(group.key))}</td></tr>${entries}`;
  }).join('');

  return rows
    ? `<table class="item-report"><thead><tr><th scope="col">Item</th><th scope="col">Valor</th></tr></thead><tbody>${rows}</tbody></table>`
    : '<p class="chart-empty">Nenhum item cadastrado neste mês.</p>';
}

function buildPeriodRows(months) {
  return months.map(month => `
    <tr>
      <th scope="row">${esc(monthLabel(month.monthKey))}</th>
      <td>${month.hasData ? money(month.incomeCents) : '—'}</td>
      <td>${month.hasData ? money(month.expenseCents) : '—'}</td>
      <td>${month.hasData ? money(month.balanceCents) : '—'}</td>
      <td>${month.hasData ? 'Informado' : 'Sem dados'}</td>
    </tr>`).join('');
}

function makeChartPeriods(months) {
  const unit = months.length > 60 ? 'year' : months.length > 18 ? 'quarter' : 'month';
  const buckets = new Map();
  for (const month of months) {
    const [yearText, monthText] = month.monthKey.split('-');
    const year = Number(yearText);
    const number = Number(monthText);
    const key = unit === 'year' ? yearText
      : unit === 'quarter' ? `${yearText}-Q${Math.ceil(number / 3)}`
        : month.monthKey;
    let bucket = buckets.get(key);
    if (!bucket) {
      const monthName = new Intl.DateTimeFormat('pt-BR', { month: 'short' })
        .format(new Date(year, number - 1, 1)).replace('.', '');
      bucket = {
        key,
        label: unit === 'year' ? yearText
          : unit === 'quarter' ? `T${Math.ceil(number / 3)}/${yearText.slice(-2)}`
            : `${monthName}/${yearText.slice(-2)}`,
        incomeCents: 0,
        expenseCents: 0,
        balanceCents: 0,
        hasData: false
      };
      buckets.set(key, bucket);
    }
    bucket.incomeCents += month.incomeCents;
    bucket.expenseCents += month.expenseCents;
    bucket.balanceCents += month.balanceCents;
    bucket.hasData ||= month.hasData;
  }
  return [...buckets.values()];
}

function chartLegend(entries) {
  return entries.map(entry => `
    <div class="legend-row">
      <span class="legend-name"><span class="legend-swatch" style="background:${entry.color}" aria-hidden="true"></span>${esc(entry.label)}</span>
      <span class="legend-value">${entry.value}</span>
    </div>`).join('');
}

function buildWaterfallChart(month) {
  if (!month?.hasData) return '<p class="chart-empty">Sem valores preenchidos para mostrar.</p>';
  const steps = [{ label: 'Receitas', from: 0, to: month.incomeCents, color: '#21865e', kind: 'income' }];
  const drops = [
    { label: 'Fixos', cents: month.fixedCents, color: '#5478bd' },
    { label: 'Variáveis', cents: month.variableCents, color: '#db9a27' },
    { label: 'Adicionais', cents: month.additionalCents, color: '#9364bd' }
  ];
  let running = month.incomeCents;
  for (const drop of drops) {
    steps.push({ label: drop.label, from: running, to: running - drop.cents, color: drop.color, kind: 'expense' });
    running -= drop.cents;
  }
  steps.push({
    label: 'Saldo',
    from: 0,
    to: month.balanceCents,
    color: month.balanceCents < 0 ? '#bf514b' : '#187454',
    kind: 'balance'
  });

  const values = steps.flatMap(step => [step.from, step.to]);
  const rawMax = Math.max(1, ...values);
  const rawMin = Math.min(0, ...values);
  const padding = (rawMax - rawMin) * 0.12 || 100;
  const high = rawMax + padding;
  const low = rawMin - padding;
  const width = 340;
  const height = 232;
  const left = 46;
  const right = 10;
  const top = 16;
  const bottom = 182;
  const plotHeight = bottom - top;
  const yFor = value => bottom - ((value - low) / (high - low)) * plotHeight;
  const grid = [high, 0, low].map(value => {
    const y = yFor(value);
    return `<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="${value === 0 ? '#b9c7c0' : '#e8eeea'}"/><text x="${left - 6}" y="${y + 3}" text-anchor="end" fill="#71817b" font-size="9">${esc(value === 0 ? '0' : compactMoney(value))}</text>`;
  }).join('');

  const slot = (width - left - right) / steps.length;
  const barWidth = Math.min(38, slot * 0.58);
  const centerOf = index => left + slot * (index + 0.5);
  const bars = steps.map((step, index) => {
    const center = centerOf(index);
    const yTop = Math.min(yFor(step.from), yFor(step.to));
    const barHeight = Math.max(2, Math.abs(yFor(step.to) - yFor(step.from)));
    const labelY = Math.max(top - 3, yTop - 4);
    const text = step.kind === 'expense' ? `−${compactMoney(Math.abs(step.to - step.from))}` : compactMoney(step.to);
    return `<g><title>${esc(step.label)}: ${esc(money(step.to - step.from))}</title><rect x="${center - barWidth / 2}" y="${yTop}" width="${barWidth}" height="${barHeight}" rx="4" fill="${step.color}"/><text x="${center}" y="${labelY}" text-anchor="middle" fill="#53645d" font-size="8.5">${esc(text)}</text><text x="${center}" y="202" text-anchor="middle" fill="#53645d" font-size="9">${esc(step.label)}</text></g>`;
  }).join('');

  const connectors = steps.slice(0, -1).map((step, index) =>
    `<line x1="${centerOf(index) + barWidth / 2}" y1="${yFor(step.to)}" x2="${centerOf(index + 1) - barWidth / 2}" y2="${yFor(step.to)}" stroke="#c3d0ca" stroke-width="1" stroke-dasharray="3 3"/>`
  ).join('');

  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Do que entrou até o saldo do mês">${grid}${connectors}${bars}</svg>`;
}

function buildFlowChart(periods) {
  if (!periods.some(period => period.hasData)) return '<p class="chart-empty">Sem valores preenchidos para mostrar.</p>';
  const width = Math.max(420, periods.length * 62 + 82);
  const height = 250;
  const left = 60;
  const right = 14;
  const top = 14;
  const bottom = 194;
  const plotHeight = bottom - top;
  const plotWidth = width - left - right;
  const max = Math.max(1, ...periods.flatMap(period => [period.incomeCents, period.expenseCents]));
  const grid = [0, 0.5, 1].map(fraction => {
    const y = bottom - fraction * plotHeight;
    return `<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="#e8eeea"/><text x="${left - 7}" y="${y + 3}" text-anchor="end" fill="#71817b" font-size="10">${esc(compactMoney(max * fraction))}</text>`;
  }).join('');
  const slot = plotWidth / periods.length;
  const barWidth = Math.min(19, slot * 0.24);
  const bars = periods.map((period, index) => {
    if (!period.hasData) return `<text x="${left + slot * (index + 0.5)}" y="218" text-anchor="middle" fill="#a0aaa5" font-size="10">${esc(period.label)}</text>`;
    const center = left + slot * (index + 0.5);
    const incomeHeight = period.incomeCents / max * plotHeight;
    const expenseHeight = period.expenseCents / max * plotHeight;
    return `<g><title>${esc(period.label)} — Receitas: ${esc(money(period.incomeCents))}; despesas: ${esc(money(period.expenseCents))}</title><rect x="${center - barWidth - 2}" y="${bottom - incomeHeight}" width="${barWidth}" height="${incomeHeight}" rx="3" fill="#21865e"/><rect x="${center + 2}" y="${bottom - expenseHeight}" width="${barWidth}" height="${expenseHeight}" rx="3" fill="#bf514b"/><text x="${center}" y="218" text-anchor="middle" fill="#53645d" font-size="10">${esc(period.label)}</text></g>`;
  }).join('');
  return `<svg style="min-width:${Math.min(width, 1200)}px" viewBox="0 0 ${width} ${height}" role="img" aria-label="Comparação de receitas e despesas por mês">${grid}${bars}</svg>`;
}

function buildBalanceChart(periods) {
  if (!periods.some(period => period.hasData)) return '<p class="chart-empty">Sem valores preenchidos para mostrar.</p>';
  const width = Math.max(420, periods.length * 62 + 82);
  const height = 250;
  const left = 60;
  const right = 14;
  const top = 14;
  const bottom = 194;
  const plotHeight = bottom - top;
  const plotWidth = width - left - right;
  const values = periods.filter(period => period.hasData).map(period => period.balanceCents);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const padding = min === max ? 100 : (max - min) * 0.1;
  const low = min - padding;
  const high = max + padding;
  const yFor = value => bottom - ((value - low) / (high - low)) * plotHeight;
  const grid = [0, 0.5, 1].map(fraction => {
    const value = high - fraction * (high - low);
    const y = yFor(value);
    const stroke = value === 0 ? '#b9c7c0' : '#e8eeea';
    return `<line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" stroke="${stroke}"/><text x="${left - 7}" y="${y + 3}" text-anchor="end" fill="#71817b" font-size="10">${esc(compactMoney(value))}</text>`;
  }).join('');
  const slot = plotWidth / periods.length;
  const segments = [];
  let segment = [];
  for (let index = 0; index < periods.length; index += 1) {
    const period = periods[index];
    if (!period.hasData) {
      if (segment.length) segments.push(segment);
      segment = [];
      continue;
    }
    segment.push({
      x: left + slot * (index + 0.5),
      y: yFor(period.balanceCents),
      period
    });
  }
  if (segment.length) segments.push(segment);
  const lines = segments.filter(points => points.length > 1).map(points =>
    `<path d="${points.map((point, index) => `${index ? 'L' : 'M'}${point.x},${point.y}`).join(' ')}" fill="none" stroke="#5478bd" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`
  ).join('');
  const dots = segments.flatMap(points => points).map(point =>
    `<g><title>${esc(point.period.label)}: ${esc(money(point.period.balanceCents))}</title><circle cx="${point.x}" cy="${point.y}" r="4" fill="#5478bd"/></g>`
  ).join('');
  const labels = periods.map((period, index) => {
    const x = left + slot * (index + 0.5);
    return `<text x="${x}" y="218" text-anchor="middle" fill="${period.hasData ? '#53645d' : '#a0aaa5'}" font-size="10">${esc(period.label)}</text>`;
  }).join('');
  return `<svg style="min-width:${Math.min(width, 1200)}px" viewBox="0 0 ${width} ${height}" role="img" aria-label="Tendência do saldo por mês">${grid}${lines}${dots}${labels}</svg>`;
}

function buildDonutChart(totals) {
  const entries = EXPENSE_GROUPS.map(group => ({
    label: group.label,
    color: group.color,
    value: totals?.[group.key] ?? 0
  }));
  const total = entries.reduce((sum, entry) => sum + entry.value, 0);
  if (!total) return { chart: '<p class="chart-empty">Sem despesas informadas para mostrar.</p>', legend: '' };

  const circumference = 2 * Math.PI * 68;
  let offset = 0;
  const circles = entries.filter(entry => entry.value > 0).map(entry => {
    const length = entry.value / total * circumference;
    const circle = `<circle cx="110" cy="106" r="68" fill="none" stroke="${entry.color}" stroke-width="28" stroke-dasharray="${length} ${circumference}" stroke-dashoffset="${-offset}"/>`;
    offset += length;
    return circle;
  }).join('');
  const chart = `<svg viewBox="0 0 220 212" role="img" aria-label="Distribuição das despesas por grupo"><circle cx="110" cy="106" r="68" fill="none" stroke="#eef2ef" stroke-width="28"/><g transform="rotate(-90 110 106)">${circles}</g><text x="110" y="103" text-anchor="middle" fill="#18352e" font-size="15" font-weight="700">${esc(compactMoney(total))}</text><text x="110" y="122" text-anchor="middle" fill="#71817b" font-size="10">despesas</text></svg>`;
  const legend = entries.filter(entry => entry.value > 0).map(entry => ({
    ...entry,
    value: `${money(entry.value)} · ${percentage(entry.value / total * 100)}`
  }));
  return { chart, legend: chartLegend(legend) };
}

function renderAnalyticsCharts(months, totals, selectedMonth) {
  const monthMode = state.analyticsMode === 'month';
  const periods = makeChartPeriods(months);
  const flow = $('analysis-flow-chart');
  const balance = $('analysis-balance-chart');
  let flowLegend;

  if (monthMode) {
    $('analysis-flow-title').textContent = 'Do que entrou ao saldo';
    flow.innerHTML = buildWaterfallChart(selectedMonth);
    flowLegend = selectedMonth?.hasData
      ? chartLegend([
          { label: 'Receitas', color: '#21865e', value: money(selectedMonth.incomeCents) },
          { label: 'Gastos fixos', color: '#5478bd', value: money(selectedMonth.fixedCents) },
          { label: 'Gastos variáveis', color: '#db9a27', value: money(selectedMonth.variableCents) },
          { label: 'Gastos adicionais', color: '#9364bd', value: money(selectedMonth.additionalCents) },
          {
            label: selectedMonth.balanceCents < 0 ? 'Saldo negativo' : 'Saldo',
            color: selectedMonth.balanceCents < 0 ? '#bf514b' : '#187454',
            value: money(selectedMonth.balanceCents)
          }
        ])
      : '';
    $('analysis-balance-title').textContent = 'Tendência do saldo · últimos meses';
  } else {
    $('analysis-flow-title').textContent = 'Receitas e despesas por mês';
    flow.innerHTML = buildFlowChart(periods);
    flowLegend = chartLegend([
      { label: 'Receitas', color: '#21865e', value: 'por mês' },
      { label: 'Despesas', color: '#bf514b', value: 'por mês' }
    ]);
    $('analysis-balance-title').textContent = 'Tendência do saldo';
  }
  $('analysis-flow-legend').innerHTML = flowLegend;

  const donut = buildDonutChart(monthMode ? selectedMonth : totals);
  $('analysis-donut-chart').innerHTML = donut.chart;
  $('analysis-donut-legend').innerHTML = donut.legend;
  balance.innerHTML = buildBalanceChart(periods);
  $('analysis-balance-legend').innerHTML = chartLegend([
    { label: 'Saldo', color: '#5478bd', value: 'receitas menos despesas' }
  ]);
}

async function exportPdf() {
  if (state.analyticsMode !== 'month') {
    await exportAnalyticsPdf();
    return;
  }
  if (!state.closedMonths.has(state.monthKey)) {
    toast('Feche o mês para gerar o relatório em PDF.', true);
    return;
  }
  await exportMonthReport();
}

async function exportAnalyticsPdf() {
  const button = $('export-pdf');
  if (button.disabled || !state.membership) return;

  const previousView = state.activeView;
  const previousMode = state.analyticsMode;
  button.disabled = true;
  let printStarted = false;
  let fallbackTimer;
  const originalTitle = document.title;
  const cleanup = () => {
    window.removeEventListener('afterprint', cleanup);
    window.clearTimeout(fallbackTimer);
    document.body.classList.remove('print-analytics');
    document.title = originalTitle;
    button.disabled = false;
    state.analyticsMode = previousMode;
    setActiveView(previousView, false);
  };

  try {
    setActiveView('analytics', false);
    const loaded = await loadAnalyticsData();
    if (!loaded) {
      cleanup();
      toast('Não foi possível preparar o PDF. Confira os filtros e tente novamente.', true);
      return;
    }

    const { startMonth, endMonth } = analyticsRange();
    const filenamePeriod = state.analyticsMode === 'year'
      ? String(state.analyticsYear)
      : `${startMonth.slice(0, 7)}-a-${endMonth.slice(0, 7)}`;
    document.title = `Casa-em-Dia-Analises-${filenamePeriod}`;
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    document.body.classList.add('print-analytics');
    window.addEventListener('afterprint', cleanup, { once: true });
    fallbackTimer = window.setTimeout(cleanup, 60_000);
    printStarted = true;
    window.print();
  } catch (error) {
    console.error('Could not export Casa em Dia analytics:', error);
    cleanup();
    toast('Não foi possível abrir a impressão do PDF neste dispositivo.', true);
  } finally {
    if (!printStarted) button.disabled = false;
  }
}

/* ---------------- Relatório do mês ---------------- */

function reportMonthStory() {
  const months = state.analyticsData
    || aggregateMonthlyItems(state.analyticsRows, shiftMonth(state.monthKey, -5), state.monthKey);
  const index = months.findIndex(month => month.monthKey === state.monthKey);
  const month = index >= 0 ? months[index] : null;
  const previous = index > 0 ? months[index - 1] : null;
  return monthStory({
    month,
    items: monthItemsOf(state.monthKey),
    previous,
    label: monthLabel(state.monthKey),
    previousLabel: previous ? monthLabel(previous.monthKey) : ''
  });
}

function buildMonthReportHtml(story) {
  const sign = value => (value < 0 ? 'is-negative' : value > 0 ? 'is-positive' : '');
  const commitment = story.commitment == null
    ? '—'
    : `${story.commitment.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%`;
  const today = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: 'long', year: 'numeric' })
    .format(new Date());
  const account = state.membership?.email ? esc(state.membership.email) : 'Casa em Dia';

  const groupRows = [
    { label: 'Receitas', cents: story.incomeCents, key: 'income' },
    ...story.groups.map(group => ({ label: group.label, cents: group.cents, key: group.key }))
  ].map(row => {
    const share = story.incomeCents ? `${(row.cents / story.incomeCents * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}%` : '—';
    return `<tr><td>${esc(row.label)}</td><td class="num">${money(row.cents)}</td><td class="num">${share} das receitas</td></tr>`;
  }).join('');

  const topRows = story.topExpenses.map(item => `
    <tr><td>${esc(item.name)}${item.cents === story.topExpenses[0]?.cents ? '<span class="report-tag">maior gasto</span>' : ''}</td><td>${esc(item.groupLabel)}</td><td class="num">${money(item.cents)}</td></tr>`).join('');

  const pending = story.pending.length
    ? `<section><h2>O que ainda falta definir<span>Sem estes valores, os totais podem mudar.</span></h2>
        <div class="report-pending"><strong>${story.pending.length === 1 ? '1 item A definir' : `${story.pending.length} itens A definir`}</strong>
        ${story.pending.map(item => esc(item.name)).join(' · ')}</div></section>`
    : '';

  return `
    <article class="report">
      <header class="report-head">
        <div class="report-brand">Casa em Dia</div>
        <h1>A história de ${esc(story.label)}</h1>
        <p>Relatório do mês fechado · ${esc(account)} · gerado em ${esc(today)}</p>
      </header>

      <section class="report-kpis">
        <div class="report-kpi"><span>Receitas</span><strong>${money(story.incomeCents)}</strong></div>
        <div class="report-kpi"><span>Despesas</span><strong>${money(story.expenseCents)}</strong></div>
        <div class="report-kpi ${sign(story.balanceCents)}"><span>Saldo do mês</span><strong>${money(story.balanceCents)}</strong></div>
        <div class="report-kpi"><span>Comprometimento</span><strong>${esc(commitment)}</strong></div>
      </section>

      <section>
        <h2>Como o mês fechou</h2>
        <p class="report-lead">${esc(story.sentences[0] ?? '')}</p>
        <ul class="report-points">${story.sentences.slice(1).map(sentence => `<li>${esc(sentence)}</li>`).join('')}</ul>
      </section>

      <section>
        <h2>Do que entrou ao saldo<span>Cada barra mostra o peso dos gastos fixos, variáveis e adicionais.</span></h2>
        <div class="report-chart">${buildWaterfallChart({
          hasData: story.hasData,
          incomeCents: story.incomeCents,
          fixedCents: story.groups.find(group => group.key === 'fixed')?.cents ?? 0,
          variableCents: story.groups.find(group => group.key === 'variable')?.cents ?? 0,
          additionalCents: story.groups.find(group => group.key === 'additional')?.cents ?? 0,
          balanceCents: story.balanceCents
        })}</div>
      </section>

      <div class="report-two">
        <section>
          <h2>Onde o dinheiro foi</h2>
          <div class="report-chart">${buildDonutChart({
            fixedCents: story.groups.find(group => group.key === 'fixed')?.cents ?? 0,
            variableCents: story.groups.find(group => group.key === 'variable')?.cents ?? 0,
            additionalCents: story.groups.find(group => group.key === 'additional')?.cents ?? 0
          }).chart}</div>
        </section>
        <section>
          <h2>Bloco a bloco</h2>
          <table class="report-table">
            <tbody>${groupRows}</tbody>
            <tfoot><tr><td>Saldo</td><td class="num">${money(story.balanceCents)}</td><td class="num">${story.incomeCents ? `${(story.balanceCents / story.incomeCents * 100).toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% das receitas` : '—'}</td></tr></tfoot>
          </table>
        </section>
      </div>

      <section>
        <h2>O que mais pesou<span>Os maiores gastos do mês, sem os itens A definir.</span></h2>
        ${topRows
          ? `<table class="report-table"><thead><tr><th>Item</th><th>Bloco</th><th class="num">Valor</th></tr></thead><tbody>${topRows}</tbody></table>`
          : '<p class="report-pending">Nenhuma despesa foi informada neste mês.</p>'}
      </section>

      ${pending}

      <footer class="report-footer">
        Gerado pelo Casa em Dia a partir dos valores informados no controle mensal. Itens A definir não entram nos totais.
      </footer>
    </article>`;
}

async function exportMonthReport() {
  const button = $('export-pdf');
  const reportButton = $('export-report');
  if (button.disabled || !state.membership) return;
  if (!state.closedMonths.has(state.monthKey)) {
    toast('Feche o mês para gerar o relatório em PDF.', true);
    return;
  }

  const sheet = $('report-sheet');
  const previousMode = state.analyticsMode;
  const originalTitle = document.title;
  let fallbackTimer;
  const cleanup = () => {
    window.removeEventListener('afterprint', cleanup);
    window.clearTimeout(fallbackTimer);
    document.body.classList.remove('print-report');
    document.title = originalTitle;
    sheet.hidden = true;
    sheet.replaceChildren();
    button.disabled = false;
    if (reportButton) reportButton.disabled = false;
    state.analyticsMode = previousMode;
    renderAnalytics();
  };

  button.disabled = true;
  if (reportButton) reportButton.disabled = true;
  state.analyticsMode = 'month';
  try {
    const loaded = await loadAnalyticsData();
    if (!loaded) {
      cleanup();
      toast('Não foi possível preparar o relatório. Confira a conexão e tente novamente.', true);
      return;
    }
    const story = reportMonthStory();
    sheet.innerHTML = buildMonthReportHtml(story);
    sheet.hidden = false;
    document.title = `Casa-em-Dia-${story.label.replace(/\s+/g, '-')}`;
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    document.body.classList.add('print-report');
    window.addEventListener('afterprint', cleanup, { once: true });
    fallbackTimer = window.setTimeout(cleanup, 60_000);
    window.print();
  } catch (error) {
    console.error('Could not export the Casa em Dia month report:', error);
    cleanup();
    toast('Não foi possível abrir a impressão do relatório neste dispositivo.', true);
  }
}

function buildGroup(group) {
  const items = monthItems(group.key);
  const total = totalOf(group.key);
  const income = incomeTotal();
  const pending = items.filter(item => item.amount_cents == null).length;
  const paid = group.type === 'expense' ? items.filter(item => item.is_paid).length : 0;
  const share = group.key === 'income'
    ? ''
    : `<span class="share">${percentOf(total, income)} da receita</span>`;
  const pendingNote = pending
    ? `<span class="pending-note">${pending} a definir</span>`
    : '';
  const paidNote = paid
    ? `<span class="paid-note">${paid}/${items.length} pagos</span>`
    : '';

  const rows = items.length
    ? items.map(buildRow).join('')
    : '<p class="empty">Nenhum item neste bloco.</p>';

  const formHidden = state.openAddGroup === group.key ? '' : 'hidden';

  return `
    <section class="group" data-group="${group.key}">
      <div class="group-head">
      <div class="group-title"><span aria-hidden="true">${group.icon}</span>${group.label}${pendingNote}${paidNote}</div>
        <div class="group-total">${money(total)}${share}</div>
      </div>
      <div class="rows" data-group="${group.key}">${rows}</div>
      <form class="add-form" data-group="${group.key}" ${formHidden}>
        <input name="name" placeholder="Nome do item" maxlength="120" autocomplete="off" required aria-label="Nome do item">
        <input name="value" inputmode="decimal" placeholder="Valor ou A definir" autocomplete="off" aria-label="Valor do item; deixe vazio para A definir">
        <button type="submit">OK</button>
        <label class="series"><input name="pending" type="checkbox"> A definir depois</label>
        <label class="series"><input name="repeat" type="checkbox"> Repetir todo mês</label>
        <label class="series" data-option="variable" hidden><input name="variable" type="checkbox"> Valor varia a cada mês</label>
        <label class="series" data-option="ends" hidden>Repetir até (opcional) <input name="ends-month" type="month"></label>
      </form>
      <button class="add-toggle" type="button" data-act="add-toggle" data-group="${group.key}">＋ ${group.addLabel}</button>
    </section>`;
}

function buildRow(item) {
  const template = item.recurring_item_id ? state.recurring.get(item.recurring_item_id) : null;
  const repeats = Boolean(template?.active)
    && (!template.starts_month || template.starts_month <= state.monthKey)
    && (!template.ends_month || template.ends_month >= state.monthKey);
  const tag = repeats ? '<span class="tag" title="Repete todo mês">↻</span>' : '';
  const value = item.amount_cents == null
    ? '<button class="row-value pending" data-act="value" type="button" title="Toque para definir o valor">A definir</button>'
    : `<button class="row-value" data-act="value" type="button" title="Toque para editar">${money(item.amount_cents)}</button>`;
  const paid = item.transaction_type === 'expense'
    ? `<button class="row-paid ${item.is_paid ? 'is-paid' : ''}" data-act="toggle-paid" type="button" aria-pressed="${item.is_paid ? 'true' : 'false'}" aria-label="${item.is_paid ? 'Desmarcar' : 'Marcar'} ${esc(item.item_name)} como paga" title="${item.is_paid ? 'Desmarcar como paga' : 'Marcar como paga'}">${item.is_paid ? '✓' : '○'}</button>`
    : '';

  return `
    <div class="row" data-id="${item.id}">
      <button class="row-name" data-act="rename" type="button" title="Toque para renomear">${esc(item.item_name)}${tag}</button>
      <div class="value-wrap">${value}</div>
      ${paid}
      <button class="row-del" data-act="delete" type="button" aria-label="Excluir ${esc(item.item_name)}">×</button>
    </div>`;
}

async function togglePaid(item) {
  const nextPaid = !item.is_paid;
  const { error } = await sb.rpc('toggle_monthly_control_item_paid', {
    target_item_id: item.id,
    target_paid: nextPaid
  });

  if (error) {
    console.error('Could not update monthly item payment status:', error.message);
    toast('Não foi possível atualizar o lembrete de pagamento.', true);
    return;
  }

  toast(nextPaid ? 'Conta marcada como paga.' : 'Conta marcada como pendente.');
  await loadMonth();
}

/* ---------------- Folha de edição ---------------- */

let sheetTarget = null;

function findItem(id) {
  return state.items.find(item => item.id === id) || null;
}

function offerSeriesUpdate(item) {
  const template = item.recurring_item_id ? state.recurring.get(item.recurring_item_id) : null;
  const behavior = item.transaction_type === 'income'
    ? item.income_behavior ?? template?.amount_behavior
    : template?.amount_behavior;
  return Boolean(template?.active) && behavior !== 'variable';
}

function openItemSheet(item, mode = 'value') {
  const isValue = mode === 'value';
  sheetTarget = { item, mode };
  const group = GROUPS.find(entry => entry.key === item.control_group);

  $('value-kicker').textContent = isValue
    ? `${group?.label ?? 'Item'} · valor do mês`
    : `${group?.label ?? 'Item'} · nome`;
  $('value-title').textContent = item.item_name;
  $('value-label').textContent = isValue ? 'Valor' : 'Nome do item';

  const dialog = $('value-dialog');
  dialog.classList.toggle('is-name', !isValue);

  const input = $('value-input');
  input.setAttribute('inputmode', isValue ? 'decimal' : 'text');
  input.setAttribute('maxlength', isValue ? '20' : '120');
  input.value = isValue ? centsInputValue(item.amount_cents) : item.item_name;
  input.placeholder = isValue ? 'A definir' : 'Nome do item';

  const seriesWrap = $('value-series-wrap');
  seriesWrap.hidden = !isValue || !offerSeriesUpdate(item);
  $('value-series').checked = !seriesWrap.hidden;
  $('value-pending').hidden = !isValue;

  const hint = $('value-hint');
  hint.textContent = isValue && item.amount_cents == null
    ? 'Este item está sem valor. Digite um valor ou mantenha A definir.'
    : '';
  hint.classList.remove('error');

  dialog.hidden = false;
  dialog.style.paddingBottom = '';
  syncSheetViewport();
  window.requestAnimationFrame(() => {
    input.focus();
    if (input.value) input.select();
    input.scrollIntoView({ block: 'center' });
  });
}

function closeItemSheet() {
  const dialog = $('value-dialog');
  dialog.hidden = true;
  dialog.classList.remove('is-name');
  dialog.style.paddingBottom = '';
  sheetTarget = null;
  $('value-input').blur();
}

// No iPhone o teclado cobre a tela sem redimensionar o layout: sobe a folha
// junto com o teclado usando a altura visível real.
function syncSheetViewport() {
  const dialog = $('value-dialog');
  const viewport = window.visualViewport;
  if (!viewport || dialog.hidden) return;
  const covered = Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop);
  dialog.style.paddingBottom = covered ? `${covered}px` : '';
}

window.visualViewport?.addEventListener('resize', syncSheetViewport);
window.visualViewport?.addEventListener('scroll', syncSheetViewport);

function sheetMessage(message) {
  const hint = $('value-hint');
  hint.textContent = message;
  hint.classList.add('error');
  $('value-input').focus();
}

function handleSheetSubmit(event) {
  event.preventDefault();
  if (!sheetTarget) return;
  const { item, mode } = sheetTarget;
  const raw = $('value-input').value.trim();

  if (mode === 'rename') {
    if (!raw) {
      sheetMessage('Digite um nome para o item.');
      return;
    }
    closeItemSheet();
    void renameItem(item, raw);
    return;
  }

  const cents = raw ? parseCents(raw) : null;
  if (raw && cents == null) {
    sheetMessage('Digite um valor válido, como 1.234,56.');
    return;
  }
  if ($('value-series').checked && cents === 0) {
    sheetMessage('Um valor fixo precisa ser maior que zero.');
    return;
  }
  const applyToSeries = $('value-series').checked;
  closeItemSheet();
  void saveValue(item, cents, applyToSeries);
}

$('value-form').addEventListener('submit', handleSheetSubmit);
$('value-cancel').addEventListener('click', closeItemSheet);
$('value-pending').addEventListener('click', () => {
  if (!sheetTarget) return;
  const { item } = sheetTarget;
  closeItemSheet();
  void saveValue(item, null, false);
});
$('value-dialog').addEventListener('click', event => {
  if (event.target === $('value-dialog')) closeItemSheet();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !$('value-dialog').hidden) closeItemSheet();
});

async function saveValue(item, cents, applyToSeries) {
  if (applyToSeries && cents === 0) {
    toast('Um valor fixo precisa ser maior que zero.', true);
    return;
  }

  const { error } = await sb.from('monthly_control_items')
    .update({ amount_cents: cents })
    .eq('id', item.id)
    .eq('household_id', state.membership.household_id);

  if (error) {
    toast('Não foi possível salvar o valor.', true);
    return;
  }

  if (cents == null) {
    toast('Valor marcado como A definir neste mês.');
    await loadMonth();
    return;
  }

  if (applyToSeries && item.recurring_item_id) {
    const { error: templateError } = await sb.from('recurring_items')
      .update({ amount_cents: cents })
      .eq('id', item.recurring_item_id)
      .eq('household_id', state.membership.household_id);

    if (templateError) {
      toast('Valor salvo só neste mês; não consegui atualizar os próximos.', true);
    } else {
      const cached = state.recurring.get(item.recurring_item_id);
      if (cached) cached.amount_cents = cents;

      const { error: futureError } = await sb.from('monthly_control_items')
        .update({ amount_cents: cents })
        .eq('household_id', state.membership.household_id)
        .eq('recurring_item_id', item.recurring_item_id)
        .gte('month_start', state.monthKey);

      if (futureError) {
        console.error('Could not update future recurring monthly items:', futureError.message);
        toast('Valor salvo neste mês, mas não foi possível atualizar os próximos.', true);
      } else {
        toast('Valor salvo neste mês e nos próximos.');
      }
    }
  } else {
    toast('Valor salvo.');
  }

  await loadMonth();
}

async function renameItem(item, name) {
  const trimmed = name.trim();
  if (!trimmed || trimmed === item.item_name) {
    render();
    return;
  }

  // O modelo alimenta os próximos meses; os meses passados ficam intactos.
  if (item.recurring_item_id) {
    const { error: templateError } = await sb.from('recurring_items')
      .update({ title: trimmed })
      .eq('id', item.recurring_item_id)
      .eq('household_id', state.membership.household_id);

    if (templateError) {
      toast(templateError.code === '23505'
        ? 'Já existe um item com esse nome neste bloco.'
        : 'Não foi possível renomear.', true);
      render();
      return;
    }
    const cached = state.recurring.get(item.recurring_item_id);
    if (cached) cached.title = trimmed;
  }

  const { error } = await sb.from('monthly_control_items')
    .update({ item_name: trimmed })
    .eq('id', item.id)
    .eq('household_id', state.membership.household_id);

  if (error) {
    toast(error.code === '23505'
      ? 'Já existe um item com esse nome neste bloco.'
      : 'Não foi possível renomear.', true);
    render();
    return;
  }

  if (item.recurring_item_id) {
    // Meses já fechados ficam como foram fechados: o nome novo vale daqui para frente.
    const { error: seriesError } = await sb.from('monthly_control_items')
      .update({ item_name: trimmed })
      .eq('household_id', state.membership.household_id)
      .eq('recurring_item_id', item.recurring_item_id)
      .neq('id', item.id)
      .gte('month_start', state.monthKey);
    if (seriesError) {
      console.error('Could not rename other months in the recurring series:', seriesError.message);
      toast('Nome atualizado neste mês, mas não foi possível atualizar outros meses.', true);
      await loadMonth();
      return;
    }
  }

  toast('Item renomeado.');
  await loadMonth();
}

async function addItem(groupKey, name, cents, repeat = {}) {
  const group = GROUPS.find(entry => entry.key === groupKey);
  const householdId = state.membership.household_id;
  const { data: existingRows, error: existingError } = await sb.from('monthly_control_items')
    .select('id, item_name, is_skipped')
    .eq('household_id', householdId)
    .eq('month_start', state.monthKey)
    .eq('transaction_type', group.type)
    .eq('control_group', groupKey)
    .order('created_at', { ascending: true });
  if (existingError) {
    console.error('Could not check for an existing monthly item:', existingError.message);
    toast('Não foi possível conferir se este item já existe.', true);
    return false;
  }

  const normalizedName = name.trim().toLocaleLowerCase('pt-BR');
  const existing = existingRows?.find(row =>
    row.item_name.trim().toLocaleLowerCase('pt-BR') === normalizedName);
  if (existing && !existing.is_skipped) {
    toast('Já existe um item com esse nome neste bloco.', true);
    return false;
  }

  if (repeat.enabled) {
    const budgetGroup = groupKey === 'income'
      ? null
      : groupKey === 'fixed' ? 'fixed' : groupKey === 'additional' ? 'emergency' : 'variable';
    const amountBehavior = repeat.variable ? 'variable' : 'fixed';
    const { data: template, error: templateError } = await sb.from('recurring_items')
      .insert({
        household_id: householdId,
        created_by: state.user.id,
        title: name,
        transaction_type: group.type,
        category: 'Outros',
        subcategory: group.type === 'income' ? 'Outras receitas' : 'Outras despesas',
        budget_group: budgetGroup,
        amount_cents: repeat.variable ? null : cents,
        amount_behavior: amountBehavior,
        frequency: 'monthly',
        month_of_year: null,
        day_of_month: 1,
        starts_month: state.monthKey,
        ends_month: repeat.endsMonth || null,
        active: true
      })
      .select('id')
      .single();

    if (templateError || !template) {
      console.error('Could not create recurring item:', templateError?.message ?? 'No recurring item returned.');
      toast(templateError?.code === '23505'
        ? 'Já existe uma repetição ativa com esse nome neste bloco.'
        : 'Não foi possível criar a repetição.', true);
      return false;
    }

    const row = {
      item_name: name,
      transaction_type: group.type,
      control_group: groupKey,
      amount_cents: repeat.variable ? null : cents,
      income_behavior: group.type === 'income' ? amountBehavior : null,
      recurring_item_id: template.id,
      is_skipped: false,
      updated_at: new Date().toISOString()
    };
    const result = existing
      ? await sb.from('monthly_control_items').update(row)
          .eq('id', existing.id).eq('household_id', householdId)
      : await sb.from('monthly_control_items').insert({
          ...row,
          household_id: householdId,
          month_start: state.monthKey,
          created_by: state.user.id
        });

    if (result.error) {
      console.error('Could not add the first month of a recurring item:', result.error.message);
      const { error: cleanupError } = await sb.from('recurring_items').delete()
        .eq('id', template.id).eq('household_id', householdId);
      if (cleanupError) {
        console.error('Could not roll back recurring item after monthly insert failed:', cleanupError.message);
        toast('A repetição foi criada, mas o item deste mês falhou. Atualize o mês e confira a lista.', true);
      } else {
        toast('Não foi possível adicionar o item recorrente. Tente novamente.', true);
      }
      return false;
    }

    await loadRecurring();
  } else {
    const row = {
      item_name: name,
      amount_cents: cents,
      recurring_item_id: null,
      income_behavior: null,
      is_skipped: false,
      updated_at: new Date().toISOString()
    };
    const result = existing
      ? await sb.from('monthly_control_items').update(row)
          .eq('id', existing.id).eq('household_id', householdId)
      : await sb.from('monthly_control_items').insert({
          ...row,
          household_id: householdId,
          month_start: state.monthKey,
          transaction_type: group.type,
          control_group: groupKey,
          created_by: state.user.id
        });
    if (result.error) {
      console.error('Could not add monthly control item:', result.error.message);
      toast(result.error.code === '23505'
        ? 'Já existe um item com esse nome neste bloco.'
        : 'Não foi possível adicionar o item.', true);
      return false;
    }
  }

  toast('Item adicionado.');
  return true;
}

async function deleteItem(item, alsoFuture) {
  if (alsoFuture && item.recurring_item_id) {
    const { error } = await sb.from('recurring_items')
      .update({ active: false })
      .eq('id', item.recurring_item_id)
      .eq('household_id', state.membership.household_id);
    if (error) {
      toast('Não foi possível encerrar a repetição.', true);
      return;
    }
    const cached = state.recurring.get(item.recurring_item_id);
    if (cached) cached.active = false;

    const { error: futureError } = await sb.from('monthly_control_items')
      .delete()
      .eq('household_id', state.membership.household_id)
      .eq('recurring_item_id', item.recurring_item_id)
      .gt('month_start', state.monthKey);
    if (futureError) {
      console.error('Could not remove future recurring monthly items:', futureError.message);
      const { error: restoreError } = await sb.from('recurring_items')
        .update({ active: true })
        .eq('id', item.recurring_item_id)
        .eq('household_id', state.membership.household_id);
      if (restoreError) {
        console.error('Could not restore recurring item after cleanup failed:', restoreError.message);
        toast('Não foi possível concluir a exclusão; confira a repetição e os meses futuros.', true);
      } else {
        if (cached) cached.active = true;
        toast('Não foi possível concluir a exclusão. A repetição foi mantida.', true);
      }
      return;
    }
  }

  const query = item.recurring_item_id || alsoFuture
    ? sb.from('monthly_control_items').update({ is_skipped: true }).eq('id', item.id)
        .eq('household_id', state.membership.household_id)
    : sb.from('monthly_control_items').delete().eq('id', item.id)
        .eq('household_id', state.membership.household_id);

  const { error } = await query;
  if (error) {
    toast('Não foi possível excluir o item.', true);
    return;
  }
  toast('Item excluído.');
  await loadMonth();
}

function askDelete(item) {
  const template = item.recurring_item_id ? state.recurring.get(item.recurring_item_id) : null;
  const repeats = Boolean(template?.active);

  if (repeats) {
    openModal({
      title: `Excluir “${item.item_name}”?`,
      text: 'Este item é um modelo que se repete todo mês. Escolha se ele volta no próximo mês ou desaparece de vez.',
      actions: [
        { label: 'Excluir só deste mês', primary: true, onClick: () => deleteItem(item, false) },
        { label: 'Excluir deste mês e dos próximos', danger: true, onClick: () => deleteItem(item, true) },
        { label: 'Cancelar', ghost: true }
      ]
    });
    return;
  }

  openModal({
    title: `Excluir “${item.item_name}”?`,
    text: `Ele sai apenas de ${monthLabel(state.monthKey)}. Os meses já fechados continuam como estão.`,
    actions: [
      { label: 'Excluir', danger: true, onClick: () => deleteItem(item, false) },
      { label: 'Cancelar', ghost: true }
    ]
  });
}

/* ---------------- Fechar mês / copiar ---------------- */

function rowKey(groupKey, name) {
  return `${groupKey}|${String(name).trim().toLocaleLowerCase('pt-BR')}`;
}

async function copyItemsInto(targetKey) {
  const householdId = state.membership.household_id;
  const sourceKey = shiftMonth(targetKey, -1);

  const { data: source, error: sourceError } = await sb
    .from('monthly_control_items')
    .select('item_name, transaction_type, control_group, amount_cents, recurring_item_id, is_skipped')
    .eq('household_id', householdId)
    .eq('month_start', sourceKey)
    .eq('is_skipped', false);

  if (sourceError) {
    console.error('Could not read the previous month:', sourceError.message);
    toast('Não foi possível ler o mês anterior.', true);
    return null;
  }
  if (!source?.length) return 0;

  if (targetKey >= currentMonthKey()) {
    const { error } = await sb.rpc('ensure_monthly_control_items', { target_month_start: targetKey });
    if (error) {
      console.error('Could not prepare recurring items in the target month:', error.message);
      toast('Não foi possível preparar os itens que se repetem no mês de destino.', true);
      return null;
    }
  }

  const { data: target, error: targetError } = await sb
    .from('monthly_control_items')
    .select('item_name, control_group, recurring_item_id')
    .eq('household_id', householdId)
    .eq('month_start', targetKey);
  if (targetError) {
    console.error('Could not check the target month before copying:', targetError.message);
    toast('Não foi possível conferir o mês de destino.', true);
    return null;
  }

  const existingNames = new Set((target || []).map(row => rowKey(row.control_group, row.item_name)));
  const rows = source
    .filter(row => carriesIntoNextMonth(row.control_group))
    .filter(row => !existingNames.has(rowKey(row.control_group, row.item_name)))
    .filter(row => !row.recurring_item_id || targetKey < currentMonthKey())
    .map(row => ({
      household_id: householdId,
      month_start: targetKey,
      item_name: row.item_name,
      transaction_type: row.transaction_type,
      control_group: row.control_group,
      amount_cents: carriedAmountCents(row.control_group, row.amount_cents, targetKey),
      created_by: state.user.id
    }));

  if (!rows.length) return 0;

  const { error } = await sb.from('monthly_control_items').insert(rows);
  if (error) {
    console.error('Could not copy monthly control items:', error.message);
    toast('Não foi possível copiar os itens do mês anterior.', true);
    return null;
  }
  return rows.length;
}

async function closeMonth() {
  if (state.busy) return;
  const target = shiftMonth(state.monthKey, 1);

  openModal({
    title: `Fechar ${monthLabel(state.monthKey)}?`,
    text: `Receitas e gastos fixos vão para ${monthLabel(target)} com os valores preenchidos. Os gastos variáveis começam como A definir e os gastos adicionais ficam só em ${monthLabel(state.monthKey)}.`,
    actions: [
      {
        label: `Abrir ${monthLabel(target)}`,
        primary: true,
        onClick: async () => {
          state.busy = true;
          try {
            const closingKey = state.monthKey;
            const copied = await copyItemsInto(target);
            if (copied === null) return;
            await markMonthClosed(closingKey);
            state.monthKey = target;
            persistMonthKey();
            state.openAddGroup = null;
            await loadMonth();
            toast(copied
              ? `${copied} ${copied === 1 ? 'item copiado' : 'itens copiados'} para ${monthLabel(target)}.`
              : `Mês aberto. Nada novo para copiar de ${monthLabel(shiftMonth(target, -1))}.`);
          } finally {
            state.busy = false;
          }
        }
      },
      { label: 'Cancelar', ghost: true }
    ]
  });
}

async function copyFromPrevious() {
  if (state.busy) return;
  state.busy = true;
  try {
    const copied = await copyItemsInto(state.monthKey);
    if (copied === null) return;
    await loadMonth();
    toast(copied
      ? `${copied} ${copied === 1 ? 'item copiado' : 'itens copiados'} do mês anterior.`
      : 'Não havia itens novos para copiar do mês anterior.', !copied);
  } finally {
    state.busy = false;
  }
}

/* ---------------- Lembretes por push ---------------- */

const pushSupported = typeof window !== 'undefined'
  && 'serviceWorker' in navigator
  && 'PushManager' in window
  && 'Notification' in window;

function urlBase64ToUint8Array(base64String) {
  const padded = (base64String + '='.repeat((4 - base64String.length % 4) % 4))
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const raw = window.atob(padded);
  const bytes = new Uint8Array(raw.length);
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes;
}

function reminderMessage() {
  if (!pushSupported) {
    return 'Este navegador não envia notificações. No iPhone, instale o app na tela de início (iOS 16.4 ou mais recente).';
  }
  if (Notification.permission === 'denied') {
    return 'As notificações estão bloqueadas. Libere nas configurações do navegador para este site.';
  }
  if (state.reminders.enabled) {
    return 'Ativados. Você recebe no máximo um lembrete por dia, em horários variados.';
  }
  return 'Ative para receber lembretes leves de vez em quando.';
}

function renderReminders() {
  const card = $('reminder-card');
  if (!card) return;
  $('reminder-status').textContent = reminderMessage();
  const toggle = $('reminder-toggle');
  toggle.textContent = state.reminders.enabled ? 'Desativar' : 'Ativar';
  toggle.className = state.reminders.enabled ? 'soft' : 'primary';
  toggle.disabled = !pushSupported || Notification.permission === 'denied';
  $('reminder-name-wrap').hidden = !state.reminders.enabled;
  $('reminder-name').value = state.reminders.name || '';
}

async function removeSubscription(subscription) {
  if (!subscription) return;
  const { error } = await sb.from('push_subscriptions').delete()
    .eq('endpoint', subscription.endpoint)
    .eq('user_id', state.user.id);
  if (error) console.error('Could not remove push subscription:', error.message);
}

async function saveReminderPreference(patch) {
  const { error } = await sb.from('reminder_preferences').upsert({
    user_id: state.user.id,
    ...patch,
    updated_at: new Date().toISOString()
  }, { onConflict: 'user_id' });
  if (error) {
    console.error('Could not save reminder settings:', error.message);
    toast('Não foi possível salvar o lembrete.', true);
    return false;
  }
  return true;
}

async function loadReminders() {
  const card = $('reminder-card');
  if (!card) return;
  if (!state.user || !state.membership) {
    card.hidden = true;
    return;
  }

  let enabled = false;
  let name = '';
  try {
    const registration = pushSupported ? await navigator.serviceWorker.getRegistration() : null;
    const subscription = registration ? await registration.pushManager.getSubscription() : null;
    enabled = Boolean(subscription);

    const { data } = await sb.from('reminder_preferences')
      .select('display_name, reminders_enabled')
      .eq('user_id', state.user.id)
      .maybeSingle();
    name = data?.display_name ?? '';
    if (data && data.reminders_enabled === false) {
      if (subscription) {
        await subscription.unsubscribe();
        await removeSubscription(subscription);
      }
      enabled = false;
    }
  } catch (error) {
    console.error('Could not read reminder settings:', error);
  }

  state.reminders = { enabled, name, supported: pushSupported };
  card.hidden = false;
  renderReminders();
}

async function enableReminders() {
  if (!pushSupported) {
    toast('Este navegador não envia notificações. No iPhone, instale o app na tela de início.', true);
    return;
  }
  if (!cfg.vapidPublicKey) {
    toast('Os lembretes ainda não estão configurados neste app.', true);
    return;
  }

  $('reminder-toggle').disabled = true;
  try {
    let permission = Notification.permission;
    if (permission === 'default') permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      toast('Permissão de notificações não concedida. Dá para liberar depois nas configurações do navegador.', true);
      return;
    }

    const registration = await navigator.serviceWorker.ready;
    const existing = await registration.pushManager.getSubscription();
    const subscription = existing ?? await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(cfg.vapidPublicKey)
    });
    const json = subscription.toJSON();

    const { error } = await sb.from('push_subscriptions').upsert({
      user_id: state.user.id,
      household_id: state.membership.household_id,
      endpoint: json.endpoint,
      p256dh: json.keys?.p256dh,
      auth: json.keys?.auth,
      user_agent: navigator.userAgent.slice(0, 220),
      updated_at: new Date().toISOString()
    }, { onConflict: 'endpoint' });
    if (error) {
      console.error('Could not save push subscription:', error.message);
      toast('Não foi possível ativar os lembretes. Tente novamente.', true);
      return;
    }

    await saveReminderPreference({ reminders_enabled: true });
    state.reminders.enabled = true;
    toast('Lembretes ativados.');
  } catch (error) {
    console.error('Could not enable reminders:', error);
    toast('Não foi possível ativar os lembretes neste dispositivo.', true);
  } finally {
    renderReminders();
  }
}

async function disableReminders() {
  $('reminder-toggle').disabled = true;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = registration ? await registration.pushManager.getSubscription() : null;
    if (subscription) await subscription.unsubscribe();
    await removeSubscription(subscription);
    await saveReminderPreference({ reminders_enabled: false });
    state.reminders.enabled = false;
    toast('Lembretes desativados.');
  } catch (error) {
    console.error('Could not disable reminders:', error);
    toast('Não foi possível desativar os lembretes agora.', true);
  } finally {
    renderReminders();
  }
}

$('reminder-toggle').addEventListener('click', () => {
  void (state.reminders.enabled ? disableReminders() : enableReminders());
});

$('reminder-name').addEventListener('change', async event => {
  const name = event.target.value.trim().slice(0, 40);
  state.reminders.name = name;
  const saved = await saveReminderPreference({ display_name: name || null });
  if (saved && name) toast(`Pronto, vou te chamar de ${name}.`);
});

/* ---------------- Eventos da tela ---------------- */
$('tab-month').addEventListener('click', () => {
  setActiveView('month', false);
});

$('tab-analytics').addEventListener('click', () => {
  void setActiveView('analytics');
});

$('analysis-mode').addEventListener('change', event => {
  state.analyticsMode = event.target.value;
  const year = state.monthKey.slice(0, 4);
  if (state.analyticsMode === 'year') {
    state.analyticsYear = Number(year);
  } else if (state.analyticsMode === 'range') {
    state.analyticsStart = `${year}-01-01`;
    state.analyticsEnd = state.monthKey;
  }
  renderAnalytics();
  void loadAnalyticsData();
});

$('analysis-month').addEventListener('change', async event => {
  try {
    state.monthKey = inputMonthKey(event.target.value);
    persistMonthKey();
    state.openAddGroup = null;
    await loadMonth();
  } catch (error) {
    console.error('Could not select the analytics month:', error);
    toast('Não foi possível abrir esse mês. Confira o valor e tente novamente.', true);
  }
});

$('analysis-year').addEventListener('change', event => {
  state.analyticsYear = event.target.value;
  void loadAnalyticsData();
});

$('analysis-start').addEventListener('change', event => {
  state.analyticsStart = event.target.value ? `${event.target.value}-01` : '';
  void loadAnalyticsData();
});

$('analysis-end').addEventListener('change', event => {
  state.analyticsEnd = event.target.value ? `${event.target.value}-01` : '';
  void loadAnalyticsData();
});

$('export-pdf').addEventListener('click', exportPdf);
$('export-report').addEventListener('click', exportMonthReport);

$('prev-month').addEventListener('click', async () => {
  if (state.busy) return;
  state.busy = true;
  try {
    state.monthKey = shiftMonth(state.monthKey, -1);
    persistMonthKey();
    state.openAddGroup = null;
    await loadMonth();
  } finally {
    state.busy = false;
  }
});

$('next-month').addEventListener('click', async () => {
  if (state.busy) return;
  state.busy = true;
  try {
    state.monthKey = shiftMonth(state.monthKey, 1);
    persistMonthKey();
    state.openAddGroup = null;
    await loadMonth();
  } finally {
    state.busy = false;
  }
});

$('close-month').addEventListener('click', closeMonth);
$('copy-previous').addEventListener('click', copyFromPrevious);

groupsEl.addEventListener('click', event => {
  const action = event.target.closest('[data-act]');
  if (!action) return;
  const act = action.dataset.act;

  if (act === 'add-toggle') {
    const groupKey = action.dataset.group;
    const form = groupsEl.querySelector(`.add-form[data-group="${groupKey}"]`);
    const willOpen = form.hidden;
    groupsEl.querySelectorAll('.add-form').forEach(other => { other.hidden = true; });
    form.hidden = !willOpen;
    state.openAddGroup = willOpen ? groupKey : null;
    if (willOpen) form.querySelector('[name="name"]').focus();
    return;
  }

  const row = action.closest('.row');
  const item = row ? findItem(row.dataset.id) : null;
  if (!item) return;

  if (act === 'value') {
    openItemSheet(item, 'value');
  } else if (act === 'rename') {
    openItemSheet(item, 'rename');
  } else if (act === 'toggle-paid') {
    void togglePaid(item);
  } else if (act === 'delete') {
    askDelete(item);
  }
});

groupsEl.addEventListener('change', event => {
  const form = event.target.closest('.add-form');
  if (!form) return;
  if (event.target.name === 'pending') {
    const pending = event.target.checked;
    const valueInput = form.querySelector('[name="value"]');
    valueInput.disabled = pending;
    valueInput.value = '';
    if (pending) valueInput.placeholder = 'A definir';
    else valueInput.placeholder = 'Valor ou A definir';
    return;
  }
  if (event.target.name === 'repeat') {
    const enabled = event.target.checked;
    form.querySelector('[data-option="variable"]').hidden = !enabled;
    form.querySelector('[data-option="ends"]').hidden = !enabled;
    if (!enabled) {
      form.querySelector('[name="variable"]').checked = false;
      form.querySelector('[name="ends-month"]').value = '';
    }
  }
});

groupsEl.addEventListener('submit', async event => {
  const form = event.target.closest('.add-form');
  if (!form) return;
  event.preventDefault();

  const groupKey = form.dataset.group;
  const name = form.querySelector('[name="name"]').value.trim();
  const pending = form.querySelector('[name="pending"]').checked;
  const rawAmount = pending ? '' : form.querySelector('[name="value"]').value.trim();
  const cents = pending ? null : parseCents(rawAmount);
  const repeat = form.querySelector('[name="repeat"]').checked;
  const variable = repeat && (form.querySelector('[name="variable"]').checked || pending);
  const rawEnd = repeat ? form.querySelector('[name="ends-month"]').value : '';
  const endsMonth = rawEnd ? `${rawEnd}-01` : null;

  if (!name) {
    toast('Digite o nome do item.', true);
    form.querySelector('[name="name"]').focus();
    return;
  }
  if (!pending && rawAmount && cents == null) {
    toast('Digite um valor válido, como 1.234,56.', true);
    form.querySelector('[name="value"]').focus();
    return;
  }
  if (repeat && !variable && cents == null) {
    toast('Para repetir sem um valor definido, marque “A definir depois”.', true);
    form.querySelector('[name="value"]').focus();
    return;
  }
  if (repeat && !variable && cents === 0) {
    toast('Uma repetição com valor fixo precisa ser maior que zero.', true);
    form.querySelector('[name="value"]').focus();
    return;
  }
  if (endsMonth && endsMonth < state.monthKey) {
    toast('O término precisa ser igual ou posterior ao mês selecionado.', true);
    form.querySelector('[name="ends-month"]').focus();
    return;
  }

  const submitButton = form.querySelector('button[type="submit"]');
  submitButton.disabled = true;
  const added = await addItem(groupKey, name, cents, { enabled: repeat, variable, endsMonth });
  submitButton.disabled = false;
  if (!added) return;

  state.openAddGroup = groupKey;
  await loadMonth();

  const fresh = groupsEl.querySelector(`.add-form[data-group="${groupKey}"]`);
  if (fresh) {
    fresh.hidden = false;
    fresh.querySelector('[name="name"]').focus();
  }
});

/* ---------------- Início ---------------- */

if ('serviceWorker' in navigator) {
  let hasReloadedForUpdate = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hasReloadedForUpdate && navigator.serviceWorker.controller) {
      hasReloadedForUpdate = true;
      window.location.reload();
    }
  });
  navigator.serviceWorker.register('./service-worker.js', { updateViaCache: 'none' }).then(registration => {
    void registration.update();
  }).catch(error => {
    console.error('Could not register the Casa em Dia service worker:', error);
    toast('Não foi possível ativar o modo de acesso rápido do app.');
  });
}

boot().catch(error => {
  console.error(error);
  authMessage('Não foi possível abrir o app. Atualize a página e tente novamente.', true);
});
