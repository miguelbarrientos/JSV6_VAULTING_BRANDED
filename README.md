# PayPal JSv6 Vaulting Branded

[![Node.js >=18](https://img.shields.io/badge/Node.js-%3E%3D18-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)
[![Express 4.18](https://img.shields.io/badge/Express-4.18-000000?style=for-the-badge&logo=express&logoColor=white)](https://expressjs.com)
[![PayPal Web SDK v6](https://img.shields.io/badge/PayPal-Web%20SDK%20v6-003087?style=for-the-badge&logo=paypal&logoColor=white)](https://developer.paypal.com)
[![Sandbox + Live](https://img.shields.io/badge/Environments-Sandbox%20%2B%20Live-0070BA?style=for-the-badge)](https://developer.paypal.com)
[![Vaulting Branded](https://img.shields.io/badge/Flow-Vaulting%20Branded-ffc439?style=for-the-badge)](https://developer.paypal.com)

Demo server-side de **PayPal Vaulting Branded con Web SDK v6**. La app permite guardar una cuenta PayPal en Vault mediante el botón branded de PayPal y cobrar posteriormente con `payment_source.token` usando Orders v2 en modo `intent=CAPTURE`.

El proyecto está construido con **Node.js 18+**, **Express 4** y `fetch` nativo. El navegador nunca llama directamente a las APIs REST de PayPal: todas las operaciones pasan por `server.js`, que obtiene OAuth tokens, agrega headers de riesgo/idempotencia y enmascara valores sensibles en el panel de logs.

## Qué Incluye

- Tokenización PayPal con `createPayPalSavePaymentSession` y `paymentFlow: "VAULT_WITHOUT_PAYMENT"`.
- Canje de `setup_token` a `payment_token` persistente en `/v3/vault/payment-tokens`.
- Listado y eliminación de payment tokens por `customer_id`.
- Pago con cuenta guardada mediante single-step capture en `/v2/checkout/orders`.
- Consulta de MSI/financiamiento con `/v1/credit/calculated-financing-options`.
- CMID, Fraudnet lazy-load y STC (`PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}`) antes del cobro.
- Negative testing en Sandbox con `PayPal-Mock-Response` para `INSTRUMENT_DECLINED` y `TRANSACTION_REFUSED`.
- Auto-delete de tokens cuando el pago falla por señales asociadas al instrumento guardado.
- UI bilingüe EN/ES, selector Sandbox/Live, selector MXN/USD, modal CREDS y panel de logs.

## Requisitos

- Node.js 18 o superior.
- Cuenta PayPal Business Sandbox con Vaulting habilitado para la app usada en el demo.
- Credenciales PayPal: `Client ID`, `Client Secret` y `Merchant ID`.

## Ejecución Rápida

```bash
cd JSV6_VAULTING_BRANDED_app
npm install
npm run dev
```

Abre la app en:

```text
http://127.0.0.1:3000/
```

Para confirmar que el servidor está arriba:

```bash
curl http://127.0.0.1:3000/api/health
```

Scripts disponibles:

```bash
npm run dev   # node --watch server.js
npm start     # node server.js
```

Si no existe `.env`, el servidor genera uno automáticamente al arrancar con valores Sandbox de demo definidos en `server.js`. `.env.example` se mantiene como plantilla limpia con placeholders para nuevas instalaciones. Para usar tus propias credenciales, edita `.env` o usa el botón `CREDS` desde la UI.

## Seguridad

Esta aplicación es un demo local, no una base lista para producción.

- El servidor escucha por defecto en `127.0.0.1` para limitar el acceso al equipo local.
- El modal `CREDS` lee y actualiza `.env` desde el navegador; por eso no debe exponerse en redes compartidas.
- El panel de logs enmascara `Authorization`, OAuth tokens, client tokens y secretos antes de mostrarlos.
- Aún con masking, cualquier persona con acceso al puerto puede abrir `CREDS` y ver/modificar credenciales.
- No uses credenciales Live reales en este demo si vas a compartir pantalla, grabar la sesión o exponer el puerto.

Para exponerlo temporalmente fuera de loopback:

```bash
HOST=0.0.0.0 npm start
```

Hazlo solo en redes de confianza y durante el menor tiempo posible.

## Variables de Entorno

| Variable | Descripción | Default / ejemplo |
| --- | --- | --- |
| `SANDBOX_CLIENT_ID` | Client ID de la app Sandbox. | Placeholder en `.env.example`; valor de demo si el server crea `.env`. |
| `SANDBOX_CLIENT_SECRET` | Client Secret de la app Sandbox. | Placeholder en `.env.example`; valor de demo si el server crea `.env`. |
| `SANDBOX_API_BASE` | Base URL REST Sandbox. | `https://api-m.sandbox.paypal.com` |
| `SANDBOX_SDK_URL` | URL del PayPal Web SDK v6 Sandbox. | `https://www.sandbox.paypal.com/web-sdk/v6/core` |
| `SANDBOX_MERCHANT_ID` | Merchant ID usado para STC/Fraudnet. | Requerido para STC. |
| `LIVE_CLIENT_ID` | Client ID Live. | Vacío por defecto. |
| `LIVE_CLIENT_SECRET` | Client Secret Live. | Vacío por defecto. |
| `LIVE_API_BASE` | Base URL REST Live. | `https://api-m.paypal.com` |
| `LIVE_SDK_URL` | URL del PayPal Web SDK v6 Live. | `https://www.paypal.com/web-sdk/v6/core` |
| `LIVE_MERCHANT_ID` | Merchant ID Live usado para STC/Fraudnet. | Vacío por defecto. |
| `PORT` | Puerto del servidor Express. | `3000` |
| `HOST` | Interfaz de red donde escucha Express. | `127.0.0.1` |
| `CUSTOMER_ID` | Customer ID del merchant para asociar tokens en Vault. | `testcustomer-2026` |

## Flujo de Tokenización

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Comprador
    participant UI as Browser / public/app.js
    participant Server as Express / server.js
    participant PayPal as PayPal REST + Web SDK

    Buyer->>UI: Selecciona agregar cuenta PayPal
    UI->>Server: POST /api/vault/client-token
    Server->>PayPal: POST /v1/oauth2/token response_type=client_token
    PayPal-->>Server: access_token usado como clientToken
    Server-->>UI: clientToken + customerId
    UI->>PayPal: Carga web-sdk/v6/core
    UI->>UI: paypal.createInstance({ clientToken, components:["paypal-payments"] })
    UI->>UI: createPayPalSavePaymentSession({ commit:false })
    Buyer->>UI: Click en botón PayPal
    UI->>Server: POST /api/vault/setup-token
    Server->>PayPal: POST /v3/vault/setup-tokens usage_type=MERCHANT
    PayPal-->>Server: vaultSetupToken
    Server-->>UI: vaultSetupToken
    UI->>PayPal: saveSession.start({ presentationMode:"auto" }, setupTokenPromise)
    Buyer->>PayPal: Aprueba guardar cuenta
    PayPal-->>UI: onApprove({ vaultSetupToken })
    UI->>Server: POST /api/vault/payment-token
    Server->>PayPal: POST /v3/vault/payment-tokens
    PayPal-->>Server: payment token persistente
    Server-->>UI: token + payment_source.paypal
    UI-->>Buyer: Muestra cuenta PayPal guardada
```

## Flujo de Pago con Token Guardado

```mermaid
sequenceDiagram
    autonumber
    actor Buyer as Comprador
    participant UI as Browser / public/app.js
    participant Server as Express / server.js
    participant PayPal as PayPal REST

    Buyer->>UI: Selecciona cuenta guardada
    UI->>Server: POST /api/financing-options
    Server->>PayPal: POST /v1/credit/calculated-financing-options
    PayPal-->>Server: financing_options
    Server-->>UI: Opciones de MSI
    Buyer->>UI: Confirma pago
    UI->>UI: Genera CMID y carga Fraudnet si aplica
    UI->>Server: PUT /api/stc
    Server->>PayPal: PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}
    PayPal-->>Server: 204 o error best-effort
    UI->>Server: POST /api/orders
    Server->>PayPal: POST /v2/checkout/orders con payment_source.token
    PayPal-->>Server: Orden creada/capturada o error
    Server-->>UI: Resultado y logs enmascarados
    UI-->>Buyer: Recibo, decline o mensaje de error
```

## Endpoints Locales

| Método | Ruta | Uso |
| --- | --- | --- |
| `GET` | `/api/health` | Sanity check del servidor. |
| `GET` | `/api/config` | Devuelve datos públicos para inicializar la UI: client IDs, API base, SDK URL y `customerId`. |
| `GET` | `/api/credentials` | Devuelve credenciales actuales para precargar el modal `CREDS`. |
| `POST` | `/api/credentials` | Guarda credenciales en `.env` e invalida cache OAuth. |
| `POST` | `/api/oauth/token` | Fuerza OAuth `client_credentials` y agrega la llamada al panel de logs. |
| `POST` | `/api/vault/client-token` | Obtiene client token para Web SDK v6 con `target_customer_id`. |
| `POST` | `/api/vault/setup-token` | Crea setup token de Vault. |
| `POST` | `/api/vault/payment-token` | Canjea setup token aprobado por payment token persistente. |
| `GET` | `/api/vault/payment-tokens?env=sandbox&customer_id=...` | Lista tokens asociados al customer. |
| `DELETE` | `/api/vault/payment-tokens/:id?env=sandbox` | Elimina un payment token en Vault. |
| `POST` | `/api/financing-options` | Consulta opciones de MSI/financiamiento. |
| `PUT` | `/api/stc` | Envía contexto de riesgo; es best-effort. |
| `POST` | `/api/orders` | Crea orden con `intent=CAPTURE` y `payment_source.token`. |
| `GET` | `/api/orders/:id?env=sandbox` | Consulta detalle extendido de la orden. |
| `POST` | `/api/orders/:id/capture` | Fallback defensivo si una orden queda `APPROVED`. |

## Auto-Delete de Tokens

El cliente clasifica errores de pago para decidir si debe eliminar el token guardado. La intención es evitar reintentos con instrumentos que ya no son utilizables.

Se borra el token cuando aparece una señal como:

- `capture.status` distinto de `COMPLETED`.
- `INSTRUMENT_DECLINED`.
- `TRANSACTION_REFUSED`.
- `INVALID_PAYMENT_TOKEN` o `PAYMENT_TOKEN_NOT_FOUND`.
- `PAYER_ACTION_REQUIRED`.
- `PAYMENT_SOURCE_CANNOT_BE_USED`.
- `PAYMENT_SOURCE_INFO_CANNOT_BE_VERIFIED`.
- `PAYMENT_SOURCE_DECLINED_BY_PROCESSOR`.
- `PAYMENT_NOT_APPROVED_FOR_EXECUTION`.

No se borra cuando el fallo parece transitorio o atribuible al demo:

- Error de red sin status HTTP.
- Respuestas `5xx` de PayPal.
- Validaciones locales `400`, por ejemplo CMID inválido o payload incompleto.

Cuando se ejecuta el auto-delete, la UI agrega un evento `POLICY` al panel de logs y llama a `DELETE /api/vault/payment-tokens/:id` en segundo plano.

## Estructura del Proyecto

```text
JSV6_VAULTING_BRANDED_app/
├── Documentation_and_Skills/
│   ├── SDD_Vaulting_Branded_EN.md
│   ├── SDD_Vaulting_Branded_EN.pdf
│   ├── SDD_Vaulting_Branded_ES.md
│   ├── SDD_Vaulting_Branded_ES.pdf
│   └── jsv6-vaulting-branded.skill
├── public/
│   ├── assets/
│   │   ├── PayPal-Monogram-FullColor-RGB.png
│   │   └── README.md
│   ├── app.js
│   ├── index.html
│   └── style.css
├── .env.example
├── .gitignore
├── package-lock.json
├── package.json
├── server.js
└── README.md
```

`.env` y `node_modules/` son archivos/directorios locales ignorados por `.gitignore`; no deberían documentarse como parte versionada del proyecto.

## Notas de Implementación

- `payment_source.paypal.usage_type` se envía como `MERCHANT`. `PLATFORM` requiere permisos especiales de marketplace.
- `commit:false` se define en `createPayPalSavePaymentSession` porque el flujo guarda la cuenta y no cobra dentro del overlay de PayPal.
- `saveSession.start(...)` se ejecuta directamente dentro del click handler para conservar la activación del usuario y evitar bloqueo de popup.
- STC es no bloqueante: si falla, el pago continúa y el error queda registrado en logs.
- El `PayPal-Request-Id` se genera por transacción para idempotencia.
- Fraudnet se carga solo cuando el usuario intenta pagar con un token guardado.
- Al cambiar Sandbox/Live se recarga la página para evitar conflictos con los custom elements del Web SDK v6.

## Troubleshooting

| Síntoma | Causa probable / Acción |
| --- | --- |
| El overlay de PayPal no abre o el popup queda bloqueado. | `saveSession.start(...)` debe invocarse dentro del click handler; si antepones un `await` se pierde la activación del usuario. |
| `422 UNPROCESSABLE_ENTITY` al crear la orden. | Revisa `payment_source.token.id`, `intent=CAPTURE` y que el token siga vigente (ver Auto-Delete de Tokens). |
| STC no surte efecto o `PUT /api/stc` no envía contexto. | Falta `SANDBOX_MERCHANT_ID` (o `LIVE_MERCHANT_ID`). STC es best-effort: no bloquea el pago, solo queda registrado en logs. |
| `setup-token` falla o el botón branded no aparece. | La app PayPal usada no tiene Vaulting habilitado (ver Requisitos). |
| Los custom elements del Web SDK no hidratan al cambiar Sandbox/Live. | La página se recarga a propósito en ese cambio; si quedan en estado inconsistente, recarga manualmente. |

## Documentación Adicional

Los documentos de diseño completos están en `Documentation_and_Skills/`:

- `SDD_Vaulting_Branded_ES.md`
- `SDD_Vaulting_Branded_EN.md`
