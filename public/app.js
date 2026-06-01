'use strict';

/* ============================================================
   JSv6 Vaulting Branded — Client app
   ─────────────────────────────────────────────────────────────
   • Carga el SDK v6 con el client_token devuelto por
     POST /api/vault/client-token (OAuth + target_customer_id).
   • Inicializa createPayPalSavePaymentSession con
     paymentFlow:"VAULT_WITHOUT_PAYMENT" para tokenizar la cuenta
     PayPal del usuario sin tomar pago.
   • Cobra con un token guardado vía single-step capture
     (POST /v2/checkout/orders con payment_source.token).
   • Renderiza un panel de logs colapsable con request/response
     enmascarados (los primeros 5 chars + "*" para info sensible).
   • client_secret jamás sale del servidor.
   ============================================================ */

// ─────────────────────────────────────────────────────────────
// CONFIGURACIÓN
// ─────────────────────────────────────────────────────────────

const DEFAULT_CUSTOMER_ID = 'testcustomer-2026';

// Fraudnet: identificador "s" enviado a PayPal Risk con formato:
//   <MERCHANT_SHORT_NAME>_<MERCHANT_ID>_<PRODUCT>
// Ejemplo final: "PYPL_SCNFPFK46FW9L_VAULT"
const MERCHANT_SHORT_NAME = 'PYPL';
const FRAUDNET_PRODUCT    = 'VAULT';
const FRAUDNET_FNCLS      = 'fnparams-dede7cc5-15fd-4c75-a9f4-36c430ee3a99';
const FRAUDNET_LIB_URL    = 'https://c.paypal.com/da/r/fb.js';
const FRAUDNET_CONFIG_SCRIPT_ID = 'paypal-fraudnet-config';
const FRAUDNET_LIB_SCRIPT_ID    = 'paypal-fraudnet-lib';

const BUYER = {
  email_address: 'jdoe@paypal.com',
  phone_number: { national_number: '5546786845' },
  name: { given_name: 'John', surname: 'Doe' },
  address: {
    address_line_1: 'Mariano Escobedo 476',
    address_line_2: 'piso 14',
    admin_area_2: 'Miguel Hidalgo',
    admin_area_1: 'CMX',
    postal_code: '11590',
    country_code: 'MX'
  }
};

let PAYPAL_CONFIG = {
  sandbox: { clientId: '', apiBase: 'https://api-m.sandbox.paypal.com', sdkUrl: 'https://www.sandbox.paypal.com/web-sdk/v6/core' },
  live:    { clientId: '', apiBase: 'https://api-m.paypal.com',         sdkUrl: 'https://www.paypal.com/web-sdk/v6/core' }
};

// ─────────────────────────────────────────────────────────────
// ESTADO GLOBAL
// ─────────────────────────────────────────────────────────────

const state = {
  cmid: '',
  fraudnetCmid: '',
  customerId: DEFAULT_CUSTOMER_ID,
  currentRequestId: '',
  sdkScriptId: 'paypal-jsv6-script',
  sdkLoadedUrl: null,
  sdkLoadGeneration: 0,
  sdkInstance: null,
  paymentMethods: null,
  saveSession: null,
  savedTokens: [],
  // IDs de tokens que el usuario acaba de borrar — se filtran del GET de
  // PayPal mientras propaga (similar a la lógica optimista del POST).
  deletedTokenIds: new Set(),
  // activeCardId: elemento visual actualmente seleccionado en la UI. Puede ser un
  // token id real, ADD_NEW_TOKEN_ID, o vacío. Se persiste entre re-renders
  // para preservar la selección del usuario.
  activeCardId: '',
  selectedTokenId: '',
  selectedInstallment: null,
  // Cache de la última respuesta de /v1/credit/calculated-financing-options
  // para el token seleccionado. Se usa cuando el usuario cambia de idioma
  // para re-poblar el <select> de installments sin re-pegarle al endpoint
  // — applyTranslations() solo refresca elementos con data-i18n, y las
  // <option> que populateInstallmentsSelect inyecta dinámicamente no lo
  // tienen, así que sin este cache se quedaban en el lang anterior.
  lastFinancingOptions: null,
  isResetting: false
};

// ─────────────────────────────────────────────────────────────
// HELPERS BÁSICOS
// ─────────────────────────────────────────────────────────────

const $ = (selector) => document.querySelector(selector);

function getEnvName() {
  const checked = document.querySelector('input[name="paypal-env"]:checked');
  return checked && checked.value === 'live' ? 'live' : 'sandbox';
}
function getEnvConfig() { return PAYPAL_CONFIG[getEnvName()]; }

function getCurrency() {
  const checked = document.querySelector('input[name="currency"]:checked');
  return (checked && checked.value === 'USD') ? 'USD' : 'MXN';
}

function getLocale() { return getCurrency() === 'USD' ? 'en-US' : 'es-MX'; }

function getNegativeTestMode() {
  const checked = document.querySelector('input[name="neg-test"]:checked');
  const v = checked && checked.value;
  return v === 'INSTRUMENT_DECLINED' || v === 'TRANSACTION_REFUSED' ? v : 'none';
}

function getAmount() {
  const raw = Number($('#amount').value);
  return Number.isFinite(raw) && raw > 0 ? raw.toFixed(2) : '1.00';
}

function getCustomerId() { return state.customerId || DEFAULT_CUSTOMER_ID; }

function formatMoney(value, currencyCode) {
  currencyCode = currencyCode || getCurrency();
  const n = Number(value);
  const formatted = Number.isFinite(n)
    ? n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : String(value || '0.00');
  return `$${formatted} ${currencyCode}`;
}

function showNotification(message, type = 'info') {
  const node = $('#notification');
  node.textContent = message;
  node.className = `notice ${type} show`;
}
function hideNotification() {
  const node = $('#notification');
  node.className = 'notice';
  node.textContent = '';
}

function setLoading(isLoading) {
  $('#loader').classList.toggle('show', isLoading);
  const payBtn = $('#saved-token-pay-button');
  if (payBtn) {
    payBtn.disabled = isLoading;
    payBtn.textContent = isLoading ? t('processing') : t('pay_with_saved');
  }
}

// ─────────────────────────────────────────────────────────────
// PERSISTENCIA DE ENV / CURRENCY (localStorage)
// ─────────────────────────────────────────────────────────────
// El env switch fuerza un full reload (por el problema del CustomElement
// Registry del SDK v6). Sin persistir el radio en localStorage volvería
// siempre a Sandbox. Mismo patrón de persistencia usado por este demo.

// ─────────────────────────────────────────────────────────────
// i18n — Internacionalización (EN / ES)
// ─────────────────────────────────────────────────────────────
//
// Diccionario de strings de UI. La regla seguida (a petición del owner):
//   • TRADUCEN: labels visibles, botones, hints, headings, aria-labels,
//     títulos, placeholders, notificaciones, mensajes de error.
//   • NO TRADUCEN (se mantienen idénticos en ambos idiomas):
//       - Brand: PayPal, JSv6, Vault, Vaulting Branded
//       - Nombres de ambientes: Sandbox, Live
//       - Nombres de APIs y campos JSON: Client ID, Client Secret,
//         Merchant ID, Customer ID, client_secret, .env, ENV
//       - Codes de mock / errores: INSTRUMENT_DECLINED, TRANSACTION_REFUSED,
//         Issuer, Risk
//       - Abreviaciones: SDK, CREDS, CMID, AMT, MXN, USD, EN, ES
//
// El idioma se persiste en localStorage 'jsv6-vault-lang'. Default 'es'.
// El switch es instantáneo (sin reload de página) — solo aplica al texto.

const I18N = {
  en: {
    // ── Header ─────────────────────────────────
    header_subtitle:           'Save PayPal · Single-step capture · Vault',
    nav_jsv6_sdk:              'JSv6 SDK',
    nav_vault:                 'Vault',
    nav_installments:          'Installments',
    nav_single_capture:        'Single capture',

    // ── Env bar ────────────────────────────────
    env_currency_label:        'Currency',
    env_neg_test_label:        'Neg Test',
    env_neg_no:                'NO',
    env_neg_issuer:            'Issuer',
    env_neg_risk:              'Risk',
    env_amt_label:             'AMT',                            // sufijo dinámico: AMT MXN / AMT USD
    btn_reset:                 'Reset',
    aria_open_menu:            'Open settings menu',

    // ── Payment panel ──────────────────────────
    panel_paypal_payment:      'PayPal payment',
    saved_accounts_heading:    'Saved PayPal accounts',
    add_or_change:             'Add or change PayPal account',
    installments_label:        'Installments',
    installments_default:      'Select an account to see options',
    installments_loading:      'Loading options...',
    installments_none:         'No financing options available',
    single_payment:            'Single payment',
    months_interest_free:      '{n} months interest-free',
    monthly_x_n:               '{amount} × {n}',
    pay_with_saved:            'Pay with saved PayPal account',
    processing:                'Processing...',

    // ── Summary box ────────────────────────────
    summary_plan:              'Selected plan',
    summary_monthly:           'Installment monthly',
    summary_total:             'Final total',

    // ── Result card ────────────────────────────
    result_completed:          'Payment completed',
    result_stopped:            'Payment declined',
    result_status:             'Status',
    result_order:              'Order',
    result_capture:            'Capture',
    result_total:              'Total',
    result_plan:               'Plan',
    result_monthly:            'Monthly',
    result_paypal_account:     'PayPal account',
    result_corr_id:            'Corr ID',
    result_name:               'Name',
    result_details:            'Details',
    err_payment_status:        'Payment {status}',
    err_capture_status:        'Capture {status}',
    err_transaction_failed:    'Transaction could not be completed.',

    // ── Logs panel ─────────────────────────────
    logs_title:                'API / Client logs',
    logs_clear:                'Clear',
    logs_empty_line1:          'PayPal API + JSv6 SDK events will appear here.',
    logs_empty_line2:          'Click each entry to expand request and response.',

    // ── CREDS modal ────────────────────────────
    creds_title:               'PayPal credentials',
    creds_hint:                'Values are saved in the server .env. The client_secret stays server-side.',
    creds_close_aria:          'Close',
    creds_show_secret_aria:    'Show or hide secret',
    creds_show_sandbox_aria:   'Show or hide sandbox client secret',
    creds_show_live_aria:      'Show or hide live client secret',
    btn_cancel:                'Cancel',
    btn_save:                  'Save',
    creds_saving:              'Saving...',
    creds_saved_reload:        'Saved. Reloading...',
    creds_load_error:          'Could not load credentials: {msg}',
    creds_save_error:          'Could not save: {msg}',

    // ── Notificaciones / mensajes runtime ──────
    notif_env_switching:       'Switching environment — reloading…',
    notif_flow_restarted:      'Flow restarted with the selected configuration.',
    notif_init_error:          'Could not initialize the demo: {msg}. Check server logs and .env values.',
    notif_select_account:      'Select a saved PayPal account.',
    notif_payment_success:     'Payment captured successfully.',
    notif_payment_error:       'Error processing payment: {msg}',
    notif_paypal_saved:        'PayPal account saved',
    notif_paypal_saved_email:  'PayPal account saved: {email}',
    notif_paypal_save_error:   'Could not save PayPal account: {msg}',
    notif_vault_cancelled:     'Vaulting cancelled by user.',
    notif_vault_error:         'Vault error: {msg}',
    notif_paypal_removed:      'PayPal account removed from Vault.',
    notif_delete_error:        'Could not delete: {msg}',
    notif_token_auto_removed:  'The PayPal account was automatically removed from Vault because the payment failed. Please add it again to retry.',
    notif_sdk_not_eligible:    'PayPal is not eligible for vaulting in this environment.',
    notif_sdk_no_save_session: 'SDK does not expose createPayPalSavePaymentSession.',
    notif_installments_warn:   'Could not load installments: {msg}',
    delete_paypal_aria:        'Delete saved PayPal account',
    confirm_delete_paypal:     'Delete this saved PayPal account?'
  },

  es: {
    // ── Header ─────────────────────────────────
    header_subtitle:           'Guardar PayPal · Captura en un paso · Vault',
    nav_jsv6_sdk:              'SDK JSv6',
    nav_vault:                 'Vault',
    nav_installments:          'Meses sin intereses',
    nav_single_capture:        'Captura única',

    // ── Env bar ────────────────────────────────
    env_currency_label:        'Divisa',
    env_neg_test_label:        'Prueba neg.',
    env_neg_no:                'NO',
    env_neg_issuer:            'Issuer',
    env_neg_risk:              'Risk',
    env_amt_label:             'MONTO',
    btn_reset:                 'Reiniciar',
    aria_open_menu:            'Abrir menú de configuración',

    // ── Payment panel ──────────────────────────
    panel_paypal_payment:      'Pago con PayPal',
    saved_accounts_heading:    'Cuentas PayPal guardadas',
    add_or_change:             'Agregar o cambiar cuenta PayPal',
    installments_label:        'Pagos a meses',
    installments_default:      'Selecciona una cuenta para ver opciones',
    installments_loading:      'Cargando opciones...',
    installments_none:         'No hay opciones de financiamiento',
    single_payment:            'Pago único',
    months_interest_free:      '{n} meses sin intereses',
    monthly_x_n:               '{amount} × {n}',
    pay_with_saved:            'Pagar con cuenta PayPal guardada',
    processing:                'Procesando...',

    // ── Summary box ────────────────────────────
    summary_plan:              'Plan seleccionado',
    summary_monthly:           'Pago mensual',
    summary_total:             'Total final',

    // ── Result card ────────────────────────────
    result_completed:          'Pago completado',
    result_stopped:            'Pago declinado',
    result_status:             'Estado',
    result_order:              'Orden',
    result_capture:            'Captura',
    result_total:              'Total',
    result_plan:               'Plan',
    result_monthly:            'Pago mensual',
    result_paypal_account:     'Cuenta PayPal',
    result_corr_id:            'ID de correlación',
    result_name:               'Nombre',
    result_details:            'Detalles',
    err_payment_status:        'Pago {status}',
    err_capture_status:        'Captura {status}',
    err_transaction_failed:    'No se pudo completar la transacción.',

    // ── Logs panel ─────────────────────────────
    logs_title:                'Logs del API / Cliente',
    logs_clear:                'Limpiar',
    logs_empty_line1:          'Los eventos del API de PayPal y del SDK JSv6 aparecerán aquí.',
    logs_empty_line2:          'Haz click en cada entrada para expandir la solicitud y la respuesta.',

    // ── CREDS modal ────────────────────────────
    creds_title:               'Credenciales de PayPal',
    creds_hint:                'Los valores se guardan en el .env del servidor. El client_secret permanece en el servidor.',
    creds_close_aria:          'Cerrar',
    creds_show_secret_aria:    'Mostrar u ocultar secreto',
    creds_show_sandbox_aria:   'Mostrar u ocultar el client secret de sandbox',
    creds_show_live_aria:      'Mostrar u ocultar el client secret de live',
    btn_cancel:                'Cancelar',
    btn_save:                  'Guardar',
    creds_saving:              'Guardando...',
    creds_saved_reload:        'Guardado. Recargando...',
    creds_load_error:          'No se pudieron cargar las credenciales: {msg}',
    creds_save_error:          'No se pudo guardar: {msg}',

    // ── Notificaciones / mensajes runtime ──────
    notif_env_switching:       'Cambiando entorno — recargando…',
    notif_flow_restarted:      'Flujo reiniciado con la configuración seleccionada.',
    notif_init_error:          'No se pudo inicializar la demo: {msg}. Revisa los logs del server y los valores del .env.',
    notif_select_account:      'Selecciona una cuenta PayPal guardada.',
    notif_payment_success:     'Pago capturado correctamente.',
    notif_payment_error:       'Error procesando el pago: {msg}',
    notif_paypal_saved:        'Cuenta PayPal guardada',
    notif_paypal_saved_email:  'Cuenta PayPal guardada: {email}',
    notif_paypal_save_error:   'No se pudo guardar la cuenta PayPal: {msg}',
    notif_vault_cancelled:     'Tokenización cancelada por el usuario.',
    notif_vault_error:         'Error de Vault: {msg}',
    notif_paypal_removed:      'Cuenta PayPal eliminada del Vault.',
    notif_delete_error:        'No se pudo eliminar: {msg}',
    notif_token_auto_removed:  'La cuenta PayPal se eliminó automáticamente del Vault porque el pago falló. Agrégala de nuevo para reintentar.',
    notif_sdk_not_eligible:    'PayPal no es elegible para vaulting en este entorno.',
    notif_sdk_no_save_session: 'El SDK no expone createPayPalSavePaymentSession.',
    notif_installments_warn:   'No se pudieron cargar los pagos a plazos: {msg}',
    delete_paypal_aria:        'Eliminar cuenta PayPal guardada',
    confirm_delete_paypal:     '¿Eliminar esta cuenta PayPal guardada?'
  }
};

