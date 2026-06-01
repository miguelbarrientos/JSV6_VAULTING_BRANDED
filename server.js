'use strict';

/* ============================================================
   JSv6 Vaulting Branded — Server-side proxy
   ─────────────────────────────────────────────────────────────
   Express server que:
     • Sirve los estáticos desde /public
     • Proxea las llamadas REST a PayPal:
         - OAuth client_credentials (con response_type=client_token
           y target_customer_id para Vault)
         - Vault v3 (setup-tokens, payment-tokens, list, delete)
         - Orders v2 (single-capture con payment_source.token)
         - Risk transaction-contexts (STC)
         - Financing options (MSI regulares)
     • Lee/escribe credenciales en .env (Sandbox y Live)
     • Enmascara info sensible en las respuestas (access_token,
       client_secret, etc.) preservando los primeros 5 caracteres
       y enmascarando el resto con "*", manteniendo la respuesta
       COMPLETA (no truncada).
   client_secret nunca abandona el servidor.
   ============================================================ */

const express = require('express');
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const ENV_PATH = path.join(ROOT, '.env');

// Cargar .env si existe (no fallar si no)
if (fs.existsSync(ENV_PATH)) dotenv.config({ path: ENV_PATH });

const PORT = process.env.PORT || 3000;

// Bind por default a loopback (127.0.0.1) — el modal CREDS expone secretos
// para facilitar el setup del demo, así que NO queremos que un compañero
// en la misma red WiFi pueda acceder accidentalmente. Si por alguna razón
// necesitas exponer el server (p.ej. dentro de un container, prueba de
// equipo, port-forward), define `HOST=0.0.0.0 npm start` — pero asume el
// riesgo: CREDS devolverá `clientSecret` a cualquiera que llegue al puerto.
const HOST = process.env.HOST || '127.0.0.1';

// ─────────────────────────────────────────────────────────────
// .env helpers — crea el archivo si no existe
// ─────────────────────────────────────────────────────────────

// Credenciales de demo Sandbox de PayPal incluidas para que el demo
// funcione out-of-the-box en cualquier máquina sin pasos extra.
// LIVE va VACÍO a propósito — el merchant que reciba este demo debe
// ingresar SUS PROPIAS credenciales productivas en el modal CREDS.
// Jamás se distribuyen credenciales Live de PayPal junto con el demo.
const DEFAULT_ENV = `# ── PayPal Sandbox ─────────────────────────────────────────
SANDBOX_CLIENT_ID=AetBG_tJkcdYQ8tzjbBSTeSXUC4TpV8wDjIhEcdeIprHKMa4daLFsraioWHNMZQ8qsTj6H_Bao1_BRF6
SANDBOX_CLIENT_SECRET=EEpDEyOsZf98F_dd-brLGIkSSoeo6VfYzWXvYu-IEXwqrMlugzcvGcWVTEbJURLKYJF3BPvORTyvxHq0
SANDBOX_API_BASE=https://api-m.sandbox.paypal.com
SANDBOX_SDK_URL=https://www.sandbox.paypal.com/web-sdk/v6/core
SANDBOX_MERCHANT_ID=SCNFPFK46FW9L

# ── PayPal Live (sin valores — el merchant los configura desde el modal CREDS) ──
LIVE_CLIENT_ID=
LIVE_CLIENT_SECRET=
LIVE_API_BASE=https://api-m.paypal.com
LIVE_SDK_URL=https://www.paypal.com/web-sdk/v6/core
LIVE_MERCHANT_ID=

# ── Server / Demo ──────────────────────────────────────────
PORT=3000
CUSTOMER_ID=testcustomer-2026
`;

function ensureEnvExists() {
  if (!fs.existsSync(ENV_PATH)) {
    fs.writeFileSync(ENV_PATH, DEFAULT_ENV, { mode: 0o600 });
    console.log(`[server] .env not found — generated default at ${ENV_PATH}`);
  }
}

function readEnvFile() {
  ensureEnvExists();
  const raw = fs.readFileSync(ENV_PATH, 'utf8');
  return dotenv.parse(raw);
}

