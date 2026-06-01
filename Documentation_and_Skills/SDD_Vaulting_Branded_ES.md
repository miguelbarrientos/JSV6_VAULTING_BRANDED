# Solution Design Document — Vaulting Branded con PayPal JavaScript SDK v6

| Metadato | Valor |
| :--- | :--- |
| **Tipo de documento** | Solution Design Document (SDD) |
| **Solución** | Tokenización de cuenta PayPal y cobro server-side (un clic y recurrente) mediante PayPal JavaScript SDK v6, Vaulting V3, arquitectura Backend-for-Frontend (BFF) y telemetría de riesgo unificada (Fraudnet en web, Magnes en mobile, STC server-to-server). |
| **Alcance funcional** | Guardado de cuenta PayPal, consulta y eliminación de tokens, pago en un clic con token guardado (Buyer Present), cargos programados server-to-server (Buyer Not Present), financiamiento elegible en BP (MSI), riesgo con CMID, Fraudnet (web), Magnes (iOS/Android), STC, reembolsos server-side, pruebas negativas y política de auto-borrado de tokens. |
| **Componentes técnicos** | PayPal Web SDK v6 (`web-sdk/v6/core`) · Vaulting V3 REST API (`/v3/vault/*`) · Orders V2 REST API (`/v2/checkout/orders/*`) · Refunds API (`/v2/payments/captures/{id}/refund`) · STC (`/v1/risk/transaction-contexts/*`) · Fraudnet (`fb.js`) · Magnes Mobile SDK (Android, iOS Swift, iOS Objective-C) · Calculated Financing Options (`/v1/credit/calculated-financing-options`). |
| **APIs REST PayPal** | `POST /v1/oauth2/token` · `POST /v3/vault/setup-tokens` · `POST /v3/vault/payment-tokens` · `GET /v3/vault/payment-tokens` · `DELETE /v3/vault/payment-tokens/{id}` · `POST /v2/checkout/orders` · `GET /v2/checkout/orders/{id}` · `POST /v2/checkout/orders/{id}/capture` · `POST /v2/payments/captures/{capture_id}/refund` · `PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}` · `POST /v1/credit/calculated-financing-options`. |
| **Plataformas cubiertas** | Web (escritorio y móvil web) · iOS (Swift y Objective-C) · Android · Motor server-side (cargos recurrentes). |
| **Convenciones** | REST APIs: `snake_case`. SDK v6 y frontend: `camelCase`. Headers HTTP: `Pascal-Case` con guiones. |
| **Audiencia** | Solution Architecture, Integration Engineering, equipos de desarrollo (web frontend, mobile iOS, mobile Android, backend), QA, Riesgo y Antifraude, Seguridad, Cumplimiento, Operaciones y Reconciliación. |

---

## Tabla de Contenidos