/**
 * Lenguaje actual. Lectura barata: se hace de localStorage la primera vez
 * y luego se cachea en memoria. setCurrentLang() la actualiza.
 */
let CURRENT_LANG = (function () {
  try {
    const saved = localStorage.getItem('jsv6-vault-lang');
    if (saved === 'en' || saved === 'es') return saved;
  } catch (_) {}
  return 'es';  // default
})();

/**
 * Devuelve el lenguaje activo: 'en' | 'es'
 */
function getCurrentLang() { return CURRENT_LANG; }

/**
 * Cambia el lenguaje activo, lo persiste, y re-aplica todas las traducciones
 * a la UI. Sin reload de página — el efecto es instantáneo.
 */
function setCurrentLang(lang) {
  if (lang !== 'en' && lang !== 'es') return;
  CURRENT_LANG = lang;
  try { localStorage.setItem('jsv6-vault-lang', lang); } catch (_) {}
  document.documentElement.lang = lang;
  applyTranslations();
  // Re-pintar cuentas PayPal guardadas: el item "Add or change" + el tooltip/aria
  // del botón basurita los inyecta renderSavedTokens() con strings
  // traducidos por t() — applyTranslations() no los toca porque no tienen
  // data-i18n (se generan dinámicamente al render).
  if (state.savedTokens.length || state.activeCardId) {
    renderSavedTokens();
  }
  // Re-poblar el dropdown de installments con el cache local: las <option>
  // que populateInstallmentsSelect inyecta dinámicamente tampoco tienen
  // data-i18n. Usamos state.lastFinancingOptions para no re-pegar al
  // endpoint /v1/credit/calculated-financing-options.
  if (state.selectedTokenId && state.lastFinancingOptions) {
    populateInstallmentsSelect($('#saved-token-installments-select'), state.lastFinancingOptions);
  }
  // El payment summary depende de t('single_payment') y t('months_interest_free')
  // — recalcularlo con el installment actual.
  updatePaymentSummary(readInstallmentFromSelect($('#saved-token-installments-select')));
}

/**
 * Traduce una clave al lenguaje activo. Soporta interpolación de placeholders
 * con la sintaxis `{name}`.
 *
 * Ejemplos:
 *   t('btn_save')                                  → "Guardar" (en es)
 *   t('months_interest_free', { n: 6 })            → "6 meses sin intereses"
 *   t('creds_load_error', { msg: 'HTTP 500' })     → "No se pudieron cargar las credenciales: HTTP 500"
 *
 * Si la key no existe en el lang activo, intenta con 'en'. Si tampoco,
 * devuelve la key cruda — eso facilita detectar traducciones faltantes
 * sin romper el UI.
 */
function t(key, params) {
  const table = I18N[CURRENT_LANG] || I18N.en;
  let str = table[key];
  if (str == null) str = I18N.en[key];
  if (str == null) return key;
  if (params) {
    str = str.replace(/\{(\w+)\}/g, (_, name) => (params[name] != null ? String(params[name]) : ''));
  }
  return str;
}

/**
 * Aplica las traducciones al DOM. Recorre todos los elementos con atributo
 * `data-i18n="<key>"` y reemplaza su `textContent`. Adicionalmente:
 *   • `data-i18n-aria-label="<key>"`  → el atributo aria-label
 *   • `data-i18n-title="<key>"`       → el atributo title
 *   • `data-i18n-placeholder="<key>"` → el atributo placeholder
 *
 * Esto permite cambiar el lenguaje sin reload — solo se reemplaza el texto.
 */
function applyTranslations() {
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.setAttribute('title', t(el.dataset.i18nTitle));
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  });
  // Refrescar el sufijo de divisa del label AMT (depende de currency también)
  updateAmtLabel();
}

function restoreEnvSelection() {
  try {
    const saved = localStorage.getItem('jsv6-vault-env');
    if (saved === 'live' || saved === 'sandbox') {
      const radio = document.querySelector(`input[name="paypal-env"][value="${saved}"]`);
      if (radio) radio.checked = true;
    }
  } catch (_) {}
  try {
    const savedCurrency = localStorage.getItem('jsv6-vault-currency');
    if (savedCurrency === 'USD' || savedCurrency === 'MXN') {
      const radio = document.querySelector(`input[name="currency"][value="${savedCurrency}"]`);
      if (radio) radio.checked = true;
    }
  } catch (_) {}
  // Restaurar selección de idioma (default 'es' definido en CURRENT_LANG).
  const langRadio = document.querySelector(`input[name="lang"][value="${CURRENT_LANG}"]`);
  if (langRadio) langRadio.checked = true;
  updateEnvHint();
}

/**
 * Genera un CMID (PayPal-Client-Metadata-Id) único de 32 caracteres
 * alfanuméricos (hex, sin guiones).
 *
 * El CMID identifica una "sesión de checkout" del comprador en PayPal
 * Risk. Se usa como:
 *   • Header HTTP `PayPal-Client-Metadata-Id` en POST /v2/checkout/orders
 *     y POST /v2/checkout/orders/{id}/capture.
 *   • Path param en PUT /v1/risk/transaction-contexts/{merchantId}/{cmid}
 *     (STC). Aquí va en la URL, NO como header.
 *   • Campo `f` en el JSON de configuración de Fraudnet (fb.js).
 *
 * Se regenera por transacción exitosa para que cada cobro tenga su propia
 * sesión Risk independiente.
 */
function generateCMID() {
  // Web Crypto API disponible en todos los navegadores modernos. Removemos
  // los guiones para que el valor quepa en 32 chars [a-zA-Z0-9] que es el
  // formato que valida isValidCMID() del servidor.
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID().replace(/-/g, '');
  // Fallback (Math.random no es criptográficamente seguro pero sirve para demos).
  return 'xxxxxxxxxxxx4xxxyxxxxxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.random() * 16 | 0;
    return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
  });
}

/**
 * Genera un UUID v4 para `PayPal-Request-Id` (idempotencia).
 *
 * REGLA DE PAYPAL: el mismo RequestId debe re-enviarse en reintentos de
 * la MISMA transacción para que PayPal no procese duplicados. Si una orden
 * se crea con RequestId X, y la respuesta no llegó al cliente, podemos
 * reintentar con X y PayPal devolverá la orden ya creada sin cobrar dos
 * veces. RequestIds distintos = transacciones distintas.
 */
function generateRequestId() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/**
 * Inicia una nueva transacción: genera un fresh RequestId y lo guarda en
 * el state para que reintentos lo reusen.
 */
function startTransactionRequest() {
  state.currentRequestId = generateRequestId();
  return state.currentRequestId;
}

function updateEnvHint() {
  document.getElementById('env-bar').classList.toggle('is-live', getEnvName() === 'live');
}

function updateAmtLabel() {
  // El label del campo AMT lleva sufijo dinámico con la divisa actual.
  // En 'en' queda "AMT MXN" / "AMT USD"; en 'es' queda "MONTO MXN" / "MONTO USD".
  // Identificamos el field por su id (#amt-label).
  const amtLabel = document.querySelector('#amt-label');
  if (amtLabel) amtLabel.textContent = `${t('env_amt_label')} ${getCurrency()}`;
  document.documentElement.lang = CURRENT_LANG;
}

// ─────────────────────────────────────────────────────────────
// MASKING + ESCAPE + JSON HIGHLIGHT
// ─────────────────────────────────────────────────────────────

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeHtmlForJson(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function syntaxHighlightJson(value) {
  const json = typeof value === 'string'
    ? value
    : JSON.stringify(value ?? {}, null, 2);
  return escapeHtmlForJson(json).replace(
    /("(?:\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
    (match) => {
      let cls = 'json-number';
      if (/^"/.test(match)) cls = /:\s*$/.test(match) ? 'json-key' : 'json-string';
      else if (/^(?:true|false)$/.test(match)) cls = 'json-boolean';
      else if (/^null$/.test(match)) cls = 'json-null';
      return `<span class="${cls}">${match}</span>`;
    }
  );
}

/**
 * Enmascara un string preservando los primeros 5 chars y reemplazando el
 * resto con asteriscos. Se mantiene la LONGITUD original — útil para que
 * el merchant pueda confirmar "sí, este es el access_token que esperaba"
 * sin exponerlo en el panel de logs.
 *
 * Ejemplo: "A21AABCDEFG..." (con 80 chars) → "A21AA" + 75 asteriscos.
 */
function maskString(v) {
  if (typeof v !== 'string') return v;
  if (v.length <= 5) return v + '*'.repeat(Math.max(0, 5 - v.length));
  return v.slice(0, 5) + '*'.repeat(v.length - 5);
}

/**
 * Lista de keys cuyo valor SIEMPRE se enmascara antes de mostrarse en el
 * panel de logs. El masking pasa por:
 *   • access_token / refresh_token / id_token / client_token (OAuth)
 *   • client_secret (no debería salir nunca, pero defensa en profundidad)
 *   • Authorization header (Bearer / Basic — los enmascara con prefijo)
 *   • nonce / app_id (info propietaria de PayPal)
 *
 * El servidor también hace este masking por su cuenta (server.js), así
 * que esto es doble red de seguridad: si el server cambia de versión y
 * deja pasar un token sin enmascarar, el cliente lo enmascara antes de
 * pintar.
 */
const SENSITIVE_KEYS = new Set([
  'access_token', 'refresh_token', 'id_token', 'client_token',
  'client_secret', 'clientSecret',
  'authorization', 'Authorization',
  'nonce', 'app_id', 'appId'
]);

/**
 * Recorre recursivamente un objeto/array y enmascara cualquier valor cuya
 * clave esté en SENSITIVE_KEYS. La estructura del objeto se preserva
 * completa (claves, longitudes, types) — solo se sanitizan strings.
 *
 * El header `Authorization` recibe trato especial: si trae "Bearer XYZ"
 * o "Basic XYZ", se conserva el prefijo y solo se enmascara el valor.
 */
function maskSecrets(input) {
  if (Array.isArray(input)) return input.map(maskSecrets);
  if (input && typeof input === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(input)) {
      const lower = k.toLowerCase();
      if (lower === 'authorization' && typeof v === 'string') {
        const m = v.match(/^(Bearer|Basic)\s+(.+)$/i);
        out[k] = m ? `${m[1]} ${maskString(m[2])}` : maskString(v);
      } else if (SENSITIVE_KEYS.has(k) || SENSITIVE_KEYS.has(lower)) {
        out[k] = typeof v === 'string' ? maskString(v) : maskSecrets(v);
      } else {
        out[k] = maskSecrets(v);
      }
    }
    return out;
  }
  return input;
}

// ─────────────────────────────────────────────────────────────
// LOGGING — entradas colapsables del demo
// ─────────────────────────────────────────────────────────────

function methodClass(method) {
  const m = String(method || '').toLowerCase();
  if (m === 'sdk') return 'sdk';
  if (m === 'script') return 'script';
  return ['get', 'post', 'put', 'delete'].includes(m) ? m : '';
}

function addLog({ method, endpoint, request, response, status, error }) {
  const stream = $('#log-stream');
  const empty = stream.querySelector('.empty-logs');
  if (empty) empty.remove();

  const code = status || (error ? 'ERR' : '...');
  let statusClass = 'pending';
  if (typeof status === 'number') statusClass = `s${String(status)[0]}`;
  else if (status === 'PASS' || status === 'OK') statusClass = 's2';
  else if (status === 'BLOCKED' || status === 'WARN') statusClass = 'warn';
  else if (status === 'ERROR' || status === 'FAIL') statusClass = 's4';
  const ts = new Date().toLocaleTimeString('en-US');

  const entry = document.createElement('article');
  entry.className = 'log-entry';
  entry.innerHTML = `
    <div class="log-head" role="button" tabindex="0" aria-expanded="false">
      <span class="toggle-arrow" aria-hidden="true">
        <svg width="10" height="10" viewBox="0 0 10 10" xmlns="http://www.w3.org/2000/svg">
          <path d="M3 1l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
      </span>
      <span class="method ${methodClass(method)}">${escapeHtml(method)}</span>
      <span class="endpoint" title="${escapeHtml(endpoint)}">${escapeHtml(endpoint)}</span>
      <span class="status ${statusClass}">${escapeHtml(String(code))}</span>
      <button class="log-copy" type="button" title="Copy log entry" aria-label="Copy log entry">
        <svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
          <path fill="currentColor" d="M10 1H4a2 2 0 0 0-2 2v8h2V3h6V1zm3 3H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2V6a2 2 0 0 0-2-2zm0 10H7V6h6v8z"/>
        </svg>
      </button>
    </div>
    <div class="log-body">
      <div class="log-section">
        <h4>Request <span class="ts">${ts}</span></h4>
        <div class="log-url"><span class="log-url-method ${methodClass(method)}">${escapeHtml(method)}</span><span class="log-url-text">${escapeHtml(endpoint)}</span></div>
        <pre>${syntaxHighlightJson(maskSecrets(request))}</pre>
      </div>
      <div class="log-section">
        <h4>${error ? 'Error' : 'Response'}</h4>
        <pre>${syntaxHighlightJson(error ? { message: error.message || String(error) } : maskSecrets(response))}</pre>
      </div>
    </div>
  `;

  const head = entry.querySelector('.log-head');
  const toggleOpen = () => {
    const isOpen = entry.classList.toggle('is-open');
    head.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  };
  head.addEventListener('click', toggleOpen);
  head.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleOpen(); }
  });

  const copyBtn = entry.querySelector('.log-copy');
  copyBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const text = formatLogForCopy({ method, endpoint, status: code, request, response, error, ts });
    const onDone = () => {
      copyBtn.classList.add('copied');
      setTimeout(() => copyBtn.classList.remove('copied'), 1200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(onDone).catch(() => {});
    } else {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); onDone(); } catch (_) {}
      ta.remove();
    }
  });

  stream.appendChild(entry);
  stream.scrollTop = stream.scrollHeight;
}