function writeEnvFile(parsed) {
  const lines = [];
  lines.push('# ── PayPal Sandbox ─────────────────────────────────────────');
  lines.push(`SANDBOX_CLIENT_ID=${parsed.SANDBOX_CLIENT_ID || ''}`);
  lines.push(`SANDBOX_CLIENT_SECRET=${parsed.SANDBOX_CLIENT_SECRET || ''}`);
  lines.push(`SANDBOX_API_BASE=${parsed.SANDBOX_API_BASE || 'https://api-m.sandbox.paypal.com'}`);
  lines.push(`SANDBOX_SDK_URL=${parsed.SANDBOX_SDK_URL || 'https://www.sandbox.paypal.com/web-sdk/v6/core'}`);
  lines.push(`SANDBOX_MERCHANT_ID=${parsed.SANDBOX_MERCHANT_ID || ''}`);
  lines.push('');
  lines.push('# ── PayPal Live ────────────────────────────────────────────');
  lines.push(`LIVE_CLIENT_ID=${parsed.LIVE_CLIENT_ID || ''}`);
  lines.push(`LIVE_CLIENT_SECRET=${parsed.LIVE_CLIENT_SECRET || ''}`);
  lines.push(`LIVE_API_BASE=${parsed.LIVE_API_BASE || 'https://api-m.paypal.com'}`);
  lines.push(`LIVE_SDK_URL=${parsed.LIVE_SDK_URL || 'https://www.paypal.com/web-sdk/v6/core'}`);
  lines.push(`LIVE_MERCHANT_ID=${parsed.LIVE_MERCHANT_ID || ''}`);
  lines.push('');
  lines.push('# ── Server / Demo ──────────────────────────────────────────');
  lines.push(`PORT=${parsed.PORT || '3000'}`);
  lines.push(`CUSTOMER_ID=${parsed.CUSTOMER_ID || 'testcustomer-2026'}`);
  lines.push('');
  fs.writeFileSync(ENV_PATH, lines.join('\n'), { mode: 0o600 });
}

function getCreds() {
  const e = readEnvFile();
  return {
    sandbox: {
      clientId:     e.SANDBOX_CLIENT_ID     || '',
      clientSecret: e.SANDBOX_CLIENT_SECRET || '',
      merchantId:   e.SANDBOX_MERCHANT_ID   || '',
      apiBase:      e.SANDBOX_API_BASE      || 'https://api-m.sandbox.paypal.com',
      sdkUrl:       e.SANDBOX_SDK_URL       || 'https://www.sandbox.paypal.com/web-sdk/v6/core'
    },
    live: {
      clientId:     e.LIVE_CLIENT_ID     || '',
      clientSecret: e.LIVE_CLIENT_SECRET || '',
      merchantId:   e.LIVE_MERCHANT_ID   || '',
      apiBase:      e.LIVE_API_BASE      || 'https://api-m.paypal.com',
      sdkUrl:       e.LIVE_SDK_URL       || 'https://www.paypal.com/web-sdk/v6/core'
    },
    customerId: e.CUSTOMER_ID || 'testcustomer-2026'
  };
}

// ─────────────────────────────────────────────────────────────
// MASKING — primer 5 caracteres + "*" para el resto.
// Preserva la respuesta COMPLETA (estructura, longitud, claves).
// ─────────────────────────────────────────────────────────────

const SENSITIVE_KEYS = new Set([
  'access_token', 'refresh_token', 'id_token', 'client_token',
  'client_secret', 'clientSecret',
  'authorization', 'Authorization',
  'nonce',
  'app_id', 'appId'
]);

function maskValue(v) {
  if (typeof v !== 'string') return v;
  if (v.length <= 5)   return v + '*'.repeat(Math.max(0, 5 - v.length));
  return v.slice(0, 5) + '*'.repeat(v.length - 5);
}

function maskBasicAuthHeader(v) {
  if (typeof v !== 'string') return v;
  const m = v.match(/^Basic\s+(.+)$/i);
  if (m) return `Basic ${maskValue(m[1])}`;
  const b = v.match(/^Bearer\s+(.+)$/i);
  if (b) return `Bearer ${maskValue(b[1])}`;
  return maskValue(v);
}

function maskDeep(value) {
  if (Array.isArray(value)) return value.map(maskDeep);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const lower = k.toLowerCase();
      if (lower === 'authorization') {
        out[k] = maskBasicAuthHeader(v);
      } else if (SENSITIVE_KEYS.has(k) || SENSITIVE_KEYS.has(lower)) {
        out[k] = typeof v === 'string' ? maskValue(v) : maskDeep(v);
      } else {
        out[k] = maskDeep(v);
      }
    }
    return out;
  }
  return value;
}

function isValidCMID(cmid) {
  return typeof cmid === 'string'
    && cmid.length >= 1
    && cmid.length <= 32
    && /^[0-9A-Za-z]+$/.test(cmid);
}

function buildSTCBody() {
  return {
    additional_data: [
      { key: 'sender_account_id',   value: '518ec6feed47eb04601be72bec147d96' },
      { key: 'sender_first_name',   value: 'JHON' },
      { key: 'sender_last_name',    value: 'DOE DOE' },
      { key: 'sender_email',        value: 'jdoe@paypal.com' },
      { key: 'sender_phone',        value: '9511688216' },
      { key: 'sender_country_code', value: 'MX' },
      { key: 'sender_create_date',  value: '2020-12-10T13:52:19-06:00' },
      { key: 'highrisk_txn_flag',   value: '0' },
      { key: 'vertical',            value: 'Retail' },
      { key: 'cd_string_one',       value: '1' },
      { key: 'cd_string_two',       value: 'Playera Nike etc' }
    ]
  };
}