### Parte I — Contexto de la Solución
1. [Resumen ejecutivo](#1-resumen-ejecutivo)
2. [Contexto de negocio y drivers](#2-contexto-de-negocio-y-drivers)
3. [Alcance de la solución](#3-alcance-de-la-solución)
4. [Stakeholders y audiencia](#4-stakeholders-y-audiencia)
5. [Glosario de términos y acrónimos](#5-glosario-de-términos-y-acrónimos)

### Parte II — Definición de la Solución
6. [Visión general de la arquitectura BFF](#6-visión-general-de-la-arquitectura-bff)
7. [Clasificación de flujos: Buyer Present y Buyer Not Present](#7-clasificación-de-flujos-buyer-present-y-buyer-not-present)
8. [Requisitos funcionales](#8-requisitos-funcionales)
9. [Requisitos no funcionales](#9-requisitos-no-funcionales)
10. [Prerrequisitos y configuración del entorno](#10-prerrequisitos-y-configuración-del-entorno)

### Parte III — Diseño Detallado
11. [Autenticación OAuth2 y emisión del client token](#11-autenticación-oauth2-y-emisión-del-client-token)
12. [Generación del Client Metadata ID (CMID)](#12-generación-del-client-metadata-id-cmid)
13. [Fraudnet — telemetría de riesgo en Buyer Present (web)](#13-fraudnet--telemetría-de-riesgo-en-buyer-present-web)
14. [Magnes — telemetría de riesgo en aplicaciones mobile](#14-magnes--telemetría-de-riesgo-en-aplicaciones-mobile)
15. [Set Transaction Context (STC)](#15-set-transaction-context-stc)
16. [Carga del PayPal Web SDK v6](#16-carga-del-paypal-web-sdk-v6)
17. [Inicialización del SDK y descubrimiento de elegibilidad](#17-inicialización-del-sdk-y-descubrimiento-de-elegibilidad)
18. [Patrón de activación de sesión (transient activation)](#18-patrón-de-activación-de-sesión-transient-activation)
19. [Tokenización con Vaulting V3](#19-tokenización-con-vaulting-v3)
20. [Consulta y eliminación de tokens](#20-consulta-y-eliminación-de-tokens)
21. [Financiamiento para Buyer Present (MSI)](#21-financiamiento-para-buyer-present-msi)
22. [Creación y captura de órdenes con idempotencia por operación](#22-creación-y-captura-de-órdenes-con-idempotencia-por-operación)
23. [Reembolsos server-side](#23-reembolsos-server-side)

### Parte IV — Integración y Operación
24. [Orquestación end-to-end](#24-orquestación-end-to-end)
25. [Catálogo de endpoints BFF recomendados](#25-catálogo-de-endpoints-bff-recomendados)
26. [Seguridad y cumplimiento](#26-seguridad-y-cumplimiento)
27. [Mejores prácticas operativas para pagos con token](#27-mejores-prácticas-operativas-para-pagos-con-token)
28. [Operación, monitoreo y reconciliación](#28-operación-monitoreo-y-reconciliación)

### Parte V — Validación y Gobierno
29. [Estrategia de pruebas y entorno Sandbox](#29-estrategia-de-pruebas-y-entorno-sandbox)
30. [Convenciones REST vs SDK](#30-convenciones-rest-vs-sdk)
31. [Asunciones, dependencias y restricciones](#31-asunciones-dependencias-y-restricciones)
32. [Matriz de riesgos y plan de rollback](#32-matriz-de-riesgos-y-plan-de-rollback)
33. [Criterios de aceptación y checklist pre-producción](#33-criterios-de-aceptación-y-checklist-pre-producción)

### Apéndices
- [Apéndice A — Diagnóstico de errores frecuentes](#apéndice-a--diagnóstico-de-errores-frecuentes)
- [Apéndice B — Política de auto-borrado de tokens](#apéndice-b--política-de-auto-borrado-de-tokens)
- [Apéndice C — Mapa de campos `additional_data` para STC por vertical](#apéndice-c--mapa-de-campos-additional_data-para-stc-por-vertical)
- [Apéndice D — Referencias oficiales de Magnes](#apéndice-d--referencias-oficiales-de-magnes)

---

# Parte I — Contexto de la Solución

## 1. Resumen Ejecutivo

Este Solution Design Document define la integración de **Vaulting Branded** sobre el **PayPal JavaScript SDK v6** y la arquitectura **Backend-for-Frontend (BFF)**, con cobertura completa de **telemetría de riesgo unificada** en las tres superficies del comercio: web (Fraudnet), aplicaciones móviles iOS y Android (Magnes) y server-to-server (STC). La solución habilita al comercio a tokenizar cuentas PayPal autorizadas por el comprador y a cobrar contra esos tokens en dos modalidades: **un clic interactivo (Buyer Present)** y **cargos programados server-to-server (Buyer Not Present)**.

La integración cumple cinco principios arquitectónicos no negociables:

1. **Aislamiento de credenciales**: `client_secret`, `merchant_id` y `access_token` viven exclusivamente en el backend del comercio. El navegador y las apps móviles nunca reciben estos secretos ni invocan directamente las APIs REST de PayPal.
2. **Correlación de riesgo unificada por CMID**: un único **Client Metadata ID (CMID)** atraviesa Fraudnet (web), Magnes (mobile), STC y los headers `PayPal-Client-Metadata-Id` de Orders V2, permitiendo a PayPal Risk correlacionar todas las señales de una misma sesión.
3. **Idempotencia transaccional por operación**: cada llamada de escritura usa una llave `PayPal-Request-Id` propia, persistida server-side y reutilizada únicamente ante reintentos del *mismo* request.
4. **Auto-borrado defensivo del token**: ante señales de declinación atribuibles al instrumento subyacente (`INSTRUMENT_DECLINED`, `INVALID_PAYMENT_TOKEN`, `PAYMENT_SOURCE_DECLINED_BY_PROCESSOR`, etc.), el backend elimina el token de PayPal Vault y de su base local, y solicita reautorización al comprador (Apéndice B).
5. **Telemetría de riesgo en todas las superficies**: Fraudnet recolecta señales del navegador en sesiones web Buyer Present; Magnes recolecta señales del dispositivo móvil en apps iOS y Android; STC envía contexto server-to-server en ambos flujos y es mandatorio antes de cada Create Order.

El documento es **agnóstico de stack**: las pautas aplican a cualquier comercio que implemente un BFF en su lenguaje y framework de preferencia, y a cualquier app móvil que integre Magnes vía sus SDKs nativos. Los snippets de código son ilustrativos del patrón canónico, no una dependencia tecnológica concreta. El SDD describe la solución de extremo a extremo y está estructurado para que un equipo de comercio pueda implementar la integración completa en web, iOS y Android sin necesidad de *sample code* externo.

---

## 2. Contexto de Negocio y Drivers

### 2.1 Drivers de negocio

| Driver | Descripción |
| :--- | :--- |
| **Conversión en compradores recurrentes** | El comprador guarda su cuenta PayPal una sola vez y paga posteriormente con menor fricción, incrementando la tasa de recompra y reduciendo el abandono en checkout. |
| **Recurrencia y cargos programados** | El comercio ejecuta cobros futuros server-to-server con un token persistente previamente autorizado, sin requerir interacción del comprador (suscripciones, renovaciones, dunning). |
| **Cobertura multi-plataforma** | Una misma capa de Vaulting V3 da servicio a sesiones web, apps iOS y apps Android del comercio. La telemetría de riesgo se inyecta con Fraudnet en web y con Magnes en mobile, manteniendo el CMID como hilo conductor único. |
| **Financiamiento elegible en sesión interactiva** | En Buyer Present web el comercio puede ofrecer al comprador opciones de meses sin intereses (MSI) cuando PayPal las devuelve como elegibles para el token y la transacción. |
| **Control del comercio sobre la experiencia** | El BFF custodia credenciales, riesgo, idempotencia y auditoría; el comercio mantiene la lógica de negocio y la UX bajo su control sin exponer secretos al navegador ni a las apps móviles. |
| **Cobertura simultánea de un clic y suscripciones** | Una misma infraestructura de Vaulting V3 da servicio a ambos casos de uso sin duplicación de código ni de credenciales. |

### 2.2 Drivers regulatorios y de cumplimiento

| Driver | Descripción |
| :--- | :--- |
| **Aislamiento de datos sensibles** | El comercio nunca procesa, transmite ni almacena datos financieros del comprador en ningún punto del flujo. La autorización ocurre en superficies hospedadas por PayPal y el comercio trabaja con identificadores tokenizados opacos (`PAYMENT_METHOD_TOKEN`). Este aislamiento mantiene al comercio en el alcance de **PCI DSS SAQ A**. |
| **Custodia de secretos** | `client_secret` y `access_token` se gestionan mediante un secrets manager corporativo (AWS Secrets Manager, GCP Secret Manager, HashiCorp Vault, Azure Key Vault o equivalente). No se versionan, no se exponen al cliente, no se loguean. |
| **Privacidad de datos del comprador** | Ningún dato financiero del comprador entra al DOM del comercio, al backend ni al storage de las apps móviles. El comercio recibe únicamente identificadores y metadatos no sensibles (email enmascarado, marca de cuenta PayPal). |
| **Trazabilidad regulatoria** | Cada transacción es reconstruible a partir de logs server-side: CMID, `PayPal-Request-Id` por operación, `order_id`, `capture_id`, `payment_token_id`, `customer_id`, status y código de error PayPal. |
| **Política de retención y eliminación** | Tokens inactivos por más de 60 días se depuran automáticamente (PayPal Vault y BD local) para minimizar superficie de ataque y cumplir principios de minimización de datos. |

### 2.3 Drivers de riesgo y antifraude

| Driver | Descripción |
| :--- | :--- |
| **Maximización de tasas de autorización** | STC envía contexto del comprador y de la transacción al motor de riesgo de PayPal antes de cada cobro, permitiendo decisiones de aprobación más informadas. |
| **Telemetría de dispositivo en web** | Fraudnet recolecta señales de navegador, red y comportamiento del comprador en sesiones interactivas web y las correlaciona vía CMID con la transacción REST. |
| **Telemetría de dispositivo en mobile** | Magnes recolecta señales del dispositivo móvil (sensores, ubicación opcional, identificadores del dispositivo, configuración de red) en apps iOS y Android, las envía directamente a PayPal Risk Services y devuelve el mismo `PayPal-Client-Metadata-Id` que se propaga al backend. |
| **Protección ante tokens comprometidos** | El auto-borrado defensivo (Apéndice B) limita el impacto de tokens robados o invalidados a un único cobro fallido. |
| **Respuesta ante ATO masivo** | El comercio mantiene un procedimiento operativo para revocar en lote la totalidad de los tokens activos en caso de detectar un compromiso del portal de cuentas del comprador. |

---

## 3. Alcance de la Solución

### 3.1 Capacidades en alcance

| Capacidad | Descripción |
| :--- | :--- |
| **Emisión de `client_token` con `target_customer_id`** | El BFF genera un token cliente OAuth con `response_type=client_token` y `target_customer_id={customer_id}` para inicializar el SDK v6 vinculado al comprador del comercio. |
| **Tokenización Vaulting V3** | El frontend inicia una sesión de guardado PayPal mediante SDK v6; el BFF crea un *Setup Token*, el comprador lo aprueba en la UI hospedada por PayPal, y el BFF lo canjea por un *Payment Token* persistente. |
| **Gestión del ciclo de vida del token** | Consulta de tokens activos por `customer_id` y eliminación individual o masiva. |
| **Pago con token (un clic)** | Creación de orden Orders V2 con `payment_source.token` de tipo `PAYMENT_METHOD_TOKEN` y `intent: CAPTURE`. PayPal procesa creación y captura en una sola llamada (single-step capture). |
| **Cargo programado (Buyer Not Present)** | El motor server-side del comercio dispara la creación de orden con token autorizado previamente, sin sesión interactiva del comprador. |
| **Captura fallback** | Endpoint defensivo para órdenes en estado `APPROVED` que no se capturaron en un solo paso. |
| **Riesgo Buyer Present — web** | Fraudnet carga de forma lazy antes del cobro con token; STC se invoca antes de crear la orden; CMID se propaga en los tres. |
| **Riesgo Buyer Present — mobile** | Magnes (Android, iOS Swift, iOS Objective-C) se inicializa al arranque de la app y genera o acepta el CMID; recolecta y envía telemetría del dispositivo a PayPal Risk Services; el comercio reenvía el `PayPal-Client-Metadata-Id` al backend. |
| **Riesgo Buyer Not Present** | STC se ejecuta server-to-server antes de cada cobro programado; Fraudnet y Magnes no aplican porque no hay dispositivo del comprador activo. |
| **Financiamiento Buyer Present (MSI)** | Consulta de opciones elegibles y selección de plazo por el comprador antes de crear la orden. Aplica tanto en web como en mobile cuando PayPal devuelve opciones elegibles. |
| **Reembolsos server-side** | Reembolsos totales o parciales acumulados, con idempotencia por operación y validación contra el estado del capture. |
| **Auto-borrado de tokens** | Eliminación automática del token ante señales de declinación o invalidez atribuibles al instrumento (Apéndice B). |
| **Pruebas negativas** | Uso del header `PayPal-Mock-Response` en Sandbox para validar `INSTRUMENT_DECLINED`, `TRANSACTION_REFUSED` y otros escenarios sin requerir transacciones reales. |
| **Depuración periódica** | Cron diario que elimina tokens sin transacción exitosa en los últimos 60 días. |

---

## 4. Stakeholders y Audiencia

| Rol | Responsabilidad respecto a este SDD |
| :--- | :--- |
| **Solution Architect** | Valida la arquitectura BFF, la frontera de seguridad entre cliente (web/mobile), BFF y APIs PayPal, y aprueba el documento. |
| **Product Manager (e-commerce / pagos)** | Valida que el alcance funcional cubra los requisitos de negocio: un clic, suscripciones, financiamiento MSI y mercados objetivo. |
| **Integration Engineer (PayPal)** | Apoya al comercio en habilitaciones comerciales (Vaulting V3, STC, MSI por mercado, acceso a Magnes), valida payloads y asiste en la integración. |
| **Tech Lead / Integration Engineer (comercio)** | Lidera la implementación técnica; es propietario del código del frontend web, las apps móviles, el BFF y el motor server-side de cargos programados. |
| **Equipo de desarrollo web frontend** | Implementa la integración SDK v6, el handler de click con transient activation, la UI de tokens guardados, el selector de financiamiento, Fraudnet lazy load y el manejo de errores. |
| **Equipo de desarrollo mobile (iOS)** | Integra Magnes (Swift y/o Objective-C), configura los frameworks requeridos, inicializa Magnes al arranque de la app, ejecuta `collectAndSubmit` antes de la transacción y reenvía el `PayPal-Client-Metadata-Id` al backend. |
| **Equipo de desarrollo mobile (Android)** | Integra Magnes Android (`MagnesSDK`), agrega los permisos del manifest, inicializa Magnes al arranque, ejecuta `collectAndSubmit` y reenvía el `PayPal-Client-Metadata-Id`. |
| **Equipo de desarrollo backend (BFF)** | Implementa OAuth, emisión de client tokens, endpoints Vaulting V3, Orders V2, STC, financiamiento, refunds, idempotencia por operación, auto-borrado y observabilidad. |
| **Equipo del motor server-side (BNP)** | Implementa el scheduler de cargos programados, la generación del CMID server-side y la integración con el BFF para cobros automatizados. |
| **Riesgo y Antifraude** | Define el set de `additional_data` para STC por vertical, monitorea tasas de fraude, valida la propagación correcta del CMID en todas las superficies (web, iOS, Android, server-to-server) y aprueba la política de auto-borrado. |
| **Cumplimiento** | Verifica que la integración mantiene el aislamiento de datos sensibles del comprador en web y mobile. |
| **Seguridad (AppSec / InfoSec)** | Audita custodia de secretos, secrets manager, CSP, TLS, masking en logs, permisos de las apps móviles y plan de respuesta ante exposición de credenciales. |
| **QA / Testing** | Ejecuta la matriz de casos TC-VLT-01..N en Sandbox antes de promoción a Live, incluyendo pruebas en navegadores y dispositivos físicos iOS/Android. |
| **Operaciones / SRE** | Monitorea tasas de autorización, latencias p95/p99, alertas por `INSTRUMENT_DECLINED` y `TRANSACTION_REFUSED`, gestiona incidentes y promoción Sandbox → Live. |
| **Reconciliación financiera** | Mantiene mapping entre `customer_id`, `payment_token_id`, `order_id`, `capture_id`, `refund_id` y CMID para conciliación con settlement reports. |

---

## 5. Glosario de Términos y Acrónimos

| Término | Definición |
| :--- | :--- |
| **`access_token`** | Token Bearer OAuth2 que el BFF usa para autenticarse con APIs REST de PayPal. Nunca se envía al cliente (web ni mobile). |
| **`AppGuid`** | Identificador único de instalación de la app móvil generado por Magnes o aportado por el comercio. Máximo 36 caracteres. Persiste mientras la app no se reinstale. |
| **BFF** | *Backend-for-Frontend.* Backend privado del comercio que actúa como frontera segura entre el cliente (web o mobile) y las APIs REST de PayPal. Custodia secretos, idempotencia y headers de correlación. |
| **BNP** | *Buyer Not Present.* Flujo de cobro server-to-server sin sesión interactiva del comprador. |
| **BOPIS** | *Buy Online Pick-up In Store.* Retiro físico del producto en tienda; requiere controles adicionales (§27). |
| **BP** | *Buyer Present.* Flujo de cobro con el comprador activo en el navegador web o en una app móvil del comercio. |
| **`client_credentials`** | Grant type OAuth2 que el BFF usa para obtener el `access_token`. No requiere `id_token`. |
| **`client_id` / `client_secret`** | Credenciales de la aplicación REST del comercio en PayPal Developer Dashboard. `client_id` es público; `client_secret` reside únicamente en el BFF. |
| **`client_token`** | Token efímero emitido por OAuth con `response_type=client_token` y `target_customer_id`. Inicializa el SDK v6 web vinculado al comprador del comercio. |
| **CMID** | *Client Metadata ID.* También expuesto como `PayPal-Client-Metadata-Id`. Identificador alfanumérico de hasta 32 caracteres sin guiones, único por sesión de checkout (web) o por sesión de transacción (mobile). Hilo de correlación de riesgo entre Fraudnet, Magnes, STC, Create Order y Capture Order. |
| **`collectAndSubmit`** | Método de Magnes que recolecta la telemetría del dispositivo y la envía asíncronamente a PayPal Risk Services. Devuelve un `MagnesResult` con el `PayPal-Client-Metadata-Id` y un payload de información del dispositivo. |
| **`createInstance`** | Función del SDK v6 web (`window.paypal.createInstance({...})`) que devuelve una instancia configurada con `clientToken`, `components`, `pageType` y `locale`. |
| **`createPayPalSavePaymentSession`** | Método de la instancia del SDK v6 web (`sdkInstance.createPayPalSavePaymentSession({...})`) que crea la sesión de guardado de cuenta PayPal. Recibe `commit` y los callbacks `onApprove`, `onCancel` y `onError`. Devuelve el objeto `saveSession` sobre el que se invoca `.start(options, promise)`. |
| **`customer_id` / `target_customer_id`** | Identificador estable del comprador dentro del comercio. Se envía a PayPal como `customer.id` en Vaulting V3 y como `target_customer_id` en la emisión del client token. |
| **`findEligibleMethods`** | Método de la instancia del SDK v6 web que devuelve los métodos elegibles para una `currencyCode` y `paymentFlow` dados. |
| **Fraudnet** | Librería JavaScript de telemetría de PayPal (`https://c.paypal.com/da/r/fb.js`) que recolecta señales de navegador en sesiones web Buyer Present. No aplica en BNP ni en apps móviles (en mobile se usa Magnes). |
| **`intent`** | Campo de la orden Orders V2 que indica `CAPTURE` (cobrar al aprobar) o `AUTHORIZE` (solo retener). Este SDD usa exclusivamente `CAPTURE`. |
| **`isEligible`** | Helper expuesto por el resultado de `findEligibleMethods` para verificar si un método (ej. `'paypal'`) es elegible. |
| **`locale`** | Parámetro de `createInstance` en formato BCP-47 (`'es-MX'`, `'en-US'`, `'pt-BR'`). Define el idioma de la UI hospedada por PayPal. |
| **Magnes** | Librería nativa de PayPal para iOS (Swift y Objective-C) y Android que recolecta telemetría del dispositivo móvil y la envía a PayPal Risk Services. Genera o acepta el `PayPal-Client-Metadata-Id`. Es el equivalente mobile de Fraudnet. |
| **`MagnesResult`** | Objeto devuelto por `MagnesSDK.collectAndSubmit()` que contiene el `PayPal-Client-Metadata-Id` y un payload con la información del dispositivo recolectada. |
| **`MagnesSettings`** | Objeto de configuración para inicializar Magnes en Android: `Environment` (LIVE/SANDBOX), `AppGuid`, `MagnesSource`, opciones de red y configuración remota. |
| **`MagnesSource`** | Atributo de configuración de Magnes que identifica la fuente de la integración: `PAYPAL`, `EBAY`, `BRAINTREE` o `DEFAULT`. Para esta integración, usar `DEFAULT`. |
| **`merchant_id`** | Identificador de la cuenta merchant en PayPal. Requerido para STC y Fraudnet. Reside solo en el BFF. |
| **MSI** | *Meses Sin Intereses.* Modelo de financiamiento donde el comprador paga el monto original en cuotas sin costo adicional. **En alcance** para Buyer Present. |
| **NFR** | *Non-Functional Requirement.* Requisito no funcional. |
| **Order** | Recurso REST (`/v2/checkout/orders`) que representa la intención de cobro: monto, breakdown, items, comprador. Identificado por `order_id`. |
| **`payment_source.token`** | Sub-objeto del payload de Orders V2 que indica que el cobro se ejecuta contra un token persistente. Contiene `id` y `type: PAYMENT_METHOD_TOKEN`. |
| **`PayPal-Client-Metadata-Id`** | Header HTTP que el BFF inyecta en Create Order y Capture Order. Contiene el CMID de la sesión. Es el mismo valor que generan o aceptan Fraudnet (web) y Magnes (mobile). |
| **`PayPal-Mock-Response`** | Header HTTP de Sandbox que simula respuestas específicas (ej. `INSTRUMENT_DECLINED`, `TRANSACTION_REFUSED`) sin requerir transacciones reales. Solo Sandbox. |
| **`PayPal-Request-Id`** | Header HTTP de **idempotencia por operación**. Cada operación de escritura tiene su propia llave; se reutiliza únicamente ante reintentos del *mismo* request. |
| **Payment Token** | Token persistente de tipo `PAYMENT_METHOD_TOKEN` emitido por `POST /v3/vault/payment-tokens` tras canjear un Setup Token aprobado. Se usa para cobros futuros. |
| **PCI DSS SAQ A** | *Payment Card Industry Data Security Standard — Self-Assessment Questionnaire A.* Nivel de cumplimiento más bajo, aplicable cuando el comercio externaliza por completo la captura de datos de pago a un proveedor PCI-compliant (PayPal) y nunca procesa, transmite ni almacena datos de cuenta del comprador. Esta integración está diseñada para mantener al comercio en el alcance de SAQ A. |
| **`PPRiskMagnes.framework`** | Framework iOS de Magnes para apps Swift y Objective-C. Se enlaza vía Build Phases → Link Binaries with Libraries. |
| **`presentationMode`** | Atributo de `session.start(...)` del SDK v6 web. Valores: `'auto'`, `'modal'`, `'popup'`. Define cómo PayPal presenta su UI hospedada. |
| **RACI** | Matriz de responsabilidad: Responsible / Accountable / Consulted / Informed. |
| **Setup Token** | Token temporal de tipo `SETUP_TOKEN` emitido por `POST /v3/vault/setup-tokens`. Representa una intención de guardar una cuenta PayPal antes de la aprobación del comprador. |
| **Single-step capture** | Patrón donde Orders V2 crea y captura en una sola llamada al incluir `intent: CAPTURE` y `payment_source.token` válido. |
| **STC** | *Set Transaction Context.* API server-to-server (`PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}`) que envía contexto del comprador y de la transacción a PayPal Risk antes de Create Order. **Mandatorio** en BP y BNP (§15). |
| **Transient activation** | Estado del navegador web que indica que el usuario realizó un gesto reciente (clic). Necesario para abrir pop-ups sin bloqueo. `await` antes de `session.start(...)` lo consume. |
| **Vaulting V3** | API REST de PayPal (`/v3/vault/*`) para Setup Tokens, Payment Tokens y gestión del ciclo de vida del token. |
| **`usage_pattern`** | Atributo del payload de Vaulting V3 (`IMMEDIATE`, `DEFERRED`, `RECURRING_PREPAID`, `RECURRING_POSTPAID`, `THRESHOLD`, `INSTALLMENTS`). Indica a PayPal el patrón de cobro esperado. |
| **`usage_type`** | Atributo del payload de Vaulting V3 (`MERCHANT`, `PLATFORM`). Indica si la integración es de un solo comercio o de una plataforma marketplace. |

---

# Parte II — Definición de la Solución

## 6. Visión General de la Arquitectura BFF

La arquitectura separa responsabilidades en cuatro planos con un identificador de correlación (CMID) que los atraviesa durante toda la sesión de checkout y todos los cobros server-to-server.

### 6.1 Planos y responsabilidades

| Plano | Responsabilidad | Lo que NO hace |
| :--- | :--- | :--- |
| **Navegador del comprador** (BP web) | Genera el CMID o lo recibe del backend, carga el SDK v6 web, llama `createInstance` y `findEligibleMethods`, renderiza tokens guardados, monta el botón de PayPal, dispara `saveSession.start(...)` con la promesa de Setup Token, carga Fraudnet de forma lazy antes de cobrar, solicita al BFF la creación de orden con `payment_source.token`. | Nunca conoce `client_secret`, `access_token` ni `merchant_id`. Nunca llama directamente a APIs REST de PayPal para operaciones de negocio. Nunca persiste tokens sensibles en `localStorage`, `sessionStorage` ni cookies del comercio. |
| **App móvil iOS / Android** (BP mobile) | Inicializa Magnes al arranque de la app, ejecuta `collectAndSubmit` antes de cada transacción, recibe el `PayPal-Client-Metadata-Id` (generado por Magnes o pasado por el comercio), expone tokens guardados en UI nativa, solicita al BFF la creación de orden con `payment_source.token`. Reenvía el `PayPal-Client-Metadata-Id` al BFF. | Nunca conoce `client_secret`, `access_token` ni `merchant_id`. Nunca llama directamente a APIs REST de PayPal para operaciones de negocio. Nunca persiste datos del comprador en almacenamiento inseguro. |
| **Motor server-side de cargos programados** (BNP) | Identifica cargos programados, genera el CMID server-side, ejecuta STC y crea órdenes contra `payment_source.token` previamente autorizado. | No interactúa con el cliente del comprador (ni navegador ni app). No genera Setup Tokens (asume token ya autorizado). |
| **BFF del comercio** | Custodia credenciales, obtiene y cachea `access_token`, emite client tokens efímeros (web), crea setup tokens, canjea payment tokens, consulta y elimina tokens, llama STC, crea órdenes con headers de idempotencia y CMID, ejecuta capturas fallback, procesa reembolsos, aplica masking en logs. | Nunca acepta payload de monto, items o breakdown enviados crudos por el cliente. Nunca devuelve `access_token`, `client_secret` ni `merchant_id` al cliente. Nunca persiste `client_token` en logs. |
| **APIs REST y SDK de PayPal** | Procesan autorización del comprador (UI hospedada), Vaulting V3, Orders V2, Refunds, STC, Fraudnet, Magnes y financiamiento. | Es la única fuente de verdad transaccional. |

### 6.2 Reglas no negociables de la arquitectura

1. **`client_secret` y `merchant_id` residen únicamente en variables de entorno del BFF**, gestionados por un secrets manager. Jamás se versionan, jamás se envían al cliente (web ni mobile).
2. **El navegador y las apps móviles nunca llaman directamente a `api-m.paypal.com` ni a `api-m.sandbox.paypal.com`** para operaciones de negocio. Toda comunicación con APIs REST pasa por el BFF.
3. **El cliente nunca recibe `access_token`.** El navegador recibe únicamente `client_id` público (vía `GET /api/config`), el `client_token` efímero (vía `POST /api/vault/client-token`) y los identificadores opacos. Las apps móviles solo conocen el `client_id` (si aplica) y los identificadores opacos devueltos por el BFF.
4. **Los datos financieros del comprador nunca tocan al comercio.** La autorización ocurre íntegramente en la UI hospedada por PayPal. El comercio trabaja con identificadores tokenizados (`PAYMENT_METHOD_TOKEN`).
5. **El monto, items, breakdown e identificadores del comprador nunca son hardcoded en el cliente.** Provienen del estado autenticado del carrito en el BFF o del motor de suscripciones en BNP.
6. **El BFF no expone una API generalizada de PayPal.** Cada endpoint `/api/*` mapea a una operación de negocio del checkout o de la gestión del token.
7. **Sandbox y Live son entornos estrictamente separados** en las tres superficies (web, mobile, server). Credenciales, API base, SDK URL, ambiente de Magnes y `merchant_id` son distintos por entorno.
8. **El CMID es único pero único en su scope**: para una sesión web, una sesión mobile o un cobro programado. Se propaga desde su origen (navegador, app móvil o BFF/motor) y se reenvía al BFF como `PayPal-Client-Metadata-Id` en cada request relevante.

### 6.3 Frontera de seguridad por asset

| Asset | Web Frontend | App Mobile (iOS/Android) | BFF | Motor BNP | APIs PayPal |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `client_id` | ✅ público | ✅ público (si aplica) | ✅ env | ✅ env | — |
| `client_secret` | ❌ | ❌ | ✅ secrets manager | ✅ secrets manager | — |
| `merchant_id` | ❌ | ❌ | ✅ env | ✅ env | — |
| `access_token` | ❌ | ❌ | ✅ memoria | ✅ memoria | — |
| `client_token` (web) | ✅ efímero por comprador | — | ✅ emite | — | — |
| Datos financieros del comprador | ❌ (UI hospedada PayPal) | ❌ (UI hospedada PayPal) | ❌ | ❌ | ✅ |
| `customer_id` | ✅ identificador opaco | ✅ identificador opaco | ✅ | ✅ | ✅ (como `customer.id`) |
| `payment_token_id` | ✅ referencia opaca | ✅ referencia opaca | ✅ | ✅ | ✅ |
| `order_id` / `capture_id` / `refund_id` | ✅ referencias | ✅ referencias | ✅ | ✅ | ✅ |
| CMID | ✅ genera (BP web) | ✅ genera vía Magnes (BP mobile) | ✅ recibe / propaga | ✅ genera (BNP) | ✅ header |
| Setup Token | ✅ recibe (web) | ✅ recibe (mobile) | ✅ emite | — | ✅ |
| `AppGuid` (Magnes) | — | ✅ persistido por Magnes | — | — | ✅ |

### 6.4 Diagrama de tokenización Buyer Present — web

```mermaid
sequenceDiagram
    autonumber
    participant Buyer as Comprador
    participant Browser as Navegador
    participant BFF as BFF del Comercio
    participant PayPal as APIs PayPal

    Browser->>BFF: POST /api/vault/client-token
    BFF->>PayPal: POST /v1/oauth2/token (response_type=client_token, target_customer_id)
    PayPal-->>BFF: client_token efímero
    BFF-->>Browser: { clientToken, customerId }
    Browser->>Browser: paypal.createInstance({ clientToken, components: ['paypal-payments'] })
    Browser->>Browser: findEligibleMethods({ paymentFlow: 'VAULT_WITHOUT_PAYMENT' })
    Buyer->>Browser: Clic en botón "Guardar cuenta PayPal"
    Browser->>BFF: POST /api/vault/setup-token
    BFF->>PayPal: POST /v3/vault/setup-tokens (Authorization Bearer, PayPal-Request-Id único)
    PayPal-->>BFF: SETUP_TOKEN
    BFF-->>Browser: { vaultSetupToken }
    Browser->>PayPal: saveSession.start({ presentationMode: 'auto' }, setupTokenPromise)
    PayPal-->>Buyer: UI hospedada de autorización
    Buyer->>PayPal: Aprueba
    PayPal-->>Browser: onApprove({ vaultSetupToken })
    Browser->>BFF: POST /api/vault/payment-token
    BFF->>PayPal: POST /v3/vault/payment-tokens (canje, PayPal-Request-Id único)
    PayPal-->>BFF: PAYMENT_METHOD_TOKEN
    BFF-->>Browser: { paymentToken, customer, paymentSource }
    Browser->>Browser: Render optimista del token recién guardado
```

### 6.5 Diagrama de tokenización Buyer Present — mobile (iOS / Android)

```mermaid
sequenceDiagram
    autonumber
    participant Buyer as Comprador
    participant App as App Mobile (iOS / Android)
    participant Magnes as Magnes SDK
    participant Risk as PayPal Risk Services
    participant BFF as BFF del Comercio
    participant PayPal as APIs PayPal

    App->>Magnes: setUp() al arranque de la app
    App->>Magnes: collectAndSubmit()
    Magnes->>Risk: Envía payload del dispositivo + PayPal-Client-Metadata-Id
    Magnes-->>App: MagnesResult { paypalClientMetaDataId }
    Buyer->>App: Tap en "Guardar cuenta PayPal"
    App->>BFF: POST /api/vault/setup-token { cmid: paypalClientMetaDataId }
    BFF->>PayPal: POST /v3/vault/setup-tokens
    PayPal-->>BFF: SETUP_TOKEN
    BFF-->>App: { vaultSetupToken }
    App->>PayPal: Abre WebView / SFSafariViewController con la URL de autorización del Setup Token
    PayPal-->>Buyer: UI hospedada de autorización
    Buyer->>PayPal: Aprueba
    PayPal-->>App: Retorno con vaultSetupToken aprobado
    App->>BFF: POST /api/vault/payment-token { vaultSetupToken, cmid }
    BFF->>PayPal: POST /v3/vault/payment-tokens
    PayPal-->>BFF: PAYMENT_METHOD_TOKEN
    BFF-->>App: { paymentToken, customer, paymentSource }
    App->>App: Render optimista del token recién guardado
```

### 6.6 Patrón Backend-for-Frontend

El BFF implementa el patrón **Backend-for-Frontend** sobre las APIs REST de PayPal. Sus endpoints `/api/*` no son una API genérica; existen para las necesidades específicas del checkout web y mobile, y custodian secretos, idempotencia y headers de correlación que el cliente no debe manejar. Consecuencias prácticas:

- El cliente (web o mobile) no conoce la existencia de `api-m.paypal.com`. Solo conoce las rutas `/api/*` de su propio backend.
- El BFF no expone una API generalizada de PayPal. Cada endpoint mapea a una operación de negocio.
- La rotación de credenciales y el cambio de entorno (Sandbox ↔ Live) son transparentes para el cliente: solo cambian variables de entorno del BFF (y, en mobile, el `Environment` de Magnes).

---

## 7. Clasificación de Flujos: Buyer Present y Buyer Not Present

| Dimensión | BP web | BP mobile (iOS / Android) | Buyer Not Present (BNP) |
| :--- | :--- | :--- | :--- |
| **Estado del comprador** | Activo en navegador del comercio, autenticado en su sesión. | Activo en la app del comercio, autenticado. | Ausente; el cobro lo dispara un motor server-side. |
| **Caso de uso típico** | Compra rápida en web con cuenta PayPal tokenizada. | Compra rápida en app móvil con cuenta PayPal tokenizada. | Suscripción, renovación periódica, cargo programado, retry de cobro fallido. |
| **Tokenización** | El comprador autoriza el guardado en sesión interactiva web. | El comprador autoriza el guardado en sesión interactiva mobile vía WebView / SFSafariViewController / Chrome Custom Tab. | No se tokeniza durante el cobro; se reutiliza un Payment Token previamente autorizado. |
| **Generación del CMID** | Frontend web, una sola vez al inicializar el checkout. | Magnes (mobile), al ejecutar `collectAndSubmit`. | BFF / Motor BNP, una vez por cobro programado. |
| **Telemetría de riesgo en el cliente** | **Fraudnet** lazy load antes del cobro con token. | **Magnes** inicializado al arranque y ejecutado antes de cada transacción. | No aplica (no hay cliente activo del comprador). |
| **STC** | **Sí, mandatorio** antes de Create Order. | **Sí, mandatorio** antes de Create Order. | **Sí, mandatorio** antes de Create Order server-to-server. |
| **Financiamiento MSI** | Aplica si el comprador selecciona plazo. | Aplica si el comprador selecciona plazo. | No aplica (requiere selección interactiva). |
| **Idempotencia** | `createRequestId` por carrito, `captureRequestId` por orden, `refundRequestId` por reembolso. | Mismo modelo. | Mismo modelo, generado server-side. |
| **Auto-borrado de token** | Aplica si el cobro falla por señal atribuible al token (Apéndice B). | Aplica igualmente. | Aplica igualmente; además dispara comunicación al comprador para reautorización. |
| **Comunicación al comprador ante falla** | UI muestra error y guía a re-vincular cuenta. | App muestra error con CTA a re-vincular; opcional push notification. | Email transaccional + actualización de estado de suscripción + pausa de cargos hasta reautorización. |

---

## 8. Requisitos Funcionales

| ID | Requisito | Prioridad |
| :--- | :--- | :--- |
| **RF-VLT-01** | El cliente (web/mobile) debe obtener la configuración pública mediante `GET /api/config`. La respuesta no debe contener `client_secret`, `access_token` ni `merchant_id`. | Obligatorio |
| **RF-VLT-02** | El BFF debe emitir un `client_token` efímero asociado a `target_customer_id` vía `POST /api/vault/client-token` para clientes web. Mobile no requiere `client_token` (no inicializa SDK v6 web). | Obligatorio |
| **RF-VLT-03** | El frontend web debe inicializar el SDK v6 con `paypal.createInstance({ clientToken, components: ['paypal-payments'], pageType: 'checkout', locale })`. | Obligatorio (web) |
| **RF-VLT-04** | El frontend web debe confirmar elegibilidad PayPal mediante `findEligibleMethods({ currencyCode, paymentFlow: 'VAULT_WITHOUT_PAYMENT' })` y verificar `isEligible('paypal')` antes de renderizar el botón. | Obligatorio (web) |
| **RF-VLT-05** | El BFF debe crear setup tokens mediante `POST /v3/vault/setup-tokens` con `customer.id`, `usage_type: MERCHANT`, `customer_type: CONSUMER` y `usage_pattern` apropiado al caso de uso. | Obligatorio |
| **RF-VLT-06** | El frontend web debe pasar una promesa de Setup Token a `saveSession.start(options, promise)` **sin `await` previo** dentro del click handler, para preservar la transient activation del navegador. | Obligatorio (web) |
| **RF-VLT-07** | El BFF debe canjear el Setup Token aprobado por un `PAYMENT_METHOD_TOKEN` persistente vía `POST /v3/vault/payment-tokens`, con `PayPal-Request-Id` único por canje. | Obligatorio |
| **RF-VLT-08** | El cliente (web/mobile) debe renderizar únicamente tokens con `payment_source.paypal`, descartando otros tipos de fuente en el listado. | Obligatorio |
| **RF-VLT-09** | El BFF debe exponer `GET /api/vault/payment-tokens?customer_id=...` para consultar tokens activos y `DELETE /api/vault/payment-tokens/:id` para eliminar tokens individualmente. | Obligatorio |
| **RF-VLT-10** | El pago con token (BP web, BP mobile y BNP) debe crear una orden Orders V2 con `intent: CAPTURE` y `payment_source.token` de tipo `PAYMENT_METHOD_TOKEN`. | Obligatorio |
| **RF-VLT-11** | El BFF debe agregar los headers `PayPal-Client-Metadata-Id: {cmid}` y `PayPal-Request-Id: {createRequestId}` en la creación de órdenes, y `PayPal-Request-Id: {captureRequestId}` distinto en capturas fallback. | Obligatorio |
| **RF-VLT-12** | El frontend web debe ejecutar Fraudnet de forma lazy antes del pago con token guardado, usando el mismo CMID propagado al BFF. | Obligatorio (web) |
| **RF-VLT-13** | Las apps móviles iOS y Android deben inicializar Magnes al arranque (`setUp`) y ejecutar `collectAndSubmit` antes de cada transacción con token. El `PayPal-Client-Metadata-Id` devuelto por Magnes debe propagarse al BFF en cada operación. | Obligatorio (mobile) |
| **RF-VLT-14** | El BFF (BP) y el motor server-side (BNP) deben invocar STC (`PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}`) **antes de cada Create Order**. El comercio define la política bloqueante o no bloqueante (§15). | Obligatorio |
| **RF-VLT-15** | El sistema debe soportar pruebas negativas mediante el header `PayPal-Mock-Response` en Sandbox para simular `INSTRUMENT_DECLINED`, `TRANSACTION_REFUSED` y otros escenarios. | Obligatorio |
| **RF-VLT-16** | El token debe eliminarse automáticamente del Vault y de la BD local cuando PayPal devuelva señales de declinación o invalidez atribuibles al instrumento (Apéndice B). | Obligatorio |
| **RF-VLT-17** | El BFF debe exponer `POST /api/refunds` para reembolsos server-side, con `PayPal-Request-Id: {refundRequestId}` único por reembolso, validación contra el estado del capture y soporte de reembolsos parciales acumulados. | Obligatorio |
| **RF-VLT-18** | El motor BNP debe pausar los cargos programados de una suscripción cuando el token asociado sea eliminado automáticamente, y disparar un proceso de reautorización del comprador. | Obligatorio |
| **RF-VLT-19** | El BFF debe consultar opciones de financiamiento MSI elegibles vía `POST /api/financing-options` cuando el comprador presente y seleccione un token en BP (web o mobile). Si PayPal devuelve opciones con plazo > 1, el cliente debe ofrecerlas. | Recomendado |
| **RF-VLT-20** | El sistema debe ejecutar una rutina cron diaria que elimine tokens del Vault y de la BD local cuando no registren transacción exitosa en los últimos 60 días. | Recomendado |
| **RF-VLT-21** | El comercio debe disponer de una herramienta administrativa para revocar en lote la totalidad de los tokens activos en caso de detectar un compromiso masivo del portal de cuentas del comprador. | Recomendado |
| **RF-VLT-22** | El cliente (web/mobile) debe degradar elegantemente cuando PayPal no resulte elegible: ocultar el botón y mostrar mensaje accionable al comprador. | Obligatorio |
| **RF-VLT-23** | El sistema debe persistir en el backoffice del comercio la relación entre `customer_id`, `payment_token_id`, `order_id`, `capture_id`, `refund_id`, CMID, `createRequestId`, `captureRequestId` y `refundRequestId` para auditoría y reconciliación. | Obligatorio |
| **RF-VLT-24** | Las apps móviles deben agregar los permisos y frameworks requeridos por Magnes (Android: permisos del manifest; iOS: frameworks como `Security.framework`, `CFNetwork.framework`, etc.) según §14. | Obligatorio (mobile) |

---

## 9. Requisitos No Funcionales

| ID | Categoría | Requisito | SLO / Métrica |
| :--- | :--- | :--- | :--- |
| **NFR-VLT-01** | Seguridad — Aislamiento de datos (PCI DSS SAQ A) | El comercio no procesa, transmite ni almacena datos financieros del comprador en ningún punto del flujo en ninguna superficie (web, mobile, server). La arquitectura mantiene al comercio elegible para **PCI DSS SAQ A**. | 0 incidentes / trimestre; alcance SAQ A confirmado con QSA / adquirente. |
| **NFR-VLT-02** | Seguridad — Secretos | `client_secret`, `merchant_id` y `access_token` no deben transmitirse al cliente (web ni mobile), almacenarse en código fuente versionado ni aparecer en logs. | 0 incidentes de exposición / trimestre. |
| **NFR-VLT-03** | Seguridad — Transporte | Todas las comunicaciones (web ↔ BFF, mobile ↔ BFF, BFF ↔ PayPal, Mobile ↔ PayPal Risk vía Magnes) deben usar TLS 1.2 o superior. HSTS habilitado en producción. | TLS ≥ 1.2 en 100 % de conexiones. |
| **NFR-VLT-04** | Seguridad — CSP (web) | El sitio web debe declarar Content Security Policy que liste explícitamente: `www.paypal.com`, `www.sandbox.paypal.com`, `www.paypalobjects.com`, `c.paypal.com`, `api-m.paypal.com` y equivalentes Sandbox. | 0 violaciones de CSP en consola en producción. |
| **NFR-VLT-05** | Seguridad — App Transport Security (iOS) | iOS apps deben cumplir ATS por default; conexiones HTTPS obligatorias en producción. | ATS habilitado sin excepciones inseguras. |
| **NFR-VLT-06** | Disponibilidad | La caída de STC no debe interrumpir el flujo de pago en modo best-effort. En modo bloqueante, debe disparar reintento exponencial con tope de 3 intentos. | Disponibilidad BFF: 99.9 %. |
| **NFR-VLT-07** | Idempotencia | Llaves `PayPal-Request-Id` **independientes por operación**: `createRequestId`, `captureRequestId`, `refundRequestId`, `setupTokenRequestId`, `paymentTokenRequestId`. | 0 duplicados / trimestre. |
| **NFR-VLT-08** | Latencia (p95) | OAuth ≤ 400 ms · client-token ≤ 600 ms · setup-token ≤ 800 ms · payment-token canje ≤ 800 ms · create order ≤ 1500 ms · capture fallback ≤ 1200 ms · refund ≤ 1500 ms. | p95 dentro de SLO en ventanas de 5 min. |
| **NFR-VLT-09** | Concurrencia | El BFF debe soportar el pico de transacciones declarado (típicamente 50–500 RPS por instancia) sin degradación de p95. | RPS pico sostenido sin degradación. |
| **NFR-VLT-10** | Trazabilidad | Cada operación debe loguear `customer_id`, `payment_token_id`, `order_id`, `capture_id`, CMID, `PayPal-Request-Id`, endpoint, método y status. Secretos enmascarados. | 100 % de operaciones logueadas. |
| **NFR-VLT-11** | Auditabilidad | Cada transacción debe ser reconstruible desde Setup Token hasta refund (si aplica), correlacionando origen web o mobile mediante el CMID. | Reconstrucción E2E en < 5 min para transacciones de los últimos 12 meses. |
| **NFR-VLT-12** | Trazabilidad — Masking | El wrapper de logging debe enmascarar por defecto `Authorization`, `access_token`, `client_secret`, `client_token`, `nonce`, `app_id` y campos sensibles. | 0 secretos en logs en auditoría manual mensual. |
| **NFR-VLT-13** | Aislamiento de entorno | Sandbox y Live deben usar credenciales, API base, SDK URL, `merchant_id`, `Environment` de Magnes y bases de datos separadas. | 0 cruces Sandbox/Live en producción. |
| **NFR-VLT-14** | Internacionalización | SDK web inicializado con `locale` BCP-47; apps móviles muestran textos en el idioma del usuario; errores traducidos. | Soporte de los mercados declarados. |
| **NFR-VLT-15** | Accesibilidad (web) | Botones que activan sesiones cumplen WCAG 2.1 AA: foco visible, etiquetas accesibles, contraste ≥ 4.5:1, área táctil ≥ 44×44 px. | Auditoría WCAG AA aprobada. |
| **NFR-VLT-16** | Accesibilidad (mobile) | Botones nativos cumplen los lineamientos de accesibilidad de iOS (Human Interface Guidelines) y Android (Material Design Accessibility): VoiceOver, TalkBack, contraste, tamaño táctil. | Auditoría de accesibilidad mobile aprobada. |
| **NFR-VLT-17** | Escalabilidad — OAuth | El BFF cachea `access_token` hasta el 90 % de `expires_in` y refresca proactivamente. | Llamadas a `/v1/oauth2/token` ≤ 1 cada 30 min por instancia. |
| **NFR-VLT-18** | Compatibilidad web | Soporte: últimas 2 versiones de Chrome, Firefox, Safari y Edge. | Validado en matriz de QA. |
| **NFR-VLT-19** | Compatibilidad mobile | iOS: soporte de las dos versiones mayores más recientes. Android: soporte de las dos versiones mayores más recientes. Magnes soporta las versiones declaradas en sus release notes oficiales. | Validado en dispositivos físicos representativos. |
| **NFR-VLT-20** | Preservación de transient activation (web) | El click handler web no debe contener `await` antes de `saveSession.start(...)`. | 0 incidentes de popup bloqueado en producción. |
| **NFR-VLT-21** | Token lifecycle — Limpieza | Cron diario de depuración de tokens inactivos > 60 días con log de auditoría. | Cron diario con éxito ≥ 99 % / mes. |
| **NFR-VLT-22** | Token lifecycle — Revocación masiva | El comercio debe poder revocar en lote el 100 % de tokens activos en < 15 minutos ante incidente. | RTO ≤ 15 min validado en simulacro semestral. |
| **NFR-VLT-23** | Resiliencia ante errores transitorios | Errores `5xx` y de red se reintentan con backoff exponencial (3 intentos, max 8s) reutilizando la misma llave `PayPal-Request-Id`. | Tasa de éxito post-retry ≥ 99 %. |
| **NFR-VLT-24** | Magnes — Recolección de datos | Magnes solo recolecta datos al ejecutar `setUp`, `collect` y `collectAndSubmit`. No realiza recolección pasiva en background. | Auditoría de privacidad aprobada. |
| **NFR-VLT-25** | Magnes — Permisos mínimos | La app móvil declara únicamente los permisos requeridos por Magnes para recolección de telemetría de riesgo (todos opcionales en Android excepto INTERNET). | Permisos justificados y documentados en privacy notice. |

---

## 10. Prerrequisitos y Configuración del Entorno

### 10.1 Habilitaciones comerciales requeridas

| Capacidad | Aplica a |
| :--- | :--- |
| **PayPal Vaulting V3** | Tokenización de cuenta PayPal (Setup Tokens y Payment Tokens). |
| **Orders V2 con `payment_source.token`** | Cobro con token persistente. |
| **Set Transaction Context (STC)** | Acceso al endpoint `/v1/risk/transaction-contexts` con el `merchant_id` del comercio. |
| **Refunds API** | Reembolsos server-side. |
| **Calculated Financing Options (MSI)** | Solo si el comercio ofrece meses sin intereses; depende del mercado. |
| **Fraudnet activo para el `merchant_id`** | Telemetría de riesgo en BP web. |
| **Magnes (acceso al programa)** | Telemetría de riesgo en BP mobile (iOS / Android). Programa de release limitada; coordinar acceso con el Integration Engineer de PayPal. |

> **OBLIGATORIO**: Vaulting V3, STC y Magnes requieren coordinación previa con el Integration Engineer asignado por PayPal. No son capacidades self-service.

### 10.2 Variables de entorno del BFF

| Variable | Origen | Visibilidad | Uso |
| :--- | :--- | :--- | :--- |
| `PAYPAL_CLIENT_ID` | Developer Dashboard → app del comercio. | Pública | Exposición al cliente vía `GET /api/config`. |
| `PAYPAL_CLIENT_SECRET` | Developer Dashboard → app del comercio. | **Secreta — solo BFF, secrets manager** | Authorization Basic en `/v1/oauth2/token`. |
| `PAYPAL_MERCHANT_ID` | Perfil de la cuenta merchant en PayPal. | Privada — solo BFF | URL de STC y configuración Fraudnet. |
| `PAYPAL_API_BASE` | Sandbox o Live. | Pública | URL base de APIs REST. Sandbox: `https://api-m.sandbox.paypal.com`. Live: `https://api-m.paypal.com`. |
| `PAYPAL_SDK_URL` | Sandbox o Live. | Pública | URL del script SDK web. Sandbox: `https://www.sandbox.paypal.com/web-sdk/v6/core`. Live: `https://www.paypal.com/web-sdk/v6/core`. |
| `PAYPAL_FRAUDNET_SRC` | Constante. | Pública | `https://c.paypal.com/da/r/fb.js`. |
| `OAUTH_TOKEN_CACHE_TTL_RATIO` | Constante. | Privada | Fracción de `expires_in` a usar como TTL (recomendado: 0.9). |
| `STC_MODE` | `BEST_EFFORT` o `BLOCKING`. | Privada | Política de STC: degrada checkout o bloquea ante fallo (§15.2). |
| `TOKEN_CLEANUP_DAYS` | Entero. | Privada | Umbral del cron de limpieza (recomendado: 60). |

> **OBLIGATORIO**: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_API_BASE`, `PAYPAL_SDK_URL` y `PAYPAL_MERCHANT_ID` deben corresponder **al mismo entorno**. Una mezcla produce `401 Unauthorized` en la primera llamada OAuth o errores opacos en la inicialización del SDK.

### 10.3 Configuración de las apps móviles

| Plataforma | Parámetro | Valor |
| :--- | :--- | :--- |
| **iOS** | `Environment` de Magnes | `Environment.LIVE` en producción · `Environment.SANDBOX` en pruebas previas a Live |
| **iOS** | Frameworks requeridos | `Security.framework`, `CFNetwork.framework`, `SystemConfiguration.framework`, `MessageUI.framework`, `CoreLocation.framework`, `Foundation.framework`, `CommonCrypto.framework`, `UIKit.framework`, `PPRiskMagnes.framework` |
| **iOS** | `setOptionalAppGuid` | Identificador único de la app del comercio (≤ 36 caracteres). Si se omite, Magnes lo genera. |
| **iOS** | `magnesSource` | `MagnesSource.DEFAULT` (recomendado para integración directa con PayPal). |
| **Android** | `MagnesEnvironment` | `Environment.LIVE` o `Environment.SANDBOX` |
| **Android** | Permisos del manifest | `INTERNET` (obligatorio), `ACCESS_COARSE_LOCATION`, `ACCESS_FINE_LOCATION`, `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE`, `GET_ACCOUNTS`, `READ_PHONE_STATE`, `READ_GSERVICES` (todos opcionales según política del comercio). |
| **Android** | `setAppGuid` | Identificador único de la app del comercio (≤ 36 caracteres). |
| **Android** | `setMagnesSource` | `MagnesSource.DEFAULT`. |

### 10.4 Requisitos del entorno web

- **TLS / HTTPS obligatorio en producción.** El SDK v6 no opera sobre HTTP. HSTS recomendado.
- **Content Security Policy (CSP)**: el sitio debe permitir como mínimo:

```
script-src   'self' https://www.paypal.com https://www.paypalobjects.com https://c.paypal.com;
frame-src    https://www.paypal.com;
connect-src  'self' https://api-m.paypal.com;
img-src      'self' https://www.paypalobjects.com data:;
style-src    'self' https://www.paypalobjects.com 'unsafe-inline';
```

En entornos Sandbox agregar `https://www.sandbox.paypal.com` a `script-src`, `frame-src` y `connect-src https://api-m.sandbox.paypal.com`.

- **Soporte de Web Crypto API** en el navegador (`crypto.randomUUID()`). Para navegadores legacy, implementar fallback (§12.4).
- **Soporte de pop-ups del dominio del comercio.** El patrón de activación basado en *transient activation* (§18) está diseñado para que el navegador permita el pop-up sin configuración del usuario.

### 10.5 Endpoint de configuración pública

```http
GET /api/config
→ 200 OK
{
  "clientId":   "<PAYPAL_CLIENT_ID>",
  "sdkUrl":     "<PAYPAL_SDK_URL>",
  "apiBase":    "<PAYPAL_API_BASE>",
  "customerId": "<customer_id_de_la_sesion>",
  "currency":   "<currency_code_del_carrito>",
  "locale":     "<locale_BCP-47>"
}
```

> **ADVERTENCIA**: Este endpoint **nunca** debe devolver `client_secret`, `access_token`, `merchant_id` ni PII del comprador más allá del `customer_id` opaco.

### 10.6 Identificador del comprador (`customer_id`)

- **Origen**: sesión autenticada del comercio.
- **Estabilidad**: debe mantenerse estable a lo largo del ciclo de vida del comprador.
- **Formato**: alfanumérico opaco; PayPal lo respeta tal cual.
- **Privacidad**: no debe contener email, nombre ni datos identificables; usar un hash o identificador interno.

---

# Parte III — Diseño Detallado

> **NOTA — Endpoints en esta parte**: los bloques de código de cada operación muestran el **contrato REST de PayPal** (endpoint, headers y body en `snake_case`). Eso es lo único fijo y lo que importa de cara al comercio. El BFF expone además sus propias rutas internas hacia el cliente para custodiar el `access_token`; su path y la forma de su request los decide cada comercio y **no** son parte del contrato. Esas rutas internas se catalogan, a modo ilustrativo, en §25.

## 11. Autenticación OAuth2 y Emisión del Client Token

El BFF es el único componente autorizado para hablar OAuth2 con PayPal. Esta integración usa **dos derivados** del mismo grant `client_credentials`:

1. **`access_token` Bearer** — para todas las llamadas server-to-server (Vaulting V3, Orders V2, STC, Refunds, financiamiento).
2. **`client_token`** — para inicializar el SDK v6 web en el navegador, vinculado al comprador del comercio. **Aplica solo a web**; las apps móviles no requieren `client_token` porque no cargan el SDK v6 web.

> **OBLIGATORIO**: Esta solución **no requiere `id_token`**. El SDK v6 se inicializa exclusivamente con el `client_token`.

### 11.1 Access Token Bearer (uso server-to-server)

```http
POST {PAYPAL_API_BASE}/v1/oauth2/token
Authorization: Basic base64(CLIENT_ID:CLIENT_SECRET)
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials
```

Respuesta:

```json
{
  "access_token": "<ACCESS_TOKEN>",
  "expires_in":   32400,
  "token_type":   "Bearer",
  "app_id":       "<APP_ID>",
  "scope":        "https://api.paypal.com/v1/payments/.* https://api.paypal.com/v3/vault/.* ..."
}
```

El `scope` devuelto debe incluir, como mínimo, los recursos de Vaulting V3, Orders V2, Refunds y STC.

### 11.2 Client Token para SDK v6 web

```http
POST {PAYPAL_API_BASE}/v1/oauth2/token
Authorization: Basic base64(CLIENT_ID:CLIENT_SECRET)
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials&response_type=client_token&target_customer_id={customer_id}
```

El BFF entrega al frontend web el `access_token` resultante (usado como `clientToken`) junto con el `customer_id` de la sesión. La ruta interna que lo expone la define el comercio (catalogada en §25); lo fijo es la llamada OAuth de arriba.

### 11.3 Caché del access_token

| Práctica | Justificación |
| :--- | :--- |
| Cachear el `access_token` Bearer en memoria del proceso BFF hasta el **90 % de `expires_in`** y refrescar proactivamente. | Evita llamadas innecesarias a `/v1/oauth2/token` y reduce latencia en el camino crítico. |
| **No** persistir el `access_token` en disco, base de datos ni logs. | Token con poder transaccional; su exposición compromete la cuenta. |
| Refrescar inmediatamente ante un `401` de cualquier llamada y reintentar **una vez**. | Cubre token revocado por rotación de credenciales. |
| Invalidar la caché ante rotación manual de `CLIENT_SECRET`. | Una rotación deja el token cacheado inválido. |
| **No cachear el `client_token`** entre compradores. | Cada comprador recibe el suyo, ligado a `target_customer_id`. |

### 11.4 Helper de referencia: `getAccessToken()`

```javascript
let cachedToken = null;
let cachedTokenExpiresAt = 0;

async function getAccessToken({ apiBase, clientId, clientSecret }) {
  const now = Date.now();
  if (cachedToken && now < cachedTokenExpiresAt) return cachedToken;

  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const r = await fetch(`${apiBase}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${basic}`,
      'Content-Type':  'application/x-www-form-urlencoded'
    },
    body: 'grant_type=client_credentials'
  });
  if (!r.ok) throw new Error(`OAuth failed: ${r.status}`);
  const json = await r.json();

  cachedToken          = json.access_token;
  cachedTokenExpiresAt = now + (json.expires_in * 1000 * 0.9);
  return cachedToken;
}
```

### 11.5 Helper de referencia: `getClientToken(customerId)`

```javascript
async function getClientToken({ apiBase, clientId, clientSecret, customerId }) {
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const body  = new URLSearchParams({
    grant_type:         'client_credentials',
    response_type:      'client_token',
    target_customer_id: customerId
  });
  const r = await fetch(`${apiBase}/v1/oauth2/token`, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${basic}`,
      'Content-Type':  'application/x-www-form-urlencoded'
    },
    body: body.toString()
  });
  if (!r.ok) throw new Error(`Client token failed: ${r.status}`);
  const json = await r.json();
  return { clientToken: json.access_token, expiresIn: json.expires_in };
}
```

### 11.6 No exposición al cliente

El `access_token` Bearer **nunca** se devuelve al cliente (web ni mobile). Todas las rutas `/api/*` del BFF usan internamente `getAccessToken()` y devuelven únicamente la respuesta de negocio enmascarada.

> **ADVERTENCIA**: Cualquier endpoint que filtre `access_token` al cliente permite a un atacante operar la cuenta PayPal del comercio. Tests automatizados deben validar que ningún JSON de respuesta de `/api/*` contiene la clave `access_token` ni patrones compatibles con un token Bearer.

---

## 12. Generación del Client Metadata ID (CMID)

El CMID es el primer dato materializado al inicializar el checkout (BP web), al ejecutar `collectAndSubmit` en Magnes (BP mobile) o al disparar un cobro programado (BNP). Es un identificador alfanumérico de hasta 32 caracteres sin guiones que correlaciona Fraudnet, Magnes, STC, Create Order y Capture Order.

### 12.1 Origen del CMID por superficie

| Superficie | Origen del CMID |
| :--- | :--- |
| **BP web** | Generado por el frontend web vía `crypto.randomUUID().replace(/-/g, '')`. Se propaga al BFF en el body de cada request. |
| **BP mobile (iOS / Android)** | Generado o aceptado por Magnes en `collectAndSubmit`. La app recibe el valor en `MagnesResult.getPaypalClientMetaDataId()` y lo propaga al BFF. |
| **BNP server-to-server** | Generado por el BFF / motor BNP server-side al iniciar un cobro programado. |

### 12.2 Reglas de ciclo de vida

| Regla | Detalle |
| :--- | :--- |
| **Único por sesión de checkout (BP web)** | Se genera una sola vez al inicializar la página y se conserva durante toda la sesión. |
| **Único por sesión de transacción (BP mobile)** | Magnes genera o acepta un CMID; se reutiliza para STC, Create y Capture de esa transacción. |
| **Único por cobro programado (BNP)** | El motor server-side genera un CMID nuevo por cada intento de cobro. |
| **Persistente entre reintentos del mismo request** | Si un Create Order falla por timeout y se reintenta, el CMID es el mismo. |
| **Se regenera tras transacción completada o cancelada** | Una nueva intención de pago genera un nuevo CMID. |
| **Se propaga al BFF en cada operación** | El cliente entrega el CMID al BFF en el body o header; el BFF lo reenvía como `PayPal-Client-Metadata-Id` a PayPal. |
| **Nunca se reutiliza entre compradores ni sesiones distintas** | Su unicidad es el contrato de correlación con PayPal Risk. |

### 12.3 Uso del CMID por capa

| Capa | Uso |
| :--- | :--- |
| **Fraudnet (web)** | Campo `f` del script JSON de configuración. |
| **Magnes (mobile)** | Devuelto por `MagnesResult.getPaypalClientMetaDataId()`; aceptable también pasarlo a Magnes como argumento. |
| **STC** | Path param en `PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}`. |
| **Orders V2 — Create** | Header `PayPal-Client-Metadata-Id`. |
| **Orders V2 — Capture** | Header `PayPal-Client-Metadata-Id` (mismo CMID que en Create). |
| **Logs** | Campo de correlación de eventos de pago y riesgo en todas las superficies. |

### 12.4 Helper de referencia web: `generateCMID()`

```javascript
function generateCMID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, ''); // 32 caracteres hex
  }
  // Fallback para navegadores legacy
  return 'xxxxxxxxxxxx4xxxyxxxxxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}
```

### 12.5 Validación obligatoria en el BFF

```javascript
function isValidCMID(cmid) {
  return typeof cmid === 'string'
      && cmid.length >= 1
      && cmid.length <= 32
      && /^[0-9a-zA-Z]+$/.test(cmid);
}
```

El BFF debe aplicar esta validación al CMID recibido del cliente o del motor BNP antes de propagarlo como header HTTP a PayPal. Un CMID malformado debe rechazarse con `400 Bad Request` y código de error `INVALID_CMID`:

```json
{ "code": "INVALID_CMID", "details": "CMID must be 1–32 alphanumeric characters with no separators." }
```

---

## 13. Fraudnet — Telemetría de Riesgo en Buyer Present (web)

Fraudnet recolecta señales de navegador, red y comportamiento del comprador y las correlaciona con la transacción mediante el CMID. **Aplica únicamente en BP web cuando el comprador va a pagar con un token guardado.** No se carga durante la tokenización inicial (el SDK gestiona la autorización en su UI hospedada) ni en BNP. **En BP mobile, en lugar de Fraudnet se usa Magnes (§14).**

### 13.1 Política de carga

- **Lazy load**: cargar Fraudnet solo al iniciar el pago con token, no al cargar la página.
- **Idempotente por CMID**: si el CMID actual ya tiene Fraudnet cargado, reutilizar el script.
- **Si el CMID cambia**: remover los scripts previos e inyectar nuevos con el CMID actualizado.
- **No bloquear el flujo de pago** esperando eventos del script.
- **Fallback graceful**: si Fraudnet no carga (bloqueador de scripts, error de red), el cobro continúa; PayPal Risk evaluará con menos señales.

### 13.2 Configuración HTML

```html
<script type="application/json"
        id="paypal-fraudnet-config"
        fncls="fnparams-dede7cc5-15fd-4c75-a9f4-36c430ee3a99">
{
  "f": "<CMID_ALFANUMERICO_DE_LA_SESION>",
  "s": "<MERCHANT_SHORT_NAME>_<MERCHANT_ID>_VAULT",
  "sandbox": <true_si_entorno_sandbox>
}
</script>
<script id="paypal-fraudnet-lib"
        src="https://c.paypal.com/da/r/fb.js"
        async></script>
```

El valor del campo `s` debe seguir la convención `<MERCHANT_SHORT_NAME>_<MERCHANT_ID>_<PRODUCT>`. Para esta integración el producto es `VAULT`.

### 13.3 Helper de referencia: `loadFraudnet(cmid, merchantId, env)`

```javascript
let fraudnetCurrentCmid = null;

function loadFraudnet(cmid, merchantId, env) {
  if (fraudnetCurrentCmid === cmid) return; // idempotente

  document.getElementById('paypal-fraudnet-config')?.remove();
  document.getElementById('paypal-fraudnet-lib')?.remove();

  const cfg = document.createElement('script');
  cfg.type = 'application/json';
  cfg.id   = 'paypal-fraudnet-config';
  cfg.setAttribute('fncls', 'fnparams-dede7cc5-15fd-4c75-a9f4-36c430ee3a99');
  cfg.textContent = JSON.stringify({
    f:       cmid,
    s:       `MERCHANT_${merchantId}_VAULT`,
    sandbox: env === 'sandbox'
  });
  document.head.appendChild(cfg);

  const lib = document.createElement('script');
  lib.id    = 'paypal-fraudnet-lib';
  lib.src   = 'https://c.paypal.com/da/r/fb.js';
  lib.async = true;
  document.head.appendChild(lib);

  fraudnetCurrentCmid = cmid;
}
```

---

## 14. Magnes — Telemetría de Riesgo en Aplicaciones Mobile

Magnes es la librería nativa de PayPal para iOS y Android que recolecta telemetría del dispositivo móvil y la envía directamente a PayPal Risk Services. Es el equivalente mobile de Fraudnet en web. Genera o acepta el `PayPal-Client-Metadata-Id` que se propaga al backend y, como header HTTP, a Orders V2.

> **NOTA**: Magnes solo recolecta datos cuando se invocan explícitamente sus métodos `setUp`, `collect` o `collectAndSubmit`. **No realiza recolección pasiva en background.**

### 14.1 Modelo de flujo Magnes

1. La app móvil agrega permisos / frameworks requeridos.
2. La app inicializa Magnes (`setUp`) al arranque.
3. Antes de cada transacción, la app llama `collectAndSubmit` (simple o avanzado).
4. Magnes genera (o acepta) un `PayPal-Client-Metadata-Id` de 32 caracteres, recolecta el payload del dispositivo y lo envía asíncronamente a PayPal Risk Services.
5. La app recibe el `MagnesResult` con el `PayPal-Client-Metadata-Id`.
6. La app envía la transacción al BFF, incluyendo el `PayPal-Client-Metadata-Id`.
7. El BFF lo incluye en el header `PayPal-Client-Metadata-Id` al invocar Orders V2 y STC.

> **IMPORTANTE**: Magnes **no toma decisiones de pago ni de riesgo**. Solo provee datos al motor de riesgo de PayPal.

### 14.2 Descarga de los artifacts oficiales

El comercio debe descargar las librerías Magnes desde los siguientes recursos oficiales de PayPal. Estas páginas contienen las release notes vigentes, los binarios o paquetes para integración y las versiones soportadas:

| Plataforma | URL de release notes y descarga |
| :--- | :--- |
| **Android** | <https://developer.paypal.com/limited-release/magnes/release-notes/android> |
| **iOS** | <https://developer.paypal.com/limited-release/magnes/release-notes/ios> |

> **OBLIGATORIO**: Usar siempre la versión más reciente declarada en las release notes oficiales. PayPal publica fixes de seguridad y mejoras de telemetría con regularidad. Pinear la versión en el sistema de dependencias del comercio (Gradle, CocoaPods, Swift Package Manager, según corresponda) y planificar revisiones semestrales.

### 14.3 Integración en Android

#### 14.3.1 Permisos del manifest

Antes de inicializar Magnes, agregar en `AndroidManifest.xml` (todos opcionales excepto `INTERNET`; cada comercio decide cuáles habilitar según su política de privacidad):

```xml
<manifest>
  <uses-permission android:name="android.permission.INTERNET" />
  <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
  <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
  <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
  <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
  <uses-permission android:name="android.permission.GET_ACCOUNTS" />
  <uses-permission android:name="android.permission.READ_PHONE_STATE" />
  <!-- Para lectura del GSF ID (Google Services Framework) -->
  <uses-permission
      android:name="com.google.android.providers.gsf.permission.READ_GSERVICES" />
</manifest>
```

#### 14.3.2 Setup simple

La clase central de Magnes Android es `lib.android.paypal.com.magnessdk.MagnesSDK`. `setUp` debe invocarse **una sola vez por ciclo de vida del singleton** (idealmente al arranque de la app, en `Application.onCreate()`).

```java
MagnesSettings magnesSettings = new MagnesSettings.Builder(context).build();
MagnesSDK.getInstance().setUp(magnesSettings);
```

#### 14.3.3 Setup avanzado

```java
MagnesSettings magnesSettings = new MagnesSettings.Builder(context)
    .setAppGuid("<APP_GUID_DEL_COMERCIO>")          // opcional, ≤ 36 caracteres
    .setMagnesEnvironment(Environment.LIVE)         // o Environment.SANDBOX
    .setMagnesSource(MagnesSource.DEFAULT)
    .setNotificationToken("<FCM_TOKEN_OPCIONAL>")
    .disableRemoteConfig(false)
    .enableNetworkOnCallerThread(false)
    .build();

MagnesSDK.getInstance().setUp(magnesSettings);
```

| Parámetro | Tipo | Descripción |
| :--- | :--- | :--- |
| `context` | `Context` | Application context. |
| `setAppGuid` | `String` (≤ 36) | Identificador único de la app del comercio. Si se omite, Magnes lo genera. Cambia ante reinstalación. |
| `setMagnesEnvironment` | `enum Environment` | `Environment.LIVE` o `Environment.SANDBOX`. |
| `setMagnesSource` | `IntDef` | Para esta integración usar `MagnesSource.DEFAULT`. |
| `disableRemoteConfig` | `Boolean` | `false` (default) permite a Magnes traer su configuración remota. |
| `enableNetworkOnCallerThread` | `Boolean` | `false` (default). Si `true` y el caller es el main thread, lanza `NetworkOnMainThreadException`. |

#### 14.3.4 Collect and Submit — simple

```java
MagnesResult magnesResult = MagnesSDK.getInstance()
    .collectAndSubmit(context);

String cmid             = magnesResult.getPaypalClientMetaDataId();
JSONObject deviceInfo   = magnesResult.getDeviceInfo();
```

#### 14.3.5 Collect and Submit — avanzado

```java
HashMap<String, String> additionalData = new HashMap<>();
additionalData.put("vault_flow", "branded");
additionalData.put("cart_id", "<CART_ID>");

MagnesResult magnesResult = MagnesSDK.getInstance()
    .collectAndSubmit(context, "<CMID_OPCIONAL_PASADO_POR_EL_COMERCIO>", additionalData);

String cmid           = magnesResult.getPaypalClientMetaDataId();
JSONObject deviceInfo = magnesResult.getDeviceInfo();
```

### 14.4 Integración en iOS (Swift)

#### 14.4.1 Frameworks requeridos

Antes de inicializar Magnes, marcar los siguientes frameworks como `required` en Build Phases → Link Binary With Libraries (algunos son auto-detectados por Xcode 14+):

- `Security.framework`
- `CFNetwork.framework`
- `SystemConfiguration.framework`
- `MessageUI.framework`
- `CoreLocation.framework`
- `Foundation.framework`
- `CommonCrypto.framework`
- `UIKit.framework`
- `PPRiskMagnes.framework` (la librería Magnes propiamente)

#### 14.4.2 Setup simple

`MagnesSDK` es el singleton de la librería. `setUp` debe invocarse **una sola vez por ciclo de vida** (idealmente en `application(_:didFinishLaunchingWithOptions:)`).

```swift
let magnesSDK = MagnesSDK.shared()
magnesSDK.setUp()
```

#### 14.4.3 Setup avanzado

```swift
let magnesSDK = MagnesSDK.shared()
magnesSDK.setUp(
    setEnviroment:                .LIVE,             // o .SANDBOX en builds de QA (atributo deletreado "Enviroment" en el SDK)
    setOptionalAppGuid:           "<APP_GUID_DEL_COMERCIO>",
    setOptionalAPNToken:          "<APNS_TOKEN_OPCIONAL>",
    disableRemoteConfiguration:   false,
    disableBeacon:                false,
    magnesSource:                 .DEFAULT
)
```

| Parámetro | Tipo | Descripción |
| :--- | :--- | :--- |
| `setEnviroment` | `Environment` | `Environment.LIVE` o `Environment.SANDBOX`. |
| `setOptionalAppGuid` | `String` (≤ 36) | Identificador único de la app. |
| `setOptionalAPNToken` | `String` | Token APNS opcional. |
| `disableRemoteConfiguration` | `Bool` | `false` por default. |
| `disableBeacon` | `Bool` | `false` por default. Mantener en `false` salvo indicación de PayPal. |
| `magnesSource` | `MagnesSource` | Usar `.DEFAULT` para esta integración. |

#### 14.4.4 Collect and Submit — simple

```swift
let magnesResult: MagnesResult = MagnesSDK.shared().collectAndSubmit()
let cmid: String = magnesResult.getPayPalClientMetaDataId()
let deviceInfo   = magnesResult.getDeviceInfo()
```

#### 14.4.5 Collect and Submit — avanzado

```swift
let additionalData: [String: String] = [
    "vault_flow": "branded",
    "cart_id":    "<CART_ID>"
]

let magnesResult: MagnesResult = MagnesSDK.shared().collectAndSubmit(
    withPayPalClientMetadataId: "<CMID_OPCIONAL>",
    withAdditionalData:         additionalData
)

let cmid       = magnesResult.getPayPalClientMetaDataId()
let deviceInfo = magnesResult.getDeviceInfo()
```

### 14.5 Integración en iOS (Objective-C)

#### 14.5.1 Import

```objc
#import <PPRiskMagnes/PPRiskMagnes-Swift.h>
```

#### 14.5.2 Setup avanzado

```objc
MagnesSDK *magnesSDK = [MagnesSDK shared];
[magnesSDK setUpWithSetEnviroment:EnvironmentLIVE
              setOptionalAppGuid:@"<APP_GUID_DEL_COMERCIO>"
              setOptionalAPNToken:@"<APNS_TOKEN_OPCIONAL>"
              disableRemoteConfiguration:NO
              disableBeacon:NO
              magnesSource:MagnesSourceDEFAULT];
```

#### 14.5.3 Collect and Submit — avanzado

```objc
NSDictionary *additionalData = @{
    @"vault_flow": @"branded",
    @"cart_id":    @"<CART_ID>"
};

MagnesResult *magnesResult =
    [[MagnesSDK shared]
       collectAndSubmitWithPayPalClientMetadataId:@"<CMID_OPCIONAL>"
       withAdditionalData:additionalData];

NSString *cmid              = [magnesResult getPayPalClientMetaDataId];
NSDictionary *deviceInfo    = [magnesResult getDeviceInfo];
```

### 14.6 Propagación del `PayPal-Client-Metadata-Id` al BFF

Tras `collectAndSubmit`, la app envía el `cmid` a su BFF (junto con la referencia de carrito y el `createRequestId`) en cada operación de la transacción, por la ruta interna que el comercio defina (§25).

El BFF reenvía el `cmid` como header HTTP `PayPal-Client-Metadata-Id` a PayPal en:

- `PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}` — STC.
- `POST /v2/checkout/orders` — Create Order.
- `POST /v2/checkout/orders/{id}/capture` — Capture fallback (mismo CMID que en Create).

### 14.7 Política de regeneración del CMID en mobile

| Escenario | Acción |
| :--- | :--- |
| Apertura nueva de la app | Magnes ejecuta `setUp` una vez por ciclo de vida del singleton; no genera CMID hasta `collectAndSubmit`. |
| Antes de una nueva transacción | Llamar `collectAndSubmit` → obtener nuevo CMID (o reutilizar si la app pasa uno). |
| Reintento del mismo Create Order (timeout / 5xx) | Reutilizar el **mismo** CMID que se usó en el intento original; pasarlo a Magnes vía `withPayPalClientMetadataId`. |
| Nueva intención de cobro (carrito distinto o transacción nueva) | Llamar `collectAndSubmit` sin pasar CMID → Magnes genera uno nuevo. |
| Cancelación por el comprador | Generar nuevo CMID en el siguiente intento. |

### 14.8 Privacidad y datos colectados

- Magnes recolecta datos del dispositivo según los permisos otorgados por el comprador (Android) o los frameworks habilitados (iOS).
- Los datos se usan exclusivamente para análisis de riesgo y autenticación. PayPal no comparte estos datos con terceros para su propio beneficio.
- El comercio debe declarar el uso de Magnes en su privacy notice y en App Store / Play Store según las políticas vigentes de Apple y Google.
- Para el listado completo de campos recolectados, consultar la documentación oficial de Magnes en <https://developer.paypal.com/limited-release/magnes/reference/>.

---

## 15. Set Transaction Context (STC)

STC envía contexto del comprador y de la transacción a PayPal Risk **antes de cada Create Order**. PayPal lo correlaciona con la transacción mediante el CMID (generado por el cliente web, por Magnes en mobile o por el BFF/motor BNP). **Aplica de forma mandatoria en BP web, BP mobile y BNP.**

### 15.1 Endpoint

```http
PUT {PAYPAL_API_BASE}/v1/risk/transaction-contexts/<MERCHANT_ID>/<CMID>
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json
```

### 15.2 Política operativa (best-effort vs bloqueante)

> **OBLIGATORIO**: STC es **mandatorio** en el contrato con el motor de riesgo de PayPal: el comercio debe invocarlo en todas las transacciones. La decisión que el comercio debe tomar es **cómo manejar las fallas operativas** de STC, no si llamar o no:

| Modo | Comportamiento ante fallo de STC | Cuándo usarlo |
| :--- | :--- | :--- |
| **`BEST_EFFORT`** (recomendado para checkout interactivo) | Log de la falla; el cobro continúa con `Create Order` aunque STC haya respondido `5xx`, timeout o error de red. Se monitorea la tasa STC ≠ 200. | BP web o mobile donde la prioridad es conversión. |
| **`BLOCKING`** (recomendado para BNP de alto valor) | Si STC falla, el sistema reintenta con backoff exponencial (3 intentos, max 8s). Si los tres intentos fallan, el cobro se aborta y se reagenda. | BNP donde la pérdida de señales STC degrada significativamente la tasa de autorización. |

El comercio configura el modo en `STC_MODE` (§10.2). Ambos modos garantizan que STC se invoque siempre.

### 15.3 Payload — set genérico para Retail

```json
{
  "additional_data": [
    { "key": "sender_account_id",   "value": "<ID_DEL_COMPRADOR_EN_LA_PLATAFORMA>" },
    { "key": "sender_first_name",   "value": "<NOMBRE>" },
    { "key": "sender_last_name",    "value": "<APELLIDO>" },
    { "key": "sender_email",        "value": "<EMAIL>" },
    { "key": "sender_phone",        "value": "<TELEFONO_SOLO_DIGITOS>" },
    { "key": "sender_country_code", "value": "<ISO_ALPHA2>" },
    { "key": "sender_create_date",  "value": "<ISO_8601_CON_OFFSET>" },
    { "key": "highrisk_txn_flag",   "value": "0" },
    { "key": "vertical",            "value": "Retail" },
    { "key": "cd_string_one",       "value": "<VALOR_CUSTOM_1>" },
    { "key": "cd_string_two",       "value": "<VALOR_CUSTOM_2>" }
  ]
}
```

### 15.4 Validación de tipos de campo

| Campo | Tipo | Formato | Ejemplo |
| :--- | :--- | :--- | :--- |
| `sender_account_id` | string | hash hex o identificador opaco del comercio | `518ec6feed47eb04601be72bec147d96` |
| `sender_first_name`, `sender_last_name` | string | letras y espacios | `JOHN` / `DOE` |
| `sender_email` | string | RFC 5322 | `jdoe@example.com` |
| `sender_phone` | string | **solo dígitos**, sin `+`, espacios ni guiones | `9511688216` |
| `sender_country_code` | string | ISO 3166-1 alpha-2 | `MX`, `US`, `BR` |
| `sender_create_date` | string | **ISO 8601 con offset de zona horaria** | `2020-12-10T13:52:19-06:00` |
| `highrisk_txn_flag` | string | `"0"` o `"1"` | `"0"` |
| `vertical` | string | vertical del negocio | `Retail`, `Travel`, `Gaming`, `Digital Goods` |

### 15.5 Variantes por vertical (industry packs)

Ver Apéndice C para el conjunto extendido de `additional_data` recomendado por vertical.

### 15.6 Helper de referencia: `callSTC(cmid, additionalData, mode)`

```javascript
async function callSTC({ apiBase, merchantId, cmid, additionalData, mode, accessToken }) {
  const url = `${apiBase}/v1/risk/transaction-contexts/${merchantId}/${cmid}`;
  const opts = {
    method: 'PUT',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type':  'application/json'
    },
    body: JSON.stringify({ additional_data: additionalData })
  };

  if (mode === 'BLOCKING') {
    return retryWithBackoff(() => fetch(url, opts), { maxAttempts: 3, maxDelayMs: 8000 });
  }
  // BEST_EFFORT
  try {
    return await fetch(url, opts);
  } catch (err) {
    logger.warn('[STC] best-effort failure, continuing checkout', { cmid, err: err.message });
    return null;
  }
}
```

---

## 16. Carga del PayPal Web SDK v6

El SDK v6 se carga desde la URL configurada por entorno, **sin query parameters de configuración**.

```html
<script async src="https://www.sandbox.paypal.com/web-sdk/v6/core"></script>
```

La configuración funcional se entrega exclusivamente en `paypal.createInstance(...)`, no en la URL del script. El SDK v6 **no admite atributos `data-*` de configuración** ni query strings.

### 16.1 Reglas de carga

- Cargar el script **una sola vez por vida de página**.
- Si se cambia de entorno (Sandbox ↔ Live), **recargar la página completa**.
- Esperar a `onload` del `<script>` antes de invocar `paypal.createInstance(...)`.
- Si el script falla, mostrar mensaje de degradación y deshabilitar los botones de pago.

### 16.2 Helper de referencia: `loadSDK(url)`

```javascript
function loadSDK(url) {
  return new Promise((resolve, reject) => {
    if (window.paypal && typeof window.paypal.createInstance === 'function') {
      return resolve(window.paypal);
    }
    const existing = document.querySelector(`script[src="${url}"]`);
    if (existing) {
      existing.addEventListener('load',  () => resolve(window.paypal));
      existing.addEventListener('error', () => reject(new Error('SDK load error')));
      return;
    }
    const s = document.createElement('script');
    s.src   = url;
    s.async = true;
    s.onload  = () => resolve(window.paypal);
    s.onerror = () => reject(new Error('SDK load error'));
    document.head.appendChild(s);
  });
}
```

---

## 17. Inicialización del SDK y Descubrimiento de Elegibilidad

```javascript
const sdkInstance = await window.paypal.createInstance({
  clientToken,
  components: ['paypal-payments'],
  pageType:   'checkout',
  locale:     'es-MX'
});

const paymentMethods = await sdkInstance.findEligibleMethods({
  currencyCode: 'MXN',
  paymentFlow:  'VAULT_WITHOUT_PAYMENT'
});

if (typeof paymentMethods.isEligible === 'function'
    && !paymentMethods.isEligible('paypal')) {
  throw new Error('PayPal no es elegible para vaulting en este entorno.');
}
```

### 17.1 Parámetros de `createInstance`

| Parámetro | Valor / Tipo | Descripción |
| :--- | :--- | :--- |
| `clientToken` | string | Emitido por `POST /api/vault/client-token` con `target_customer_id`. |
| `components` | array | Para Vaulting Branded: `['paypal-payments']`. |
| `pageType` | `'checkout'` \| `'product-details'` \| `'cart'` \| `'mini-cart'` \| `'home'` | Para esta integración usar `'checkout'`. |
| `locale` | BCP-47 | `'es-MX'`, `'en-US'`, `'pt-BR'`, etc. Provisto por `GET /api/config`. |

### 17.2 Semántica del parámetro `commit`

`commit` se pasa al constructor de la sesión (`createPayPalSavePaymentSession`):

| Valor | Texto del botón | Cuándo usarlo |
| :--- | :--- | :--- |
| `commit: true` | `Pay Now` / `Pagar ahora` | Cuando la transacción inmediatamente cobra. |
| `commit: false` | `Continue` / `Continuar` | Cuando la sesión guarda la cuenta sin cobrar (Vaulting Branded estándar). |
| Omitido | Equivale a `commit: true` (default del SDK). | Evitar la omisión: ser explícito. |

> **OBLIGATORIO**: Para Vaulting Branded sin cargo inicial usar `commit: false`. Pasarlo dentro del objeto de opciones del constructor de sesión.

### 17.3 Significado de `paymentFlow`

| Valor | Significado |
| :--- | :--- |
| `'VAULT_WITHOUT_PAYMENT'` | El comprador guarda su cuenta PayPal sin cobrar en ese momento. **Este SDD usa este valor.** |
| `'VAULT_WITH_PAYMENT'` | El comprador guarda su cuenta PayPal y cobra simultáneamente (ej. setup fee de suscripción). Caso de uso opcional. |
| `'ONE_TIME_PAYMENT'` | Pago único sin guardado. |

### 17.4 Creación de la sesión de guardado (`createPayPalSavePaymentSession`)

La instancia del SDK crea la sesión de guardado **una vez durante la inicialización** (antes del clic), registrando los callbacks y `commit: false`. El objeto `saveSession` resultante expone el método `.start(...)` que se invoca dentro del click handler para preservar la transient activation (§18).

```javascript
const saveSession = await sdkInstance.createPayPalSavePaymentSession({
  commit: false,                                   // botón "Continuar" (guardado sin cargo inicial)
  onApprove: async ({ vaultSetupToken }) => {
    // Canjear el Setup Token aprobado por un Payment Token persistente (POST /api/vault/payment-token)
    const { paymentToken } = await exchangeSetupToken(vaultSetupToken);
    renderSavedToken(paymentToken);
  },
  onCancel: () => { /* El comprador cerró la UI hospedada; no eliminar token (Apéndice B.2) */ },
  onError:  (err) => console.error('[saveSession]', err)
});
```

### 17.5 Forma de la promesa de `saveSession.start`

La promesa que se pasa a `saveSession.start(options, promise)` debe resolver a un objeto con `vaultSetupToken`:

```javascript
const setupTokenPromise = createVaultSetupToken().then((vaultSetupToken) => ({
  vaultSetupToken
}));
```

---

## 18. Patrón de Activación de Sesión (Transient Activation)

Los navegadores bloquean ventanas emergentes si la apertura no ocurre como consecuencia directa del gesto del comprador. Por eso `saveSession.start(...)` debe ejecutarse **dentro del click handler sin `await` previo**.

### 18.1 Patrón correcto

```javascript
const button = document.getElementById('paypal-vault-button');

button.addEventListener('click', () => {
  const setupTokenPromise = createVaultSetupToken()
    .then((vaultSetupToken) => ({ vaultSetupToken }));

  saveSession
    .start({ presentationMode: 'auto' }, setupTokenPromise)
    .catch((err) => console.error('[saveSession.start]', err));
});
```

### 18.2 Patrón incorrecto (popup bloqueado)

```javascript
button.addEventListener('click', async () => {
  const vaultSetupToken = await createVaultSetupToken();   // ← consume la activación
  await saveSession.start({ presentationMode: 'auto' }, { vaultSetupToken });
});
```

### 18.3 Valores de `presentationMode`

| Valor | Comportamiento |
| :--- | :--- |
| `'auto'` | El SDK decide la presentación más adecuada por dispositivo y navegador (recomendado). |
| `'modal'` | Fuerza modal in-page. |
| `'popup'` | Fuerza pop-up. |

---

## 19. Tokenización con Vaulting V3

### 19.1 Creación del Setup Token

```http
POST {PAYPAL_API_BASE}/v3/vault/setup-tokens
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json
PayPal-Request-Id: <SETUP_TOKEN_REQUEST_ID>
```

Payload de referencia:

```json
{
  "customer": { "id": "<CUSTOMER_ID>" },
  "payment_source": {
    "paypal": {
      "description":                    "Vaulting Branded — guardado de cuenta PayPal",
      "usage_type":                     "MERCHANT",
      "customer_type":                  "CONSUMER",
      "usage_pattern":                  "IMMEDIATE",
      "permit_multiple_payment_tokens": true,
      "experience_context": {
        "brand_name":                 "<NOMBRE_DEL_COMERCIO>",
        "locale":                     "<locale_BCP-47>",
        "shipping_preference":        "SET_PROVIDED_ADDRESS",
        "payment_method_preference":  "IMMEDIATE_PAYMENT_REQUIRED",
        "return_url":                 "https://<dominio>/returnUrl",
        "cancel_url":                 "https://<dominio>/cancelUrl"
      },
      "shipping": {
        "name":    { "full_name": "<NOMBRE_COMPLETO>" },
        "address": {
          "address_line_1": "<CALLE_Y_NUMERO>",
          "admin_area_2":   "<CIUDAD>",
          "admin_area_1":   "<ESTADO>",
          "postal_code":    "<CP>",
          "country_code":   "<ISO_ALPHA2>"
        }
      }
    }
  }
}
```

### 19.2 Semántica de `usage_type`, `customer_type` y `usage_pattern`

| Atributo | Valor | Significado | Cuándo usarlo |
| :--- | :--- | :--- | :--- |
| `usage_type` | `MERCHANT` | Integración de un solo comercio. | Caso estándar de Vaulting Branded. |
| `usage_type` | `PLATFORM` | Integración de marketplace / agregador. | Solo si el comercio opera como plataforma. |
| `customer_type` | `CONSUMER` | Comprador persona física. | Caso estándar B2C. |
| `customer_type` | `BUSINESS` | Comprador empresa. | B2B; mismo flujo técnico. |
| `usage_pattern` | `IMMEDIATE` | Cobro inmediato tras tokenización. | Compra única con guardado para futuro. |
| `usage_pattern` | `DEFERRED` | Cobro diferido sin programación recurrente. | Reservas, dropshipping, fulfillment futuro. |
| `usage_pattern` | `RECURRING_PREPAID` | Suscripción de monto fijo. | Suscripción estándar. |
| `usage_pattern` | `RECURRING_POSTPAID` | Suscripción de monto variable post-uso. | Servicios medidos. |
| `usage_pattern` | `THRESHOLD` | Cobro al alcanzar umbral. | Wallets de saldo, pay-per-use. |
| `usage_pattern` | `INSTALLMENTS` | Pagos en cuotas. | Aplica con MSI. |

### 19.3 Reglas operativas

- **No enviar `PayPal-Client-Metadata-Id` a Vaulting V3.** El CMID se inyecta solo en STC y Orders V2.
- **`PayPal-Request-Id` debe ser único** por operación lógica de creación. Reusar ante reintento del mismo Setup Token.
- **`brand_name`** se muestra al comprador en la UI hospedada por PayPal.

### 19.4 Canje por Payment Token

```http
POST {PAYPAL_API_BASE}/v3/vault/payment-tokens
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json
PayPal-Request-Id: <PAYMENT_TOKEN_REQUEST_ID>
```

```json
{
  "customer": { "id": "<CUSTOMER_ID>" },
  "payment_source": {
    "token": {
      "id":   "<SETUP_TOKEN_APROBADO>",
      "type": "SETUP_TOKEN"
    }
  }
}
```

Respuesta:

```json
{
  "id":   "<PAYMENT_METHOD_TOKEN_ID>",
  "type": "PAYMENT_METHOD_TOKEN",
  "customer": { "id": "<CUSTOMER_ID>" },
  "payment_source": {
    "paypal": {
      "email_address": "j****@example.com",
      "account_id":    "<PAYER_ID>",
      "name":          { "given_name": "John", "surname": "D." }
    }
  }
}
```

---

## 20. Consulta y Eliminación de Tokens

### 20.1 Listado

```http
GET {PAYPAL_API_BASE}/v3/vault/payment-tokens?customer_id=<CUSTOMER_ID>
Authorization: Bearer <ACCESS_TOKEN>
```

Reglas del cliente (web/mobile):

- Renderizar únicamente tokens con `payment_source.paypal`.
- Mantener tokens recién canjeados de forma optimista hasta que el listado propague.
- Filtrar localmente tokens recién eliminados.

### 20.2 Eliminación

```http
DELETE {PAYPAL_API_BASE}/v3/vault/payment-tokens/<PAYMENT_TOKEN_ID>
Authorization: Bearer <ACCESS_TOKEN>
```

PayPal responde `204 No Content` ante eliminación exitosa.

### 20.3 Auto-borrado defensivo

Ver Apéndice B.

---

## 21. Financiamiento para Buyer Present (MSI)

El financiamiento MSI (Meses Sin Intereses) **solo aplica en Buyer Present** (web o mobile): requiere que el comprador esté en la sesión, seleccione un token y elija el plazo de forma interactiva.

### 21.1 Consulta de opciones elegibles

```http
POST {PAYPAL_API_BASE}/v1/credit/calculated-financing-options
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json
```

```json
{
  "financing_country_code": "MX",
  "transaction_amount": {
    "value":         "1500.00",
    "currency_code": "MXN"
  },
  "funding_instrument": {
    "type": "TOKEN",
    "token": {
      "type":                 "PAYMENT_METHOD_TOKEN",
      "payment_method_token": "<PAYMENT_METHOD_TOKEN_ID>"
    }
  }
}
```

### 21.2 Respuesta y filtrado

```json
{
  "financing_options": [
    { "credit_financing": { "term": 1, "interval_duration": "P1M" }, "monthly_payment": { "value": "1500.00", "currency_code": "MXN" } },
    { "credit_financing": { "term": 3, "interval_duration": "P1M" }, "monthly_payment": { "value": "500.00",  "currency_code": "MXN" } },
    { "credit_financing": { "term": 6, "interval_duration": "P1M" }, "monthly_payment": { "value": "250.00",  "currency_code": "MXN" } }
  ]
}
```

Reglas:

- Filtrar opciones con `term > 1` para presentar el selector de MSI (term = 1 equivale a pago único).
- Si no hay opciones con `term > 1`, ofrecer únicamente pago único.
- Mostrar el `monthly_payment` calculado por PayPal en cada opción.
- Persistir la opción seleccionada hasta la creación de la orden.

### 21.3 Propagación al payload de la orden

Cuando el comprador selecciona una opción, el cliente incluye el `fee_reference_id` y el plazo en el payload de Create Order. PayPal devuelve el `fee_reference_id` en la respuesta de financiamiento; se mapea al atributo correspondiente del `payment_source.token.attributes.financing` según la versión del API. Coordinar con el Integration Engineer la estructura exacta aceptada por la cuenta.

---

## 22. Creación y Captura de Órdenes con Idempotencia por Operación

El flujo principal crea una orden Orders V2 con `intent: CAPTURE` y `payment_source.token`. PayPal procesa creación y captura en la misma llamada cuando el token es válido (**single-step capture**).

### 22.1 Create Order — llamada a PayPal

```http
POST {PAYPAL_API_BASE}/v2/checkout/orders
Authorization:              Bearer <ACCESS_TOKEN>
Content-Type:               application/json
PayPal-Client-Metadata-Id:  <CMID>                  ← mismo CMID que en STC
PayPal-Request-Id:          <CREATE_REQUEST_ID>     ← idempotencia, único por Create
PayPal-Mock-Response:       {...}                   ← solo en pruebas negativas Sandbox
```

Body (Orders V2):

```json
{
  "intent": "CAPTURE",
  "payment_source": {
    "token": {
      "id":   "<PAYMENT_METHOD_TOKEN_ID>",
      "type": "PAYMENT_METHOD_TOKEN"
    }
  },
  "purchase_units": [
    {
      "description": "Item bought at <NOMBRE_DEL_COMERCIO>",
      "invoice_id":  "INV-XXXXXXXXXX",
      "custom_id":   "ORD-XXXXXXXX",
      "amount": {
        "currency_code": "MXN",
        "value":         "1500.00",
        "breakdown": {
          "item_total": { "currency_code": "MXN", "value": "1500.00" },
          "shipping":   { "currency_code": "MXN", "value": "0.00"    },
          "discount":   { "currency_code": "MXN", "value": "0.00"    }
        }
      }
    }
  ]
}
```

El BFF construye este body desde el carrito autenticado (BP) o el motor de suscripciones (BNP) — nunca desde valores crudos del cliente. El comprador solo entrega a su BFF una referencia de carrito y el `cmid`; el nombre de esa ruta interna y la forma de su request los decide el comercio (§25).

### 22.3 Idempotencia por operación

| Operación | Llave recomendada | Reutilización |
| :--- | :--- | :--- |
| `POST /v3/vault/setup-tokens` | `setupTokenRequestId` | Reintentos del mismo setup. |
| `POST /v3/vault/payment-tokens` (canje) | `paymentTokenRequestId` | Reintentos del mismo canje. |
| `POST /v2/checkout/orders` | `createRequestId` | Reintentos del mismo Create. |
| `POST /v2/checkout/orders/{id}/capture` | `captureRequestId` | Reintentos del mismo Capture. |
| `POST /v2/payments/captures/{id}/refund` | `refundRequestId` | Reintentos del mismo Refund. |

> **OBLIGATORIO**: No usar el mismo UUID en operaciones distintas.

### 22.4 Helpers de referencia

```javascript
async function getOrCreateCreateRequestId(cartId) {
  const existing = await store.get(`create-request-id:${cartId}`);
  if (existing) return existing;
  const id = crypto.randomUUID();
  await store.set(`create-request-id:${cartId}`, id, { ttl: CHECKOUT_TTL });
  return id;
}

async function getOrCreateCaptureRequestId(orderId) {
  const existing = await store.get(`capture-request-id:${orderId}`);
  if (existing) return existing;
  const id = crypto.randomUUID();
  await store.set(`capture-request-id:${orderId}`, id, { ttl: ORDER_TTL });
  return id;
}

async function getOrCreateRefundRequestId(captureId, refundAttemptId) {
  const key = `refund-request-id:${captureId}:${refundAttemptId}`;
  const existing = await store.get(key);
  if (existing) return existing;
  const id = crypto.randomUUID();
  await store.set(key, id, { ttl: REFUND_TTL });
  return id;
}
```

### 22.5 Captura fallback

Si una orden queda en estado `APPROVED` sin captura completada:

```http
POST {PAYPAL_API_BASE}/v2/checkout/orders/<ORDER_ID>/capture
Authorization:              Bearer <ACCESS_TOKEN>
Content-Type:               application/json
PayPal-Client-Metadata-Id:  <CMID>                  ← mismo CMID que en Create
PayPal-Request-Id:          <CAPTURE_REQUEST_ID>    ← distinto del createRequestId
```

Body: `{}` (vacío).

### 22.6 Construcción del payload — reglas de integridad

- `breakdown.item_total + breakdown.shipping − breakdown.discount = amount.value` (matemáticamente exacto, dos decimales).
- `currency_code` debe ser idéntico en `amount` y en cada `breakdown.*`.
- `invoice_id` debe corresponder a un pedido válido del comercio (evita IDOR).
- `custom_id` puede usarse para reconciliación interna.

---

## 23. Reembolsos Server-side

Los reembolsos se ejecutan **exclusivamente server-side**. El cliente nunca debe especificar montos arbitrarios.

### 23.1 Llamada a PayPal

```http
POST {PAYPAL_API_BASE}/v2/payments/captures/<CAPTURE_ID>/refund
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json
PayPal-Request-Id: <REFUND_REQUEST_ID>
```

```json
{
  "amount":       { "value": "500.00", "currency_code": "MXN" },
  "invoice_id":   "REF-XXXXXXXX",
  "note_to_payer": "Reembolso parcial autorizado por el comercio"
}
```

### 23.2 Tipos de reembolso

| Tipo | Body | Comportamiento |
| :--- | :--- | :--- |
| **Reembolso total** | Omitir `amount`. | PayPal reembolsa el monto completo. |
| **Reembolso parcial** | Incluir `amount`. | PayPal reembolsa el monto especificado. |
| **Reembolsos parciales acumulados** | Múltiples llamadas, cada una con `refundRequestId` distinto. | La suma acumulada no puede exceder el monto del capture original. |

### 23.3 Reglas operativas

- Validar `capture_id` contra el backoffice antes de invocar PayPal.
- `PayPal-Request-Id` único por intento de reembolso.
- Verificar el `status` actual del capture antes de reembolsar.
- Registrar auditoría completa.
- No permitir que el cliente especifique montos arbitrarios sin validación.
- Notificar al comprador mediante email transaccional.

### 23.4 Errores comunes

| Código | Causa | Mitigación |
| :--- | :--- | :--- |
| `CAPTURE_FULLY_REFUNDED` | Captura ya totalmente reembolsada. | Validar `status` antes de invocar. |
| `REFUND_AMOUNT_EXCEEDS_CAPTURE_AMOUNT` | Suma excede el capture. | Validar suma acumulada server-side. |
| `REFUND_NOT_ALLOWED` | Capture no es elegible (ej. > 180 días). | Comunicar al comprador. |
| `INVALID_RESOURCE_ID` | `capture_id` malformado o inexistente. | Validar contra backoffice. |

---

# Parte IV — Integración y Operación

## 24. Orquestación End-to-End

> **NOTA**: En los flujos siguientes, los pasos `/api/*` son rutas **internas del BFF** (ilustrativas; las nombra el comercio) y los pasos `/v1/...`, `/v2/...`, `/v3/...` son las **llamadas fijas a PayPal**.

### 24.1 Buyer Present web — momentos del checkout

**Momento 1 — Inicialización**

```
1. Frontend: generateCMID() → cmid
2. Frontend: GET /api/config → { clientId, sdkUrl, customerId, currency, locale }
3. Frontend: POST /api/vault/client-token → { clientToken }
4. Frontend: loadSDK(sdkUrl) → window.paypal disponible
5. Frontend: paypal.createInstance({ clientToken, components: ['paypal-payments'], pageType: 'checkout', locale })
6. Frontend: sdkInstance.findEligibleMethods({ currencyCode, paymentFlow: 'VAULT_WITHOUT_PAYMENT' })
7. Frontend: si !isEligible('paypal') → degradar UX
```

**Momento 2 — Tokenización**

```
1. Buyer: clic en botón "Guardar cuenta PayPal"
2. Frontend (en el click handler, SIN await previo):
     const setupTokenPromise = POST /api/vault/setup-token
                                  .then(d => ({ vaultSetupToken: d.vaultSetupToken }));
     saveSession.start({ presentationMode: 'auto' }, setupTokenPromise);
3. PayPal hospedado: comprador aprueba
4. Frontend: onApprove({ vaultSetupToken })
5. Frontend: POST /api/vault/payment-token { vaultSetupToken }
6. BFF: POST /v3/vault/payment-tokens → PAYMENT_METHOD_TOKEN
7. Frontend: render optimista del token recién guardado
```

**Momento 3 — Cobro con token (un clic)**

```
1. Buyer: selecciona token guardado y monto del carrito
2. Frontend: loadFraudnet(cmid, merchantId, env)
3. (Opcional) Frontend: POST /api/financing-options → muestra selector MSI
4. Frontend: createRequestId = uuid()
5. Frontend: POST /api/orders { cmid, requestId: createRequestId, payload }
6. BFF (orden estricto):
     a) Validar isValidCMID(cmid)
     b) callSTC(cmid, additionalData, STC_MODE)
     c) Construir orderPayload desde carrito autenticado
     d) POST /v2/checkout/orders + headers (PayPal-Client-Metadata-Id, PayPal-Request-Id)
     e) Persistir { orderId, cartId, cmid, createRequestId }
     f) Si PayPal devuelve señal atribuible al token → auto-borrado (Apéndice B)
     g) Responder al frontend con resultado masked
7. Frontend: si captura COMPLETED → mostrar éxito; si error → guiar a re-vincular
```

**Momento 4 — Captura fallback (caso raro)**

```
Si la orden quedó en APPROVED sin captura COMPLETED:
1. Frontend: POST /api/orders/{orderId}/capture { cmid, captureRequestId: uuid() }
2. BFF: POST /v2/checkout/orders/{orderId}/capture + headers
        PayPal-Client-Metadata-Id: cmid           ← MISMO cmid que en Create
        PayPal-Request-Id:         captureRequestId ← DISTINTO del createRequestId
3. Persistir captureRequestId junto a la orden.
```

**Momento 5 — Consulta enriquecida y registro en backoffice**

```
1. Frontend (no bloqueante): GET /api/orders/{orderId}
2. BFF: GET /v2/checkout/orders/{orderId}
3. Persistir en backoffice: order_id, capture_id, status, payment_source,
   invoice_id, custom_id, CMID, createRequestId, captureRequestId,
   payment_token_id, customer_id, timestamp.
```

### 24.2 Buyer Present mobile — momentos del checkout

**Momento 1 — Inicialización (arranque de la app)**

```
1. App: MagnesSDK.shared().setUp() | MagnesSDK.getInstance().setUp(magnesSettings)
2. App: GET /api/config → { customerId, currency, locale }
3. App: muestra UI nativa con tokens guardados (consulta GET /api/vault/payment-tokens)
```

**Momento 2 — Tokenización**

```
1. Buyer: tap en "Guardar cuenta PayPal"
2. App: MagnesSDK.collectAndSubmit() → MagnesResult { paypalClientMetaDataId = cmid }
3. App: POST /api/vault/setup-token { cmid }
4. BFF: POST /v3/vault/setup-tokens → SETUP_TOKEN
5. App: abrir WebView / SFSafariViewController / Chrome Custom Tab con la URL hospedada de aprobación
6. PayPal hospedado: comprador aprueba
7. App: callback de retorno con vaultSetupToken aprobado
8. App: POST /api/vault/payment-token { vaultSetupToken, cmid }
9. BFF: POST /v3/vault/payment-tokens → PAYMENT_METHOD_TOKEN
10. App: render del token recién guardado
```

**Momento 3 — Cobro con token (un clic en la app)**

```
1. Buyer: tap en "Pagar con cuenta guardada"
2. App: MagnesSDK.collectAndSubmit(withPayPalClientMetadataId: cmid, ...) → re-envía telemetría con mismo CMID
3. App: createRequestId = uuid()
4. App: POST /api/orders { cmid, requestId: createRequestId, payload }
5. BFF (orden estricto, idéntico a web):
     a) Validar isValidCMID(cmid)
     b) callSTC(cmid, additionalData, STC_MODE)
     c) Construir orderPayload
     d) POST /v2/checkout/orders + headers
     e) Si PayPal devuelve señal atribuible al token → auto-borrado
     f) Responder al app con resultado
6. App: si COMPLETED → confirmación; si error → CTA para re-vincular
```

### 24.3 Buyer Not Present — cobros programados

```mermaid
sequenceDiagram
    autonumber
    participant Engine as Motor server-side
    participant BFF as BFF del Comercio
    participant PayPal as APIs PayPal
    participant Buyer as Comprador (notificación)

    Engine->>Engine: Identifica cargo programado autorizado (payment_token_id)
    Engine->>BFF: Solicita cobro { payment_token_id, amount, customerId, additionalData }
    BFF->>BFF: Genera CMID server-side, isValidCMID()
    BFF->>BFF: getOrCreateCreateRequestId(scheduledChargeId)
    BFF->>PayPal: PUT /v1/risk/transaction-contexts/{mid}/{cmid} (STC mandatorio)
    PayPal-->>BFF: STC aceptado o reintento según STC_MODE
    BFF->>PayPal: POST /v2/checkout/orders + headers (CMID, createRequestId)
    PayPal-->>BFF: Resultado del cobro
    alt Captura COMPLETED
        BFF-->>Engine: Éxito; persistir order_id, capture_id, refresh ciclo
    else Declinación atribuible al token
        BFF->>PayPal: DELETE /v3/vault/payment-tokens/{id}  (auto-borrado, Apéndice B)
        BFF->>Engine: Falla; pausar suscripción
        Engine->>Buyer: Email transaccional solicitando reautorización
    else Error transitorio 5xx
        BFF->>BFF: Backoff exponencial (3 intentos, mismo createRequestId)
        BFF->>Engine: Reagendar reintento si persiste
    end
```

### 24.4 Regla mnemotécnica — frecuencia de cada componente

| Componente | Frecuencia |
| :--- | :--- |
| **CMID** | Una vez por sesión de checkout (BP web), una vez por sesión de transacción (BP mobile vía Magnes), una vez por intento de cobro (BNP). Se reutiliza en STC, Create y Capture del mismo intento. |
| **`createInstance` + `findEligibleMethods`** (web) | Una vez por sesión de checkout. |
| **`saveSession.start(...)`** (web) | Una vez por intento de tokenización, dentro del click handler, sin `await` previo. |
| **`MagnesSDK.setUp()`** (mobile) | Una vez por ciclo de vida del singleton (idealmente al arranque de la app). |
| **`MagnesSDK.collectAndSubmit()`** (mobile) | Antes de cada transacción con token. |
| **STC server-side** | Antes de **cada** Create Order. |
| **Fraudnet** (web) | Lazy, antes del cobro con token. Idempotente por CMID. |
| **`createRequestId`** | Un UUID por intento de cobro. Reutilizar en reintentos del mismo Create. |
| **`captureRequestId`** | Un UUID por intento de captura fallback. **Distinto** del `createRequestId`. |
| **`refundRequestId`** | Un UUID por intento de reembolso. |
| **`setupTokenRequestId` / `paymentTokenRequestId`** | Un UUID por intento de tokenización y por intento de canje. |
| **`PayPal-Client-Metadata-Id`** | Mismo CMID en STC, Create y Capture del mismo intento. |
| **`access_token` Bearer** | Cacheado hasta el 90 % de `expires_in`. |
| **`client_token`** (web) | Emitido por comprador; no se comparte; no se cachea. |

---

## 25. Catálogo de Endpoints BFF Recomendados

> **NOTA**: Estas rutas `/api/*` son **internas del BFF, opcionales e ilustrativas**: cada comercio elige sus nombres y la forma de sus requests. Lo fijo y obligatorio es el contrato REST de PayPal de §§11–23. Esta tabla solo sugiere una organización del BFF.

| Endpoint | Método | Función | Idempotencia |
| :--- | :---: | :--- | :--- |
| `/api/health` | GET | Health check del BFF. | N/A |
| `/api/config` | GET | Devuelve configuración pública: `clientId`, `sdkUrl`, `apiBase`, `customerId`, `currency`, `locale`. | N/A |
| `/api/vault/client-token` | POST | Emite client token efímero asociado a `CUSTOMER_ID` (solo web). | N/A |
| `/api/vault/setup-token` | POST | Crea Setup Token Vaulting V3. | `setupTokenRequestId` |
| `/api/vault/payment-token` | POST | Canjea Setup Token aprobado por Payment Token persistente. | `paymentTokenRequestId` |
| `/api/vault/payment-tokens` | GET | Lista tokens guardados por `customer_id`. | N/A (read) |
| `/api/vault/payment-tokens/:id` | DELETE | Elimina token guardado individual. | N/A (idempotente por naturaleza) |
| `/api/vault/payment-tokens/bulk` | DELETE | Revocación masiva. Acceso administrativo restringido. | N/A |
| `/api/financing-options` | POST | Consulta opciones MSI elegibles. | N/A (read) |
| `/api/orders` | POST | Crea orden Orders V2 y procesa single-step capture. | `createRequestId` |
| `/api/orders/:id` | GET | Consulta detalle de orden. | N/A (read) |
| `/api/orders/:id/capture` | POST | Captura fallback para órdenes `APPROVED`. | `captureRequestId` |
| `/api/refunds` | POST | Reembolso total o parcial server-side. | `refundRequestId` |
| `/api/stc` | PUT | (Opcional) Proxy STC desde el cliente. Recomendado: invocar STC server-side dentro de `POST /api/orders`. | N/A |

---

## 26. Seguridad y Cumplimiento

### 26.1 Custodia de credenciales (NFR-VLT-02, NFR-VLT-12)

| Asset | Almacenamiento | Transmisión |
| :--- | :--- | :--- |
| `PAYPAL_CLIENT_SECRET` | **Secrets manager corporativo** (AWS Secrets Manager, GCP Secret Manager, HashiCorp Vault, Azure Key Vault o equivalente). Nunca en código fuente. Nunca en imágenes de contenedor sin cifrar. | Solo BFF → `/v1/oauth2/token` codificado en `Authorization: Basic`. |
| `PAYPAL_MERCHANT_ID` | Variable de entorno del BFF o secrets manager. | Solo BFF → URL de STC. |
| `access_token` | Memoria del proceso BFF con TTL al 90 % de `expires_in`. Nunca persistido. | Solo BFF → APIs REST de PayPal. |
| `client_token` (web) | Memoria del proceso BFF durante el response. No se cachea entre compradores. | Solo BFF → frontend web. |

### 26.2 Aislamiento de datos sensibles (NFR-VLT-01)

- Ningún dato financiero del comprador entra al DOM, al backend ni al storage de las apps móviles. La autorización ocurre en la UI hospedada por PayPal (pop-up o WebView según plataforma).
- El comercio trabaja exclusivamente con identificadores tokenizados opacos (`PAYMENT_METHOD_TOKEN`).
- Tests automatizados de QA deben validar (vía inspección de tráfico web y mobile) que ningún payload del comercio contiene patrones financieros sensibles.
- **Alcance PCI DSS SAQ A**: como la captura de credenciales de pago ocurre íntegramente en superficies hospedadas por PayPal y el comercio solo maneja tokens opacos, esta arquitectura está diseñada para mantener al comercio en el nivel de cumplimiento **PCI DSS SAQ A** (el más bajo). El comercio debe confirmar su nivel SAQ específico con su QSA o banco adquirente.

### 26.3 Transporte (NFR-VLT-03)

- TLS 1.2 mínimo en producción; TLS 1.3 recomendado.
- HSTS habilitado (web): `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`.
- ATS habilitado (iOS) sin excepciones inseguras.
- Cert pinning recomendado en apps móviles para conexiones BFF (configurar con cuidado para no romper rotaciones).

### 26.4 Content Security Policy web (NFR-VLT-04)

```
script-src   'self' https://www.paypal.com https://www.paypalobjects.com https://c.paypal.com;
frame-src    https://www.paypal.com;
connect-src  'self' https://api-m.paypal.com;
img-src      'self' https://www.paypalobjects.com data:;
style-src    'self' https://www.paypalobjects.com 'unsafe-inline';
form-action  'self';
base-uri     'self';
```

En Sandbox agregar `https://www.sandbox.paypal.com`.

### 26.5 Permisos y configuración mobile (NFR-VLT-25)

- **Android**: declarar solo los permisos del manifest que el comercio decida habilitar para Magnes. `INTERNET` es obligatorio. Los demás son opcionales y deben justificarse en el privacy notice de la app.
- **iOS**: declarar los usos requeridos por los frameworks de Magnes (ej. `NSLocationWhenInUseUsageDescription` si se usa `CoreLocation`). Strings de descripción claras y justificadas.
- Documentar en la política de privacidad de la app que se utiliza Magnes para análisis de riesgo de PayPal.

### 26.6 Logging y manejo de datos sensibles (NFR-VLT-10, NFR-VLT-12)

**Permitido** en logs:

- `customer_id`, `payment_token_id`, `order_id`, `capture_id`, `refund_id`, CMID, `createRequestId`, `captureRequestId`, `refundRequestId`, `invoice_id`, `custom_id`.
- `status`, código de error PayPal, mensajes de validación.
- Endpoint, método HTTP, status code, latencia.

**Prohibido** en logs:

- `access_token`, `client_secret`, `client_token`, header `Authorization` completo.
- `nonce`, `app_id` o cualquier secreto sin enmascarar.
- PII completa del comprador. Enmascarar a `j****@example.com`, `951****8216`.

> **OBLIGATORIO**: Wrapper de logging centralizado que aplique masking por defecto.

### 26.7 Validación de entrada en el BFF

- **CMID**: alfanumérico, 1–32 caracteres, sin separadores (§12.5).
- **Monto, moneda, breakdown**: consistentes con el carrito autenticado.
- **`invoice_id`**: corresponde a un pedido válido del usuario en sesión (evitar IDOR).
- **`payment_token_id`**: pertenece al `customer_id` de la sesión autenticada.
- **`capture_id`** en refunds: existe en backoffice y corresponde a este `customer_id`.

### 26.8 Rotación de credenciales

- **`PAYPAL_CLIENT_SECRET`**: rotación coordinada con PayPal Developer Dashboard. Invalida cache de `access_token`; el BFF refresca automáticamente al recibir el primer `401`. Probado en Sandbox al menos una vez al año.
- **`PAYPAL_CLIENT_ID`**: cambios raros; actualizar también el valor que el frontend recibe en `GET /api/config` y recargar página tras el cambio.
- **`PAYPAL_MERCHANT_ID`**: cambios excepcionales; planificar reautorización masiva si ocurre.

### 26.9 Promoción Sandbox → Live

| Punto | Cambio |
| :--- | :--- |
| `PAYPAL_API_BASE` | `https://api-m.sandbox.paypal.com` → `https://api-m.paypal.com` |
| `PAYPAL_SDK_URL` | `https://www.sandbox.paypal.com/web-sdk/v6/core` → `https://www.paypal.com/web-sdk/v6/core` |
| `PAYPAL_CLIENT_ID` / `PAYPAL_CLIENT_SECRET` | Credenciales Live. |
| `PAYPAL_MERCHANT_ID` | Merchant ID Live. |
| **Magnes `Environment`** (iOS/Android) | `Environment.SANDBOX` → `Environment.LIVE` (build de producción de la app). |
| `experience_context.return_url` / `cancel_url` | URLs reales del dominio de producción. |
| `additional_data` STC | Datos reales del usuario autenticado. |
| CSP web | Retirar dominios Sandbox. |
| Habilitaciones | Confirmar Vaulting V3, STC, MSI, Refunds y Magnes activos en Live. |

> **OBLIGATORIO**: El SDK v6 web registra *custom elements* al inicializarse; **no es posible** alternar Sandbox/Live sin recargar la página. En mobile, el `Environment` de Magnes se fija en build time.

---

## 27. Mejores Prácticas Operativas para Pagos con Token

### 27.1 Buyer Authentication

| Práctica | Aplica a | Descripción |
| :--- | :---: | :--- |
| **Contraseñas robustas + Captcha** | Web / Mobile | Política de contraseña compleja (≥ 12 caracteres, mezcla). Captcha en registro y login para mitigar credential stuffing y ATO. |
| **2FA / OTP** | Web / Mobile | OTP por SMS o correo para operaciones sensibles: cambiar método de pago, eliminar token, compra de alto valor, cambio de dirección. En mobile, considerar biometría (Face ID, Touch ID, Android BiometricPrompt) además del OTP. |
| **Validación contra filtraciones de contraseñas** | Web / Mobile | Validar credenciales del comprador contra bases públicas de filtraciones (HIBP / equivalentes). Forzar reset ante coincidencia. |
| **Bloqueo por tentativas fallidas** | Web / Mobile | Bloqueo temporal tras N intentos fallidos (5–10) con backoff exponencial. |
| **Notificación al comprador** | Web / Mobile / BNP | Email transaccional ante cambios sensibles: nuevo token guardado, eliminación de token, login desde dispositivo nuevo. En mobile, considerar push notifications adicionales. |

### 27.2 Goods Delivery Controls

| Práctica | Descripción |
| :--- | :--- |
| **Validación ante cambio de dirección de entrega** | Notificar al comprador y solicitar verificación (OTP) cuando se modifique la dirección física. |
| **Renovación del token por cambio de datos críticos** | Si el comprador modifica teléfono, correo o dirección principal, eliminar tokens guardados y solicitar re-vinculación. |
| **BOPIS / Retiro en tienda** | Para pedidos con retiro físico: inyectar prefijo `{S2S}` en `additional_data` de STC y `custom_id` del payload (ej. `{S2S}-STORE-MX-CDMX-001`); emitir OTP único que el comprador presenta físicamente; staff valida OTP antes de liberar. |
| **Autenticación reforzada en bienes digitales** | Para productos sin entrega física, aplicar 2FA mandatorio previo al cobro con token. |
| **Coherencia geográfica** | Cruzar país del comprador, país de envío y país del IP. Anomalías significativas → revisión manual. |

### 27.3 Gestión del ciclo de vida del token

| Práctica | Descripción |
| :--- | :--- |
| **Depuración automática de tokens inactivos** | Cron diario que elimina tokens sin transacción exitosa en los últimos 60 días. Persistir log de auditoría. |
| **Auto-borrado defensivo ante declinación** | Apéndice B. Aplica idénticamente en web, mobile y BNP. |
| **Revocación masiva ante ATO** | Script administrativo capaz de revocar el 100 % de tokens activos en < 15 minutos. Simulacro semestral. |
| **Validación de propiedad del token** | Antes de cobrar, validar que `payment_token_id` pertenece al `customer_id` autenticado. |
| **Estado de suscripción acoplado al token** | Si un token se elimina, pausar todas las suscripciones que dependen de él. |

### 27.4 Plan de respuesta ante ATO masivo

1. **Revocación masiva** vía `DELETE /api/vault/payment-tokens/bulk`.
2. **Pausar el motor BNP** — detener cargos programados durante la ventana.
3. **Notificar a compradores afectados** con email + push notification (mobile).
4. **Forzar reset de contraseña + 2FA**.
5. **Comunicar a PayPal Risk**.
6. **Postmortem documentado** en 5 días hábiles.

---

## 28. Operación, Monitoreo y Reconciliación

### 28.1 Métricas mínimas

| Métrica | Granularidad | Alarma sugerida |
| :--- | :--- | :--- |
| Tasa de éxito de `POST /v1/oauth2/token` | Por minuto | < 99 % en 5 min. |
| Latencia p95 Create / Capture / Refund | Por minuto | Excede SLO de NFR-VLT-08. |
| Tasa STC ≠ 200 | Por minuto | > 5 % en 5 min. |
| Tasa de éxito de captura | Por hora | Caída > 10 % WoW. |
| Tasa `INSTRUMENT_DECLINED` | Por hora | > 3 % en 24h. |
| Tasa `TRANSACTION_REFUSED` | Por hora | > 1 % en 24h. |
| Tasa `INVALID_PAYMENT_TOKEN` | Por hora | > 0.5 %. |
| Auto-borrados ejecutados | Por hora | Pico > 3× baseline. |
| Cron de limpieza ejecuciones | Diaria | 0 ejecuciones = fallo. |
| Tasa de éxito de tokenización (canje) | Por hora | < 95 %. |
| Tasa de éxito de `MagnesSDK.collectAndSubmit` (mobile) | Por hora | Anomalía vs baseline. |
| Crash rate por SDK Magnes (mobile) | Diaria | > 0.1 % de sesiones afectadas. |

### 28.2 Persistencia para reconciliación

Para cada transacción, el backoffice debe registrar:

- `customer_id`, `payment_token_id`.
- `cart_id` o `subscription_id`.
- `order_id`, `capture_id`, `refund_id`.
- CMID, `createRequestId`, `captureRequestId`, `refundRequestId`.
- `invoice_id`, `custom_id`.
- `status` final (`COMPLETED`, `DECLINED`, `REFUNDED`).
- `amount.value`, `currency_code`.
- Timestamp ISO 8601.
- `payment_source.paypal.email_address` enmascarado.
- Plataforma de origen: `web`, `ios`, `android`, `server-bnp`.
- Versión del SDK web / Magnes utilizado.

### 28.3 Reconciliación con settlement reports

- Conciliar diariamente vía Reports API o Settlement Reports.
- Detectar discrepancias y resolverlas dentro de 48h.

### 28.4 Tolerancia a fallos

| Servicio | Estrategia |
| :--- | :--- |
| `POST /v1/oauth2/token` | Reintentar una vez tras `401/5xx`; si persiste, abortar y alertar. |
| `POST /v3/vault/setup-tokens` | Reintentar con el mismo `setupTokenRequestId`. |
| `POST /v3/vault/payment-tokens` (canje) | Reintentar con el mismo `paymentTokenRequestId`. |
| `POST /v2/checkout/orders` | Reintentar con el mismo `createRequestId`. Auto-borrado si la respuesta atribuible al token. |
| `POST /v2/checkout/orders/{id}/capture` | Reintentar con el mismo `captureRequestId`. |
| `POST /v2/payments/captures/{id}/refund` | Reintentar con el mismo `refundRequestId`. |
| `DELETE /v3/vault/payment-tokens/{id}` | Reintentar; idempotente. `404` se considera éxito. |
| `PUT /v1/risk/transaction-contexts/...` (STC) | Según `STC_MODE`. |
| Carga del SDK v6 web | Mensaje de degradación si no carga. |
| Magnes `collectAndSubmit` falla | App permite continuar con la transacción; PayPal Risk evaluará con menos señales. Loguear el fallo. |

### 28.5 Runbook de incidentes

- **OAuth caído** → modo degradado (sin nuevas tokenizaciones), escalación a Integration Engineer.
- **Tasa `INSTRUMENT_DECLINED` anómala** → investigar segmento; considerar pausar cobros afectados.
- **Pico de auto-borrados** → verificar si es ataque.
- **Fallo del cron de limpieza** → ejecutar manualmente; investigar.
- **Discrepancia de settlement** → reconciliación en 48h.
- **Compromiso de credenciales** → rotación, invalidación de cache.
- **ATO masivo** → §27.4.
- **Crash de Magnes en mobile** → revisar release notes (§14.2), actualizar a versión más reciente, comunicar a Integration Engineer.

---

# Parte V — Validación y Gobierno

## 29. Estrategia de Pruebas y Entorno Sandbox

### 29.1 Configuración del entorno Sandbox

| Variable | Valor Sandbox |
| :--- | :--- |
| `PAYPAL_API_BASE` | `https://api-m.sandbox.paypal.com` |
| `PAYPAL_SDK_URL` | `https://www.sandbox.paypal.com/web-sdk/v6/core` |
| `PAYPAL_CLIENT_ID` / `PAYPAL_CLIENT_SECRET` | App **Sandbox**. |
| `PAYPAL_MERCHANT_ID` | Merchant ID Sandbox. |
| Magnes `Environment` (iOS/Android) | `Environment.SANDBOX` en builds de QA. |

### 29.2 Cuentas Sandbox del comprador

Configuración mínima:

| Cuenta | Tipo | Propósito |
| :--- | :--- | :--- |
| Personal `buyer-mx-01@personal.test` | Personal — México (MXN) | BP con cuenta MX y elegibilidad MSI. |
| Personal `buyer-us-01@personal.test` | Personal — USA (USD) | BP con cuenta US, sin MSI. |
| Personal `buyer-br-01@personal.test` | Personal — Brasil (BRL) | Mercado adicional si aplica. |
| Business `merchant-sandbox@business.test` | Business | Cuenta del comercio en Sandbox. |

### 29.3 Inyección de escenarios negativos con `PayPal-Mock-Response`

```http
PayPal-Mock-Response: {"mock_application_codes": "INSTRUMENT_DECLINED"}
```

Códigos comúnmente simulables: `INSTRUMENT_DECLINED`, `TRANSACTION_REFUSED`, `INVALID_PAYMENT_TOKEN`, `PAYMENT_SOURCE_DECLINED_BY_PROCESSOR`, `PAYEE_ACCOUNT_RESTRICTED`.

### 29.4 Dispositivos de prueba para mobile

- **iOS**: al menos un iPhone físico con la última versión de iOS y un iPad físico con la penúltima. Simulador de Xcode para regresiones rápidas; Magnes detecta y reporta correctamente entornos simulados.
- **Android**: al menos un dispositivo físico con la última versión Android estable, uno con la penúltima, y un dispositivo de gama baja para validar rendimiento. Emulador para regresiones rápidas.

### 29.5 Matriz de casos de prueba

| ID | Caso | Resultado esperado | Cumple |
| :--- | :--- | :--- | :--- |
| **TC-VLT-01** | Obtener configuración pública | `GET /api/config` no contiene secretos. | RF-VLT-01, NFR-VLT-02 |
| **TC-VLT-02** | Emitir client token (web) | `POST /api/vault/client-token` responde `clientToken` ligado a `target_customer_id`. | RF-VLT-02 |
| **TC-VLT-03** | Inicializar SDK web | `createInstance` y `findEligibleMethods` resuelven; PayPal elegible. | RF-VLT-03, RF-VLT-04 |
| **TC-VLT-04** | Magnes `setUp` en iOS Swift | Magnes inicializa sin errores; no recolecta datos pasivamente. | RF-VLT-13, NFR-VLT-24 |
| **TC-VLT-05** | Magnes `setUp` en iOS Objective-C | Igual que TC-VLT-04 en build Obj-C. | RF-VLT-13 |
| **TC-VLT-06** | Magnes `setUp` en Android | `MagnesSDK.getInstance().setUp(...)` ejecuta una vez al arranque. | RF-VLT-13, RF-VLT-24 |
| **TC-VLT-07** | `MagnesSDK.collectAndSubmit` devuelve `paypalClientMetaDataId` | El CMID es de 32 caracteres alfanuméricos. | RF-VLT-13, §12.5 |
| **TC-VLT-08** | Tokenización exitosa web | Setup Token + aprobación + canje a Payment Token. | RF-VLT-05, RF-VLT-06, RF-VLT-07 |
| **TC-VLT-09** | Tokenización exitosa mobile iOS | App abre WebView con autorización; retorna Setup Token aprobado; canjea por Payment Token. | RF-VLT-05, RF-VLT-07 |
| **TC-VLT-10** | Tokenización exitosa mobile Android | Igual que TC-VLT-09 en Android. | RF-VLT-05, RF-VLT-07 |
| **TC-VLT-11** | Listar tokens (web y mobile) | `GET /api/vault/payment-tokens` devuelve tokens con `payment_source.paypal`. | RF-VLT-08, RF-VLT-09 |
| **TC-VLT-12** | Eliminar token | `DELETE /api/vault/payment-tokens/{id}` elimina; PayPal `204`. | RF-VLT-09 |
| **TC-VLT-13** | Pagar con token (single-step capture) | `POST /api/orders` con `payment_source.token` devuelve captura `COMPLETED`. CMID propagado. | RF-VLT-10, RF-VLT-11 |
| **TC-VLT-14a** | Retry idempotente de Create (mismo `cartId`) | Mismo CMID, mismo `createRequestId`, mismo `orderId`. | NFR-VLT-07 |
| **TC-VLT-14b** | Nuevo intento (mismo carrito tras cancelación) | Mismo CMID si sigue en la misma sesión, **nuevo** `createRequestId`, nueva orden. | NFR-VLT-07 |
| **TC-VLT-15** | Captura fallback idempotente | Mismo `captureRequestId` devuelve misma captura. | NFR-VLT-07 |
| **TC-VLT-16** | Llaves de idempotencia distintas | `createRequestId` y `captureRequestId` son UUIDs distintos. | NFR-VLT-07 |
| **TC-VLT-17** | `INSTRUMENT_DECLINED` → auto-borrado | Mock devuelve `INSTRUMENT_DECLINED`; token eliminado automáticamente. | RF-VLT-16, Apéndice B |
| **TC-VLT-18** | `TRANSACTION_REFUSED` → auto-borrado | Mock devuelve `TRANSACTION_REFUSED`; token eliminado. | RF-VLT-16, Apéndice B |
| **TC-VLT-19** | `INVALID_PAYMENT_TOKEN` → auto-borrado + UI | Token eliminado + CTA de re-vincular. | RF-VLT-16 |
| **TC-VLT-20** | CMID malformado rechazado | `400 INVALID_CMID`; ningún token eliminado. | §12.5, Apéndice B |
| **TC-VLT-21** | STC `BEST_EFFORT` falla | Pago continúa; warn loguado. | NFR-VLT-06 |
| **TC-VLT-22** | STC `BLOCKING` falla 3 veces | Cobro abortado y reagendado. | NFR-VLT-06 |
| **TC-VLT-23** | Error transitorio (timeout) | Reintento con mismo `createRequestId` produce captura única. | NFR-VLT-23 |
| **TC-VLT-24** | Transient activation web | Pop-up abre sin bloqueo en Chrome/Firefox/Safari/Edge. | NFR-VLT-20 |
| **TC-VLT-25** | WebView/SFSafariViewController/Custom Tab mobile | UI hospedada abre correctamente en iOS y Android. | RF-VLT-13 |
| **TC-VLT-26** | Selector MSI web | `POST /api/financing-options` devuelve `term > 1`; UI muestra selector. | RF-VLT-19 |
| **TC-VLT-27** | Selector MSI mobile | UI nativa muestra opciones de meses sin intereses. | RF-VLT-19 |
| **TC-VLT-28** | Cobro BNP server-to-server | Motor BNP genera CMID, ejecuta STC, crea orden con token; captura `COMPLETED`. | RF-VLT-10, RF-VLT-14 |
| **TC-VLT-29** | Auto-borrado BNP + pausa de suscripción + email | Token eliminado; suscripción pausada; email transaccional enviado. | RF-VLT-16, RF-VLT-18 |
| **TC-VLT-30** | Reembolso parcial | `POST /api/refunds` parcial → `refund_id` y status `COMPLETED`. | RF-VLT-17 |
| **TC-VLT-31** | Reembolso acumulado excediendo capture | BFF rechaza antes; PayPal devolvería `REFUND_AMOUNT_EXCEEDS_CAPTURE_AMOUNT`. | RF-VLT-17 |
| **TC-VLT-32** | Reembolso idempotente | Mismo `refundRequestId` devuelve mismo `refund_id`. | NFR-VLT-07 |
| **TC-VLT-33** | Cron limpieza de tokens > 60 días | Tokens eliminados de Vault y BD local; auditoría persistida. | RF-VLT-20, NFR-VLT-21 |
| **TC-VLT-34** | Revocación masiva por ATO | ≥ 1000 tokens en < 15 min. | RF-VLT-21, NFR-VLT-22 |
| **TC-VLT-35** | Token cruzado entre compradores | Usuario A no puede cobrar contra token de B; BFF responde `403`. | §26.7, RG-VLT-07 |
| **TC-VLT-36** | Elegibilidad: cuenta sin Vaulting | `findEligibleMethods` no devuelve PayPal; cliente oculta botón. | RF-VLT-22 |
| **TC-VLT-37** | Validación CSP web | Sin violaciones de CSP. | NFR-VLT-04 |
| **TC-VLT-38** | ATS iOS sin excepciones inseguras | ATS habilitado en build de producción. | NFR-VLT-05 |
| **TC-VLT-39** | CMID consistente en logs | Mismo CMID en Fraudnet/Magnes config, STC, Create, Capture. | RF-VLT-12, RF-VLT-13, §12.3 |
| **TC-VLT-40** | Cambio Sandbox → Live (web) | Tras cambio + reload, SDK opera contra Live. | §26.9 |
| **TC-VLT-41** | Cambio Sandbox → Live (mobile) | Build de producción con `Environment.LIVE` opera correctamente. | §26.9 |
| **TC-VLT-42** | Backoffice reconcilia con settlement | Transacción Sandbox reconcilia con Reports API. | RF-VLT-23, NFR-VLT-11 |

### 29.6 Verificaciones manuales recomendadas

- **DevTools web → Network**: ninguna llamada del navegador va directamente a APIs PayPal.
- **DevTools web → Application → Storage**: ningún token sensible persistido en `localStorage`.
- **DevTools web → Console**: sin violaciones de CSP.
- **Proxy de red mobile (Charles / mitmproxy)**: ninguna llamada de la app va directamente a `api-m.paypal.com` (excepto Magnes a Risk Services, que es esperado).
- **Storage mobile**: la app no persiste secretos del comercio ni `access_token` en NSUserDefaults / SharedPreferences / keychain inapropiado.
- **BFF → Logs**: sin secretos en logs.
- **Inspección de DOM web**: ningún input de datos financieros existe en el HTML del comercio.
- **Inspección de UI nativa mobile**: ningún field de datos financieros en pantallas del comercio.

---

## 30. Convenciones REST vs SDK

| Concepto | API REST (`snake_case`) | SDK v6 web (`camelCase`) | Magnes (Android Java / iOS Swift) | Header HTTP |
| :--- | :--- | :--- | :--- | :--- |
| Identificador de orden | `id` / `order_id` | `orderId` | — | — |
| Identificador de comprador | `customer.id` / `target_customer_id` | `customerId` | — | — |
| Identificador de token | `payment_method_token` / `id` | `paymentTokenId` | — | — |
| Vault Setup Token | `id` (con `type: SETUP_TOKEN`) | `vaultSetupToken` | — | — |
| Código de moneda | `currency_code` | `currencyCode` | — | — |
| Código de país | `country_code` | `countryCode` | — | — |
| Flujo de pago | `payment_flow` | `paymentFlow` | — | — |
| Componente del SDK | (no aplica) | `components: ['paypal-payments']` | — | — |
| Tipo de página | (no aplica) | `pageType: 'checkout'` | — | — |
| Modo de presentación | (no aplica) | `presentationMode: 'auto'` | — | — |
| Compromiso de pago | (no aplica) | `commit: false` | — | — |
| Client token (web) | `access_token` con `response_type=client_token` | `clientToken` | — | — |
| `AppGuid` Magnes | (no aplica) | (no aplica) | `setAppGuid` (Java) / `setOptionalAppGuid` (Swift) | — |
| Resultado de Magnes | (no aplica) | (no aplica) | `MagnesResult.getPaypalClientMetaDataId()` (Java) / `getPayPalClientMetaDataId()` (Swift) | — |
| Header de correlación de riesgo | — | (no aplica) | (no aplica) | `PayPal-Client-Metadata-Id` |
| Header de idempotencia | — | (no aplica) | (no aplica) | `PayPal-Request-Id` |
| Header de mock | — | (no aplica) | (no aplica) | `PayPal-Mock-Response` |

---

## 31. Asunciones, Dependencias y Restricciones

### 31.1 Asunciones

| ID | Asunción |
| :--- | :--- |
| **A-VLT-01** | El comercio dispone de un backend bajo su control donde puede custodiar `PAYPAL_CLIENT_SECRET`, `PAYPAL_MERCHANT_ID` y emitir el `access_token`. |
| **A-VLT-02** | El comercio tiene un sistema de autenticación con `customer_id` estable y un servicio de carrito con breakdown consistente. |
| **A-VLT-03** | El mercado destino soporta la moneda y la elegibilidad de Vaulting V3 y MSI (cuando aplica). |
| **A-VLT-04** | Los compradores usan navegadores modernos (web) y dispositivos iOS/Android con OS soportado por Magnes (mobile). |
| **A-VLT-05** | La cuenta PayPal tiene activadas las habilitaciones de §10.1, incluyendo acceso a Magnes. |
| **A-VLT-06** | El comercio gestiona el cambio de entorno Sandbox → Live mediante variables del BFF (web/server) y configuración de build (mobile). |
| **A-VLT-07** | El comercio aporta su propio motor de suscripciones y consume Vaulting Branded como capa de cobro. |
| **A-VLT-08** | El comercio dispone de un sistema de comunicación transaccional (email/SMS, opcionalmente push notifications mobile). |

### 31.2 Dependencias externas

| ID | Dependencia | Tipo |
| :--- | :--- | :--- |
| **D-VLT-01** | APIs REST de PayPal. | Crítica. |
| **D-VLT-02** | PayPal Web SDK v6 (web). | Crítica para web. |
| **D-VLT-03** | Magnes SDK (iOS / Android). | Crítica para mobile. |
| **D-VLT-04** | OAuth2 (`/v1/oauth2/token`). | Crítica. |
| **D-VLT-05** | Vaulting V3. | Crítica. |
| **D-VLT-06** | Orders V2. | Crítica. |
| **D-VLT-07** | STC. | Mandatoria. |
| **D-VLT-08** | Fraudnet (web). | Recomendada. |
| **D-VLT-09** | Calculated Financing Options. | Opcional (solo si MSI). |
| **D-VLT-10** | Refunds API. | Recomendada. |
| **D-VLT-11** | Dominios PayPal accesibles desde cliente y permitidos en CSP/ATS. | Crítica. |
| **D-VLT-12** | Secrets manager corporativo. | Crítica. |

### 31.3 Restricciones

| ID | Restricción |
| :--- | :--- |
| **R-VLT-01** | El SDK v6 web no admite query strings ni atributos `data-*`. Toda la configuración pasa por `createInstance(...)`. |
| **R-VLT-02** | El SDK v6 web registra *custom elements* y no puede re-inicializarse en la misma página. |
| **R-VLT-03** | El callback que produce el Setup Token no puede ser `await`-eado dentro del click handler web. |
| **R-VLT-04** | El CMID es único por sesión (web) o por intento (mobile / BNP). |
| **R-VLT-05** | `PayPal-Request-Id` con llaves **independientes por operación**. |
| **R-VLT-06** | `client_secret` y `merchant_id` nunca alcanzan al cliente (web ni mobile). |
| **R-VLT-07** | Exclusivamente `intent: CAPTURE`. |
| **R-VLT-08** | Mensualidades exclusivamente **MSI**. |
| **R-VLT-09** | Fraudnet no aplica en BNP ni en mobile. |
| **R-VLT-10** | Financiamiento no aplica cuando no hay comprador interactuando. |
| **R-VLT-11** | El `client_token` no debe compartirse entre compradores. |
| **R-VLT-12** | No se persisten datos financieros del comprador en ningún sistema del comercio. |
| **R-VLT-13** | La revocación masiva requiere acceso administrativo restringido. |
| **R-VLT-14** | Magnes `setUp` debe ejecutarse una sola vez por ciclo de vida del singleton (mobile). |
| **R-VLT-15** | Magnes no realiza recolección pasiva; solo en métodos invocados explícitamente. |
| **R-VLT-16** | El `Environment` de Magnes se fija en build time; no se alterna en runtime. |

---

## 32. Matriz de Riesgos y Plan de Rollback

### 32.1 Matriz de riesgos

| ID | Riesgo | Probabilidad | Impacto | Mitigación |
| :--- | :--- | :---: | :---: | :--- |
| **RG-VLT-01** | Exposición de `PAYPAL_CLIENT_SECRET` por commit accidental. | Media | Crítico | Pre-commit hooks (TruffleHog, GitLeaks); secrets manager obligatorio; rotación inmediata si se detecta. |
| **RG-VLT-02** | Exposición de `access_token` al cliente por bug. | Baja | Crítico | Tests automatizados de auditoría; code review; masking centralizado. |
| **RG-VLT-03** | Bloqueo del pop-up web por `await` antes de `saveSession.start`. | **Alta** | Alto | Code review con checklist; lint rule custom; test E2E. |
| **RG-VLT-04** | Mezcla de credenciales Sandbox/Live. | Baja | Crítico | Validación de coherencia al arrancar el BFF; alarma. |
| **RG-VLT-05** | Order o captura duplicada por reintento sin idempotencia. | Media | Alto | Llaves separadas por operación; tests TC-VLT-14, TC-VLT-15, TC-VLT-16. |
| **RG-VLT-06** | Token huérfano (existe en PayPal, no en BD local). | Media | Medio | Reconciliación diaria. |
| **RG-VLT-07** | Token cruzado entre compradores. | Baja | **Crítico** | Validación obligatoria `payment_token_id ↔ customer_id` en BFF. |
| **RG-VLT-08** | Auto-borrado masivo accidental. | Baja | Alto | Política restringida a códigos específicos (Apéndice B). |
| **RG-VLT-09** | Bloqueo del checkout por error de STC en `BLOCKING` mal configurado. | Media | Alto | Default `BEST_EFFORT`; cambio a `BLOCKING` solo con aprobación de Riesgo. |
| **RG-VLT-10** | Falla de CSP web bloquea SDK. | Media | Alto | CSP probada en staging; alarma de violación. |
| **RG-VLT-11** | Versión obsoleta de Magnes con bugs conocidos en producción. | Media | Medio | Pinear versión vigente de release notes (§14.2); revisión semestral. |
| **RG-VLT-12** | Crash de Magnes en dispositivos antiguos. | Baja | Medio | Validar en matriz de dispositivos físicos; fallback graceful: la transacción puede continuar sin Magnes. |
| **RG-VLT-13** | Inicialización del SDK web contra entorno equivocado. | Baja | Crítico | `GET /api/config` como única fuente; validación al arranque. |
| **RG-VLT-14** | Magnes con `Environment` cruzado en build de producción. | Baja | Alto | CI/CD valida `Environment.LIVE` en builds de producción; staging con `SANDBOX`. |
| **RG-VLT-15** | Re-inicialización del SDK web sin recargar la página. | Baja | Alto | Forzar `location.reload()` al cambiar entorno. |
| **RG-VLT-16** | `breakdown` inconsistente → `422`. | Media | Medio | Función pura server-side con validación matemática. |
| **RG-VLT-17** | Logs filtran secretos. | Media | Crítico | Wrapper con masking centralizado; auditoría mensual. |
| **RG-VLT-18** | Compromiso masivo del portal del comercio (ATO). | Muy baja | Crítico | Revocación masiva documentada; RTO ≤ 15 min. |
| **RG-VLT-19** | Discrepancia de reembolsos. | Baja | Alto | Reconciliación diaria; tolerancia 48h. |
| **RG-VLT-20** | `additional_data` malformado en STC. | Baja | Medio | Validación de tipos en BFF; monitoreo de STC ≠ 200. |
| **RG-VLT-21** | `client_token` cacheado entre compradores. | Baja | **Crítico** | El BFF nunca cachea `client_token`. |
| **RG-VLT-22** | Persistencia accidental del `client_token` en `localStorage`. | Baja | Crítico | Test E2E auditando storage. |
| **RG-VLT-23** | Magnes recolecta datos sin permiso adecuado declarado. | Baja | Alto | Privacy notice actualizado; permisos justificados; auditoría de privacidad. |

### 32.2 Plan de Rollback

**Pre-condiciones para activar:**
- Tasa de error sostenida > 5 % en 10 min sin causa raíz en 30 min.
- Compromiso confirmado de credenciales.
- ATO masivo confirmado.
- Discrepancia financiera > 1 % del volumen diario.

**Pasos:**

1. **Feature flag `VAULTING_BRANDED_ENABLED=false`** en BFF; se oculta el botón de Vaulting Branded en web y mobile.
2. **Pausar motor BNP**; suscripciones quedan en `paused_for_incident`.
3. **(Si aplica) Rotar `CLIENT_SECRET`**, invalidar cache, comunicar a PayPal Risk.
4. **(Si aplica) Revocación masiva** filtrando por criterio de incidente.
5. **Notificar stakeholders**; status page si aplica.
6. **Diagnóstico** (< 2 horas).
7. **Plan de remediación**; validación en Sandbox.
8. **Promoción gradual**: canary 1 % → 10 % → 50 % → 100 % con monitoreo continuo.
9. **Postmortem** en 5 días hábiles.

**Modo degradado durante rollback:**
- Compradores nuevos: solo métodos alternativos.
- Compradores existentes: suscripciones pausadas; comunicación enviada.
- Reembolsos en curso: continúan procesándose (no requieren Vault).

---

## 33. Criterios de Aceptación y Checklist Pre-Producción

### 33.1 Seguridad

- [ ] `CLIENT_SECRET` solo en secrets manager; nunca en código fuente ni en imágenes de contenedor sin cifrar.
- [ ] `MERCHANT_ID` solo en variables de entorno o secrets manager.
- [ ] `.env` y equivalentes excluidos del control de versiones.
- [ ] `GET /api/config` no expone secretos.
- [ ] Logs no registran secretos ni PII completa.
- [ ] CSP web permite dominios PayPal requeridos.
- [ ] TLS 1.2+ habilitado; HSTS configurado.
- [ ] ATS habilitado en iOS sin excepciones inseguras.
- [ ] Wrapper de logging con masking implementado.
- [ ] Pre-commit hooks detectan secretos.

### 33.2 Configuración

- [ ] `API_BASE`, `SDK_URL`, `CLIENT_ID`, `CLIENT_SECRET`, `MERCHANT_ID` apuntan a Live.
- [ ] Magnes `Environment.LIVE` en builds de producción mobile.
- [ ] `experience_context.return_url` / `cancel_url` son URLs reales.
- [ ] `components: ['paypal-payments']` exactamente.
- [ ] `paymentFlow: 'VAULT_WITHOUT_PAYMENT'`.
- [ ] `commit: false` en sesión de guardado.
- [ ] Validación de coherencia entre `API_BASE`, `SDK_URL` y `CLIENT_ID` al arrancar el BFF.
- [ ] Versión de Magnes pineada según release notes vigentes (§14.2).

### 33.3 Funcional — web

- [ ] `findEligibleMethods` invocado antes de renderizar.
- [ ] Click handler sin `await` antes de `saveSession.start`.
- [ ] Promesa resuelve a `{ vaultSetupToken }`.
- [ ] Fraudnet lazy load con CMID propagado.
- [ ] Listado filtra `payment_source.paypal`.
- [ ] Orders V2 usa `payment_source.token`.
- [ ] `breakdown` íntegro según §22.6.
- [ ] Manejo de errores en todos los callbacks.

### 33.4 Funcional — mobile (iOS / Android)

- [ ] Magnes `setUp` invocado una sola vez al arranque.
- [ ] Frameworks (iOS) o permisos del manifest (Android) declarados correctamente.
- [ ] `collectAndSubmit` invocado antes de cada transacción.
- [ ] CMID devuelto por Magnes propagado al BFF.
- [ ] WebView / SFSafariViewController / Chrome Custom Tab abre URL hospedada de aprobación.
- [ ] Render del token recién guardado tras canje.
- [ ] Privacy notice de la app actualizado con declaración de Magnes.

### 33.5 Funcional — BFF y BNP

- [ ] Emisión de `client_token` con `target_customer_id`.
- [ ] Setup Tokens con `usage_type: MERCHANT`, `customer_type: CONSUMER`, `usage_pattern` apropiado.
- [ ] Canje con `PayPal-Request-Id` único.
- [ ] `PayPal-Request-Id` independiente por operación.
- [ ] Reembolsos exclusivamente server-side.
- [ ] Backoffice registra todos los IDs de §28.2 incluyendo plataforma de origen.
- [ ] Motor BNP pausa suscripciones ante auto-borrado.

### 33.6 Riesgo

- [ ] CMID generado una vez por sesión (web) o por transacción (mobile) o por cobro (BNP).
- [ ] CMID validado (`isValidCMID`).
- [ ] STC antes de cada Create Order con mismo CMID.
- [ ] `STC_MODE` configurado.
- [ ] Header `PayPal-Client-Metadata-Id` en Create y Capture.
- [ ] Fraudnet con CMID correcto (web).
- [ ] Magnes con CMID correcto (mobile).
- [ ] Auto-borrado defensivo implementado (Apéndice B).
- [ ] Validación `payment_token_id ↔ customer_id`.

### 33.7 Pruebas

- [ ] Matriz TC-VLT-01..TC-VLT-42 ejecutada y verde en Sandbox.
- [ ] Pruebas en dispositivos físicos iOS y Android.
- [ ] Pruebas negativas con `PayPal-Mock-Response`.
- [ ] Inspección de tráfico web y mobile sin llamadas directas a APIs PayPal (excepto Magnes a Risk).
- [ ] Sin secretos en `GET /api/config` ni en storage mobile.
- [ ] Pop-up web abre sin bloqueo en Chrome/Firefox/Safari/Edge.
- [ ] Pruebas de carga validan p95 de NFR-VLT-08.
- [ ] Cron de limpieza ejecutado y validado.
- [ ] Revocación masiva ejecutada y validada.

### 33.8 Operación

- [ ] Métricas de §28.1 instrumentadas.
- [ ] Alarmas configuradas.
- [ ] Runbook de incidentes documentado.
- [ ] Plan de rotación de `CLIENT_SECRET` documentado.
- [ ] Procedimiento Sandbox → Live documentado.
- [ ] Procedimiento de revocación masiva documentado.
- [ ] Plan de rollback documentado y validado.
- [ ] Reconciliación diaria configurada.
- [ ] Cron diario de limpieza configurado.
- [ ] Feature flag `VAULTING_BRANDED_ENABLED` implementado.
- [ ] Procedimiento de actualización de Magnes documentado (releases periódicas).

---

# Apéndices

## Apéndice A — Diagnóstico de Errores Frecuentes

| Síntoma | Causa más probable | Cómo diagnosticar | Mitigación |
| :--- | :--- | :--- | :--- |
| `401 Unauthorized` en `/v1/oauth2/token` | Credenciales mal copiadas o entorno cruzado. | Verificar coherencia de variables. | Validación al arrancar el BFF. |
| Pop-up de PayPal bloqueado (web) | `await` antes de `saveSession.start(...)`. | Inspeccionar el handler. | Patrón correcto (§18.1); lint rule. |
| `NOT_ENABLED_TO_VAULT_PAYMENT_SOURCE` | Vaulting V3 no habilitado o `usage_type` no permitido. | Validar con Integration Engineer. | Coordinar habilitación. |
| `INVALID_PAYMENT_TOKEN` | Token inexistente, revocado o no asociado. | Verificar persistencia local. | Auto-borrado + reautorización. |
| `PAYMENT_TOKEN_NOT_FOUND` | Token ya eliminado o de otro customer. | Sincronizar BD local. | Remover referencia local. |
| `INSTRUMENT_DECLINED` | Fuente subyacente rechazada. | Inspeccionar `processor_response`. | Auto-borrado + reautorización. |
| `TRANSACTION_REFUSED` | PayPal Risk denegó. | Verificar STC, CMID, Fraudnet/Magnes. | Auto-borrado + revisar STC. |
| `PAYMENT_SOURCE_DECLINED_BY_PROCESSOR` | Procesador rechazó. | Igual que `INSTRUMENT_DECLINED`. | Auto-borrado. |
| `PAYMENT_SOURCE_CANNOT_BE_USED` | Cuenta PayPal con restricción. | Comunicar al comprador. | Auto-borrado + método alternativo. |
| `PAYEE_ACCOUNT_RESTRICTED` | Cuenta del comercio restringida. | Coordinar urgente con PayPal. | Pausar; modo degradado. |
| `PAYER_ACTION_REQUIRED` | Acción adicional del comprador. | Inspeccionar `links.payer-action`. | Redirigir al comprador a la URL. |
| `DUPLICATE_INVOICE_ID` | `invoice_id` ya usado. | Verificar unicidad en BFF. | Generar único por intento. |
| `UNPROCESSABLE_ENTITY` (422) | `breakdown` no cuadra. | PayPal devuelve el campo inconsistente. | Función pura server-side. |
| `Invalid CMID` (400 BFF) | CMID vacío o malformado. | Inspeccionar body. | `generateCMID()` + `isValidCMID()`. |
| `CAPTURE_FULLY_REFUNDED` | Captura ya reembolsada totalmente. | Verificar status en backoffice. | Validar server-side. |
| `REFUND_AMOUNT_EXCEEDS_CAPTURE_AMOUNT` | Suma excede capture. | Calcular acumulado. | Tope persistido. |
| `REFUND_NOT_ALLOWED` | Capture no elegible (ej. > 180 días). | Verificar timestamp. | Comunicar al comprador. |
| `paypal.createInstance is not a function` | SDK no cargó antes de invocar. | Esperar `onload`. | Usar helper `loadSDK`. |
| `findEligibleMethods` set vacío | Combinación sin habilitación. | Verificar en Developer Dashboard. | Coordinar con Integration Engineer. |
| `data.orderId` `undefined` (web) | Forma de promesa incorrecta. | Validar que resuelve a `{ vaultSetupToken }` o `{ orderId }`. | Asegurar forma correcta. |
| Token recién canjeado no en listado | Latencia de propagación. | Esperar 1–3 s. | Render optimista. |
| Cambio Sandbox ↔ Live rompe página | Re-inicialización sin reload. | Forzar `location.reload()`. | Documentar. |
| `GET /api/config` devuelve secretos | Bug en serialización. | Lista blanca de campos. | Test automatizado. |
| STC `400 Bad Request` | Tipo de campo incorrecto. | Validar §15.4. | Validador en BFF. |
| STC `401 Unauthorized` | `MERCHANT_ID` incorrecto o sin permiso. | Verificar `MERCHANT_ID`; refrescar token. | Coordinar con Integration Engineer. |
| STC `5xx` interrumpe checkout en `BEST_EFFORT` | Handler propaga error. | `try/catch`. | Helper §15.6. |
| Frontend llama directo a `api-m.paypal.com` | Error de implementación. | Inspeccionar Network. | Refactor: enrutar por BFF. |
| Logs muestran tokens completos | Logger sin masking. | Inspeccionar configuración. | Wrapper centralizado. |
| SDK no muestra UI en idioma esperado (web) | `locale` mal formado. | Usar BCP-47 con guion. | Whitelist al construir. |
| Magnes `NetworkOnMainThreadException` (Android) | `enableNetworkOnCallerThread(true)` invocado desde el main thread. | Ejecutar Magnes fuera del main thread. | Mantener `enableNetworkOnCallerThread(false)`. |
| Magnes `setUp` no invocado antes de `collectAndSubmit` | Llamada fuera de orden. | Inspeccionar flujo de arranque. | Garantizar `setUp` en `Application.onCreate()` / `application(_:didFinishLaunchingWithOptions:)`. |
| Magnes con CMID malformado pasado por el comercio | App envía CMID > 32 caracteres o con guiones. | Validar antes de pasar a Magnes. | Reutilizar `isValidCMID` antes de pasar a `collectAndSubmit`. |
| Magnes en `Environment.SANDBOX` en build de producción | Build mal configurado. | Inspeccionar build flavor / target. | Validación de CI: `Environment.LIVE` en producción. |
| WebView de aprobación queda en blanco (iOS/Android) | CSP del dominio de retorno bloquea PayPal o URL mal formada. | Inspeccionar logs del WebView. | Validar `return_url` / `cancel_url`; permitir dominios PayPal. |

---

## Apéndice B — Política de Auto-Borrado de Tokens

Aplica idénticamente en web (BP), mobile (BP) y server-to-server (BNP).

### B.1 Señales que **deben** eliminar el token

- Capture con status distinto de `COMPLETED` cuando ya fue procesado con `payment_source.token`.
- Códigos PayPal:
  - `INSTRUMENT_DECLINED`
  - `TRANSACTION_REFUSED`
  - `INVALID_PAYMENT_TOKEN`
  - `PAYMENT_TOKEN_NOT_FOUND`
  - `PAYMENT_SOURCE_CANNOT_BE_USED`
  - `PAYMENT_SOURCE_DECLINED_BY_PROCESSOR`
  - `PAYMENT_NOT_APPROVED_FOR_EXECUTION`
- Respuestas `403` o `422` cuando `details[*].issue` apunta a `payment_source`, `instrument` o `token`.

### B.2 Señales que **no** deben eliminar el token

- Error de red sin status HTTP.
- Errores `5xx` transitorios.
- Errores `400` causados por validación local del BFF.
- Cancelación explícita del comprador (`onCancel` web o cierre de WebView mobile).
- Errores no relacionados con la fuente de pago.

### B.3 Acciones obligatorias

1. `DELETE /v3/vault/payment-tokens/{payment_token_id}` vía BFF.
2. Remover referencia local en BD del comercio.
3. Notificar al comprador (web: mensaje en UI; mobile: alert nativa + opcional push; BNP: email transaccional).
4. Pausar suscripción asociada (BNP).
5. Registrar auditoría: motivo, código de error, IDs, timestamp.

### B.4 Helper de referencia

```javascript
const TOKEN_DELETE_TRIGGER_CODES = new Set([
  'INSTRUMENT_DECLINED',
  'TRANSACTION_REFUSED',
  'INVALID_PAYMENT_TOKEN',
  'PAYMENT_TOKEN_NOT_FOUND',
  'PAYMENT_SOURCE_CANNOT_BE_USED',
  'PAYMENT_SOURCE_DECLINED_BY_PROCESSOR',
  'PAYMENT_NOT_APPROVED_FOR_EXECUTION'
]);

async function applyAutoDelete(paypalError, ctx) {
  const code = paypalError?.name || paypalError?.details?.[0]?.issue;
  if (!TOKEN_DELETE_TRIGGER_CODES.has(code)) return false;
  if (![403, 422].includes(paypalError?.statusCode) && code !== 'INSTRUMENT_DECLINED') return false;

  try {
    await deletePaymentTokenAtPayPal(ctx.paymentTokenId);
    await removeTokenFromLocalDB(ctx.paymentTokenId);
    await pauseSubscriptionsIfBnp(ctx);
    await notifyBuyerOfTokenRemoval(ctx);
    await auditLog({
      event:           'AUTO_DELETE_TOKEN',
      paymentTokenId:  ctx.paymentTokenId,
      cmid:            ctx.cmid,
      orderId:         ctx.orderId,
      platform:        ctx.platform,  // 'web' | 'ios' | 'android' | 'bnp'
      reasonCode:      code,
      timestamp:       new Date().toISOString()
    });
    return true;
  } catch (err) {
    logger.error('[AUTO_DELETE] failed', { ctx, err: err.message });
    throw err;
  }
}
```

---

## Apéndice C — Mapa de Campos `additional_data` para STC por Vertical

PayPal Risk soporta sets extendidos por vertical.

### C.1 Retail

```json
{
  "additional_data": [
    { "key": "sender_account_id",   "value": "<HASH_DEL_COMPRADOR>" },
    { "key": "sender_first_name",   "value": "<NOMBRE>" },
    { "key": "sender_last_name",    "value": "<APELLIDO>" },
    { "key": "sender_email",        "value": "<EMAIL>" },
    { "key": "sender_phone",        "value": "<TELEFONO>" },
    { "key": "sender_country_code", "value": "<ISO_ALPHA2>" },
    { "key": "sender_create_date",  "value": "<ISO_8601>" },
    { "key": "highrisk_txn_flag",   "value": "0" },
    { "key": "vertical",            "value": "Retail" },
    { "key": "product_category",    "value": "<CATEGORIA>" },
    { "key": "shipping_address",    "value": "<DIRECCION>" },
    { "key": "order_total",         "value": "<MONTO>" }
  ]
}
```

### C.2 Digital Goods

Campos adicionales:
- `delivery_type: "DIGITAL"`
- `product_id: "<SKU>"`
- `license_duration_days: "<DIAS>"`
- `subscription_renewal_flag: "0" | "1"`

### C.3 Travel

Campos adicionales:
- `trip_type: "ONE_WAY" | "ROUND_TRIP" | "MULTI_CITY"`
- `departure_date: "<ISO_8601>"`
- `departure_city: "<IATA_3>"`
- `arrival_city: "<IATA_3>"`
- `passenger_count: "<N>"`

### C.4 Gaming

Campos adicionales:
- `game_publisher`
- `in_game_currency_flag: "1"` si aplica
- `account_level`
- `playtime_hours`

### C.5 Financial Services

Campos adicionales:
- `kyc_completed: "1"`
- `account_funded_date`
- `transaction_purpose`

### C.6 BOPIS

- `delivery_type: "BOPIS"`
- `pickup_store_id: "{S2S}-STORE-MX-CDMX-001"`
- `pickup_store_address`
- `pickup_otp_required: "1"`

> **NOTA**: El set vigente evoluciona; coordinar con Integration Engineer.

---

## Apéndice D — Referencias Oficiales de Magnes

Recursos oficiales de PayPal para la integración de Magnes:

| Recurso | URL |
| :--- | :--- |
| Overview de Magnes | <https://developer.paypal.com/limited-release/magnes/> |
| Guía de integración Android | <https://developer.paypal.com/limited-release/magnes/integrate/android> |
| Guía de integración iOS Swift | <https://developer.paypal.com/limited-release/magnes/integrate/ios-swift/> |
| Guía de integración iOS Objective-C | <https://developer.paypal.com/limited-release/magnes/integrate/ios-objective-c/> |
| Reference (payload, parámetros, métodos) | <https://developer.paypal.com/limited-release/magnes/reference/> |
| **Release notes y descarga — Android** | <https://developer.paypal.com/limited-release/magnes/release-notes/android> |
| **Release notes y descarga — iOS** | <https://developer.paypal.com/limited-release/magnes/release-notes/ios> |

> **OBLIGATORIO**: El comercio debe descargar las librerías Magnes desde los enlaces de release notes (Android e iOS). Pinear la versión en el sistema de dependencias y revisar las release notes al menos semestralmente para incorporar fixes de seguridad y mejoras de telemetría.

---

*Solution Design Document — Vaulting Branded con PayPal JavaScript SDK v6. Cobertura completa de web (Fraudnet), mobile iOS/Android (Magnes) y server-to-server (STC). Versión profesional, agnóstica de stack, lista para implementación productiva.*