function formatLogForCopy({ method, endpoint, status, request, response, error, ts }) {
  const lines = [];
  lines.push(`${method} ${endpoint}`);
  lines.push(`Status: ${status}`);
  lines.push(`Time: ${ts}`);
  lines.push('');
  lines.push('Request:');
  lines.push(JSON.stringify(maskSecrets(request), null, 2));
  lines.push('');
  if (error) {
    lines.push('Error:');
    lines.push(JSON.stringify({ message: error.message || String(error) }, null, 2));
  } else {
    lines.push('Response:');
    lines.push(JSON.stringify(maskSecrets(response), null, 2));
  }
  return lines.join('\n');
}

function clearLogs() {
  $('#log-stream').innerHTML = `
    <div class="empty-logs">
      PayPal API + JSv6 SDK events will appear here.<br>
      Click each entry to expand request and response.
    </div>`;
}

function logSdkEvent(label, payload, sdkStatus) {
  let logEndpoint = label;
  let logResponse;
  let logStatus = sdkStatus;
  let body = null;

  if (payload && typeof payload === 'object' && payload.data && typeof payload.data === 'object') {
    logEndpoint = payload.data.url || label;
    logResponse = payload.data.body || payload.data;
    if (typeof payload.data.status === 'number') logStatus = payload.data.status;
    body = payload.data.body || null;
  } else if (payload && typeof payload === 'object') {
    logResponse = {
      name: payload.name,
      message: payload.message,
      details: payload.details,
      debug_id: payload.debug_id,
      vaultSetupToken: payload.vaultSetupToken
    };
    body = {
      name: payload.name,
      message: payload.message,
      details: payload.details,
      debug_id: payload.debug_id
    };
  } else {
    logResponse = { message: String(payload) };
  }

  addLog({
    method: 'SDK',
    endpoint: logEndpoint,
    request: { flow: 'vault-branded' },
    response: logResponse,
    status: logStatus
  });
  return body;
}

// ─────────────────────────────────────────────────────────────
// FRAUDNET — lazy, solo cuando se va a pagar con un token
// ─────────────────────────────────────────────────────────────

/**
 * Inyecta los dos <script> de Fraudnet en la página: un <script type="application/json">
 * con la config { f: <cmid>, s: <merchant_short_name_<mid>_<product>> }, y luego
 * el library fb.js que lee esa config y comienza a recolectar señales de riesgo
 * (huella del dispositivo, comportamiento, etc.) en el background.
 *
 * Política:
 *   • Lazy load: solo se carga la primera vez que el comprador inicia un pago
 *     con un token guardado. Durante la tokenización NO se necesita (el SDK
 *     v6 maneja su propio Risk en el popup).
 *   • Idempotente respecto a CMID: si el CMID ya está cargado, no hacemos
 *     nada. Si cambió (ej. tras una transacción exitosa), reemplazamos
 *     ambos scripts para sincronizar la sesión Fraudnet con el nuevo CMID.
 *
 * El identificador `s` sigue la convención de PayPal Risk:
 *     <MERCHANT_SHORT_NAME>_<MERCHANT_ID>_<PRODUCT>
 *   En nuestro caso → "PYPL_<MID>_VAULT".
 */
function loadFraudnet(cmid) {
  if (!cmid) return;
  if (state.fraudnetCmid === cmid) {
    // Fraudnet ya está cargado con este CMID. NO re-inyectamos porque el
    // CMID conceptualmente es "una sesión de checkout" para PayPal Risk —
    // múltiples intentos dentro de la misma sesión deben compartirlo.
    // Logueamos una entrada CACHED para que el merchant vea que Fraudnet
    // sigue activo (con el mismo cmid) aunque no se re-inyecte el script.
    addLog({
      method: 'SCRIPT',
      endpoint: FRAUDNET_LIB_URL,
      request: { cached: true, cmid },
      response: { reusing: true, reason: 'Same checkout session — CMID unchanged. fb.js still running in background.' },
      status: 'OK'
    });
    return;
  }

  const cfg = getEnvConfig();
  // Necesitamos merchantId del .env. Como /api/config no lo expone (es público),
  // usamos el customerId+env hash como fallback de "s" — pero idealmente se debería
  // exponer merchantId desde el server. Aquí mantenemos la convención del plan §11.2.
  // Para mantenerlo correcto, leemos merchantId mediante /api/credentials una vez.
  const merchantHint = cfg?.merchantId || 'UNKNOWN';

  const oldConfig = document.getElementById(FRAUDNET_CONFIG_SCRIPT_ID);
  if (oldConfig) oldConfig.remove();
  const oldLib = document.getElementById(FRAUDNET_LIB_SCRIPT_ID);
  if (oldLib) oldLib.remove();

  const sValue = `${MERCHANT_SHORT_NAME}_${merchantHint}_${FRAUDNET_PRODUCT}`;

  const configScript = document.createElement('script');
  configScript.id = FRAUDNET_CONFIG_SCRIPT_ID;
  configScript.type = 'application/json';
  configScript.setAttribute('fncls', FRAUDNET_FNCLS);
  configScript.textContent = JSON.stringify({ f: cmid, s: sValue });
  document.body.appendChild(configScript);

  const libScript = document.createElement('script');
  libScript.id = FRAUDNET_LIB_SCRIPT_ID;
  libScript.type = 'text/javascript';
  libScript.src = FRAUDNET_LIB_URL;
  libScript.async = true;
  document.body.appendChild(libScript);

  state.fraudnetCmid = cmid;

  addLog({
    method: 'SCRIPT',
    endpoint: FRAUDNET_LIB_URL,
    request: { fncls: FRAUDNET_FNCLS, body: { f: cmid, s: sValue } },
    response: { injected: [FRAUDNET_CONFIG_SCRIPT_ID, FRAUDNET_LIB_SCRIPT_ID] },
    status: 'OK'
  });
}

// ─────────────────────────────────────────────────────────────
// PROXY DE LLAMADAS REST AL SERVER
// ─────────────────────────────────────────────────────────────

/**
 * Wrapper genérico para llamadas al backend Express (`/api/*`). Todas las
 * llamadas REST del demo pasan por aquí — nunca hablamos directo con
 * api.paypal.com desde el cliente, todo va por el server (que es quien
 * tiene el `client_secret`).
 *
 * Contrato de respuesta del server (en endpoints que proxean a PayPal):
 *   {
 *     oauthLog?: <entry>,   // log de POST /v1/oauth2/token (si el server lo emitió)
 *     stcLog?:   <entry>,   // log de PUT /v1/risk/transaction-contexts (si aplica)
 *     log:       <entry>,   // log de la llamada principal a PayPal
 *     data?:     <body>,    // el body parseado y enmascarado de la respuesta de PayPal
 *     ...        // campos extra que el endpoint quiera devolver (ej. vaultSetupToken)
 *   }
 *
 * Esta función emite los logs en orden (oauthLog → stcLog → log) y devuelve
 * el JSON completo (NO solo data, para que el caller pueda leer también
 * campos extras como `paymentTokenId`, `vaultSetupToken`, etc).
 *
 * Manejo de errores:
 *   • Network error → log "ERROR" + throw
 *   • HTTP 4xx/5xx con body JSON → throw con error.response y error.status poblados
 *   • HTTP 2xx sin body wrapped → genera un log "best-effort" usando method/path/status
 *
 * @param {string}  method - GET|POST|PUT|DELETE
 * @param {string}  path   - URL local (ej. '/api/orders')
 * @param {Object}  body   - JSON body, opcional
 * @param {{silent?: boolean}} opts - silent=true suprime el log automático
 */
async function callApi(method, path, body, { silent = false } = {}) {
  const fetchOpts = { method, headers: { 'Content-Type': 'application/json' } };
  if (body !== undefined) fetchOpts.body = JSON.stringify(body);

  let resp;
  try {
    resp = await fetch(path, fetchOpts);
  } catch (networkErr) {
    // Network failures NUNCA llegan al panel server-side; las logueamos aquí
    // como ERROR para que el panel del demo refleje la realidad de la conexión.
    addLog({
      method, endpoint: path,
      request: body || {},
      error: networkErr,
      status: 'ERROR'
    });
    throw networkErr;
  }

  let json;
  try { json = await resp.json(); } catch (_) { json = null; }

  if (!silent) {
    // Emitimos logs en orden cronológico: primero el OAuth (si el server hizo
    // un round-trip nuevo a /v1/oauth2/token), luego STC (si aplica), luego
    // la llamada principal. Cada log es una entrada colapsable en el panel.
    if (json?.oauthLog) addLog(json.oauthLog);
    if (json?.stcLog)   addLog(json.stcLog);
    if (json?.log)      addLog(json.log);

    // Defensa: si la response es 2xx pero no trajo log envuelto
    // (p.ej. un 204 No Content sin body — que Express despoja por estándar
    // HTTP — o un endpoint que no usa el contrato { log, oauthLog, data }),
    // igual dejamos una entrada para que la llamada nunca desaparezca del
    // panel. Solo se ejecuta si el server NO emitió su propio log.
    if (resp.ok && !json?.log && !json?.error) {
      addLog({
        method,
        endpoint: path,
        status: resp.status,
        request: body || {},
        response: json || { note: 'empty body (204 No Content)' }
      });
    }
  }

  if (!resp.ok) {
    const msg = json?.error
      || json?.log?.response?.message
      || json?.log?.response?.error_description
      || `HTTP ${resp.status}`;
    const err = new Error(msg);
    err.response = json?.data ?? json;
    err.status = resp.status;
    throw err;
  }

  // Devolvemos el JSON completo del server (incluye campos extra como
  // clientToken, vaultSetupToken, paymentTokens, etc.)
  return json || {};
}

// ─────────────────────────────────────────────────────────────
// /api/config — clientId público, sdkUrl, customerId
// ─────────────────────────────────────────────────────────────

async function loadConfig() {
  const r = await fetch('/api/config');
  if (!r.ok) throw new Error(`Could not load /api/config (HTTP ${r.status})`);
  const cfg = await r.json();
  PAYPAL_CONFIG.sandbox = { ...PAYPAL_CONFIG.sandbox, ...(cfg.sandbox || {}) };
  PAYPAL_CONFIG.live    = { ...PAYPAL_CONFIG.live,    ...(cfg.live    || {}) };
  state.customerId = cfg.customerId || DEFAULT_CUSTOMER_ID;
  return cfg;
}

// Carga /api/credentials para enriquecer PAYPAL_CONFIG con el merchantId
// (que NO se expone en /api/config por ser sensible-ish). Se usa para
// la cadena "s" de Fraudnet y para validar que las creds estén configuradas.
async function loadMerchantIds() {
  try {
    const r = await fetch('/api/credentials');
    if (!r.ok) return;
    const data = await r.json();
    PAYPAL_CONFIG.sandbox.merchantId = data.sandbox?.merchantId || '';
    PAYPAL_CONFIG.live.merchantId    = data.live?.merchantId    || '';
  } catch (_) { /* opcional */ }
}