// ─────────────────────────────────────────────────────────────
// Token cache (en memoria) — un access_token por entorno
// Para el flujo VAULT necesitamos client_token con target_customer_id,
// pero como el target_customer puede cambiar (modal CREDS), ese token
// NO se cachea — se obtiene fresh en /api/vault/client-token.
// El access_token "normal" (sin target_customer) sí se cachea para
// el resto de llamadas REST (orders, vault server-to-server, etc.).
// ─────────────────────────────────────────────────────────────

const tokenCache = {
  sandbox: { token: '', expiresAt: 0 },
  live:    { token: '', expiresAt: 0 }
};

/**
 * Hace una llamada cruda a `POST /v1/oauth2/token` de PayPal y devuelve
 * el access_token (o client_token, según los opts). NO cachea — el caller
 * decide si guardar el resultado en `tokenCache`.
 *
 * Modos:
 *   • Plain (sin opts): grant_type=client_credentials → access_token
 *     normal usado para llamar a las APIs REST (orders, vault, etc.)
 *     desde el server.
 *
 *   • opts.responseType='client_token' + opts.targetCustomerId='<id>':
 *     genera un client_token que el SDK del navegador (JSv6) usa al
 *     `createInstance({ clientToken })`. Esto ata la sesión del SDK al
 *     customer del merchant — es lo que permite que el flujo de vault
 *     guarde el token bajo el customer correcto.
 *
 * @returns { status, rawData, log } — rawData es la respuesta completa
 *          enmascarada (con .access_token vivo para uso interno); log es
 *          la entrada lista para el panel del cliente.
 */