// ─────────────────────────────────────────────────────────────
// PING OAUTH — opcional, deja un log de OAuth visible
// ─────────────────────────────────────────────────────────────

async function pingAccessToken() {
  try {
    await callApi('POST', '/api/oauth/token', { env: getEnvName() });
  } catch (err) {
    console.warn('[pingAccessToken]', err);
  }
}

// ─────────────────────────────────────────────────────────────
// VAULT — endpoints (proxy al server)
// ─────────────────────────────────────────────────────────────

/**
 * Pide al server un client_token (OAuth con response_type=client_token +
 * target_customer_id). Este es el token con el que el SDK JSv6 se inicializa
 * — lo ATA al customer del merchant antes de cualquier flujo de vault.
 */
async function getClientToken() {
  const data = await callApi('POST', '/api/vault/client-token', { env: getEnvName() });
  if (!data.clientToken) throw new Error('Server did not return a client_token');
  return { clientToken: data.clientToken, customerId: data.customerId };
}

/**
 * Crea un Vault Setup Token (paso 1 del flow de tokenización). Se llama
 * DENTRO del click handler del botón amarillo, SIN await previo a
 * `saveSession.start(...)` — ver comentario de transient activation en
 * `configureVaultButton`.
 */
async function createVaultSetupToken() {
  const data = await callApi('POST', '/api/vault/setup-token', { env: getEnvName() });
  if (!data.vaultSetupToken) throw new Error('Server did not return a vaultSetupToken');
  return data.vaultSetupToken;
}

/**
 * Canjea un Vault Setup Token aprobado por el comprador por un Payment
 * Token persistente (paso 2 del flow). Se llama desde `onApprove` del SDK.
 * El response trae el token completo con email del payer — lo usamos para
 * mostrar la cuenta guardada al instante sin esperar el GET de listado.
 */
async function exchangeSetupTokenForPaymentToken(vaultSetupToken) {
  const data = await callApi('POST', '/api/vault/payment-token', {
    env: getEnvName(),
    vaultSetupToken
  });
  return data;
}

/**
 * Lista los payment tokens del customer (GET /v3/vault/payment-tokens).
 * Aplica DOS filtros sobre la respuesta del server:
 *   1. Solo `payment_source.paypal` (descarta cualquier token que no sea
 *      una cuenta PayPal guardada para este demo).
 *   2. Excluye `state.deletedTokenIds` — IDs que el usuario acaba de borrar
 *      y que PayPal aún no propaga en el GET (delay de varios segundos).
 *
 * También merge-ea con tokens "optimistas" que están en `state.savedTokens`
 * pero aún no aparecen en la respuesta del server (creados recién).
 */
async function listSavedTokens() {
  const customerId = getCustomerId();
  const data = await callApi(
    'GET',
    `/api/vault/payment-tokens?env=${encodeURIComponent(getEnvName())}&customer_id=${encodeURIComponent(customerId)}`
  );
  const serverTokens = Array.isArray(data.paymentTokens) ? data.paymentTokens : [];

  // Este demo es Vaulting Branded — solo cuentas PayPal tokenizadas.
  // Filtramos cualquier otro tipo de token para no contaminar la UI.
  // Adicionalmente: filtramos los IDs que el usuario acaba de borrar y que
  // PayPal aún no ha propagado.
  const paypalOnly = serverTokens.filter(
    (t) => t?.payment_source?.paypal && !state.deletedTokenIds.has(t.id)
  );

  // Merge con tokens optimistas que aún no propagaron al GET de PayPal:
  // si tenemos un token en state que no está en la respuesta del server
  // (y no fue borrado), lo conservamos hasta que el server lo refleje.
  const serverIds = new Set(paypalOnly.map((t) => t.id));
  const optimisticallyAdded = (state.savedTokens || []).filter((t) =>
    t?.payment_source?.paypal
    && !serverIds.has(t.id)
    && !state.deletedTokenIds.has(t.id)
  );

  state.savedTokens = [...optimisticallyAdded, ...paypalOnly];
  return state.savedTokens;
}

async function deleteSavedToken(tokenId) {
  await callApi(
    'DELETE',
    `/api/vault/payment-tokens/${encodeURIComponent(tokenId)}?env=${encodeURIComponent(getEnvName())}`
  );
}

// ─────────────────────────────────────────────────────────────
// FINANCING OPTIONS (MSI regulares)
// ─────────────────────────────────────────────────────────────

function normalizeFinancingOptions(financingOptions) {
  return (financingOptions || [])
    .filter((option) => option.product === 'CARD_ISSUER_INSTALLMENTS')
    .flatMap((option) => option.qualifying_financing_options || []);
}

function makeInstallmentValue(option) {
  return JSON.stringify({
    term: option.credit_financing?.term || 1,
    interval_duration: option.credit_financing?.interval_duration || 'P1M',
    monthly_payment: option.monthly_payment?.value || getAmount(),
    currency_code: option.monthly_payment?.currency_code || getCurrency()
  });
}

function installmentLabel(option) {
  const term = Number(option.credit_financing?.term || 1);
  const monthly = option.monthly_payment?.value || getAmount();
  const currency = option.monthly_payment?.currency_code || getCurrency();
  if (term <= 1) return `${formatMoney(monthly, currency)} · ${t('single_payment')}`;
  return `${formatMoney(monthly, currency)} × ${t('months_interest_free', { n: term })}`;
}

function populateInstallmentsSelect(select, financingOptions) {
  const options = normalizeFinancingOptions(financingOptions);
  select.innerHTML = '';

  const single = document.createElement('option');
  single.value = '';
  single.textContent = t('single_payment');
  select.appendChild(single);

  const realOptions = options.filter((option) => Number(option.credit_financing?.term || 1) > 1);
  if (!realOptions.length) {
    select.disabled = false;
    updatePaymentSummary(null);
    return;
  }
  realOptions.forEach((option) => {
    const node = document.createElement('option');
    node.value = makeInstallmentValue(option);
    node.textContent = installmentLabel(option);
    select.appendChild(node);
  });
  select.disabled = false;
  updatePaymentSummary(null);
}

function readInstallmentFromSelect(select) {
  if (!select || !select.value) return null;
  try { return JSON.parse(select.value); } catch (_) { return null; }
}

function updatePaymentSummary(installment) {
  const amount = Number(getAmount());
  const monthly = Number(installment?.monthly_payment || amount);
  $('#summary-plan').textContent = installment && installment.term > 1
    ? t('months_interest_free', { n: installment.term })
    : t('single_payment');
  $('#summary-fee').textContent = installment && installment.term > 1
    ? `${formatMoney(monthly)} × ${installment.term}`
    : formatMoney(0);
  $('#summary-total').textContent = formatMoney(amount);
}

async function loadSavedTokenFinancingOptions(tokenId) {
  const select = $('#saved-token-installments-select');
  select.disabled = true;
  select.innerHTML = `<option value="">${escapeHtml(t('installments_loading'))}</option>`;

  // Payload simple para MSI regular.
  const payload = {
    financing_country_code: 'MX',
    transaction_amount: { value: getAmount(), currency_code: getCurrency() },
    funding_instrument: {
      type: 'TOKEN',
      token: { type: 'PAYMENT_METHOD_TOKEN', payment_method_token: tokenId }
    }
  };

  try {
    const data = await callApi('POST', '/api/financing-options', { env: getEnvName(), payload });
    const opts = data?.data?.financing_options || [];
    state.lastFinancingOptions = opts;
    populateInstallmentsSelect(select, opts);
  } catch (e) {
    state.lastFinancingOptions = null;
    select.innerHTML = `<option value="">${escapeHtml(t('installments_none'))}</option>`;
    select.disabled = true;
    updatePaymentSummary(null);
  }
}

// ─────────────────────────────────────────────────────────────
// SAVED TOKENS — render
// ─────────────────────────────────────────────────────────────

// Path del PNG oficial (PayPal brand asset). Si no existe, hacemos fallback
// al SVG inline (la <img onerror> reemplaza el src por el SVG inline).
const PAYPAL_MONOGRAM_PNG = '/assets/PayPal-Monogram-FullColor-RGB.png';

// SVG inline de respaldo (doble-PP simplificado). Solo se usa si el PNG
// no está en /public/assets/paypal-monogram.png.
function getPayPalLogoSvgFallback() {
  return `<svg viewBox="0 0 24 24" aria-label="PayPal" class="pp-mini" xmlns="http://www.w3.org/2000/svg">
      <path fill="#003087" d="M5.9 21.5c-.18 0-.32-.14-.32-.31 0-.03 0-.06.01-.09L8 4.55c.05-.32.32-.55.65-.55h6.66c2.06 0 3.55.4 4.28 1.27.43.51.66 1.1.7 1.85.04.78-.13 1.7-.5 2.74-.04.11-.09.21-.14.32 0-.01 0-.01 0 0-.03.62-.16 1.2-.39 1.74-1 2.41-3.04 3.35-5.92 3.35h-1.3c-.46 0-.85.33-.92.78l-.96 6.13c-.05.32-.32.55-.65.55H5.9z"/>
      <path fill="#009cde" d="M20.04 8.18c.04-.26.06-.53.06-.81 0-.13-.01-.27-.02-.4-.04-.74-.27-1.34-.7-1.85-.73-.86-2.22-1.27-4.28-1.27H8.65c-.33 0-.6.23-.65.55L5.58 21.1c-.01.03-.01.06-.01.09 0 .17.14.31.31.31h4.04l1.01-6.47c.07-.45.46-.78.92-.78h1.3c2.88 0 4.92-.94 5.92-3.35.23-.54.36-1.12.39-1.74.06-.34.13-.66.21-.98.13 0 .27-.01.37-.01z"/>
    </svg>`;
}