async function fetchAccessTokenRaw(env, opts = {}) {
  const creds = getCreds()[env];
  if (!creds.clientId || !creds.clientSecret) {
    throw new Error(`Missing ${env.toUpperCase()} credentials in .env`);
  }
  const auth = Buffer.from(`${creds.clientId}:${creds.clientSecret}`).toString('base64');
  const url  = `${creds.apiBase}/v1/oauth2/token`;

  const params = new URLSearchParams();
  params.append('grant_type', 'client_credentials');
  if (opts.responseType) params.append('response_type', opts.responseType);
  if (opts.targetCustomerId) params.append('target_customer_id', opts.targetCustomerId);
  const body = params.toString();

  const r = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${auth}`,
      'Content-Type':  'application/x-www-form-urlencoded'
    },
    body
  });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch (_) { data = text; }

  return {
    status: r.status,
    rawData: data,
    log: {
      method:   'POST',
      endpoint: url,
      status:   r.status,
      request: {
        headers: {
          'Authorization': maskBasicAuthHeader(`Basic ${auth}`),
          'Content-Type':  'application/x-www-form-urlencoded'
        },
        body
      },
      response: maskDeep(data)
    }
  };
}

/**
 * Devuelve un access_token válido para `env` ('sandbox'|'live'), cacheado
 * en memoria. Si ya hay uno con > 60s de vida útil, lo reutiliza sin
 * pegar a PayPal — esto reduce la latencia de TODAS las APIs REST del
 * server (orders, vault, financing, stc) que necesitan Authorization
 * Bearer.
 *
 * TTL: PayPal devuelve `expires_in` (típicamente 32400s = 9h). Cacheamos
 * por (expires_in - 60s) como margen de seguridad para evitar usar un
 * token a punto de expirar.
 *
 * El cache vive solo en memoria del proceso Node — al reiniciar el server
 * o al sobreescribir creds desde el modal, se invalida (ver `app.post('/api/credentials')`).
 */
async function getAccessToken(env) {
  const cache = tokenCache[env];
  const now = Date.now();
  // Cache hit: token vigente con > 60s antes de expirar → reutilizar.
  if (cache.token && cache.expiresAt - 60_000 > now) {
    return { token: cache.token, log: null };
  }
  // Cache miss: pegamos a /v1/oauth2/token. NO usamos opts.responseType
  // aquí — este es el token "generic merchant" para las APIs REST.
  const { status, rawData, log } = await fetchAccessTokenRaw(env);
  if (status >= 400 || !rawData?.access_token) {
    return { token: '', log, error: rawData };
  }
  cache.token = rawData.access_token;
  cache.expiresAt = now + Number(rawData.expires_in || 300) * 1000;
  return { token: cache.token, log };
}

async function callSTCRaw(env, cmid, stcBody, accessToken) {
  const creds = getCreds()[env];
  const url = `${creds.apiBase}/v1/risk/transaction-contexts/${encodeURIComponent(creds.merchantId)}/${encodeURIComponent(cmid)}`;
  const sentHeaders = {
    'Authorization': `Bearer ${accessToken}`,
    'Content-Type':  'application/json'
  };
  const r = await fetch(url, {
    method:  'PUT',
    headers: sentHeaders,
    body:    JSON.stringify(stcBody)
  });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch (_) { data = text || null; }

  return {
    status: r.status,
    data,
    log: {
      method:   'PUT',
      endpoint: url,
      status:   r.status,
      request: {
        headers: maskDeep(sentHeaders),
        body:    stcBody
      },
      response: maskDeep(data)
    }
  };
}

// ─────────────────────────────────────────────────────────────
// Express app
// ─────────────────────────────────────────────────────────────

const app = express();
app.use(express.json({ limit: '2mb' }));

// No-cache para todos los estáticos: es un demo de desarrollo y
// queremos que cualquier cambio en public/* se refleje en el
// siguiente refresh sin tener que hacer hard-reload.
app.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

app.use(express.static(PUBLIC_DIR, {
  extensions: ['html'],
  etag: false,
  lastModified: false,
  cacheControl: false
}));

// GET /api/health — sanity check
app.get('/api/health', (_req, res) => {
  res.json({ ok: true, ts: Date.now() });
});

// GET /api/config — datos PÚBLICOS necesarios para iniciar el SDK v6
app.get('/api/config', (_req, res) => {
  const creds = getCreds();
  res.json({
    sandbox: {
      clientId: creds.sandbox.clientId,
      apiBase:  creds.sandbox.apiBase,
      sdkUrl:   creds.sandbox.sdkUrl
    },
    live: {
      clientId: creds.live.clientId,
      apiBase:  creds.live.apiBase,
      sdkUrl:   creds.live.sdkUrl
    },
    customerId: creds.customerId
  });
});

// GET /api/credentials — devuelve client_id, client_secret, merchant_id, customer_id
// (se usan para precargar el modal CREDS).
app.get('/api/credentials', (_req, res) => {
  const creds = getCreds();
  res.json({
    sandbox: {
      clientId:     creds.sandbox.clientId,
      clientSecret: creds.sandbox.clientSecret,
      merchantId:   creds.sandbox.merchantId
    },
    live: {
      clientId:     creds.live.clientId,
      clientSecret: creds.live.clientSecret,
      merchantId:   creds.live.merchantId
    },
    customerId: creds.customerId
  });
});

// POST /api/credentials — sobreescribe .env, invalida el cache de tokens.
app.post('/api/credentials', (req, res) => {
  const { sandbox, live, customerId } = req.body || {};
  if (!sandbox || !live) {
    return res.status(400).json({ error: 'Both sandbox and live credentials are required' });
  }
  const parsed = readEnvFile();
  parsed.SANDBOX_CLIENT_ID     = String(sandbox.clientId     || '').trim();
  parsed.SANDBOX_CLIENT_SECRET = String(sandbox.clientSecret || '').trim();
  parsed.SANDBOX_MERCHANT_ID   = String(sandbox.merchantId   || '').trim();
  parsed.LIVE_CLIENT_ID        = String(live.clientId        || '').trim();
  parsed.LIVE_CLIENT_SECRET    = String(live.clientSecret    || '').trim();
  parsed.LIVE_MERCHANT_ID      = String(live.merchantId      || '').trim();
  if (typeof customerId === 'string') {
    parsed.CUSTOMER_ID = customerId.trim();
  }

  try {
    writeEnvFile(parsed);
    tokenCache.sandbox = { token: '', expiresAt: 0 };
    tokenCache.live    = { token: '', expiresAt: 0 };
    res.json({ ok: true, message: 'Credentials saved to .env' });
  } catch (e) {
    res.status(500).json({ error: 'Could not write .env: ' + e.message });
  }
});

// POST /api/oauth/token — fuerza un OAuth client_credentials normal (sin client_token)
// y devuelve la entrada de log con la respuesta completa enmascarada.
// Útil para que la UI muestre el log de OAuth aunque ya esté cacheado.
app.post('/api/oauth/token', async (req, res) => {
  const env = req.body?.env === 'live' ? 'live' : 'sandbox';
  try {
    const { status, rawData, log } = await fetchAccessTokenRaw(env);
    if (status < 400 && rawData?.access_token) {
      tokenCache[env].token = rawData.access_token;
      tokenCache[env].expiresAt = Date.now() + Number(rawData.expires_in || 300) * 1000;
    }
    res.status(status).json({ log });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────────────────────
// Vault: client-token (OAuth con response_type=client_token + target_customer_id)
// ─────────────────────────────────────────────────────────────

/**
 * POST /api/vault/client-token  { env }
 *
 * Genera un `client_token` (variante de OAuth) para que el SDK v6 del
 * navegador haga `paypal.createInstance({ clientToken })` ATADO al
 * customer del merchant. Sin este token, el SDK no sabe a quién asociar
 * el vaultSetupToken cuando el comprador aprueba.
 *
 * Request body: { env: 'sandbox'|'live' }
 * Response: {
 *   clientToken: <string>,       // el access_token de OAuth con scope vault
 *   customerId:  <string>,       // mismo que viene en .env CUSTOMER_ID
 *   expiresIn:   <number>,       // segundos
 *   log: <entry>                 // log de la llamada para el panel
 * }
 */
app.post('/api/vault/client-token', async (req, res) => {
  const env = req.body?.env === 'live' ? 'live' : 'sandbox';
  const creds = getCreds();
  const customerId = creds.customerId;
  if (!customerId) {
    return res.status(400).json({ error: 'CUSTOMER_ID is empty in .env' });
  }
  try {
    const { status, rawData, log } = await fetchAccessTokenRaw(env, {
      responseType: 'client_token',
      targetCustomerId: customerId
    });
    if (status >= 400 || !rawData?.access_token) {
      return res.status(status || 500).json({ error: 'Could not obtain client_token', log, data: maskDeep(rawData) });
    }
    res.status(status).json({
      clientToken: rawData.access_token,
      customerId,
      expiresIn: Number(rawData.expires_in || 0),
      log
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────────────────────
// Vault: setup-token   POST /v3/vault/setup-tokens
// ─────────────────────────────────────────────────────────────

function buildSetupTokenPayload(customerId) {
  return {
    customer: { id: customerId },
    payment_source: {
      paypal: {
        description: 'JSv6 Vaulting Branded Demo',
        // usage_type=MERCHANT: integración single-merchant estándar.
        // PLATFORM solo aplica si tu cuenta PayPal tiene habilitados los
        // permisos de marketplace/multi-party. La mayoría de cuentas Live
        // estándar regresan NOT_ENABLED_TO_VAULT_PAYMENT_SOURCE (403)
        // con PLATFORM y funcionan correctamente con MERCHANT.
        usage_type: 'MERCHANT',
        customer_type: 'CONSUMER',
        usage_pattern: 'IMMEDIATE',
        permit_multiple_payment_tokens: true,
        experience_context: {
          brand_name: 'JSv6 Vaulting Branded Demo',
          locale: 'es-MX',
          shipping_preference: 'SET_PROVIDED_ADDRESS',
          payment_method_preference: 'IMMEDIATE_PAYMENT_REQUIRED',
          return_url: 'https://example.com/returnUrl',
          cancel_url: 'https://example.com/cancelUrl'
        },
        shipping: {
          name: { full_name: 'John Doe' },
          address: {
            address_line_1: 'Mariano Escobedo 476 Piso 14',
            address_line_2: 'Colonia Anzures',
            admin_area_2: 'Miguel Hidalgo',
            admin_area_1: 'Ciudad de Mexico',
            postal_code: '11590',
            country_code: 'MX'
          }
        }
      }
    }
  };
}

/**
 * POST /api/vault/setup-token  { env }
 *
 * Crea un Vault Setup Token (POST /v3/vault/setup-tokens). Esto es el
 * primer paso del flujo de vaulting branded:
 *
 *   Browser SDK → saveSession.start({}, setupTokenPromise)
 *   El SDK lee el setup token, redirige al popup de PayPal, el comprador
 *   aprueba, y el SDK llama nuestro `onApprove({ vaultSetupToken })`.
 *
 * Importante:
 *   • NO se envía `PayPal-Client-Metadata-Id` aquí (regla del API v3 Vault).
 *   • `usage_type: 'MERCHANT'` para que funcione en cuentas single-merchant.
 *     PLATFORM requiere permisos especiales de marketplace.
 *   • `customer.id` viaja en el body (no como query). PayPal lo respeta tal
 *     cual y vuelve a aparecer en el payment token canjeado.
 */
app.post('/api/vault/setup-token', async (req, res) => {
  const env = req.body?.env === 'live' ? 'live' : 'sandbox';
  const creds = getCreds();
  const customerId = creds.customerId;
  if (!customerId) return res.status(400).json({ error: 'CUSTOMER_ID is empty in .env' });

  try {
    const tokenRes = await getAccessToken(env);
    if (!tokenRes.token) {
      return res.status(401).json({ error: 'Could not obtain access token', oauthLog: tokenRes.log });
    }
    const apiBase = creds[env].apiBase;
    const url = `${apiBase}/v3/vault/setup-tokens`;
    const requestId = crypto.randomUUID();
    const payload = buildSetupTokenPayload(customerId);
    const sentHeaders = {
      'Authorization':     `Bearer ${tokenRes.token}`,
      'Content-Type':      'application/json',
      'PayPal-Request-Id': requestId
      // NO PayPal-Client-Metadata-Id (regla §11.1)
    };
    const r = await fetch(url, {
      method: 'POST',
      headers: sentHeaders,
      body: JSON.stringify(payload)
    });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch (_) { data = text; }

    res.status(r.status).json({
      oauthLog: tokenRes.log || null,
      log: {
        method: 'POST',
        endpoint: url,
        status: r.status,
        request: { headers: maskDeep(sentHeaders), body: payload },
        response: maskDeep(data)
      },
      vaultSetupToken: data?.id || null,
      data: maskDeep(data)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────────────────────
// Vault: payment-token (canjeo SETUP_TOKEN → payment token)
//   POST /v3/vault/payment-tokens
// ─────────────────────────────────────────────────────────────

/**
 * POST /api/vault/payment-token  { env, vaultSetupToken }
 *
 * Canjea un Vault Setup Token (aprobado por el comprador en PayPal) por
 * un Payment Token persistente. POST /v3/vault/payment-tokens con
 * `payment_source.token = { id, type: 'SETUP_TOKEN' }`.
 *
 * El response trae el token completo con `id`, `customer.id`, y
 * `payment_source.paypal.email_address` — todo lo que necesitamos para
 * pintar la cuenta guardada de inmediato en el UI (sin esperar el GET
 * de listado, que tiene delay de propagación).
 */
app.post('/api/vault/payment-token', async (req, res) => {
  const env = req.body?.env === 'live' ? 'live' : 'sandbox';
  const vaultSetupToken = String(req.body?.vaultSetupToken || '').trim();
  if (!vaultSetupToken) return res.status(400).json({ error: 'Missing vaultSetupToken' });
  const creds = getCreds();
  const customerId = creds.customerId;
  if (!customerId) return res.status(400).json({ error: 'CUSTOMER_ID is empty in .env' });

  try {
    const tokenRes = await getAccessToken(env);
    if (!tokenRes.token) {
      return res.status(401).json({ error: 'Could not obtain access token', oauthLog: tokenRes.log });
    }
    const apiBase = creds[env].apiBase;
    const url = `${apiBase}/v3/vault/payment-tokens`;
    const requestId = crypto.randomUUID();
    const payload = {
      customer: { id: customerId },
      payment_source: {
        token: { id: vaultSetupToken, type: 'SETUP_TOKEN' }
      }
    };
    const sentHeaders = {
      'Authorization':     `Bearer ${tokenRes.token}`,
      'Content-Type':      'application/json',
      'PayPal-Request-Id': requestId
    };
    const r = await fetch(url, {
      method: 'POST',
      headers: sentHeaders,
      body: JSON.stringify(payload)
    });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch (_) { data = text; }

    res.status(r.status).json({
      oauthLog: tokenRes.log || null,
      log: {
        method: 'POST',
        endpoint: url,
        status: r.status,
        request: { headers: maskDeep(sentHeaders), body: payload },
        response: maskDeep(data)
      },
      paymentTokenId: data?.id || null,
      customerId,
      paymentSource: data?.payment_source || null,
      data: maskDeep(data)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────────────────────
// Vault: list / delete
// ─────────────────────────────────────────────────────────────

// GET /api/vault/payment-tokens?env=sandbox&customer_id=...
app.get('/api/vault/payment-tokens', async (req, res) => {
  const env = req.query.env === 'live' ? 'live' : 'sandbox';
  const creds = getCreds();
  const customerId = String(req.query.customer_id || creds.customerId || '').trim();
  if (!customerId) return res.status(400).json({ error: 'Missing customer_id' });

  try {
    const tokenRes = await getAccessToken(env);
    if (!tokenRes.token) {
      return res.status(401).json({ error: 'Could not obtain access token', oauthLog: tokenRes.log });
    }
    const apiBase = creds[env].apiBase;
    const url = `${apiBase}/v3/vault/payment-tokens?customer_id=${encodeURIComponent(customerId)}`;
    const sentHeaders = {
      'Authorization': `Bearer ${tokenRes.token}`,
      'Content-Type':  'application/json'
    };
    const r = await fetch(url, { method: 'GET', headers: sentHeaders });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch (_) { data = text; }

    res.status(r.status).json({
      oauthLog: tokenRes.log || null,
      log: {
        method: 'GET',
        endpoint: url,
        status: r.status,
        request: { headers: maskDeep(sentHeaders) },
        response: maskDeep(data)
      },
      paymentTokens: Array.isArray(data?.payment_tokens) ? data.payment_tokens : [],
      data: maskDeep(data)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/**
 * DELETE /api/vault/payment-tokens/:id?env=sandbox
 *
 * Borra un payment token del Vault. PayPal devuelve 204 No Content en
 * éxito — Express despoja el body de respuestas 204 por estándar HTTP,
 * así que mapeamos el status del wrapper a 200 para que el cliente reciba
 * `log` + `oauthLog` y los pinte en el panel.
 *
 * Dispara desde DOS lugares en el cliente:
 *   1. Click del usuario en el ícono basura.
 *   2. Auto-delete tras un pago fallido (best practice — ver
 *      `autoDeleteTokenAfterPaymentFailure` en public/app.js).
 */
app.delete('/api/vault/payment-tokens/:id', async (req, res) => {
  const env = req.query.env === 'live' ? 'live' : 'sandbox';
  const id = req.params.id;
  if (!id) return res.status(400).json({ error: 'Missing token id' });
  const creds = getCreds();

  try {
    const tokenRes = await getAccessToken(env);
    if (!tokenRes.token) {
      return res.status(401).json({ error: 'Could not obtain access token', oauthLog: tokenRes.log });
    }
    const apiBase = creds[env].apiBase;
    const url = `${apiBase}/v3/vault/payment-tokens/${encodeURIComponent(id)}`;
    const sentHeaders = {
      'Authorization': `Bearer ${tokenRes.token}`,
      'Content-Type':  'application/json'
    };
    const r = await fetch(url, { method: 'DELETE', headers: sentHeaders });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch (_) { data = text || null; }

    // Importante: PayPal regresa 204 No Content en éxito, pero Express
    // elimina el body cuando el response tiene status 204 (HTTP estándar).
    // Esto haría que el cliente no reciba `log/oauthLog`. Usamos 200 como
    // status del wrapper, y guardamos el status real de PayPal en log.status.
    const wrapperStatus = r.status === 204 ? 200 : r.status;
    res.status(wrapperStatus).json({
      upstreamStatus: r.status,
      oauthLog: tokenRes.log || null,
      log: {
        method: 'DELETE',
        endpoint: url,
        status: r.status,
        request: { headers: maskDeep(sentHeaders) },
        response: maskDeep(data)
      },
      data: maskDeep(data)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────────────────────
// Financing options (MSI regulares)
//   POST /v1/credit/calculated-financing-options
// ─────────────────────────────────────────────────────────────

// POST /api/financing-options  { env, payload }
app.post('/api/financing-options', async (req, res) => {
  const env = req.body?.env === 'live' ? 'live' : 'sandbox';
  const payload = req.body?.payload;
  if (!payload) return res.status(400).json({ error: 'Missing payload' });
  const creds = getCreds();

  try {
    const tokenRes = await getAccessToken(env);
    if (!tokenRes.token) {
      return res.status(401).json({ error: 'Could not obtain access token', oauthLog: tokenRes.log });
    }
    const apiBase = creds[env].apiBase;
    const url = `${apiBase}/v1/credit/calculated-financing-options`;
    const sentHeaders = {
      'Authorization': `Bearer ${tokenRes.token}`,
      'Content-Type':  'application/json'
    };
    const r = await fetch(url, {
      method: 'POST',
      headers: sentHeaders,
      body: JSON.stringify(payload)
    });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch (_) { data = text; }

    res.status(r.status).json({
      oauthLog: tokenRes.log || null,
      log: {
        method: 'POST',
        endpoint: url,
        status: r.status,
        request: { headers: maskDeep(sentHeaders), body: payload },
        response: maskDeep(data)
      },
      data: maskDeep(data)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─────────────────────────────────────────────────────────────
// Orders v2 (single-capture con payment_source.token)
// ─────────────────────────────────────────────────────────────

/**
 * POST /api/orders  { env, cmid, requestId?, negTest?, payload }
 *
 * Create Order single-step capture con `payment_source.token`. PayPal
 * procesa creación + captura en una sola llamada — no hace falta luego
 * llamar a /capture (excepto como fallback defensivo si la orden quedara
 * en APPROVED en vez de COMPLETED, lo cual es raro).
 *
 * Headers que el server agrega:
 *   • Authorization: Bearer {access_token}
 *   • Content-Type: application/json
 *   • PayPal-Client-Metadata-Id: {cmid}    ← obligatorio para Risk
 *   • PayPal-Request-Id: {uuid}            ← idempotencia
 *   • PayPal-Mock-Response: {...}          ← solo en negative testing
 *
 * Body (viene del cliente):
 *   • intent: 'CAPTURE'
 *   • payment_source.token: { id, type: 'PAYMENT_METHOD_TOKEN', attributes? }
 *   • purchase_units, payer, etc.
 *
 * Negative testing (solo Sandbox):
 *   • negTest='INSTRUMENT_DECLINED' → header PayPal-Mock-Response simula decline del issuer.
 *   • negTest='TRANSACTION_REFUSED' → header PayPal-Mock-Response simula rechazo de Risk.
 *   Útil para probar el flujo de error y la nueva política de auto-delete.
 */
app.post('/api/orders', async (req, res) => {
  const env  = req.body?.env === 'live' ? 'live' : 'sandbox';
  const cmid = String(req.body?.cmid || '');
  const negTest = String(req.body?.negTest || 'none');
  const payload = req.body?.payload;
  const requestId = String(req.body?.requestId || crypto.randomUUID());
  if (!payload) return res.status(400).json({ error: 'Missing payload' });
  if (!isValidCMID(cmid)) return res.status(400).json({ error: 'Invalid CMID' });
  const creds = getCreds()[env];

  try {
    const tokenRes = await getAccessToken(env);
    if (!tokenRes.token) {
      return res.status(401).json({ error: 'Could not obtain access token', oauthLog: tokenRes.log });
    }

    const url = `${creds.apiBase}/v2/checkout/orders`;
    const sentHeaders = {
      'Authorization':              `Bearer ${tokenRes.token}`,
      'Content-Type':               'application/json',
      'PayPal-Client-Metadata-Id':  cmid,
      'PayPal-Request-Id':          requestId
    };
    if (negTest === 'INSTRUMENT_DECLINED' || negTest === 'TRANSACTION_REFUSED') {
      sentHeaders['PayPal-Mock-Response'] = JSON.stringify({ mock_application_codes: negTest });
    }
    const r = await fetch(url, {
      method: 'POST',
      headers: sentHeaders,
      body: JSON.stringify(payload)
    });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch (_) { data = text; }

    res.status(r.status).json({
      oauthLog: tokenRes.log || null,
      log: {
        method:   'POST',
        endpoint: url,
        status:   r.status,
        request: {
          headers: maskDeep(sentHeaders),
          body:    payload
        },
        response: maskDeep(data)
      },
      data: maskDeep(data)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// GET /api/orders/:id?env=sandbox — detalle enriquecido (no bloqueante)
app.get('/api/orders/:id', async (req, res) => {
  const env = req.query.env === 'live' ? 'live' : 'sandbox';
  const orderId = req.params.id;
  const creds = getCreds()[env];

  try {
    const tokenRes = await getAccessToken(env);
    if (!tokenRes.token) {
      return res.status(401).json({ error: 'Could not obtain access token', oauthLog: tokenRes.log });
    }
    const url = `${creds.apiBase}/v2/checkout/orders/${encodeURIComponent(orderId)}`;
    const sentHeaders = {
      'Authorization': `Bearer ${tokenRes.token}`,
      'Content-Type':  'application/json'
    };
    const r = await fetch(url, { method: 'GET', headers: sentHeaders });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch (_) { data = text; }

    res.status(r.status).json({
      oauthLog: tokenRes.log || null,
      log: {
        method:   'GET',
        endpoint: url,
        status:   r.status,
        request:  { headers: maskDeep(sentHeaders) },
        response: maskDeep(data)
      },
      data: maskDeep(data)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// POST /api/orders/:id/capture — fallback (raramente usado en single-capture)
app.post('/api/orders/:id/capture', async (req, res) => {
  const env  = req.body?.env === 'live' ? 'live' : 'sandbox';
  const cmid = String(req.body?.cmid || '');
  const requestId = String(req.body?.requestId || crypto.randomUUID());
  const orderId = req.params.id;
  const creds = getCreds()[env];
  if (!isValidCMID(cmid)) return res.status(400).json({ error: 'Invalid CMID' });

  try {
    const tokenRes = await getAccessToken(env);
    if (!tokenRes.token) {
      return res.status(401).json({ error: 'Could not obtain access token', oauthLog: tokenRes.log });
    }
    const url = `${creds.apiBase}/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`;
    const sentHeaders = {
      'Authorization':              `Bearer ${tokenRes.token}`,
      'Content-Type':               'application/json',
      'PayPal-Client-Metadata-Id':  cmid,
      'PayPal-Request-Id':          requestId
    };
    const r = await fetch(url, {
      method: 'POST',
      headers: sentHeaders,
      body: '{}'
    });
    const text = await r.text();
    let data; try { data = JSON.parse(text); } catch (_) { data = text; }

    res.status(r.status).json({
      oauthLog: tokenRes.log || null,
      log: {
        method:   'POST',
        endpoint: url,
        status:   r.status,
        request: {
          headers: maskDeep(sentHeaders),
          body:    {}
        },
        response: maskDeep(data)
      },
      data: maskDeep(data)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// PUT /api/stc — Set Transaction Context
app.put('/api/stc', async (req, res) => {
  const env  = req.body?.env === 'live' ? 'live' : 'sandbox';
  const cmid = String(req.body?.cmid || '');
  const stcBody = req.body?.body || buildSTCBody();
  const creds = getCreds()[env];

  if (!creds.merchantId || !cmid) {
    return res.json({ skipped: true, reason: 'missing merchantId or cmid' });
  }
  if (!isValidCMID(cmid)) return res.status(400).json({ error: 'Invalid CMID' });
  try {
    const tokenRes = await getAccessToken(env);
    if (!tokenRes.token) {
      return res.status(401).json({ error: 'Could not obtain access token', oauthLog: tokenRes.log });
    }
    const { status, data, log } = await callSTCRaw(env, cmid, stcBody, tokenRes.token);

    res.status(status).json({
      oauthLog: tokenRes.log || null,
      log,
      data: maskDeep(data)
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Fallback: cualquier ruta no-API → index.html (SPA-friendly)
app.get('*', (_req, res) => {
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

// ─────────────────────────────────────────────────────────────
// Boot
// ─────────────────────────────────────────────────────────────

ensureEnvExists();

if (typeof fetch !== 'function') {
  console.error('✗ This server needs Node.js 18+ (built-in fetch).');
  process.exit(1);
}

app.listen(PORT, HOST, () => {
  const displayHost = HOST === '0.0.0.0' ? '<all interfaces>' : HOST;
  console.log(`✓ JSv6 Vaulting Branded demo server running at http://${displayHost}:${PORT}`);
  console.log(`  .env path: ${ENV_PATH}`);
  if (HOST === '0.0.0.0') {
    console.log('  ⚠️  HOST=0.0.0.0 — server reachable from LAN. CREDS modal exposes secrets; use only on trusted networks.');
  }
});