// Render: <img> con onerror que cae al SVG inline si el PNG falta.
function getPayPalLogoHTML() {
  const fallback = getPayPalLogoSvgFallback()
    .replace(/"/g, '&quot;')   // escape para que viva dentro del onerror=""
    .replace(/\s+/g, ' ')
    .trim();
  return `<img src="${PAYPAL_MONOGRAM_PNG}" class="pp-mini" alt="PayPal"
            onerror="this.outerHTML='${fallback}';">`;
}

// Sentinel para el item "+ Add or change PayPal account"
const ADD_NEW_TOKEN_ID = '__add_new__';

const DELETE_ICON_SVG = `
  <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <path fill="currentColor" d="M9 3a1 1 0 0 0-1 1v1H4a1 1 0 1 0 0 2h1.07l.86 12.04A2 2 0 0 0 7.92 21h8.16a2 2 0 0 0 1.99-1.96L18.93 7H20a1 1 0 1 0 0-2h-4V4a1 1 0 0 0-1-1H9zm1 2h4v0H10zm-2.93 4h9.86l-.84 11.83a1 1 0 0 1-1 1.17H9.92a1 1 0 0 1-1-1.17L7.07 9zM10 11a1 1 0 0 1 1 1v6a1 1 0 1 1-2 0v-6a1 1 0 0 1 1-1zm4 0a1 1 0 0 1 1 1v6a1 1 0 1 1-2 0v-6a1 1 0 0 1 1-1z"/>
  </svg>`;

const CHECK_ICON_SVG = `
  <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <circle cx="12" cy="12" r="10" fill="currentColor"/>
    <path d="M7.5 12.5l3 3 6-6.5" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;

function renderSavedTokens() {
  const section = $('#saved-tokens-section');
  const container = $('#saved-tokens-container');
  container.innerHTML = '';

  // Mostramos la sección siempre que haya algo que renderizar (al menos
  // el item "Add or change"). Solo la ocultamos si no hay tokens guardados
  // — en ese caso el botón JSv6 vive solo en su container, sin lista.
  if (!state.savedTokens.length) {
    section.classList.remove('show');
    $('#saved-token-installments').classList.remove('show');
    $('#saved-token-pay-button').style.display = 'none';
    state.selectedTokenId = '';
    showVaultButton(true);
    return;
  }

  section.classList.add('show');

  // 1) Token cards
  state.savedTokens.forEach((token) => {
    const email = token.payment_source?.paypal?.email_address || '(no email)';
    const card = document.createElement('div');
    card.className = 'token-card';
    card.setAttribute('role', 'radio');
    card.setAttribute('tabindex', '0');
    card.setAttribute('aria-checked', 'false');
    card.dataset.tokenId = token.id;
    card.innerHTML = `
      <div class="token-card-left">
        <span class="brand-tag paypal-tag" aria-hidden="true">${getPayPalLogoHTML()}</span>
        <span class="token-card-email">${escapeHtml(email)}</span>
      </div>
      <div class="token-card-right">
        <span class="token-card-check" aria-hidden="true">${CHECK_ICON_SVG}</span>
        <button class="delete-token" type="button" title="${escapeHtml(t('delete_paypal_aria'))}" aria-label="${escapeHtml(t('delete_paypal_aria'))}">
          ${DELETE_ICON_SVG}
        </button>
      </div>
    `;
    card.querySelector('.delete-token').addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      handleDeleteToken(token.id).catch((error) => showNotification(error.message, 'error'));
    });
    card.addEventListener('click', () => selectTokenCard(token.id));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        selectTokenCard(token.id);
      }
    });
    container.appendChild(card);
  });

  // 2) "Add or change PayPal account" — última card de la lista
  const addCard = document.createElement('div');
  addCard.className = 'token-card add-card';
  addCard.setAttribute('role', 'radio');
  addCard.setAttribute('tabindex', '0');
  addCard.setAttribute('aria-checked', 'false');
  addCard.dataset.tokenId = ADD_NEW_TOKEN_ID;
  addCard.innerHTML = `
    <div class="token-card-left">
      <span class="token-card-add-icon" aria-hidden="true">+</span>
      <span class="token-card-email">${escapeHtml(t('add_or_change'))}</span>
    </div>
    <div class="token-card-right">
      <span class="token-card-check" aria-hidden="true">${CHECK_ICON_SVG}</span>
    </div>
  `;
  addCard.addEventListener('click', () => selectTokenCard(ADD_NEW_TOKEN_ID));
  addCard.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      selectTokenCard(ADD_NEW_TOKEN_ID);
    }
  });
  container.appendChild(addCard);

  // Auto-selección: priorizar la selección activa del usuario si todavía
  // es válida; si no, pre-seleccionar el primer token para evitarle un
  // click extra antes de pagar.
  let cardToSelect;
  if (state.activeCardId === ADD_NEW_TOKEN_ID) {
    cardToSelect = ADD_NEW_TOKEN_ID;
  } else if (state.activeCardId && state.savedTokens.some((t) => t.id === state.activeCardId)) {
    cardToSelect = state.activeCardId;
  } else {
    cardToSelect = state.savedTokens[0].id;
  }
  selectTokenCard(cardToSelect);
}

function selectTokenCard(cardId) {
  // Dedupe: si la card ya estaba seleccionada cuando entró esta llamada,
  // hacemos el refresh visual (las cards pudieron re-crearse en el DOM por
  // un re-render) pero NO disparamos `loadSavedTokenFinancingOptions`. El
  // caso típico es el `onApprove`: tras vaultear se invoca renderSavedTokens
  // dos veces (una optimista con el token recién creado y otra después del
  // GET de listado). Sin este guard se hacían dos POST idénticos a
  // /v1/credit/calculated-financing-options. El refresh por cambio de monto
  // ya viene cubierto por su propio change-handler, así que no perdemos
  // ese flujo.
  const wasAlreadySelected = state.selectedTokenId === cardId && cardId !== '' && cardId !== ADD_NEW_TOKEN_ID;

  hideNotification();
  updatePaymentSummary(null);

  state.activeCardId = cardId;

  // Update visual selection
  document.querySelectorAll('#saved-tokens-container .token-card').forEach((card) => {
    const isSelected = card.dataset.tokenId === cardId;
    card.classList.toggle('selected', isSelected);
    card.setAttribute('aria-checked', isSelected ? 'true' : 'false');
  });

  if (cardId === ADD_NEW_TOKEN_ID) {
    // Modo "agregar / actualizar" → mostramos el botón JSv6, escondemos
    // installments + Pay (no aplican).
    state.selectedTokenId = '';
    $('#saved-token-installments').classList.remove('show');
    $('#saved-token-pay-button').style.display = 'none';
    showVaultButton(true);
    return;
  }

  // Token guardado seleccionado → mostramos installments + Pay,
  // ocultamos el botón JSv6 (un solo CTA primario en pantalla).
  state.selectedTokenId = cardId;
  $('#saved-token-installments').classList.add('show');
  $('#saved-token-pay-button').style.display = 'flex';
  showVaultButton(false);

  // Si el mismo token ya estaba seleccionado, los installments del panel ya
  // son los correctos para este monto/currency — no hace falta refetch.
  if (wasAlreadySelected) return;

  loadSavedTokenFinancingOptions(cardId).catch((error) => {
    showNotification(t('notif_installments_warn', { msg: error.message }), 'warning');
  });
}

function showVaultButton(visible) {
  const wrapper = $('#vault-button-container');
  wrapper.classList.toggle('show', !!visible);
  const btn = $('#paypal-vault-button');
  if (btn) {
    if (visible) btn.removeAttribute('hidden');
    else btn.setAttribute('hidden', '');
  }
}

async function handleDeleteToken(tokenId) {
  if (!confirm(t('confirm_delete_paypal'))) return;
  try {
    await deleteSavedToken(tokenId);
    // Optimistic remove: PayPal tiene delay de propagación en el GET, así
    // que sacamos el token de la lista de inmediato y registramos su ID
    // en el blacklist para que listSavedTokens() no lo regrese.
    state.deletedTokenIds.add(tokenId);
    state.savedTokens = state.savedTokens.filter((t) => t.id !== tokenId);
    if (state.activeCardId === tokenId) {
      // Si la card activa era la borrada, limpiamos para que renderSavedTokens
      // auto-seleccione el siguiente token (o muestre vacío si era la única).
      state.activeCardId = '';
      state.selectedTokenId = '';
      $('#saved-token-installments').classList.remove('show');
      $('#saved-token-pay-button').style.display = 'none';
    }
    renderSavedTokens();
    showNotification(t('notif_paypal_removed'), 'success');
    // Pedimos el GET para sincronizar (sin bloquear UX); el blacklist
    // sigue protegiendo contra propagación tardía.
    loadSavedTokens().catch(() => {});
  } catch (e) {
    showNotification(t('notif_delete_error', { msg: e.message }), 'error');
  }
}

async function loadSavedTokens() {
  try {
    await listSavedTokens();
  } catch (e) {
    // NO sobrescribir state.savedTokens en error. Caso típico: tras un
    // vault exitoso PayPal regresa el token en el POST /v3/vault/payment-tokens,
    // lo agregamos optimistamente al estado y renderizamos la card. El
    // GET /v3/vault/payment-tokens que sigue puede regresar 404 durante
    // la ventana de propagación de PayPal (varios segundos). Si aquí
    // hiciéramos `state.savedTokens = []`, el render que viene después
    // pintaría la lista vacía y la card recién creada desaparecería.
    // Preservamos lo que ya teníamos — el próximo refresh reconciliará
    // cuando PayPal devuelva los tokens.
    console.warn('Could not load saved tokens (keeping current state):', e);
  }
  renderSavedTokens();
}

// ─────────────────────────────────────────────────────────────
// SDK v6 — carga + createInstance + createPayPalSavePaymentSession
// ─────────────────────────────────────────────────────────────

/**
 * Carga e inicializa el PayPal Web SDK v6 una sola vez por vida de la
 * página. El SDK registra custom elements globalmente (`paypal-button`,
 * entre otros) que NO se pueden redefinir — si
 * el usuario cambia de env (Sandbox ↔ Live), `bindEvents()` dispara un
 * full reload de la página para que el registry quede limpio.
 *
 * Pasos:
 *   1. Cargar el <script> del SDK desde la URL del entorno activo.
 *   2. Obtener un `client_token` server-side con
 *      `response_type=client_token&target_customer_id=<id>`. Este token
 *      es lo que ata la sesión del SDK al customer del merchant (sin él,
 *      el SDK no sabría a quién guardar el token de vault).
 *   3. `paypal.createInstance({ clientToken, components:['paypal-payments'] })`
 *      → instancia del SDK con solo el componente que necesitamos.
 *   4. `findEligibleMethods({ currencyCode, paymentFlow:'VAULT_WITHOUT_PAYMENT' })`
 *      → confirma que PayPal puede vaultear en este entorno/currency.
 *   5. `configureVaultButton(sdkInstance)` → crea la session de save y
 *      enlaza el botón amarillo al click handler.
 */
async function loadPayPalWebSdkV6() {
  // Generation counter: si esta función se llama varias veces durante init
  // (raro pero defensivo), solo la última carga aplica — las anteriores
  // detectan que generation cambió y abortan.
  const generation = ++state.sdkLoadGeneration;
  const cfg = getEnvConfig();
  const sdkUrl = cfg.sdkUrl;

  state.sdkInstance = null;
  state.paymentMethods = null;
  state.saveSession = null;

  // Reemplaza cualquier botón paypal anterior por uno fresco
  const oldBtn = document.getElementById('paypal-vault-button');
  if (oldBtn && oldBtn.parentNode) {
    const fresh = oldBtn.cloneNode(false);
    fresh.setAttribute('hidden', '');
    oldBtn.parentNode.replaceChild(fresh, oldBtn);
  }

  if (!state.sdkLoadedUrl) {
    // Solo cargamos el SDK UNA VEZ por vida de la página.
    // Si el usuario cambia de env (Sandbox ↔ Live), el handler del radio
    // dispara un full reload de la página — porque el SDK registra sus
    // custom elements globalmente y no se pueden redefinir.

    // GET plano del bundle JS del SDK — sin body, sin query string,
    // sin customerId. El "request" del log solo refleja el entorno
    // en el que estamos cargando, no datos enviados a PayPal.
    addLog({
      method: 'SCRIPT', endpoint: sdkUrl,
      request: { method: 'GET', headers: {}, body: null, env: getEnvName() },
      response: { loading: true },
      status: 'OK'
    });

    const script = document.createElement('script');
    script.id = state.sdkScriptId;
    script.async = true;
    script.src = sdkUrl;
    document.body.appendChild(script);

    await new Promise((res, rej) => {
      script.onload = () => { state.sdkLoadedUrl = sdkUrl; res(); };
      script.onerror = () => rej(new Error('Could not load PayPal Web SDK v6.'));
    });
  } else {
    addLog({
      method: 'SCRIPT', endpoint: sdkUrl,
      request: { method: 'GET', headers: {}, body: null, env: getEnvName(), cached: true },
      response: { reusing: true },
      status: 'OK'
    });
  }

  if (generation !== state.sdkLoadGeneration) return;

  if (!window.paypal || typeof window.paypal.createInstance !== 'function') {
    throw new Error('PayPal Web SDK v6 unavailable. Check the browser console.');
  }

  // 1) Obtenemos un client_token con target_customer_id
  let clientToken;
  try {
    const r = await getClientToken();
    clientToken = r.clientToken;
    state.customerId = r.customerId || state.customerId;
  } catch (e) {
    addLog({
      method: 'SDK', endpoint: 'client-token',
      request: { env: getEnvName() },
      response: { name: e?.name, message: e?.message || String(e) },
      status: 'ERROR'
    });
    throw e;
  }

  // 2) createInstance con el clientToken
  let sdkInstance;
  try {
    sdkInstance = await window.paypal.createInstance({
      clientToken,
      components: ['paypal-payments'],
      pageType: 'checkout',
      locale:  getLocale()
    });
  } catch (createErr) {
    addLog({
      method: 'SDK', endpoint: 'createInstance',
      request: { env: getEnvName(), locale: getLocale(), components: ['paypal-payments'] },
      response: { name: createErr?.name, message: String(createErr?.message || createErr) },
      status: 'ERROR'
    });
    throw createErr;
  }

  // 3) findEligibleMethods con paymentFlow=VAULT_WITHOUT_PAYMENT
  const paymentMethods = await sdkInstance.findEligibleMethods({
    currencyCode: getCurrency(),
    paymentFlow: 'VAULT_WITHOUT_PAYMENT'
  });
  state.sdkInstance = sdkInstance;
  state.paymentMethods = paymentMethods;

  addLog({
    method: 'SDK',
    endpoint: 'createInstance + findEligibleMethods',
    request: {
      components: ['paypal-payments'],
      currencyCode: getCurrency(),
      paymentFlow: 'VAULT_WITHOUT_PAYMENT',
      locale: getLocale()
    },
    response: {
      paypal: typeof paymentMethods.isEligible === 'function' ? paymentMethods.isEligible('paypal') : true
    },
    status: 'OK'
  });

  // 4) Configurar la sesión de vault y enlazar el botón
  if (typeof paymentMethods.isEligible === 'function' && !paymentMethods.isEligible('paypal')) {
    showNotification(t('notif_sdk_not_eligible'), 'warning');
    showVaultButton(false);
    return;
  }
  configureVaultButton(sdkInstance);
}

/**
 * Crea la sesión de Vault y enlaza el botón amarillo de JSv6 al click
 * handler que dispara el flow de tokenización.
 *
 * REGLA CRÍTICA — transient activation:
 * `saveSession.start(options, setupTokenPromise)` debe ejecutarse SIN
 * `await` previo dentro del click handler. La razón: los navegadores
 * solo permiten abrir popups/dialogs si la llamada parte de un user
 * gesture activo (transient activation). Si metemos un `await` antes,
 * el navegador pierde el contexto del gesture y bloquea el popup de
 * PayPal con error "Popup blocked".
 *
 * Patrón correcto:
 *   btn.addEventListener('click', () => {
 *     const p = createVaultSetupToken().then(t => ({ vaultSetupToken: t }));
 *     saveSession.start({ presentationMode: 'auto' }, p).catch(...);  // SIN await
 *   });
 *
 * El SDK luego resuelve la promesa internamente cuando le hace falta
 * el vaultSetupToken (justo antes de redirigir al popup de aprobación).
 *
 * Callbacks del SDK:
 *   • onApprove({ vaultSetupToken }) — el comprador aprobó en PayPal.
 *     Canjeamos el setup token por un payment token vía POST /v3/vault/
 *     payment-tokens y actualizamos la UI optimisticamente.
 *   • onCancel(data) — el comprador cerró el popup. Warning notification.
 *   • onError(err) — falla del SDK. Loguea + notifica al usuario.
 */
function configureVaultButton(sdkInstance) {
  if (typeof sdkInstance.createPayPalSavePaymentSession !== 'function') {
    addLog({
      method: 'SDK', endpoint: 'createPayPalSavePaymentSession',
      request: { available: false },
      response: { error: 'createPayPalSavePaymentSession is not available in this SDK build.' },
      status: 'ERROR'
    });
    showNotification(t('notif_sdk_no_save_session'), 'error');
    return;
  }

  // ─────────────────────────────────────────────────────────────────────
  //  PARÁMETRO  `commit`  (PayPal JS SDK v6)
  // ─────────────────────────────────────────────────────────────────────
  //
  //  ¿QUÉ HACE?
  //  ----------
  //  Controla EXCLUSIVAMENTE el TEXTO del botón final que el comprador ve
  //  dentro del overlay/popup hospedado por PayPal — es decir, el botón
  //  que el buyer pulsa para confirmar la acción una vez que ya escogió
  //  su cuenta PayPal, revisó el monto y aceptó los términos.
  //
  //  NO controla:
  //    • Si el cobro ocurre o no ocurre (eso lo decide `paymentFlow`
  //      VAULT_WITHOUT_PAYMENT / VAULT_WITH_PAYMENT y/o tu llamada a
  //      capture en el backend).
  //    • Cómo se presenta el overlay (popup / modal / redirect) — eso es
  //      `presentationMode` en `session.start({...})`.
  //    • 3DS / liabilityShift / fraud signals.
  //
  //
  //  VALORES POSIBLES
  //  ----------------
  //
  //  ┌──────────────┬─────────────────────┬─────────────────────────────┐
  //  │  Valor       │  Texto del botón    │  Idioma de la UI            │
  //  ├──────────────┼─────────────────────┼─────────────────────────────┤
  //  │  commit:true │  "Pay Now"          │  EN (en-US, en-GB, etc.)    │
  //  │              │  "Pagar ahora"      │  ES (es-MX, es-ES, etc.)    │
  //  ├──────────────┼─────────────────────┼─────────────────────────────┤
  //  │ commit:false │  "Continue"         │  EN                         │
  //  │              │  "Continuar"        │  ES                         │
  //  └──────────────┴─────────────────────┴─────────────────────────────┘
  //
  //  (omitir el parámetro) → equivale a `commit: true` — default del SDK v6.
  //
  //
  //  SEMÁNTICA — `commit: true`  ⇒  "Pagar ahora" / "Pay Now"
  //  --------------------------------------------------------
  //  Usar cuando el cobro debe ejecutarse INMEDIATAMENTE después de que
  //  el comprador apruebe en el overlay de PayPal. Es decir, el merchant
  //  promete al buyer "al pulsar este botón, te cobramos YA":
  //
  //    • Checkout one-shot clásico: usuario aprueba → backend captura el
  //      orden en `onApprove` → muestra recibo.
  //    • Suscripciones con setup-fee donde se cobra el primer cargo en el
  //      mismo paso que se guarda la cuenta.
  //    • Cualquier flujo de "tokenizo y cobro YA" (single-step purchase).
  //
  //  Con este valor, el comprador entiende que NO habrá una segunda
  //  pantalla de revisión en el merchant — el overlay es el paso final.
  //
  //
  //  SEMÁNTICA — `commit: false`  ⇒  "Continuar" / "Continue"
  //  ---------------------------------------------------------
  //  Usar cuando entre la aprobación en PayPal y el cobro real existe
  //  AL MENOS UN paso adicional en el merchant. Es decir, al pulsar el
  //  botón, el comprador no se cobra todavía, simplemente "continúa" de
  //  vuelta al sitio del merchant:
  //
  //    • Review page del merchant: el buyer aún debe revisar/confirmar
  //      monto, dirección o método antes de confirmar el cobro.
  //    • Aplicación de cupones, validación de stock, ajuste de impuestos
  //      o shipping que se resuelven después del approval.
  //    • Vault sin compra (VAULT_WITHOUT_PAYMENT): el comprador guarda
  //      su cuenta PayPal en el Vault del merchant para usarla DESPUÉS.
  //      No hay cobro asociado, así que "Continuar" comunica con
  //      precisión qué pasa al pulsar.
  //    • Vault con compra pero el cobro se dispara en segundo plano por
  //      el backend (single-step capture con token guardado, justo el
  //      patrón de este demo).
  //
  //
  //  ¿DÓNDE SE DEFINE EN v6?  (vs v5)
  //  ---------------------------------
  //  En PayPal JS SDK v5 el parámetro viajaba como query string en la
  //  URL del script:
  //
  //      <script src=".../sdk/js?client-id=XXX&commit=false&intent=tokenize">
  //
  //  En v6 la URL del script `web-sdk/v6/core` NO acepta parámetros de
  //  configuración. `commit` se pasa AQUÍ ↓ en el objeto de opciones de
  //  la creación de sesión, junto a `onApprove`, `onCancel`, `onError`:
  //
  //      sdkInstance.createPayPalSavePaymentSession({ commit, ... })   ← este demo
  //
  //  NO ponerlo en (anti-patrones comunes — el SDK los ignora silencio-
  //  samente y dejan el botón en su default "Pay Now"):
  //      ✗  La URL del <script src=".../web-sdk/v6/core?commit=false">
  //      ✗  `paypal.createInstance({ commit: ... })`
  //      ✗  `sdkInstance.findEligibleMethods({ commit: ... })`
  //      ✗  `session.start({ commit: ..., presentationMode: 'auto' }, ...)`
  //
  //
  //  DECISIÓN DE ESTE DEMO (Vaulting Branded)
  //  -----------------------------------------
  //  Flujo:
  //    1) Buyer pulsa el botón amarillo "PayPal" del merchant.
  //    2) Overlay de PayPal se abre. Buyer loguea y aprueba GUARDAR su
  //       cuenta en el Vault del merchant (paymentFlow VAULT_WITHOUT_PAYMENT).
  //    3) En `onApprove` recibimos un vaultSetupToken; lo intercambiamos
  //       por un payment-token persistente. NO se cobra nada aún.
  //    4) Buyer vuelve al merchant y, cuando esté listo, presiona "Pagar
  //       con cuenta PayPal guardada" → el backend hace single-step
  //       capture con el token.
  //
  //  Como el paso (2) NO ejecuta cobro, el texto correcto en el overlay
  //  es "Continuar" (es-MX) / "Continue" (en-US) → por eso:  commit:false.
  //  Si en este mismo overlay dijera "Pagar ahora" estaríamos engañando
  //  al comprador (no se cobra nada al pulsar).
  //
  //  Si en el futuro este demo cambia a "tokenizo + cobro inmediato"
  //  (típico de suscripciones con setup fee), cambiar a `commit: true`
  //  para que el botón final del overlay diga "Pagar ahora".
  //
  //
  //  Ref oficial: https://docs.paypal.ai/reference/sdk/js/v6/reference
  //               → sdkInstance.createPayPalSavePaymentSession(options).commit
  //
  // ─────────────────────────────────────────────────────────────────────
  const saveSession = sdkInstance.createPayPalSavePaymentSession({
    // false → el botón final del overlay dirá "Continuar" / "Continue":
    //   el comprador guarda su cuenta en el Vault y regresa al merchant
    //   SIN cobro inmediato. Si fuera true diría "Pagar ahora" / "Pay Now"
    //   y prometería un cobro inmediato (no aplica a este flujo).
    commit: false,
    onApprove: async (data) => {
      logSdkEvent('createPayPalSavePaymentSession onApprove', data, 'OK');
      try {
        const result = await exchangeSetupTokenForPaymentToken(data.vaultSetupToken);
        // El POST /v3/vault/payment-tokens YA devuelve el token completo
        // (id + customer.id + payment_source.paypal.email_address). Lo
        // agregamos a la UI de inmediato sin esperar al GET — PayPal tiene
        // un delay de propagación de varios segundos en /v3/vault/payment-tokens
        // y el comprador necesita ver su cuenta guardada al instante.
        const newToken = result?.data;
        const email = newToken?.payment_source?.paypal?.email_address
          || result?.paymentSource?.paypal?.email_address;

        if (newToken?.id && newToken?.payment_source?.paypal) {
          const exists = state.savedTokens.some((t) => t.id === newToken.id);
          if (!exists) state.savedTokens = [newToken, ...state.savedTokens];
          // Sobreescribimos activeCardId con el id del token recién creado
          // (el usuario tenía "Add or change" activo; ahora lo cambiamos al
          // nuevo token para que renderSavedTokens lo auto-seleccione).
          state.activeCardId = newToken.id;
          renderSavedTokens();
        }
        showNotification(
          email ? t('notif_paypal_saved_email', { email }) : t('notif_paypal_saved'),
          'success'
        );

        // Pedimos el GET de todas formas para sincronizar con el server.
        // listSavedTokens() hace merge: si el GET aún no incluye este token,
        // se queda el optimista; cuando ya propague, queda el del server.
        await loadSavedTokens();
      } catch (e) {
        showNotification(t('notif_paypal_save_error', { msg: e.message }), 'error');
      }
    },
    onCancel: (data) => {
      logSdkEvent('createPayPalSavePaymentSession onCancel', data, 'WARN');
      showNotification(t('notif_vault_cancelled'), 'warning');
    },
    onError: (err) => {
      console.error('[Vault onError]', err);
      const body = logSdkEvent('createPayPalSavePaymentSession onError', err, 'ERROR');
      const shortMessage = (body?.details?.[0]?.description)
        || body?.message
        || body?.name
        || err?.message
        || 'PayPal Vault SDK error';
      showNotification(t('notif_vault_error', { msg: shortMessage }), 'error');
    }
  });
  state.saveSession = saveSession;

  addLog({
    method: 'SDK',
    endpoint: 'createPayPalSavePaymentSession',
    request: { paymentFlow: 'VAULT_WITHOUT_PAYMENT', commit: false },
    response: { ready: true },
    status: 'OK'
  });

  // El componente web `<paypal-button>` se hidrata automáticamente cuando
  // ejecutamos saveSession.start(...) dentro de un click handler. Para que
  // el botón aparezca antes del click, le quitamos hidden y enlazamos el
  // click — el SDK lo decora visualmente al primer click.
  const btn = document.getElementById('paypal-vault-button');
  btn.removeAttribute('hidden');

  // Importante: NO `await` antes de saveSession.start, para preservar la
  // transient activation y que no se bloquee el popup.
  btn.addEventListener('click', () => {
    hideNotification();
    const setupTokenPromise = createVaultSetupToken().then((vaultSetupToken) => ({ vaultSetupToken }));
    saveSession.start({ presentationMode: 'auto' }, setupTokenPromise).catch((err) => {
      console.error('[saveSession.start]', err);
    });
  });
}

// ─────────────────────────────────────────────────────────────
// PAGAR CON TOKEN GUARDADO (single-step capture)
// ─────────────────────────────────────────────────────────────

function buildSavedTokenOrderPayload(tokenId, installment) {
  const amount = getAmount();
  const amtNum = parseFloat(amount);
  const item1 = parseFloat((amtNum / 2).toFixed(2));
  const item2 = parseFloat((amtNum - item1).toFixed(2));

  const tokenSource = {
    id: tokenId,
    type: 'PAYMENT_METHOD_TOKEN'
  };
  if (installment && installment.term > 1) {
    tokenSource.attributes = {
      installments: {
        term: installment.term,
        interval_duration: installment.interval_duration || 'P1M'
      }
    };
  }

  return {
    intent: 'CAPTURE',
    application_context: { shipping_preference: 'SET_PROVIDED_ADDRESS' },
    payer: {
      email_address: BUYER.email_address,
      phone: { phone_number: { national_number: BUYER.phone_number.national_number } },
      name: BUYER.name,
      address: BUYER.address
    },
    purchase_units: [{
      description: 'Item bought at Vaulting Branded store',
      invoice_id: `INV-${state.cmid.slice(0, 10).toUpperCase()}`,
      custom_id:  `ORD-${state.cmid.slice(0, 8).toUpperCase()}`,
      amount: {
        currency_code: getCurrency(),
        value: amount,
        breakdown: {
          item_total: { currency_code: getCurrency(), value: amount },
          shipping:   { currency_code: getCurrency(), value: '0.00' },
          discount:   { currency_code: getCurrency(), value: '0.00' }
        }
      },
      items: [
        { name: 'T-Shirt', sku: 'sku01', unit_amount: { currency_code: getCurrency(), value: item1.toFixed(2) }, quantity: '1', category: 'PHYSICAL_GOODS' },
        { name: 'Shoes',   sku: 'sku02', unit_amount: { currency_code: getCurrency(), value: item2.toFixed(2) }, quantity: '1', category: 'PHYSICAL_GOODS' }
      ],
      shipping: {
        name: { full_name: `${BUYER.name.given_name} ${BUYER.name.surname}` },
        address: BUYER.address
      }
    }],
    payment_source: { token: tokenSource }
  };
}

/**
 * Set Transaction Context (STC) — `PUT /v1/risk/transaction-contexts/{mid}/{cmid}`.
 *
 * POLÍTICA: best-effort, NO bloqueante.
 *
 * STC enriquece la señal de PayPal Risk con metadata del comprador antes
 * del Create Order. Sin embargo, si STC falla (timeout, 5xx, network),
 * NO debe interrumpir la transacción del comprador — la prioridad es
 * cerrar el pago, no perfeccionar la señal de Risk.
 *
 * Por eso aquí capturamos el error y solo lo log-warn en consola. El
 * panel de logs ya muestra la entrada del PUT con su status real (gracias
 * al wrapping de callApi), así que el merchant tiene la evidencia visible
 * sin que el comprador sufra.
 *
 * Si tu integración productiva prefiere que STC sea bloqueante (por
 * compliance estricto con PayPal Risk), elimina el try/catch y deja que
 * `handleSavedTokenPayment` capture el error en su propio try/catch —
 * el flujo de error mostrará un mensaje al usuario en lugar de cobrar.
 */
async function callSTC() {
  try {
    await callApi('PUT', '/api/stc', { env: getEnvName(), cmid: state.cmid });
  } catch (e) {
    // Tragado a propósito — STC es best-effort (ver docstring).
    console.warn('[STC] best-effort failure (payment continues):', e);
  }
}

// ─────────────────────────────────────────────────────────────
// BEST PRACTICE: Auto-delete de token al fallar el pago
// ─────────────────────────────────────────────────────────────
//
// Política implementada (recomendación de PayPal y de la industria de
// procesadores en general para el manejo de payment tokens):
//
// Cuando un pago con un token guardado falla por una causa atribuible
// al token o al instrumento subyacente (ej. INSTRUMENT_DECLINED del
// banco, TRANSACTION_REFUSED por riesgo, capture status != COMPLETED,
// INVALID_PAYMENT_TOKEN, etc.), el merchant debe **borrar el token
// del Vault** para que el comprador no siga intentando pagar con un
// token "envenenado".
//
// Esto fuerza al comprador a volver a vincular su cuenta PayPal — lo
// que típicamente implica actualizar su funding source / contestar un
// challenge — y reduce intentos repetidos fallidos que dañan la
// reputación de riesgo del merchant ante PayPal y los issuers.
//
// NO se borra el token cuando:
//   • La falla es transitoria (network error, 5xx del API de PayPal).
//   • La falla es de nuestro propio backend (CMID inválido, payload mal
//     armado, env mal configurado) — el token está bien, falla el demo.
//   • El comprador canceló el flujo.
//
// El borrado SIEMPRE se loguea con method:"POLICY" en el panel de logs
// para que el merchant tenga evidencia del comportamiento del demo.

/**
 * Issues de PayPal que indican "este token o su instrumento ya no
 * sirve — bórralo". Lista basada en errores reales documentados en
 * developer.paypal.com (Orders v2 + Vault v3).
 */
const TOKEN_KILLER_ISSUES = new Set([
  'INSTRUMENT_DECLINED',              // banco/issuer rechazó la fuente
  'TRANSACTION_REFUSED',              // PayPal Risk rechazó la txn
  'INVALID_PAYMENT_TOKEN',            // token no existe / corrupto
  'PAYMENT_TOKEN_NOT_FOUND',          // alias del anterior
  'PAYER_ACTION_REQUIRED',            // requiere interacción → no es flow merchant-initiated
  'PAYMENT_SOURCE_CANNOT_BE_USED',    // PayPal marcó la fuente como inválida
  'PAYMENT_SOURCE_INFO_CANNOT_BE_VERIFIED',
  'PAYMENT_SOURCE_DECLINED_BY_PROCESSOR',
  'PAYMENT_NOT_APPROVED_FOR_EXECUTION'
]);

/**
 * Decide si un error/captura amerita auto-delete del token.
 * @param {Object} ctx
 * @param {Error|null} ctx.error          - El error capturado (o null si no hubo throw)
 * @param {Object|null} ctx.capture       - capture object de purchase_units[0].payments.captures[0]
 * @param {Object|null} ctx.order         - El objeto order (post-create)
 * @returns {Object} { shouldDelete: bool, reason: string }
 */
function classifyPaymentFailureForTokenLifecycle({ error, capture, order }) {
  // 1) Capture existe pero status no COMPLETED → procesador declinó.
  //    Es la señal más clara de que el token o su instrumento está mal.
  if (capture && capture.status && capture.status !== 'COMPLETED') {
    return {
      shouldDelete: true,
      reason: `capture.status=${capture.status}`
    };
  }

  // 2) Sin error explícito y sin capture: nada que clasificar.
  if (!error) return { shouldDelete: false, reason: 'no error' };

  // 3) Network error (sin status HTTP) → transitorio, NO borrar.
  if (typeof error.status !== 'number') {
    return { shouldDelete: false, reason: 'network/transient (no status)' };
  }

  // 4) 5xx → server-side transitorio del API de PayPal, NO borrar.
  if (error.status >= 500) {
    return { shouldDelete: false, reason: `transient ${error.status}` };
  }

  // 5) Inspeccionar PayPal error details para buscar issues que indiquen
  //    "token mal" vs "request mal".
  const body = error.response || error.body || error.data || {};
  const details = Array.isArray(body.details) ? body.details : [];
  for (const d of details) {
    if (TOKEN_KILLER_ISSUES.has(d.issue)) {
      return { shouldDelete: true, reason: `PayPal issue=${d.issue}` };
    }
  }

  // 6) Errores 4xx genéricos de PayPal: si el name es UNPROCESSABLE_ENTITY
  //    o NOT_AUTHORIZED relacionado a fuentes de pago, también borramos.
  if (error.status === 422 || error.status === 403) {
    const name = body.name || '';
    if (/PAYMENT|VAULT|INSTRUMENT|SOURCE/i.test(name)) {
      return { shouldDelete: true, reason: `PayPal ${error.status} name=${name}` };
    }
  }

  // 7) Errores 400 de nuestro propio backend (validación local) → NO borrar.
  if (error.status === 400) {
    return { shouldDelete: false, reason: 'client validation 400' };
  }

  // 8) Default: no borrar (estamos en duda).
  return { shouldDelete: false, reason: 'no token-killing signal detected' };
}

/**
 * Ejecuta el auto-delete del token y refleja el cambio en la UI.
 * Logea una entrada POLICY en el panel con el motivo para auditoría.
 * Es no-bloqueante respecto al flujo de error principal: si el delete
 * falla, solo lo logueamos y seguimos.
 */
async function autoDeleteTokenAfterPaymentFailure(tokenId, reason) {
  if (!tokenId) return;

  // Entry de POLICY para que el merchant vea por qué borramos
  addLog({
    method: 'POLICY',
    endpoint: 'auto-delete-token-on-payment-failure',
    request: { tokenId, reason },
    response: {
      action: 'DELETE /v3/vault/payment-tokens',
      justification:
        'Best practice: payment failed with a signal that the token or its underlying ' +
        'funding source is no longer usable (capture declined, INSTRUMENT_DECLINED, ' +
        'TRANSACTION_REFUSED, INVALID_PAYMENT_TOKEN, etc.). Removing the token forces ' +
        'the buyer to re-link their PayPal account, which gives them a chance to fix ' +
        'their funding source. This avoids repeated failed attempts that hurt the ' +
        'merchant risk profile with PayPal and the issuers.'
    },
    status: 'WARN'
  });

  try {
    await deleteSavedToken(tokenId);
    // Optimistic local cleanup (mismo patrón que handleDeleteToken manual)
    state.deletedTokenIds.add(tokenId);
    state.savedTokens = state.savedTokens.filter((t) => t.id !== tokenId);
    if (state.activeCardId === tokenId) {
      state.activeCardId = '';
      state.selectedTokenId = '';
      $('#saved-token-installments').classList.remove('show');
      $('#saved-token-pay-button').style.display = 'none';
    }
    renderSavedTokens();
    showNotification(t('notif_token_auto_removed'), 'warning');
  } catch (deleteErr) {
    // Si el DELETE falla, no rompemos el flujo principal — solo lo logueamos
    console.warn('[auto-delete-token]', deleteErr);
    addLog({
      method: 'POLICY',
      endpoint: 'auto-delete-token-on-payment-failure',
      request: { tokenId, reason },
      response: { error: deleteErr.message || String(deleteErr), action: 'aborted — manual cleanup may be required' },
      status: 'ERROR'
    });
  }
}

/**
 * Procesa el pago con un PayPal token ya guardado, usando el patrón
 * "single-step capture" de PayPal Orders v2: enviamos `intent: CAPTURE`
 * + `payment_source.token` directamente y PayPal procesa creación +
 * captura en una sola llamada.
 *
 * Flujo (en orden):
 *   1. Captura del tokenId actual en variable local (defensa contra mutaciones
 *      de state durante la operación async).
 *   2. Lazy-load de Fraudnet (la primera vez que el comprador va a pagar
 *      con un token, no antes — durante el flujo de tokenización Fraudnet
 *      no se necesita).
 *   3. STC (Set Transaction Context): PUT /v1/risk/transaction-contexts/{mid}/{cmid}
 *      previo al Create Order — comparte datos de comprador con PayPal Risk.
 *   4. Build del payload de la orden con el token + (opcional) installments.
 *   5. POST /api/orders → server proxea a /v2/checkout/orders con headers
 *      PayPal-Client-Metadata-Id (CMID) y PayPal-Request-Id (idempotencia).
 *   6. Inspección de la respuesta para decidir success / decline / error.
 *   7. En caso de falla atribuible al token → auto-delete del token
 *      (best practice, ver classifyPaymentFailureForTokenLifecycle).
 */
async function handleSavedTokenPayment() {
  if (!state.selectedTokenId) {
    showNotification(t('notif_select_account'), 'error');
    return;
  }

  // Capturamos el token ID al inicio. Si durante el flujo async cambia
  // state.selectedTokenId (por una recarga del listado, otro click, etc.),
  // la operación sigue atada al token original — y un eventual auto-delete
  // borrará al token correcto, no al que esté "seleccionado" después.
  const tokenIdForPayment = state.selectedTokenId;

  setLoading(true);
  hideNotification();

  try {
    // ─── Fraudnet (lazy) ────────────────────────────────────────
    // Solo se carga la primera vez que el comprador inicia un pago
    // con un token guardado. Durante la tokenización (createPayPalSave
    // PaymentSession) no aplica. Idempotente respecto a CMID — si el
    // CMID no cambió, no recarga el script.
    loadFraudnet(state.cmid);

    // ─── STC (Sender/Set Transaction Context) ───────────────────
    // Envía atributos del comprador a PayPal Risk para enriquecer la
    // decisión de fraude del Create Order. CMID viaja en la URL (no
    // como header). No bloqueante: si falla, no abortamos el pago.
    await callSTC();

    // ─── Build de la orden ──────────────────────────────────────
    const installment = readInstallmentFromSelect($('#saved-token-installments-select'));
    const payload = buildSavedTokenOrderPayload(tokenIdForPayment, installment);
    const requestId = startTransactionRequest();         // UUID v4 para PayPal-Request-Id (idempotencia)
    const negTest = getNegativeTestMode();               // none | INSTRUMENT_DECLINED | TRANSACTION_REFUSED

    // ─── Create Order single-step capture ───────────────────────
    // El server agrega PayPal-Client-Metadata-Id + PayPal-Request-Id
    // y, si negTest != none, también PayPal-Mock-Response para simular
    // declines determinísticos en Sandbox.
    const json = await callApi('POST', '/api/orders', {
      env: getEnvName(),
      cmid: state.cmid,
      requestId,
      negTest,
      payload
    });

    const order = json?.data;
    if (!order?.id) throw new Error('PayPal did not return an order ID.');

    // GET de la orden enriquecida (no bloqueante) — alimenta el panel
    // de logs con credit_financing_offer, processor_response, etc. Si
    // falla, no afecta el resultado del pago.
    callApi('GET', `/api/orders/${encodeURIComponent(order.id)}?env=${encodeURIComponent(getEnvName())}`).catch(() => {});

    // El capture viene DENTRO del response del Create Order en single-step.
    const capture = order?.purchase_units?.[0]?.payments?.captures?.[0];

    if (capture?.status === 'COMPLETED') {
      // ─── Camino feliz ─────────────────────────────────────────
      renderResult(order, 'success', { installment });
      showNotification(t('notif_payment_success'), 'success');
      // Renovamos CMID para que la siguiente transacción tenga su propia
      // sesión de Fraudnet (no compartimos CMID entre cobros distintos).
      state.cmid = generateCMID();
    } else if (capture && capture.status !== 'COMPLETED') {
      // ─── Capture declinado por el procesador ──────────────────
      // PayPal devolvió HTTP 201 (orden creada) pero el capture status
      // no es COMPLETED — ej. DECLINED por el issuer, PENDING por riesgo,
      // o un mock de negative testing.
      const errPayload = buildCaptureDeclinedPayload(order, order.id);
      showNotification(errPayload.error, 'error');
      renderResult(errPayload, 'error');

      // Best practice: el token ha producido un decline. Lo borramos
      // automáticamente para que el comprador re-vincule su cuenta.
      const decision = classifyPaymentFailureForTokenLifecycle({ error: null, capture, order });
      if (decision.shouldDelete) {
        autoDeleteTokenAfterPaymentFailure(tokenIdForPayment, decision.reason).catch(() => {});
      }
    } else if (order.status === 'APPROVED') {
      // ─── Fallback: orden quedó APPROVED sin capture ───────────
      // Raro con `intent: CAPTURE`, pero defensivo. Hacemos un capture
      // explícito como recovery.
      const cap = await callApi('POST', `/api/orders/${encodeURIComponent(order.id)}/capture`, {
        env: getEnvName(), cmid: state.cmid, requestId: generateRequestId()
      });
      const capObj = cap?.data?.purchase_units?.[0]?.payments?.captures?.[0];
      if (capObj?.status === 'COMPLETED') {
        renderResult(cap.data, 'success', { installment });
        showNotification(t('notif_payment_success'), 'success');
        state.cmid = generateCMID();
      } else {
        // Capture explícito también falló: misma lógica de auto-delete.
        const errPayload = buildCaptureDeclinedPayload(cap?.data, order.id);
        showNotification(errPayload.error, 'error');
        renderResult(errPayload, 'error');

        const decision = classifyPaymentFailureForTokenLifecycle({ error: null, capture: capObj, order: cap?.data });
        if (decision.shouldDelete) {
          autoDeleteTokenAfterPaymentFailure(tokenIdForPayment, decision.reason).catch(() => {});
        }
      }
    } else {
      throw new Error(`Order is not ready for capture. Status: ${order.status}`);
    }
  } catch (error) {
    // ─── Error throw-eado durante el flujo ──────────────────────
    // Puede ser:
    //   • HTTP 4xx de PayPal (INSTRUMENT_DECLINED, TRANSACTION_REFUSED,
    //     INVALID_PAYMENT_TOKEN, NOT_AUTHORIZED, etc.)
    //   • HTTP 5xx de PayPal (server-side transitorio)
    //   • Network error
    //   • Error de validación de nuestro propio server (CMID inválido, etc.)
    //   • Throw manual (ej. "did not return an order ID")
    //
    // El classifier decide qué hacer con el token según el tipo de error.
    const errPayload = buildErrorPayload(error);
    showNotification(t('notif_payment_error', { msg: errPayload.error }), 'error');
    renderResult(errPayload, 'error');

    const decision = classifyPaymentFailureForTokenLifecycle({ error, capture: null, order: null });
    if (decision.shouldDelete) {
      autoDeleteTokenAfterPaymentFailure(tokenIdForPayment, decision.reason).catch(() => {});
    }
  } finally {
    setLoading(false);
  }
}

// ─────────────────────────────────────────────────────────────
// RESULT RENDER + ERROR HELPERS
// ─────────────────────────────────────────────────────────────

function buildCaptureDeclinedPayload(captureResult, fallbackOrderId) {
  const capture = captureResult?.purchase_units?.[0]?.payments?.captures?.[0];
  const orderId = captureResult?.id || fallbackOrderId;
  const status = capture?.status || captureResult?.status || 'UNKNOWN';
  const processor = (capture && capture.processor_response) || {};

  const details = [];
  if (processor.response_code) details.push({ issue: 'processor response_code', description: processor.response_code });

  return {
    error: t('err_payment_status', { status: status.toLowerCase() }),
    errorName: t('err_capture_status', { status }),
    errorDetails: details,
    orderID: orderId
  };
}

function buildErrorPayload(error, fallbackOrderId) {
  const candidates = [
    error && error.response,
    error && error.cause,
    error && error.body,
    error && error.data,
    error
  ];
  let body = null;
  for (const c of candidates) {
    if (c && typeof c === 'object' && (c.name || c.debug_id || (Array.isArray(c.details) && c.details.length > 0))) {
      body = c;
      break;
    }
  }
  const isStructured = !!body;
  const shortMessage = (body && body.details && body.details[0] && body.details[0].description)
    || (body && body.message)
    || (body && body.name)
    || (error && error.message)
    || t('err_transaction_failed');

  return {
    error: shortMessage,
    errorName: isStructured ? body.name : undefined,
    errorDebugId: isStructured ? body.debug_id : undefined,
    errorDetails: isStructured ? body.details : undefined,
    orderID: fallbackOrderId || undefined
  };
}

function renderResult(payload, type, opts = {}) {
  const result = $('#result');
  const capture = payload?.purchase_units?.[0]?.payments?.captures?.[0];
  const status = capture?.status || payload?.status || 'ERROR';
  const orderId = payload?.id || payload?.orderID || '';
  const captureId = capture?.id || '';
  const amount = capture?.amount
    ? formatMoney(capture.amount.value, capture.amount.currency_code)
    : formatMoney(getAmount());
  const email = payload?.payment_source?.paypal?.email_address;

  // Installment info: priorizar lo que viene en credit_financing_offer
  // (PayPal lo agrega cuando la orden se procesó con installments),
  // y caer al installment local (state) por si el response no lo trae.
  const cfo = payload?.credit_financing_offer;
  const fallback = opts.installment;
  const term = Number(cfo?.term || fallback?.term || 1);
  const monthly = cfo?.installment_details?.payment_due?.value
    || fallback?.monthly_payment;
  const monthlyCurrency = cfo?.installment_details?.payment_due?.currency_code
    || fallback?.currency_code
    || getCurrency();
  const issuer = cfo?.issuer || '';

  result.className = `result show ${type}`;

  if (type === 'success') {
    const planRow = term > 1
      ? `<p><strong>${escapeHtml(t('result_plan'))}:</strong> ${escapeHtml(t('months_interest_free', { n: term }))}${issuer ? ` · ${escapeHtml(issuer)}` : ''}</p>
         ${monthly ? `<p><strong>${escapeHtml(t('result_monthly'))}:</strong> ${escapeHtml(formatMoney(monthly, monthlyCurrency))} &times; ${term}</p>` : ''}`
      : '';

    result.innerHTML = `
      <h2>${escapeHtml(t('result_completed'))}</h2>
      <p><strong>${escapeHtml(t('result_status'))}:</strong> ${escapeHtml(status)}</p>
      <p><strong>${escapeHtml(t('result_order'))}:</strong> <span class="code">${escapeHtml(orderId)}</span></p>
      <p><strong>${escapeHtml(t('result_capture'))}:</strong> <span class="code">${escapeHtml(captureId || 'N/A')}</span></p>
      <p><strong>${escapeHtml(t('result_total'))}:</strong> ${escapeHtml(amount)}</p>
      ${planRow}
      ${email ? `<p><strong>${escapeHtml(t('result_paypal_account'))}:</strong> ${escapeHtml(email)}</p>` : ''}
    `;
    return;
  }

  const hasStructured = payload?.errorName || payload?.errorDebugId
    || (Array.isArray(payload?.errorDetails) && payload.errorDetails.length > 0);

  let html = `<h2>${escapeHtml(t('result_stopped'))}</h2>`;
  if (hasStructured) {
    if (payload.errorDebugId) html += `<p><strong>${escapeHtml(t('result_corr_id'))}:</strong> <span class="code">${escapeHtml(payload.errorDebugId)}</span></p>`;
    if (payload.errorName)    html += `<p><strong>${escapeHtml(t('result_name'))}:</strong> ${escapeHtml(payload.errorName)}</p>`;
    if (Array.isArray(payload.errorDetails) && payload.errorDetails.length) {
      const items = payload.errorDetails.map((d) => {
        const field = d.field ? `<code>${escapeHtml(d.field)}</code>` : '';
        const issue = d.issue ? ` (${escapeHtml(d.issue)})` : '';
        const desc  = d.description ? `: ${escapeHtml(d.description)}` : '';
        return `<li>${field}${issue}${desc}</li>`;
      }).join('');
      html += `<p><strong>${escapeHtml(t('result_details'))}:</strong></p><ul class="error-details">${items}</ul>`;
    }
  } else {
    html += `<p>${escapeHtml(payload?.error || t('err_transaction_failed'))}</p>`;
  }
  if (orderId) html += `<p><strong>${escapeHtml(t('result_order'))}:</strong> <span class="code">${escapeHtml(orderId)}</span></p>`;
  result.innerHTML = html;
}

// ─────────────────────────────────────────────────────────────
// RESET FLOW
// ─────────────────────────────────────────────────────────────

async function resetFlow({ clearLogPanel = true } = {}) {
  if (state.isResetting) return;
  state.isResetting = true;
  setLoading(false);
  hideNotification();
  $('#result').className = 'result';
  $('#result').innerHTML = '';
  if (clearLogPanel) clearLogs();
  updatePaymentSummary(null);
  updateEnvHint();
  updateAmtLabel();
  state.currentRequestId = '';
  state.cmid = generateCMID();
  state.fraudnetCmid = '';   // forzar recarga del Fraudnet con el nuevo CMID
  state.selectedTokenId = '';
  state.activeCardId = '';   // resetear card activa para que se auto-seleccione la primera
  state.savedTokens = [];
  state.deletedTokenIds = new Set();   // limpiar blacklist en reset

  try {
    await loadConfig();
    await loadMerchantIds();
    await pingAccessToken();
    await loadPayPalWebSdkV6();
    await loadSavedTokens();
    showNotification(t('notif_flow_restarted'), 'info');
  } catch (error) {
    showNotification(t('notif_init_error', { msg: error.message }), 'error');
  } finally {
    state.isResetting = false;
  }
}

// ─────────────────────────────────────────────────────────────
// CREDS MODAL
// ─────────────────────────────────────────────────────────────

async function openCredsModal() {
  const modal = $('#creds-modal');
  const status = $('#creds-status');
  status.textContent = '';
  status.className = 'creds-status';

  try {
    const response = await fetch('/api/credentials');
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);

    $('#cred-sandbox-client-id').value = data.sandbox?.clientId || '';
    $('#cred-sandbox-client-secret').value = data.sandbox?.clientSecret || '';
    $('#cred-sandbox-merchant-id').value = data.sandbox?.merchantId || '';
    $('#cred-live-client-id').value = data.live?.clientId || '';
    $('#cred-live-client-secret').value = data.live?.clientSecret || '';
    $('#cred-live-merchant-id').value = data.live?.merchantId || '';
    $('#cred-customer-id').value = data.customerId || DEFAULT_CUSTOMER_ID;
  } catch (error) {
    status.textContent = t('creds_load_error', { msg: error.message });
    status.className = 'creds-status error';
  }
  modal.hidden = false;
  document.body.style.overflow = 'hidden';
  setTimeout(() => $('#cred-sandbox-client-id').focus(), 50);
}

function closeCredsModal() {
  $('#creds-modal').hidden = true;
  document.body.style.overflow = '';
}

async function saveCreds() {
  const status = $('#creds-status');
  const saveButton = $('#creds-save');
  status.textContent = t('creds_saving');
  status.className = 'creds-status';
  saveButton.disabled = true;

  const payload = {
    sandbox: {
      clientId: $('#cred-sandbox-client-id').value.trim(),
      clientSecret: $('#cred-sandbox-client-secret').value.trim(),
      merchantId: $('#cred-sandbox-merchant-id').value.trim()
    },
    live: {
      clientId: $('#cred-live-client-id').value.trim(),
      clientSecret: $('#cred-live-client-secret').value.trim(),
      merchantId: $('#cred-live-merchant-id').value.trim()
    },
    customerId: $('#cred-customer-id').value.trim()
  };

  try {
    const response = await fetch('/api/credentials', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);

    status.textContent = t('creds_saved_reload');
    status.className = 'creds-status success';
    setTimeout(() => window.location.reload(), 500);
  } catch (error) {
    status.textContent = t('creds_save_error', { msg: error.message });
    status.className = 'creds-status error';
    saveButton.disabled = false;
  }
}

// ─────────────────────────────────────────────────────────────
// MOBILE MENU — hamburguesa que despliega los pills en mobile
// ─────────────────────────────────────────────────────────────

function setupMobileMenu() {
  const toggle = $('#mobile-menu-toggle');
  const pills  = $('#env-bar-pills');
  if (!toggle || !pills) return;

  const close = () => {
    pills.classList.remove('show');
    toggle.setAttribute('aria-expanded', 'false');
  };

  toggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = pills.classList.toggle('show');
    toggle.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
  });

  // Cerrar al hacer click fuera del dropdown o del toggle
  document.addEventListener('click', (e) => {
    if (!pills.classList.contains('show')) return;
    if (pills.contains(e.target) || toggle.contains(e.target)) return;
    close();
  });

  // Cerrar con Escape
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && pills.classList.contains('show')) {
      close();
      toggle.focus();
    }
  });

  // Cerrar al cambiar tamaño a desktop (evita estado inconsistente)
  let lastIsMobile = window.matchMedia('(max-width: 768px)').matches;
  window.addEventListener('resize', () => {
    const isMobile = window.matchMedia('(max-width: 768px)').matches;
    if (lastIsMobile && !isMobile) close();
    lastIsMobile = isMobile;
  });
}

function setupCredsModal() {
  $('#creds-button').addEventListener('click', openCredsModal);
  $('#creds-close').addEventListener('click', closeCredsModal);
  $('#creds-cancel').addEventListener('click', closeCredsModal);
  $('#creds-save').addEventListener('click', saveCreds);

  $('#creds-modal').addEventListener('click', (event) => {
    if (event.target.id === 'creds-modal') closeCredsModal();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !$('#creds-modal').hidden) closeCredsModal();
  });
  document.querySelectorAll('.cred-eye').forEach((button) => {
    button.addEventListener('click', () => {
      const target = document.getElementById(button.dataset.target);
      if (!target) return;
      target.type = target.type === 'password' ? 'text' : 'password';
    });
  });
}

// ─────────────────────────────────────────────────────────────
// BIND EVENTS + INIT
// ─────────────────────────────────────────────────────────────

function bindEvents() {
  setupCredsModal();
  setupMobileMenu();
  $('#saved-token-pay-button').addEventListener('click', handleSavedTokenPayment);
  $('#reset-button').addEventListener('click', () => resetFlow({ clearLogPanel: true }));
  $('#clear-logs-button').addEventListener('click', clearLogs);

  $('#saved-token-installments-select').addEventListener('change', () => {
    updatePaymentSummary(readInstallmentFromSelect($('#saved-token-installments-select')));
  });

  $('#amount').addEventListener('change', () => {
    const amount = getAmount();
    $('#amount').value = amount;
    updateEnvHint();
    updatePaymentSummary(null);
    // Recalcula installments si hay token seleccionado
    if (state.selectedTokenId) {
      loadSavedTokenFinancingOptions(state.selectedTokenId).catch(() => {});
    }
  });

  // Env switch → guardar selección + full reload de la página.
  // (El SDK v6 registra custom elements globalmente; no se puede recargar
  // con otra URL en la misma página — ver loadPayPalWebSdkV6.)
  document.querySelectorAll('input[name="paypal-env"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      try { localStorage.setItem('jsv6-vault-env', radio.value); } catch (_) {}
      window.location.reload();
    });
  });

  // Currency switch → guardar + full reload. El SDK se
  // inicializa con `locale` derivado del currency, así que cambiarlo
  // requiere re-init limpio.
  document.querySelectorAll('input[name="currency"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      try { localStorage.setItem('jsv6-vault-currency', radio.value); } catch (_) {}
      window.location.reload();
    });
  });

  // Language switch (EN/ES) — instantáneo, sin reload. Solo cambia el
  // idioma de la UI y persiste la preferencia.
  document.querySelectorAll('input[name="lang"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      setCurrentLang(radio.value);
    });
  });
}

async function init() {
  // Restaurar selección persistida ANTES de bindEvents para que los radios
  // (env, currency, lang) ya tengan los valores correctos antes de que se
  // pinten los handlers.
  restoreEnvSelection();
  // Aplicar traducciones inmediatamente — antes de cualquier render dinámico,
  // para que el primer paint del usuario tenga el idioma correcto.
  applyTranslations();
  bindEvents();
  updatePaymentSummary(null);
  updateEnvHint();
  updateAmtLabel();
  state.cmid = generateCMID();
  try {
    await loadConfig();
    await loadMerchantIds();
    await pingAccessToken();
    await loadPayPalWebSdkV6();
    await loadSavedTokens();
  } catch (error) {
    showNotification(t('notif_init_error', { msg: error.message }), 'error');
  }
}

init();
