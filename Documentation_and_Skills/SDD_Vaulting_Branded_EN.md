# Solution Design Document — Vaulting Branded with the PayPal JavaScript SDK v6

| Metadata | Value |
| :--- | :--- |
| **Document type** | Solution Design Document (SDD) |
| **Solution** | PayPal-account tokenization and server-side charging (one-click and recurring) using the PayPal JavaScript SDK v6, Vaulting V3, a Backend-for-Frontend (BFF) architecture, and unified risk telemetry (Fraudnet on web, Magnes on mobile, STC server-to-server). |
| **Functional scope** | Saving a PayPal account, token lookup and deletion, one-click payment with a saved token (Buyer Present), scheduled server-to-server charges (Buyer Not Present), eligible financing in BP (MSI), risk with CMID, Fraudnet (web), Magnes (iOS/Android), STC, server-side refunds, negative testing, and the token auto-delete policy. |
| **Technical components** | PayPal Web SDK v6 (`web-sdk/v6/core`) · Vaulting V3 REST API (`/v3/vault/*`) · Orders V2 REST API (`/v2/checkout/orders/*`) · Refunds API (`/v2/payments/captures/{id}/refund`) · STC (`/v1/risk/transaction-contexts/*`) · Fraudnet (`fb.js`) · Magnes Mobile SDK (Android, iOS Swift, iOS Objective-C) · Calculated Financing Options (`/v1/credit/calculated-financing-options`). |
| **PayPal REST APIs** | `POST /v1/oauth2/token` · `POST /v3/vault/setup-tokens` · `POST /v3/vault/payment-tokens` · `GET /v3/vault/payment-tokens` · `DELETE /v3/vault/payment-tokens/{id}` · `POST /v2/checkout/orders` · `GET /v2/checkout/orders/{id}` · `POST /v2/checkout/orders/{id}/capture` · `POST /v2/payments/captures/{capture_id}/refund` · `PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}` · `POST /v1/credit/calculated-financing-options`. |
| **Platforms covered** | Web (desktop and mobile web) · iOS (Swift and Objective-C) · Android · Server-side engine (recurring charges). |
| **Conventions** | REST APIs: `snake_case`. SDK v6 and frontend: `camelCase`. HTTP headers: `Pascal-Case` with hyphens. |
| **Audience** | Solution Architecture, Integration Engineering, development teams (web frontend, iOS mobile, Android mobile, backend), QA, Risk and Antifraud, Security, Compliance, Operations, and Reconciliation. |

---

## Table of Contents

### Part I — Solution Context
1. [Executive summary](#1-executive-summary)
2. [Business context and drivers](#2-business-context-and-drivers)
3. [Solution scope](#3-solution-scope)
4. [Stakeholders and audience](#4-stakeholders-and-audience)
5. [Glossary of terms and acronyms](#5-glossary-of-terms-and-acronyms)

### Part II — Solution Definition
6. [BFF architecture overview](#6-bff-architecture-overview)
7. [Flow classification: Buyer Present and Buyer Not Present](#7-flow-classification-buyer-present-and-buyer-not-present)
8. [Functional requirements](#8-functional-requirements)
9. [Non-functional requirements](#9-non-functional-requirements)
10. [Prerequisites and environment configuration](#10-prerequisites-and-environment-configuration)

### Part III — Detailed Design
11. [OAuth2 authentication and client token issuance](#11-oauth2-authentication-and-client-token-issuance)
12. [Client Metadata ID (CMID) generation](#12-client-metadata-id-cmid-generation)
13. [Fraudnet — risk telemetry in Buyer Present (web)](#13-fraudnet--risk-telemetry-in-buyer-present-web)
14. [Magnes — risk telemetry in mobile applications](#14-magnes--risk-telemetry-in-mobile-applications)
15. [Set Transaction Context (STC)](#15-set-transaction-context-stc)
16. [Loading the PayPal Web SDK v6](#16-loading-the-paypal-web-sdk-v6)
17. [SDK initialization and eligibility discovery](#17-sdk-initialization-and-eligibility-discovery)
18. [Session activation pattern (transient activation)](#18-session-activation-pattern-transient-activation)
19. [Tokenization with Vaulting V3](#19-tokenization-with-vaulting-v3)
20. [Token lookup and deletion](#20-token-lookup-and-deletion)
21. [Financing for Buyer Present (MSI)](#21-financing-for-buyer-present-msi)
22. [Order creation and capture with per-operation idempotency](#22-order-creation-and-capture-with-per-operation-idempotency)
23. [Server-side refunds](#23-server-side-refunds)

### Part IV — Integration and Operation
24. [End-to-end orchestration](#24-end-to-end-orchestration)
25. [Recommended BFF endpoint catalog](#25-recommended-bff-endpoint-catalog)
26. [Security and compliance](#26-security-and-compliance)
27. [Operational best practices for token payments](#27-operational-best-practices-for-token-payments)
28. [Operation, monitoring and reconciliation](#28-operation-monitoring-and-reconciliation)

### Part V — Validation and Governance
29. [Testing strategy and Sandbox environment](#29-testing-strategy-and-sandbox-environment)
30. [REST vs SDK conventions](#30-rest-vs-sdk-conventions)
31. [Assumptions, dependencies and constraints](#31-assumptions-dependencies-and-constraints)
32. [Risk matrix and rollback plan](#32-risk-matrix-and-rollback-plan)
33. [Acceptance criteria and pre-production checklist](#33-acceptance-criteria-and-pre-production-checklist)

### Appendices
- [Appendix A — Frequent error diagnosis](#appendix-a--frequent-error-diagnosis)
- [Appendix B — Token auto-delete policy](#appendix-b--token-auto-delete-policy)
- [Appendix C — `additional_data` field map for STC by vertical](#appendix-c--additional_data-field-map-for-stc-by-vertical)
- [Appendix D — Official Magnes references](#appendix-d--official-magnes-references)

---

# Part I — Solution Context

## 1. Executive Summary

This Solution Design Document defines the integration of **Vaulting Branded** on top of the **PayPal JavaScript SDK v6** and the **Backend-for-Frontend (BFF)** architecture, with full coverage of **unified risk telemetry** across the merchant's three surfaces: web (Fraudnet), iOS and Android mobile applications (Magnes), and server-to-server (STC). The solution enables the merchant to tokenize buyer-authorized PayPal accounts and to charge those tokens in two modes: **interactive one-click (Buyer Present)** and **scheduled server-to-server charges (Buyer Not Present)**.

The integration upholds five non-negotiable architectural principles:

1. **Credential isolation**: `client_secret`, `merchant_id`, and `access_token` live exclusively in the merchant's backend. The browser and mobile apps never receive these secrets nor call PayPal's REST APIs directly.
2. **Unified risk correlation via CMID**: a single **Client Metadata ID (CMID)** runs through Fraudnet (web), Magnes (mobile), STC, and the `PayPal-Client-Metadata-Id` headers of Orders V2, allowing PayPal Risk to correlate every signal from the same session.
3. **Per-operation transactional idempotency**: each write call uses its own `PayPal-Request-Id` key, persisted server-side and reused only for retries of the *same* request.
4. **Defensive token auto-delete**: on decline signals attributable to the underlying instrument (`INSTRUMENT_DECLINED`, `INVALID_PAYMENT_TOKEN`, `PAYMENT_SOURCE_DECLINED_BY_PROCESSOR`, etc.), the backend removes the token from PayPal Vault and from its local database, and asks the buyer to re-authorize (Appendix B).
5. **Risk telemetry on every surface**: Fraudnet collects browser signals in Buyer Present web sessions; Magnes collects mobile-device signals in iOS and Android apps; STC sends server-to-server context in both flows and is mandatory before every Create Order.

The document is **stack-agnostic**: the guidance applies to any merchant that implements a BFF in its preferred language and framework, and to any mobile app that integrates Magnes through its native SDKs. The code snippets illustrate the canonical pattern; they are not a concrete technology dependency. The SDD describes the solution end to end and is structured so that a merchant team can implement the complete integration on web, iOS, and Android without any external *sample code*.

---

## 2. Business Context and Drivers

### 2.1 Business drivers

| Driver | Description |
| :--- | :--- |
| **Conversion of returning buyers** | The buyer saves their PayPal account once and pays later with less friction, increasing repeat-purchase rate and reducing checkout abandonment. |
| **Recurrence and scheduled charges** | The merchant runs future server-to-server charges with a previously authorized persistent token, without requiring buyer interaction (subscriptions, renewals, dunning). |
| **Multi-platform coverage** | A single Vaulting V3 layer serves the merchant's web sessions, iOS apps, and Android apps. Risk telemetry is injected with Fraudnet on web and Magnes on mobile, keeping the CMID as the single connecting thread. |
| **Eligible financing in an interactive session** | In Buyer Present web, the merchant can offer the buyer months-without-interest (MSI) options when PayPal returns them as eligible for the token and the transaction. |
| **Merchant control over the experience** | The BFF custodies credentials, risk, idempotency, and audit; the merchant keeps business logic and UX under its control without exposing secrets to the browser or the mobile apps. |
| **Simultaneous coverage of one-click and subscriptions** | A single Vaulting V3 infrastructure serves both use cases without duplicating code or credentials. |

### 2.2 Regulatory and compliance drivers

| Driver | Description |
| :--- | :--- |
| **Sensitive-data isolation** | The merchant never processes, transmits, or stores the buyer's financial data at any point in the flow. Authorization happens on PayPal-hosted surfaces and the merchant works with opaque tokenized identifiers (`PAYMENT_METHOD_TOKEN`). This isolation keeps the merchant within **PCI DSS SAQ A** scope. |
| **Secret custody** | `client_secret` and `access_token` are managed via a corporate secrets manager (AWS Secrets Manager, GCP Secret Manager, HashiCorp Vault, Azure Key Vault, or equivalent). They are not version-controlled, not exposed to the client, not logged. |
| **Buyer data privacy** | No buyer financial data enters the merchant's DOM, backend, or mobile-app storage. The merchant receives only non-sensitive identifiers and metadata (masked email, PayPal-account brand). |
| **Regulatory traceability** | Every transaction is reconstructable from server-side logs: CMID, per-operation `PayPal-Request-Id`, `order_id`, `capture_id`, `payment_token_id`, `customer_id`, status, and PayPal error code. |
| **Retention and deletion policy** | Tokens inactive for more than 60 days are purged automatically (PayPal Vault and local DB) to minimize attack surface and comply with data-minimization principles. |

### 2.3 Risk and antifraud drivers

| Driver | Description |
| :--- | :--- |
| **Maximizing authorization rates** | STC sends buyer and transaction context to PayPal's risk engine before each charge, enabling more informed approval decisions. |
| **Device telemetry on web** | Fraudnet collects browser, network, and buyer-behavior signals in interactive web sessions and correlates them, via the CMID, with the REST transaction. |
| **Device telemetry on mobile** | Magnes collects mobile-device signals (sensors, optional location, device identifiers, network configuration) in iOS and Android apps, sends them directly to PayPal Risk Services, and returns the same `PayPal-Client-Metadata-Id` that is propagated to the backend. |
| **Protection against compromised tokens** | Defensive auto-delete (Appendix B) limits the impact of stolen or invalidated tokens to a single failed charge. |
| **Mass ATO response** | The merchant maintains an operational procedure to bulk-revoke all active tokens if a compromise of the buyer-account portal is detected. |

---

## 3. Solution Scope

### 3.1 In-scope capabilities

| Capability | Description |
| :--- | :--- |
| **Issuing a `client_token` with `target_customer_id`** | The BFF generates an OAuth client token with `response_type=client_token` and `target_customer_id={customer_id}` to initialize the SDK v6 bound to the merchant's buyer. |
| **Vaulting V3 tokenization** | The frontend starts a PayPal save session via SDK v6; the BFF creates a *Setup Token*, the buyer approves it in PayPal's hosted UI, and the BFF exchanges it for a persistent *Payment Token*. |
| **Token lifecycle management** | Lookup of active tokens by `customer_id` and individual or bulk deletion. |
| **Token payment (one-click)** | Orders V2 order creation with `payment_source.token` of type `PAYMENT_METHOD_TOKEN` and `intent: CAPTURE`. PayPal processes creation and capture in a single call (single-step capture). |
| **Scheduled charge (Buyer Not Present)** | The merchant's server-side engine triggers order creation with a previously authorized token, without an interactive buyer session. |
| **Capture fallback** | A defensive endpoint for orders in `APPROVED` state that were not captured in a single step. |
| **Risk Buyer Present — web** | Fraudnet loads lazily before the token charge; STC is invoked before creating the order; the CMID is propagated across all three. |
| **Risk Buyer Present — mobile** | Magnes (Android, iOS Swift, iOS Objective-C) initializes at app launch and generates or accepts the CMID; it collects and sends device telemetry to PayPal Risk Services; the merchant forwards the `PayPal-Client-Metadata-Id` to the backend. |
| **Risk Buyer Not Present** | STC runs server-to-server before every scheduled charge; Fraudnet and Magnes do not apply because there is no active buyer device. |
| **Financing Buyer Present (MSI)** | Lookup of eligible options and term selection by the buyer before creating the order. Applies on both web and mobile when PayPal returns eligible options. |
| **Server-side refunds** | Full or cumulative partial refunds, with per-operation idempotency and validation against the capture's status. |
| **Token auto-delete** | Automatic token removal on decline or invalidity signals attributable to the instrument (Appendix B). |
| **Negative testing** | Use of the `PayPal-Mock-Response` header in Sandbox to validate `INSTRUMENT_DECLINED`, `TRANSACTION_REFUSED`, and other scenarios without requiring real transactions. |
| **Periodic purge** | A daily cron that removes tokens with no successful transaction in the last 60 days. |

---

## 4. Stakeholders and Audience

| Role | Responsibility regarding this SDD |
| :--- | :--- |
| **Solution Architect** | Validates the BFF architecture, the security frontier between client (web/mobile), BFF, and PayPal APIs, and approves the document. |
| **Product Manager (e-commerce / payments)** | Validates that the functional scope covers the business requirements: one-click, subscriptions, MSI financing, and target markets. |
| **Integration Engineer (PayPal)** | Supports the merchant with commercial enablements (Vaulting V3, STC, MSI per market, Magnes access), validates payloads, and assists with the integration. |
| **Tech Lead / Integration Engineer (merchant)** | Leads the technical implementation; owns the code for the web frontend, the mobile apps, the BFF, and the server-side scheduled-charge engine. |
| **Web frontend development team** | Implements the SDK v6 integration, the click handler with transient activation, the saved-tokens UI, the financing selector, Fraudnet lazy load, and error handling. |
| **Mobile development team (iOS)** | Integrates Magnes (Swift and/or Objective-C), configures the required frameworks, initializes Magnes at app launch, runs `collectAndSubmit` before the transaction, and forwards the `PayPal-Client-Metadata-Id` to the backend. |
| **Mobile development team (Android)** | Integrates Magnes Android (`MagnesSDK`), adds the manifest permissions, initializes Magnes at launch, runs `collectAndSubmit`, and forwards the `PayPal-Client-Metadata-Id`. |
| **Backend development team (BFF)** | Implements OAuth, client-token issuance, Vaulting V3 endpoints, Orders V2, STC, financing, refunds, per-operation idempotency, auto-delete, and observability. |
| **Server-side engine team (BNP)** | Implements the scheduled-charge scheduler, server-side CMID generation, and the integration with the BFF for automated charges. |
| **Risk and Antifraud** | Defines the `additional_data` set for STC per vertical, monitors fraud rates, validates correct CMID propagation across all surfaces (web, iOS, Android, server-to-server), and approves the auto-delete policy. |
| **Compliance** | Verifies that the integration preserves isolation of the buyer's sensitive data on web and mobile. |
| **Security (AppSec / InfoSec)** | Audits secret custody, the secrets manager, CSP, TLS, log masking, mobile-app permissions, and the response plan for credential exposure. |
| **QA / Testing** | Runs the TC-VLT-01..N case matrix in Sandbox before promotion to Live, including tests on browsers and physical iOS/Android devices. |
| **Operations / SRE** | Monitors authorization rates, p95/p99 latencies, alerts for `INSTRUMENT_DECLINED` and `TRANSACTION_REFUSED`, manages incidents and the Sandbox → Live promotion. |
| **Financial reconciliation** | Maintains the mapping between `customer_id`, `payment_token_id`, `order_id`, `capture_id`, `refund_id`, and CMID for reconciliation against settlement reports. |

---

## 5. Glossary of Terms and Acronyms

| Term | Definition |
| :--- | :--- |
| **`access_token`** | OAuth2 Bearer token the BFF uses to authenticate with PayPal's REST APIs. Never sent to the client (web or mobile). |
| **`AppGuid`** | Unique mobile-app installation identifier generated by Magnes or supplied by the merchant. Maximum 36 characters. Persists until the app is reinstalled. |
| **BFF** | *Backend-for-Frontend.* The merchant's private backend that acts as a secure frontier between the client (web or mobile) and PayPal's REST APIs. Custodies secrets, idempotency, and correlation headers. |
| **BNP** | *Buyer Not Present.* Server-to-server charge flow without an interactive buyer session. |
| **BOPIS** | *Buy Online Pick-up In Store.* Physical in-store pickup of the product; requires additional controls (§27). |
| **BP** | *Buyer Present.* Charge flow with the buyer active in the web browser or in a merchant mobile app. |
| **`client_credentials`** | OAuth2 grant type the BFF uses to obtain the `access_token`. Requires no `id_token`. |
| **`client_id` / `client_secret`** | Credentials of the merchant's REST app in the PayPal Developer Dashboard. `client_id` is public; `client_secret` resides only in the BFF. |
| **`client_token`** | Ephemeral token issued by OAuth with `response_type=client_token` and `target_customer_id`. Initializes the web SDK v6 bound to the merchant's buyer. |
| **CMID** | *Client Metadata ID.* Also exposed as `PayPal-Client-Metadata-Id`. Alphanumeric identifier of up to 32 characters with no hyphens, unique per checkout session (web) or per transaction session (mobile). The risk-correlation thread across Fraudnet, Magnes, STC, Create Order, and Capture Order. |
| **`collectAndSubmit`** | Magnes method that collects device telemetry and sends it asynchronously to PayPal Risk Services. Returns a `MagnesResult` with the `PayPal-Client-Metadata-Id` and a device-information payload. |
| **`createInstance`** | Web SDK v6 function (`window.paypal.createInstance({...})`) that returns an instance configured with `clientToken`, `components`, `pageType`, and `locale`. |
| **`createPayPalSavePaymentSession`** | Web SDK v6 instance method (`sdkInstance.createPayPalSavePaymentSession({...})`) that creates the PayPal-account save session. Takes `commit` and the `onApprove`, `onCancel`, and `onError` callbacks. Returns the `saveSession` object on which `.start(options, promise)` is invoked. |
| **`customer_id` / `target_customer_id`** | Stable identifier of the buyer within the merchant. Sent to PayPal as `customer.id` in Vaulting V3 and as `target_customer_id` when issuing the client token. |
| **`findEligibleMethods`** | Web SDK v6 instance method that returns the eligible methods for a given `currencyCode` and `paymentFlow`. |
| **Fraudnet** | PayPal's JavaScript telemetry library (`https://c.paypal.com/da/r/fb.js`) that collects browser signals in Buyer Present web sessions. Does not apply in BNP or in mobile apps (on mobile, Magnes is used). |
| **`intent`** | Orders V2 order field indicating `CAPTURE` (charge on approval) or `AUTHORIZE` (hold only). This SDD uses `CAPTURE` exclusively. |
| **`isEligible`** | Helper exposed by the `findEligibleMethods` result to check whether a method (e.g. `'paypal'`) is eligible. |
| **`locale`** | `createInstance` parameter in BCP-47 format (`'es-MX'`, `'en-US'`, `'pt-BR'`). Defines the language of PayPal's hosted UI. |
| **Magnes** | PayPal's native library for iOS (Swift and Objective-C) and Android that collects mobile-device telemetry and sends it to PayPal Risk Services. Generates or accepts the `PayPal-Client-Metadata-Id`. It is the mobile equivalent of Fraudnet. |
| **`MagnesResult`** | Object returned by `MagnesSDK.collectAndSubmit()` containing the `PayPal-Client-Metadata-Id` and a payload with the collected device information. |
| **`MagnesSettings`** | Configuration object to initialize Magnes on Android: `Environment` (LIVE/SANDBOX), `AppGuid`, `MagnesSource`, network options, and remote configuration. |
| **`MagnesSource`** | Magnes configuration attribute that identifies the integration source: `PAYPAL`, `EBAY`, `BRAINTREE`, or `DEFAULT`. For this integration, use `DEFAULT`. |
| **`merchant_id`** | Identifier of the merchant account at PayPal. Required for STC and Fraudnet. Resides only in the BFF. |
| **MSI** | *Meses Sin Intereses* (months without interest). A financing model where the buyer pays the original amount in installments at no additional cost. **In scope** for Buyer Present. |
| **NFR** | *Non-Functional Requirement.* |
| **Order** | REST resource (`/v2/checkout/orders`) representing the charge intent: amount, breakdown, items, buyer. Identified by `order_id`. |
| **`payment_source.token`** | Orders V2 payload sub-object indicating that the charge runs against a persistent token. Contains `id` and `type: PAYMENT_METHOD_TOKEN`. |
| **`PayPal-Client-Metadata-Id`** | HTTP header the BFF injects in Create Order and Capture Order. Contains the session CMID. It is the same value that Fraudnet (web) and Magnes (mobile) generate or accept. |
| **`PayPal-Mock-Response`** | Sandbox HTTP header that simulates specific responses (e.g. `INSTRUMENT_DECLINED`, `TRANSACTION_REFUSED`) without requiring real transactions. Sandbox only. |
| **`PayPal-Request-Id`** | HTTP header for **per-operation idempotency**. Each write operation has its own key; it is reused only for retries of the *same* request. |
| **Payment Token** | Persistent token of type `PAYMENT_METHOD_TOKEN` issued by `POST /v3/vault/payment-tokens` after exchanging an approved Setup Token. Used for future charges. |
| **PCI DSS SAQ A** | *Payment Card Industry Data Security Standard — Self-Assessment Questionnaire A.* The lowest compliance level, applicable when the merchant fully outsources payment-data capture to a PCI-compliant provider (PayPal) and never processes, transmits, or stores the buyer's account data. This integration is designed to keep the merchant within SAQ A scope. |
| **`PPRiskMagnes.framework`** | Magnes iOS framework for Swift and Objective-C apps. Linked via Build Phases → Link Binaries with Libraries. |
| **`presentationMode`** | Attribute of the web SDK v6 `session.start(...)`. Values: `'auto'`, `'modal'`, `'popup'`. Defines how PayPal presents its hosted UI. |
| **RACI** | Responsibility matrix: Responsible / Accountable / Consulted / Informed. |
| **Setup Token** | Temporary token of type `SETUP_TOKEN` issued by `POST /v3/vault/setup-tokens`. Represents an intent to save a PayPal account before the buyer's approval. |
| **Single-step capture** | Pattern where Orders V2 creates and captures in a single call by including `intent: CAPTURE` and a valid `payment_source.token`. |
| **STC** | *Set Transaction Context.* Server-to-server API (`PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}`) that sends buyer and transaction context to PayPal Risk before Create Order. **Mandatory** in BP and BNP (§15). |
| **Transient activation** | Web-browser state indicating that the user performed a recent gesture (a click). Required to open pop-ups without being blocked. An `await` before `session.start(...)` consumes it. |
| **Vaulting V3** | PayPal REST API (`/v3/vault/*`) for Setup Tokens, Payment Tokens, and token lifecycle management. |
| **`usage_pattern`** | Vaulting V3 payload attribute (`IMMEDIATE`, `DEFERRED`, `RECURRING_PREPAID`, `RECURRING_POSTPAID`, `THRESHOLD`, `INSTALLMENTS`). Tells PayPal the expected charge pattern. |
| **`usage_type`** | Vaulting V3 payload attribute (`MERCHANT`, `PLATFORM`). Indicates whether the integration belongs to a single merchant or a marketplace platform. |

---
# Part II — Solution Definition

## 6. BFF Architecture Overview

The architecture separates responsibilities into four planes joined by a correlation identifier (the CMID) that runs through them for the entire checkout session and every server-to-server charge.

### 6.1 Planes and responsibilities

| Plane | Responsibility | What it does NOT do |
| :--- | :--- | :--- |
| **Buyer's browser** (BP web) | Generates the CMID or receives it from the backend, loads the web SDK v6, calls `createInstance` and `findEligibleMethods`, renders saved tokens, mounts the PayPal button, fires `saveSession.start(...)` with the Setup Token promise, lazy-loads Fraudnet before charging, and asks the BFF to create the order with `payment_source.token`. | Never knows `client_secret`, `access_token`, or `merchant_id`. Never calls PayPal's REST APIs directly for business operations. Never persists sensitive tokens in `localStorage`, `sessionStorage`, or merchant cookies. |
| **iOS / Android mobile app** (BP mobile) | Initializes Magnes at app launch, runs `collectAndSubmit` before each transaction, receives the `PayPal-Client-Metadata-Id` (generated by Magnes or supplied by the merchant), exposes saved tokens in native UI, and asks the BFF to create the order with `payment_source.token`. Forwards the `PayPal-Client-Metadata-Id` to the BFF. | Never knows `client_secret`, `access_token`, or `merchant_id`. Never calls PayPal's REST APIs directly for business operations. Never persists buyer data in insecure storage. |
| **Server-side scheduled-charge engine** (BNP) | Identifies scheduled charges, generates the CMID server-side, runs STC, and creates orders against a previously authorized `payment_source.token`. | Does not interact with the buyer's client (neither browser nor app). Does not generate Setup Tokens (it assumes an already-authorized token). |
| **Merchant BFF** | Custodies credentials, obtains and caches the `access_token`, issues ephemeral client tokens (web), creates setup tokens, exchanges payment tokens, looks up and deletes tokens, calls STC, creates orders with idempotency and CMID headers, runs fallback captures, processes refunds, and applies masking in logs. | Never accepts amount, items, or breakdown payloads sent raw by the client. Never returns `access_token`, `client_secret`, or `merchant_id` to the client. Never persists the `client_token` in logs. |
| **PayPal REST APIs and SDK** | Process buyer authorization (hosted UI), Vaulting V3, Orders V2, Refunds, STC, Fraudnet, Magnes, and financing. | It is the single source of transactional truth. |

### 6.2 Non-negotiable architecture rules

1. **`client_secret` and `merchant_id` reside only in the BFF's environment variables**, managed by a secrets manager. They are never version-controlled, never sent to the client (web or mobile).
2. **The browser and mobile apps never call `api-m.paypal.com` or `api-m.sandbox.paypal.com` directly** for business operations. All communication with REST APIs goes through the BFF.
3. **The client never receives the `access_token`.** The browser receives only the public `client_id` (via `GET /api/config`), the ephemeral `client_token` (via `POST /api/vault/client-token`), and opaque identifiers. Mobile apps know only the `client_id` (if applicable) and the opaque identifiers returned by the BFF.
4. **The buyer's financial data never touches the merchant.** Authorization happens entirely in PayPal's hosted UI. The merchant works with tokenized identifiers (`PAYMENT_METHOD_TOKEN`).
5. **The amount, items, breakdown, and buyer identifiers are never hardcoded in the client.** They come from the authenticated cart state in the BFF or from the subscription engine in BNP.
6. **The BFF does not expose a generalized PayPal API.** Each `/api/*` endpoint maps to a business operation of checkout or token management.
7. **Sandbox and Live are strictly separate environments** across the three surfaces (web, mobile, server). Credentials, API base, SDK URL, Magnes environment, and `merchant_id` differ per environment.
8. **The CMID is unique, but unique within its scope**: for a web session, a mobile session, or a scheduled charge. It is propagated from its origin (browser, mobile app, or BFF/engine) and forwarded to the BFF as `PayPal-Client-Metadata-Id` on every relevant request.

### 6.3 Security frontier by asset

| Asset | Web Frontend | Mobile App (iOS/Android) | BFF | BNP Engine | PayPal APIs |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `client_id` | ✅ public | ✅ public (if applicable) | ✅ env | ✅ env | — |
| `client_secret` | ❌ | ❌ | ✅ secrets manager | ✅ secrets manager | — |
| `merchant_id` | ❌ | ❌ | ✅ env | ✅ env | — |
| `access_token` | ❌ | ❌ | ✅ memory | ✅ memory | — |
| `client_token` (web) | ✅ ephemeral per buyer | — | ✅ issues | — | — |
| Buyer financial data | ❌ (PayPal-hosted UI) | ❌ (PayPal-hosted UI) | ❌ | ❌ | ✅ |
| `customer_id` | ✅ opaque identifier | ✅ opaque identifier | ✅ | ✅ | ✅ (as `customer.id`) |
| `payment_token_id` | ✅ opaque reference | ✅ opaque reference | ✅ | ✅ | ✅ |
| `order_id` / `capture_id` / `refund_id` | ✅ references | ✅ references | ✅ | ✅ | ✅ |
| CMID | ✅ generates (BP web) | ✅ generates via Magnes (BP mobile) | ✅ receives / propagates | ✅ generates (BNP) | ✅ header |
| Setup Token | ✅ receives (web) | ✅ receives (mobile) | ✅ issues | — | ✅ |
| `AppGuid` (Magnes) | — | ✅ persisted by Magnes | — | — | ✅ |

### 6.4 Buyer Present tokenization diagram — web

```mermaid
sequenceDiagram
    autonumber
    participant Buyer as Buyer
    participant Browser as Browser
    participant BFF as Merchant BFF
    participant PayPal as PayPal APIs

    Browser->>BFF: POST /api/vault/client-token
    BFF->>PayPal: POST /v1/oauth2/token (response_type=client_token, target_customer_id)
    PayPal-->>BFF: ephemeral client_token
    BFF-->>Browser: { clientToken, customerId }
    Browser->>Browser: paypal.createInstance({ clientToken, components: ['paypal-payments'] })
    Browser->>Browser: findEligibleMethods({ paymentFlow: 'VAULT_WITHOUT_PAYMENT' })
    Buyer->>Browser: Click on "Save PayPal account" button
    Browser->>BFF: POST /api/vault/setup-token
    BFF->>PayPal: POST /v3/vault/setup-tokens (Authorization Bearer, unique PayPal-Request-Id)
    PayPal-->>BFF: SETUP_TOKEN
    BFF-->>Browser: { vaultSetupToken }
    Browser->>PayPal: saveSession.start({ presentationMode: 'auto' }, setupTokenPromise)
    PayPal-->>Buyer: Hosted authorization UI
    Buyer->>PayPal: Approves
    PayPal-->>Browser: onApprove({ vaultSetupToken })
    Browser->>BFF: POST /api/vault/payment-token
    BFF->>PayPal: POST /v3/vault/payment-tokens (exchange, unique PayPal-Request-Id)
    PayPal-->>BFF: PAYMENT_METHOD_TOKEN
    BFF-->>Browser: { paymentToken, customer, paymentSource }
    Browser->>Browser: Optimistic render of the just-saved token
```

### 6.5 Buyer Present tokenization diagram — mobile (iOS / Android)

```mermaid
sequenceDiagram
    autonumber
    participant Buyer as Buyer
    participant App as Mobile App (iOS / Android)
    participant Magnes as Magnes SDK
    participant Risk as PayPal Risk Services
    participant BFF as Merchant BFF
    participant PayPal as PayPal APIs

    App->>Magnes: setUp() at app launch
    App->>Magnes: collectAndSubmit()
    Magnes->>Risk: Sends device payload + PayPal-Client-Metadata-Id
    Magnes-->>App: MagnesResult { paypalClientMetaDataId }
    Buyer->>App: Tap on "Save PayPal account"
    App->>BFF: POST /api/vault/setup-token { cmid: paypalClientMetaDataId }
    BFF->>PayPal: POST /v3/vault/setup-tokens
    PayPal-->>BFF: SETUP_TOKEN
    BFF-->>App: { vaultSetupToken }
    App->>PayPal: Opens WebView / SFSafariViewController with the Setup Token authorization URL
    PayPal-->>Buyer: Hosted authorization UI
    Buyer->>PayPal: Approves
    PayPal-->>App: Returns with approved vaultSetupToken
    App->>BFF: POST /api/vault/payment-token { vaultSetupToken, cmid }
    BFF->>PayPal: POST /v3/vault/payment-tokens
    PayPal-->>BFF: PAYMENT_METHOD_TOKEN
    BFF-->>App: { paymentToken, customer, paymentSource }
    App->>App: Optimistic render of the just-saved token
```

### 6.6 Backend-for-Frontend pattern

The BFF implements the **Backend-for-Frontend** pattern over PayPal's REST APIs. Its `/api/*` endpoints are not a generic API; they exist for the specific needs of web and mobile checkout, and they custody secrets, idempotency, and correlation headers that the client must not handle. Practical consequences:

- The client (web or mobile) does not know that `api-m.paypal.com` exists. It knows only the `/api/*` routes of its own backend.
- The BFF does not expose a generalized PayPal API. Each endpoint maps to a business operation.
- Credential rotation and environment switching (Sandbox ↔ Live) are transparent to the client: only the BFF's environment variables change (and, on mobile, Magnes's `Environment`).

---

## 7. Flow Classification: Buyer Present and Buyer Not Present

| Dimension | BP web | BP mobile (iOS / Android) | Buyer Not Present (BNP) |
| :--- | :--- | :--- | :--- |
| **Buyer state** | Active in the merchant's browser, authenticated in their session. | Active in the merchant's app, authenticated. | Absent; the charge is triggered by a server-side engine. |
| **Typical use case** | Quick web purchase with a tokenized PayPal account. | Quick mobile-app purchase with a tokenized PayPal account. | Subscription, periodic renewal, scheduled charge, retry of a failed charge. |
| **Tokenization** | The buyer authorizes the save in an interactive web session. | The buyer authorizes the save in an interactive mobile session via WebView / SFSafariViewController / Chrome Custom Tab. | No tokenization during the charge; a previously authorized Payment Token is reused. |
| **CMID generation** | Web frontend, once when initializing checkout. | Magnes (mobile), when running `collectAndSubmit`. | BFF / BNP engine, once per scheduled charge. |
| **Risk telemetry on the client** | **Fraudnet** lazy load before the token charge. | **Magnes** initialized at launch and run before each transaction. | Not applicable (no active buyer client). |
| **STC** | **Yes, mandatory** before Create Order. | **Yes, mandatory** before Create Order. | **Yes, mandatory** before the server-to-server Create Order. |
| **MSI financing** | Applies if the buyer selects a term. | Applies if the buyer selects a term. | Not applicable (requires interactive selection). |
| **Token auto-delete** | Applies if the charge fails on a token-attributable signal (Appendix B). | Applies likewise. | Applies likewise; additionally triggers buyer communication for re-authorization. |
| **Buyer communication on failure** | UI shows the error and guides re-linking the account. | App shows the error with a re-link CTA; optional push notification. | Transactional email + subscription-status update + charge pause until re-authorization. |

---

## 8. Functional Requirements

| ID | Requirement | Priority |
| :--- | :--- | :--- |
| **RF-VLT-01** | The client (web/mobile) must obtain the public configuration via `GET /api/config`. The response must not contain `client_secret`, `access_token`, or `merchant_id`. | Mandatory |
| **RF-VLT-02** | The BFF must issue an ephemeral `client_token` associated with `target_customer_id` via `POST /api/vault/client-token` for web clients. Mobile does not require a `client_token` (it does not initialize the web SDK v6). | Mandatory |
| **RF-VLT-03** | The web frontend must initialize the SDK v6 with `paypal.createInstance({ clientToken, components: ['paypal-payments'], pageType: 'checkout', locale })`. | Mandatory (web) |
| **RF-VLT-04** | The web frontend must confirm PayPal eligibility via `findEligibleMethods({ currencyCode, paymentFlow: 'VAULT_WITHOUT_PAYMENT' })` and check `isEligible('paypal')` before rendering the button. | Mandatory (web) |
| **RF-VLT-05** | The BFF must create setup tokens via `POST /v3/vault/setup-tokens` with `customer.id`, `usage_type: MERCHANT`, `customer_type: CONSUMER`, and a `usage_pattern` appropriate to the use case. | Mandatory |
| **RF-VLT-06** | The web frontend must pass a Setup Token promise to `saveSession.start(options, promise)` **with no preceding `await`** inside the click handler, to preserve the browser's transient activation. | Mandatory (web) |
| **RF-VLT-07** | The BFF must exchange the approved Setup Token for a persistent `PAYMENT_METHOD_TOKEN` via `POST /v3/vault/payment-tokens`, with a unique `PayPal-Request-Id` per exchange. | Mandatory |
| **RF-VLT-08** | The client (web/mobile) must render only tokens with `payment_source.paypal`, discarding other source types from the listing. | Mandatory |
| **RF-VLT-09** | The BFF must expose `GET /api/vault/payment-tokens?customer_id=...` to look up active tokens and `DELETE /api/vault/payment-tokens/:id` to delete tokens individually. | Mandatory |
| **RF-VLT-10** | The token payment (BP web, BP mobile, and BNP) must create an Orders V2 order with `intent: CAPTURE` and `payment_source.token` of type `PAYMENT_METHOD_TOKEN`. | Mandatory |
| **RF-VLT-11** | The BFF must add the headers `PayPal-Client-Metadata-Id: {cmid}` and `PayPal-Request-Id: {createRequestId}` on order creation, and a distinct `PayPal-Request-Id: {captureRequestId}` on fallback captures. | Mandatory |
| **RF-VLT-12** | The web frontend must run Fraudnet lazily before the payment with a saved token, using the same CMID propagated to the BFF. | Mandatory (web) |
| **RF-VLT-13** | The iOS and Android mobile apps must initialize Magnes at launch (`setUp`) and run `collectAndSubmit` before each token transaction. The `PayPal-Client-Metadata-Id` returned by Magnes must be propagated to the BFF on every operation. | Mandatory (mobile) |
| **RF-VLT-14** | The BFF (BP) and the server-side engine (BNP) must invoke STC (`PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}`) **before every Create Order**. The merchant defines the blocking or non-blocking policy (§15). | Mandatory |
| **RF-VLT-15** | The system must support negative testing via the `PayPal-Mock-Response` header in Sandbox to simulate `INSTRUMENT_DECLINED`, `TRANSACTION_REFUSED`, and other scenarios. | Mandatory |
| **RF-VLT-16** | The token must be deleted automatically from the Vault and the local DB when PayPal returns decline or invalidity signals attributable to the instrument (Appendix B). | Mandatory |
| **RF-VLT-17** | The BFF must expose `POST /api/refunds` for server-side refunds, with a unique `PayPal-Request-Id: {refundRequestId}` per refund, validation against the capture's status, and support for cumulative partial refunds. | Mandatory |
| **RF-VLT-18** | The BNP engine must pause a subscription's scheduled charges when the associated token is auto-deleted, and trigger a buyer re-authorization process. | Mandatory |
| **RF-VLT-19** | The BFF must look up eligible MSI financing options via `POST /api/financing-options` when the buyer is present and selects a token in BP (web or mobile). If PayPal returns options with term > 1, the client must offer them. | Recommended |
| **RF-VLT-20** | The system must run a daily cron routine that deletes tokens from the Vault and the local DB when they record no successful transaction in the last 60 days. | Recommended |
| **RF-VLT-21** | The merchant must have an administrative tool to bulk-revoke all active tokens if a mass compromise of the buyer-account portal is detected. | Recommended |
| **RF-VLT-22** | The client (web/mobile) must degrade gracefully when PayPal is not eligible: hide the button and show an actionable message to the buyer. | Mandatory |
| **RF-VLT-23** | The system must persist, in the merchant's backoffice, the relationship between `customer_id`, `payment_token_id`, `order_id`, `capture_id`, `refund_id`, CMID, `createRequestId`, `captureRequestId`, and `refundRequestId` for audit and reconciliation. | Mandatory |
| **RF-VLT-24** | The mobile apps must add the permissions and frameworks required by Magnes (Android: manifest permissions; iOS: frameworks such as `Security.framework`, `CFNetwork.framework`, etc.) per §14. | Mandatory (mobile) |

---

## 9. Non-Functional Requirements

| ID | Category | Requirement | SLO / Metric |
| :--- | :--- | :--- | :--- |
| **NFR-VLT-01** | Security — Data isolation (PCI DSS SAQ A) | The merchant does not process, transmit, or store the buyer's financial data at any point in the flow on any surface (web, mobile, server). The architecture keeps the merchant eligible for **PCI DSS SAQ A**. | 0 incidents / quarter; SAQ A scope confirmed with QSA / acquirer. |
| **NFR-VLT-02** | Security — Secrets | `client_secret`, `merchant_id`, and `access_token` must not be transmitted to the client (web or mobile), stored in version-controlled source code, or appear in logs. | 0 exposure incidents / quarter. |
| **NFR-VLT-03** | Security — Transport | All communications (web ↔ BFF, mobile ↔ BFF, BFF ↔ PayPal, Mobile ↔ PayPal Risk via Magnes) must use TLS 1.2 or higher. HSTS enabled in production. | TLS ≥ 1.2 on 100% of connections. |
| **NFR-VLT-04** | Security — CSP (web) | The website must declare a Content Security Policy that explicitly lists: `www.paypal.com`, `www.sandbox.paypal.com`, `www.paypalobjects.com`, `c.paypal.com`, `api-m.paypal.com`, and the Sandbox equivalents. | 0 CSP violations in the console in production. |
| **NFR-VLT-05** | Security — App Transport Security (iOS) | iOS apps must comply with ATS by default; HTTPS connections mandatory in production. | ATS enabled with no insecure exceptions. |
| **NFR-VLT-06** | Availability | An STC outage must not interrupt the payment flow in best-effort mode. In blocking mode, it must trigger exponential retry capped at 3 attempts. | BFF availability: 99.9%. |
| **NFR-VLT-07** | Idempotency | `PayPal-Request-Id` keys **independent per operation**: `createRequestId`, `captureRequestId`, `refundRequestId`, `setupTokenRequestId`, `paymentTokenRequestId`. | 0 duplicates / quarter. |
| **NFR-VLT-08** | Latency (p95) | OAuth ≤ 400 ms · client-token ≤ 600 ms · setup-token ≤ 800 ms · payment-token exchange ≤ 800 ms · create order ≤ 1500 ms · capture fallback ≤ 1200 ms · refund ≤ 1500 ms. | p95 within SLO over 5-minute windows. |
| **NFR-VLT-09** | Concurrency | The BFF must support the declared transaction peak (typically 50–500 RPS per instance) without p95 degradation. | Sustained peak RPS without degradation. |
| **NFR-VLT-10** | Traceability | Every operation must log `customer_id`, `payment_token_id`, `order_id`, `capture_id`, CMID, `PayPal-Request-Id`, endpoint, method, and status. Secrets masked. | 100% of operations logged. |
| **NFR-VLT-11** | Auditability | Every transaction must be reconstructable from Setup Token to refund (if any), correlating web or mobile origin via the CMID. | E2E reconstruction in < 5 min for transactions in the last 12 months. |
| **NFR-VLT-12** | Traceability — Masking | The logging wrapper must mask by default `Authorization`, `access_token`, `client_secret`, `client_token`, `nonce`, `app_id`, and sensitive fields. | 0 secrets in logs in monthly manual audit. |
| **NFR-VLT-13** | Environment isolation | Sandbox and Live must use separate credentials, API base, SDK URL, `merchant_id`, Magnes `Environment`, and databases. | 0 Sandbox/Live crossovers in production. |
| **NFR-VLT-14** | Internationalization | Web SDK initialized with a BCP-47 `locale`; mobile apps show text in the user's language; errors translated. | Support for the declared markets. |
| **NFR-VLT-15** | Accessibility (web) | Buttons that activate sessions meet WCAG 2.1 AA: visible focus, accessible labels, contrast ≥ 4.5:1, touch target ≥ 44×44 px. | WCAG AA audit passed. |
| **NFR-VLT-16** | Accessibility (mobile) | Native buttons meet the accessibility guidelines of iOS (Human Interface Guidelines) and Android (Material Design Accessibility): VoiceOver, TalkBack, contrast, touch size. | Mobile accessibility audit passed. |
| **NFR-VLT-17** | Scalability — OAuth | The BFF caches the `access_token` up to 90% of `expires_in` and refreshes proactively. | Calls to `/v1/oauth2/token` ≤ 1 every 30 min per instance. |
| **NFR-VLT-18** | Web compatibility | Support: the latest 2 versions of Chrome, Firefox, Safari, and Edge. | Validated in the QA matrix. |
| **NFR-VLT-19** | Mobile compatibility | iOS: support for the two most recent major versions. Android: support for the two most recent major versions. Magnes supports the versions declared in its official release notes. | Validated on representative physical devices. |
| **NFR-VLT-20** | Transient activation preservation (web) | The web click handler must not contain `await` before `saveSession.start(...)`. | 0 popup-blocked incidents in production. |
| **NFR-VLT-21** | Token lifecycle — Cleanup | Daily purge cron for tokens inactive > 60 days with an audit log. | Daily cron with ≥ 99% success / month. |
| **NFR-VLT-22** | Token lifecycle — Mass revocation | The merchant must be able to bulk-revoke 100% of active tokens in < 15 minutes during an incident. | RTO ≤ 15 min validated in a semi-annual drill. |
| **NFR-VLT-23** | Resilience to transient errors | `5xx` and network errors are retried with exponential backoff (3 attempts, max 8s) reusing the same `PayPal-Request-Id` key. | Post-retry success rate ≥ 99%. |
| **NFR-VLT-24** | Magnes — Data collection | Magnes only collects data when running `setUp`, `collect`, and `collectAndSubmit`. It performs no passive background collection. | Privacy audit passed. |
| **NFR-VLT-25** | Magnes — Minimal permissions | The mobile app declares only the permissions required by Magnes for risk-telemetry collection (all optional on Android except INTERNET). | Permissions justified and documented in the privacy notice. |

---

## 10. Prerequisites and Environment Configuration

### 10.1 Required commercial enablements

| Capability | Applies to |
| :--- | :--- |
| **PayPal Vaulting V3** | PayPal-account tokenization (Setup Tokens and Payment Tokens). |
| **Orders V2 with `payment_source.token`** | Charging with a persistent token. |
| **Set Transaction Context (STC)** | Access to the `/v1/risk/transaction-contexts` endpoint with the merchant's `merchant_id`. |
| **Refunds API** | Server-side refunds. |
| **Calculated Financing Options (MSI)** | Only if the merchant offers months without interest; market-dependent. |
| **Fraudnet active for the `merchant_id`** | Risk telemetry in BP web. |
| **Magnes (program access)** | Risk telemetry in BP mobile (iOS / Android). Limited-release program; coordinate access with the PayPal Integration Engineer. |

> **MANDATORY**: Vaulting V3, STC, and Magnes require prior coordination with the Integration Engineer assigned by PayPal. They are not self-service capabilities.

### 10.2 BFF environment variables

| Variable | Origin | Visibility | Use |
| :--- | :--- | :--- | :--- |
| `PAYPAL_CLIENT_ID` | Developer Dashboard → merchant app. | Public | Exposed to the client via `GET /api/config`. |
| `PAYPAL_CLIENT_SECRET` | Developer Dashboard → merchant app. | **Secret — BFF only, secrets manager** | Authorization Basic on `/v1/oauth2/token`. |
| `PAYPAL_MERCHANT_ID` | Merchant account profile at PayPal. | Private — BFF only | STC URL and Fraudnet configuration. |
| `PAYPAL_API_BASE` | Sandbox or Live. | Public | REST API base URL. Sandbox: `https://api-m.sandbox.paypal.com`. Live: `https://api-m.paypal.com`. |
| `PAYPAL_SDK_URL` | Sandbox or Live. | Public | Web SDK script URL. Sandbox: `https://www.sandbox.paypal.com/web-sdk/v6/core`. Live: `https://www.paypal.com/web-sdk/v6/core`. |
| `PAYPAL_FRAUDNET_SRC` | Constant. | Public | `https://c.paypal.com/da/r/fb.js`. |
| `OAUTH_TOKEN_CACHE_TTL_RATIO` | Constant. | Private | Fraction of `expires_in` to use as TTL (recommended: 0.9). |
| `STC_MODE` | `BEST_EFFORT` or `BLOCKING`. | Private | STC policy: degrade checkout or block on failure (§15.2). |
| `TOKEN_CLEANUP_DAYS` | Integer. | Private | Cleanup cron threshold (recommended: 60). |

> **MANDATORY**: `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, `PAYPAL_API_BASE`, `PAYPAL_SDK_URL`, and `PAYPAL_MERCHANT_ID` must all belong to **the same environment**. A mix produces `401 Unauthorized` on the first OAuth call or opaque errors during SDK initialization.

### 10.3 Mobile-app configuration

| Platform | Parameter | Value |
| :--- | :--- | :--- |
| **iOS** | Magnes `Environment` | `Environment.LIVE` in production · `Environment.SANDBOX` in pre-Live testing |
| **iOS** | Required frameworks | `Security.framework`, `CFNetwork.framework`, `SystemConfiguration.framework`, `MessageUI.framework`, `CoreLocation.framework`, `Foundation.framework`, `CommonCrypto.framework`, `UIKit.framework`, `PPRiskMagnes.framework` |
| **iOS** | `setOptionalAppGuid` | Unique identifier of the merchant app (≤ 36 characters). If omitted, Magnes generates it. |
| **iOS** | `magnesSource` | `MagnesSource.DEFAULT` (recommended for direct integration with PayPal). |
| **Android** | `MagnesEnvironment` | `Environment.LIVE` or `Environment.SANDBOX` |
| **Android** | Manifest permissions | `INTERNET` (mandatory), `ACCESS_COARSE_LOCATION`, `ACCESS_FINE_LOCATION`, `ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE`, `GET_ACCOUNTS`, `READ_PHONE_STATE`, `READ_GSERVICES` (all optional per the merchant's policy). |
| **Android** | `setAppGuid` | Unique identifier of the merchant app (≤ 36 characters). |
| **Android** | `setMagnesSource` | `MagnesSource.DEFAULT`. |

### 10.4 Web environment requirements

- **TLS / HTTPS mandatory in production.** The SDK v6 does not operate over HTTP. HSTS recommended.
- **Content Security Policy (CSP)**: the site must allow at minimum:

```
script-src   'self' https://www.paypal.com https://www.paypalobjects.com https://c.paypal.com;
frame-src    https://www.paypal.com;
connect-src  'self' https://api-m.paypal.com;
img-src      'self' https://www.paypalobjects.com data:;
style-src    'self' https://www.paypalobjects.com 'unsafe-inline';
```

In Sandbox environments, add `https://www.sandbox.paypal.com` to `script-src`, `frame-src`, and `connect-src https://api-m.sandbox.paypal.com`.

- **Web Crypto API support** in the browser (`crypto.randomUUID()`). For legacy browsers, implement a fallback (§12.4).
- **Pop-up support for the merchant's domain.** The activation pattern based on *transient activation* (§18) is designed so the browser allows the pop-up without user configuration.

### 10.5 Public configuration endpoint

```http
GET /api/config
→ 200 OK
{
  "clientId":   "<PAYPAL_CLIENT_ID>",
  "sdkUrl":     "<PAYPAL_SDK_URL>",
  "apiBase":    "<PAYPAL_API_BASE>",
  "customerId": "<customer_id_from_session>",
  "currency":   "<currency_code_from_cart>",
  "locale":     "<locale_BCP-47>"
}
```

> **WARNING**: This endpoint must **never** return `client_secret`, `access_token`, `merchant_id`, or buyer PII beyond the opaque `customer_id`.

### 10.6 Buyer identifier (`customer_id`)

- **Origin**: the merchant's authenticated session.
- **Stability**: must remain stable throughout the buyer's lifecycle.
- **Format**: opaque alphanumeric; PayPal respects it verbatim.
- **Privacy**: must not contain email, name, or identifiable data; use a hash or internal identifier.

---
# Part III — Detailed Design

> **NOTE — Endpoints in this part**: each operation's code blocks show the **PayPal REST contract** (endpoint, headers, and `snake_case` body) — that is the only fixed, merchant-facing contract. The BFF additionally exposes its own internal routes to the client to custody the `access_token`; their path and request shape are each merchant's choice and are **not** part of the contract. Those internal routes are cataloged, illustratively, in §25.

## 11. OAuth2 Authentication and Client Token Issuance

The BFF is the only component authorized to speak OAuth2 with PayPal. This integration uses **two derivatives** of the same `client_credentials` grant:

1. **`access_token` Bearer** — for all server-to-server calls (Vaulting V3, Orders V2, STC, Refunds, financing).
2. **`client_token`** — to initialize the web SDK v6 in the browser, bound to the merchant's buyer. **Web only**; mobile apps require no `client_token` because they do not load the web SDK v6.

> **MANDATORY**: This solution **does not require an `id_token`**. The SDK v6 is initialized exclusively with the `client_token`.

### 11.1 Bearer Access Token (server-to-server use)

```http
POST {PAYPAL_API_BASE}/v1/oauth2/token
Authorization: Basic base64(CLIENT_ID:CLIENT_SECRET)
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials
```

Response:

```json
{
  "access_token": "<ACCESS_TOKEN>",
  "expires_in":   32400,
  "token_type":   "Bearer",
  "app_id":       "<APP_ID>",
  "scope":        "https://api.paypal.com/v1/payments/.* https://api.paypal.com/v3/vault/.* ..."
}
```

The returned `scope` must include, at minimum, the Vaulting V3, Orders V2, Refunds, and STC resources.

### 11.2 Client Token for the web SDK v6

```http
POST {PAYPAL_API_BASE}/v1/oauth2/token
Authorization: Basic base64(CLIENT_ID:CLIENT_SECRET)
Content-Type: application/x-www-form-urlencoded

grant_type=client_credentials&response_type=client_token&target_customer_id={customer_id}
```

The BFF returns the resulting `access_token` (used as the `clientToken`) to the web frontend, along with the session `customer_id`. The internal route that exposes it is the merchant's choice (cataloged in §25); what is fixed is the OAuth call above.

### 11.3 access_token caching

| Practice | Rationale |
| :--- | :--- |
| Cache the Bearer `access_token` in the BFF process memory up to **90% of `expires_in`** and refresh proactively. | Avoids unnecessary calls to `/v1/oauth2/token` and reduces latency on the critical path. |
| **Do not** persist the `access_token` to disk, database, or logs. | A token with transactional power; its exposure compromises the account. |
| Refresh immediately on a `401` from any call and retry **once**. | Covers a token revoked by credential rotation. |
| Invalidate the cache on manual `CLIENT_SECRET` rotation. | A rotation leaves the cached token invalid. |
| **Do not cache the `client_token`** across buyers. | Each buyer gets their own, tied to `target_customer_id`. |

### 11.4 Reference helper: `getAccessToken()`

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

### 11.5 Reference helper: `getClientToken(customerId)`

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

### 11.6 No exposure to the client

The Bearer `access_token` is **never** returned to the client (web or mobile). All `/api/*` routes of the BFF use `getAccessToken()` internally and return only the masked business response.

> **WARNING**: Any endpoint that leaks the `access_token` to the client lets an attacker operate the merchant's PayPal account. Automated tests must validate that no `/api/*` response JSON contains the `access_token` key or patterns compatible with a Bearer token.

---

## 12. Client Metadata ID (CMID) Generation

The CMID is the first piece of data materialized when initializing checkout (BP web), when running `collectAndSubmit` in Magnes (BP mobile), or when triggering a scheduled charge (BNP). It is an alphanumeric identifier of up to 32 characters with no hyphens that correlates Fraudnet, Magnes, STC, Create Order, and Capture Order.

### 12.1 CMID origin by surface

| Surface | CMID origin |
| :--- | :--- |
| **BP web** | Generated by the web frontend via `crypto.randomUUID().replace(/-/g, '')`. Propagated to the BFF in the body of each request. |
| **BP mobile (iOS / Android)** | Generated or accepted by Magnes in `collectAndSubmit`. The app receives the value in `MagnesResult.getPaypalClientMetaDataId()` and propagates it to the BFF. |
| **BNP server-to-server** | Generated by the BFF / server-side BNP engine when starting a scheduled charge. |

### 12.2 Lifecycle rules

| Rule | Detail |
| :--- | :--- |
| **Unique per checkout session (BP web)** | Generated once when initializing the page and kept for the entire session. |
| **Unique per transaction session (BP mobile)** | Magnes generates or accepts a CMID; it is reused for STC, Create, and Capture of that transaction. |
| **Unique per scheduled charge (BNP)** | The server-side engine generates a new CMID per charge attempt. |
| **Persistent across retries of the same request** | If a Create Order fails on timeout and is retried, the CMID is the same. |
| **Regenerated after a completed or cancelled transaction** | A new payment intent generates a new CMID. |
| **Propagated to the BFF on every operation** | The client hands the CMID to the BFF in the body or header; the BFF forwards it as `PayPal-Client-Metadata-Id` to PayPal. |
| **Never reused across buyers or distinct sessions** | Its uniqueness is the correlation contract with PayPal Risk. |

### 12.3 CMID use by layer

| Layer | Use |
| :--- | :--- |
| **Fraudnet (web)** | Field `f` of the config JSON script. |
| **Magnes (mobile)** | Returned by `MagnesResult.getPaypalClientMetaDataId()`; it is also acceptable to pass it to Magnes as an argument. |
| **STC** | Path param in `PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}`. |
| **Orders V2 — Create** | Header `PayPal-Client-Metadata-Id`. |
| **Orders V2 — Capture** | Header `PayPal-Client-Metadata-Id` (same CMID as in Create). |
| **Logs** | Correlation field for payment and risk events across all surfaces. |

### 12.4 Web reference helper: `generateCMID()`

```javascript
function generateCMID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, ''); // 32 hex characters
  }
  // Fallback for legacy browsers
  return 'xxxxxxxxxxxx4xxxyxxxxxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}
```

### 12.5 Mandatory validation in the BFF

```javascript
function isValidCMID(cmid) {
  return typeof cmid === 'string'
      && cmid.length >= 1
      && cmid.length <= 32
      && /^[0-9a-zA-Z]+$/.test(cmid);
}
```

The BFF must apply this validation to the CMID received from the client or the BNP engine before propagating it as an HTTP header to PayPal. A malformed CMID must be rejected with `400 Bad Request` and the error code `INVALID_CMID`:

```json
{ "code": "INVALID_CMID", "details": "CMID must be 1–32 alphanumeric characters with no separators." }
```

---

## 13. Fraudnet — Risk Telemetry in Buyer Present (web)

Fraudnet collects browser, network, and buyer-behavior signals and correlates them with the transaction via the CMID. **It applies only in BP web when the buyer is about to pay with a saved token.** It is not loaded during the initial tokenization (the SDK handles authorization in its hosted UI) nor in BNP. **In BP mobile, Magnes is used instead of Fraudnet (§14).**

### 13.1 Load policy

- **Lazy load**: load Fraudnet only when starting the token payment, not on page load.
- **Idempotent by CMID**: if the current CMID already has Fraudnet loaded, reuse the script.
- **If the CMID changes**: remove the previous scripts and inject new ones with the updated CMID.
- **Do not block the payment flow** waiting for script events.
- **Graceful fallback**: if Fraudnet does not load (script blocker, network error), the charge continues; PayPal Risk will evaluate with fewer signals.

### 13.2 HTML configuration

```html
<script type="application/json"
        id="paypal-fraudnet-config"
        fncls="fnparams-dede7cc5-15fd-4c75-a9f4-36c430ee3a99">
{
  "f": "<SESSION_ALPHANUMERIC_CMID>",
  "s": "<MERCHANT_SHORT_NAME>_<MERCHANT_ID>_VAULT",
  "sandbox": <true_if_sandbox_env>
}
</script>
<script id="paypal-fraudnet-lib"
        src="https://c.paypal.com/da/r/fb.js"
        async></script>
```

The value of field `s` must follow the convention `<MERCHANT_SHORT_NAME>_<MERCHANT_ID>_<PRODUCT>`. For this integration, the product is `VAULT`.

### 13.3 Reference helper: `loadFraudnet(cmid, merchantId, env)`

```javascript
let fraudnetCurrentCmid = null;

function loadFraudnet(cmid, merchantId, env) {
  if (fraudnetCurrentCmid === cmid) return; // idempotent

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
## 14. Magnes — Risk Telemetry in Mobile Applications

Magnes is PayPal's native library for iOS and Android that collects mobile-device telemetry and sends it directly to PayPal Risk Services. It is the mobile equivalent of Fraudnet on web. It generates or accepts the `PayPal-Client-Metadata-Id` that is propagated to the backend and, as an HTTP header, to Orders V2.

> **NOTE**: Magnes only collects data when its `setUp`, `collect`, or `collectAndSubmit` methods are explicitly invoked. **It performs no passive background collection.**

### 14.1 Magnes flow model

1. The mobile app adds the required permissions / frameworks.
2. The app initializes Magnes (`setUp`) at launch.
3. Before each transaction, the app calls `collectAndSubmit` (simple or advanced).
4. Magnes generates (or accepts) a 32-character `PayPal-Client-Metadata-Id`, collects the device payload, and sends it asynchronously to PayPal Risk Services.
5. The app receives the `MagnesResult` with the `PayPal-Client-Metadata-Id`.
6. The app sends the transaction to the BFF, including the `PayPal-Client-Metadata-Id`.
7. The BFF includes it in the `PayPal-Client-Metadata-Id` header when invoking Orders V2 and STC.

> **IMPORTANT**: Magnes **makes no payment or risk decisions**. It only provides data to PayPal's risk engine.

### 14.2 Downloading the official artifacts

The merchant must download the Magnes libraries from the following official PayPal resources. These pages contain the current release notes, the binaries or packages for integration, and the supported versions:

| Platform | Release notes and download URL |
| :--- | :--- |
| **Android** | <https://developer.paypal.com/limited-release/magnes/release-notes/android> |
| **iOS** | <https://developer.paypal.com/limited-release/magnes/release-notes/ios> |

> **MANDATORY**: Always use the most recent version declared in the official release notes. PayPal publishes security fixes and telemetry improvements regularly. Pin the version in the merchant's dependency manager (Gradle, CocoaPods, Swift Package Manager, as applicable) and plan semi-annual reviews.

### 14.3 Android integration

#### 14.3.1 Manifest permissions

Before initializing Magnes, add to `AndroidManifest.xml` (all optional except `INTERNET`; each merchant decides which to enable per its privacy policy):

```xml
<manifest>
  <uses-permission android:name="android.permission.INTERNET" />
  <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
  <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
  <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
  <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />
  <uses-permission android:name="android.permission.GET_ACCOUNTS" />
  <uses-permission android:name="android.permission.READ_PHONE_STATE" />
  <!-- For reading the GSF ID (Google Services Framework) -->
  <uses-permission
      android:name="com.google.android.providers.gsf.permission.READ_GSERVICES" />
</manifest>
```

#### 14.3.2 Simple setup

The core class of Magnes Android is `lib.android.paypal.com.magnessdk.MagnesSDK`. `setUp` must be invoked **only once per singleton lifecycle** (ideally at app launch, in `Application.onCreate()`).

```java
MagnesSettings magnesSettings = new MagnesSettings.Builder(context).build();
MagnesSDK.getInstance().setUp(magnesSettings);
```

#### 14.3.3 Advanced setup

```java
MagnesSettings magnesSettings = new MagnesSettings.Builder(context)
    .setAppGuid("<MERCHANT_APP_GUID>")              // optional, ≤ 36 characters
    .setMagnesEnvironment(Environment.LIVE)         // or Environment.SANDBOX
    .setMagnesSource(MagnesSource.DEFAULT)
    .setNotificationToken("<OPTIONAL_FCM_TOKEN>")
    .disableRemoteConfig(false)
    .enableNetworkOnCallerThread(false)
    .build();

MagnesSDK.getInstance().setUp(magnesSettings);
```

| Parameter | Type | Description |
| :--- | :--- | :--- |
| `context` | `Context` | Application context. |
| `setAppGuid` | `String` (≤ 36) | Unique identifier of the merchant app. If omitted, Magnes generates it. Changes on reinstall. |
| `setMagnesEnvironment` | `enum Environment` | `Environment.LIVE` or `Environment.SANDBOX`. |
| `setMagnesSource` | `IntDef` | For this integration, use `MagnesSource.DEFAULT`. |
| `disableRemoteConfig` | `Boolean` | `false` (default) lets Magnes fetch its remote configuration. |
| `enableNetworkOnCallerThread` | `Boolean` | `false` (default). If `true` and the caller is the main thread, it throws `NetworkOnMainThreadException`. |

#### 14.3.4 Collect and Submit — simple

```java
MagnesResult magnesResult = MagnesSDK.getInstance()
    .collectAndSubmit(context);

String cmid             = magnesResult.getPaypalClientMetaDataId();
JSONObject deviceInfo   = magnesResult.getDeviceInfo();
```

#### 14.3.5 Collect and Submit — advanced

```java
HashMap<String, String> additionalData = new HashMap<>();
additionalData.put("vault_flow", "branded");
additionalData.put("cart_id", "<CART_ID>");

MagnesResult magnesResult = MagnesSDK.getInstance()
    .collectAndSubmit(context, "<OPTIONAL_CMID_PASSED_BY_MERCHANT>", additionalData);

String cmid           = magnesResult.getPaypalClientMetaDataId();
JSONObject deviceInfo = magnesResult.getDeviceInfo();
```

### 14.4 iOS integration (Swift)

#### 14.4.1 Required frameworks

Before initializing Magnes, mark the following frameworks as `required` in Build Phases → Link Binary With Libraries (some are auto-detected by Xcode 14+):

- `Security.framework`
- `CFNetwork.framework`
- `SystemConfiguration.framework`
- `MessageUI.framework`
- `CoreLocation.framework`
- `Foundation.framework`
- `CommonCrypto.framework`
- `UIKit.framework`
- `PPRiskMagnes.framework` (the Magnes library itself)

#### 14.4.2 Simple setup

`MagnesSDK` is the library's singleton. `setUp` must be invoked **only once per lifecycle** (ideally in `application(_:didFinishLaunchingWithOptions:)`).

```swift
let magnesSDK = MagnesSDK.shared()
magnesSDK.setUp()
```

#### 14.4.3 Advanced setup

```swift
let magnesSDK = MagnesSDK.shared()
magnesSDK.setUp(
    setEnviroment:                .LIVE,             // or .SANDBOX in QA builds (the SDK spells the label "Enviroment")
    setOptionalAppGuid:           "<MERCHANT_APP_GUID>",
    setOptionalAPNToken:          "<OPTIONAL_APNS_TOKEN>",
    disableRemoteConfiguration:   false,
    disableBeacon:                false,
    magnesSource:                 .DEFAULT
)
```

| Parameter | Type | Description |
| :--- | :--- | :--- |
| `setEnviroment` | `Environment` | `Environment.LIVE` or `Environment.SANDBOX`. |
| `setOptionalAppGuid` | `String` (≤ 36) | Unique identifier of the app. |
| `setOptionalAPNToken` | `String` | Optional APNS token. |
| `disableRemoteConfiguration` | `Bool` | `false` by default. |
| `disableBeacon` | `Bool` | `false` by default. Keep `false` unless PayPal indicates otherwise. |
| `magnesSource` | `MagnesSource` | Use `.DEFAULT` for this integration. |

#### 14.4.4 Collect and Submit — simple

```swift
let magnesResult: MagnesResult = MagnesSDK.shared().collectAndSubmit()
let cmid: String = magnesResult.getPayPalClientMetaDataId()
let deviceInfo   = magnesResult.getDeviceInfo()
```

#### 14.4.5 Collect and Submit — advanced

```swift
let additionalData: [String: String] = [
    "vault_flow": "branded",
    "cart_id":    "<CART_ID>"
]

let magnesResult: MagnesResult = MagnesSDK.shared().collectAndSubmit(
    withPayPalClientMetadataId: "<OPTIONAL_CMID>",
    withAdditionalData:         additionalData
)

let cmid       = magnesResult.getPayPalClientMetaDataId()
let deviceInfo = magnesResult.getDeviceInfo()
```

### 14.5 iOS integration (Objective-C)

#### 14.5.1 Import

```objc
#import <PPRiskMagnes/PPRiskMagnes-Swift.h>
```

#### 14.5.2 Advanced setup

```objc
MagnesSDK *magnesSDK = [MagnesSDK shared];
[magnesSDK setUpWithSetEnviroment:EnvironmentLIVE
              setOptionalAppGuid:@"<MERCHANT_APP_GUID>"
              setOptionalAPNToken:@"<OPTIONAL_APNS_TOKEN>"
              disableRemoteConfiguration:NO
              disableBeacon:NO
              magnesSource:MagnesSourceDEFAULT];
```

#### 14.5.3 Collect and Submit — advanced

```objc
NSDictionary *additionalData = @{
    @"vault_flow": @"branded",
    @"cart_id":    @"<CART_ID>"
};

MagnesResult *magnesResult =
    [[MagnesSDK shared]
       collectAndSubmitWithPayPalClientMetadataId:@"<OPTIONAL_CMID>"
       withAdditionalData:additionalData];

NSString *cmid              = [magnesResult getPayPalClientMetaDataId];
NSDictionary *deviceInfo    = [magnesResult getDeviceInfo];
```

### 14.6 Propagating the `PayPal-Client-Metadata-Id` to the BFF

After `collectAndSubmit`, the app sends the `cmid` to its BFF (along with the cart reference and the `createRequestId`) on every operation of the transaction, via whatever internal route the merchant defines (§25).

The BFF forwards the `cmid` as the HTTP header `PayPal-Client-Metadata-Id` to PayPal on:

- `PUT /v1/risk/transaction-contexts/{merchant_id}/{cmid}` — STC.
- `POST /v2/checkout/orders` — Create Order.
- `POST /v2/checkout/orders/{id}/capture` — Capture fallback (same CMID as in Create).

### 14.7 CMID regeneration policy on mobile

| Scenario | Action |
| :--- | :--- |
| New app open | Magnes runs `setUp` once per singleton lifecycle; it does not generate a CMID until `collectAndSubmit`. |
| Before a new transaction | Call `collectAndSubmit` → obtain a new CMID (or reuse one if the app passes it). |
| Retry of the same Create Order (timeout / 5xx) | Reuse the **same** CMID used in the original attempt; pass it to Magnes via `withPayPalClientMetadataId`. |
| New charge intent (different cart or new transaction) | Call `collectAndSubmit` without passing a CMID → Magnes generates a new one. |
| Buyer cancellation | Generate a new CMID on the next attempt. |

### 14.8 Privacy and collected data

- Magnes collects device data according to the permissions granted by the buyer (Android) or the enabled frameworks (iOS).
- The data is used exclusively for risk analysis and authentication. PayPal does not share this data with third parties for its own benefit.
- The merchant must declare the use of Magnes in its privacy notice and on the App Store / Play Store per Apple's and Google's current policies.
- For the complete list of collected fields, consult the official Magnes documentation at <https://developer.paypal.com/limited-release/magnes/reference/>.

---
## 15. Set Transaction Context (STC)

STC sends buyer and transaction context to PayPal Risk **before every Create Order**. PayPal correlates it with the transaction via the CMID (generated by the web client, by Magnes on mobile, or by the BFF/BNP engine). **It applies mandatorily in BP web, BP mobile, and BNP.**

### 15.1 Endpoint

```http
PUT {PAYPAL_API_BASE}/v1/risk/transaction-contexts/<MERCHANT_ID>/<CMID>
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json
```

### 15.2 Operational policy (best-effort vs blocking)

> **MANDATORY**: STC is **mandatory** in the contract with PayPal's risk engine: the merchant must invoke it on all transactions. The decision the merchant must make is **how to handle STC operational failures**, not whether to call it:

| Mode | Behavior on STC failure | When to use it |
| :--- | :--- | :--- |
| **`BEST_EFFORT`** (recommended for interactive checkout) | Log the failure; the charge continues with `Create Order` even if STC returned `5xx`, timed out, or had a network error. The STC ≠ 200 rate is monitored. | BP web or mobile where conversion is the priority. |
| **`BLOCKING`** (recommended for high-value BNP) | If STC fails, the system retries with exponential backoff (3 attempts, max 8s). If all three attempts fail, the charge is aborted and rescheduled. | BNP where losing STC signals significantly degrades the authorization rate. |

The merchant configures the mode in `STC_MODE` (§10.2). Both modes guarantee that STC is always invoked.

### 15.3 Payload — generic Retail set

```json
{
  "additional_data": [
    { "key": "sender_account_id",   "value": "<BUYER_ID_ON_THE_PLATFORM>" },
    { "key": "sender_first_name",   "value": "<FIRST_NAME>" },
    { "key": "sender_last_name",    "value": "<LAST_NAME>" },
    { "key": "sender_email",        "value": "<EMAIL>" },
    { "key": "sender_phone",        "value": "<PHONE_DIGITS_ONLY>" },
    { "key": "sender_country_code", "value": "<ISO_ALPHA2>" },
    { "key": "sender_create_date",  "value": "<ISO_8601_WITH_OFFSET>" },
    { "key": "highrisk_txn_flag",   "value": "0" },
    { "key": "vertical",            "value": "Retail" },
    { "key": "cd_string_one",       "value": "<CUSTOM_VALUE_1>" },
    { "key": "cd_string_two",       "value": "<CUSTOM_VALUE_2>" }
  ]
}
```

### 15.4 Field type validation

| Field | Type | Format | Example |
| :--- | :--- | :--- | :--- |
| `sender_account_id` | string | hex hash or opaque merchant identifier | `518ec6feed47eb04601be72bec147d96` |
| `sender_first_name`, `sender_last_name` | string | letters and spaces | `JOHN` / `DOE` |
| `sender_email` | string | RFC 5322 | `jdoe@example.com` |
| `sender_phone` | string | **digits only**, no `+`, spaces, or hyphens | `9511688216` |
| `sender_country_code` | string | ISO 3166-1 alpha-2 | `MX`, `US`, `BR` |
| `sender_create_date` | string | **ISO 8601 with timezone offset** | `2020-12-10T13:52:19-06:00` |
| `highrisk_txn_flag` | string | `"0"` or `"1"` | `"0"` |
| `vertical` | string | business vertical | `Retail`, `Travel`, `Gaming`, `Digital Goods` |

### 15.5 Variants by vertical (industry packs)

See Appendix C for the extended `additional_data` set recommended per vertical.

### 15.6 Reference helper: `callSTC(cmid, additionalData, mode)`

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

## 16. Loading the PayPal Web SDK v6

The SDK v6 is loaded from the per-environment configured URL, **with no configuration query parameters**.

```html
<script async src="https://www.sandbox.paypal.com/web-sdk/v6/core"></script>
```

Functional configuration is delivered exclusively in `paypal.createInstance(...)`, not in the script URL. The SDK v6 **does not accept `data-*` configuration attributes** or query strings.

### 16.1 Load rules

- Load the script **only once per page lifetime**.
- If switching environments (Sandbox ↔ Live), **reload the entire page**.
- Wait for the `<script>`'s `onload` before invoking `paypal.createInstance(...)`.
- If the script fails, show a degradation message and disable the payment buttons.

### 16.2 Reference helper: `loadSDK(url)`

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

## 17. SDK Initialization and Eligibility Discovery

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
  throw new Error('PayPal is not eligible for vaulting in this environment.');
}
```

### 17.1 `createInstance` parameters

| Parameter | Value / Type | Description |
| :--- | :--- | :--- |
| `clientToken` | string | Issued by `POST /api/vault/client-token` with `target_customer_id`. |
| `components` | array | For Vaulting Branded: `['paypal-payments']`. |
| `pageType` | `'checkout'` \| `'product-details'` \| `'cart'` \| `'mini-cart'` \| `'home'` | For this integration, use `'checkout'`. |
| `locale` | BCP-47 | `'es-MX'`, `'en-US'`, `'pt-BR'`, etc. Provided by `GET /api/config`. |

### 17.2 Semantics of the `commit` parameter

`commit` is passed to the session constructor (`createPayPalSavePaymentSession`):

| Value | Button text | When to use it |
| :--- | :--- | :--- |
| `commit: true` | `Pay Now` | When the transaction charges immediately. |
| `commit: false` | `Continue` | When the session saves the account without charging (standard Vaulting Branded). |
| Omitted | Equivalent to `commit: true` (SDK default). | Avoid omission: be explicit. |

> **MANDATORY**: For Vaulting Branded without an initial charge, use `commit: false`. Pass it inside the session constructor's options object.

### 17.3 Meaning of `paymentFlow`

| Value | Meaning |
| :--- | :--- |
| `'VAULT_WITHOUT_PAYMENT'` | The buyer saves their PayPal account without charging at that moment. **This SDD uses this value.** |
| `'VAULT_WITH_PAYMENT'` | The buyer saves their PayPal account and charges simultaneously (e.g. a subscription setup fee). Optional use case. |
| `'ONE_TIME_PAYMENT'` | One-time payment with no save. |

### 17.4 Creating the save session (`createPayPalSavePaymentSession`)

The SDK instance creates the save session **once during initialization** (before the click), registering the callbacks and `commit: false`. The resulting `saveSession` object exposes the `.start(...)` method that is invoked inside the click handler to preserve transient activation (§18).

```javascript
const saveSession = await sdkInstance.createPayPalSavePaymentSession({
  commit: false,                                   // "Continue" button (save without an initial charge)
  onApprove: async ({ vaultSetupToken }) => {
    // Exchange the approved Setup Token for a persistent Payment Token (POST /api/vault/payment-token)
    const { paymentToken } = await exchangeSetupToken(vaultSetupToken);
    renderSavedToken(paymentToken);
  },
  onCancel: () => { /* The buyer closed the hosted UI; do not delete the token (Appendix B.2) */ },
  onError:  (err) => console.error('[saveSession]', err)
});
```

### 17.5 Shape of the `saveSession.start` promise

The promise passed to `saveSession.start(options, promise)` must resolve to an object with `vaultSetupToken`:

```javascript
const setupTokenPromise = createVaultSetupToken().then((vaultSetupToken) => ({
  vaultSetupToken
}));
```

---

## 18. Session Activation Pattern (Transient Activation)

Browsers block pop-up windows if the opening does not occur as a direct consequence of the buyer's gesture. That is why `saveSession.start(...)` must run **inside the click handler with no preceding `await`**.

### 18.1 Correct pattern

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

### 18.2 Incorrect pattern (blocked pop-up)

```javascript
button.addEventListener('click', async () => {
  const vaultSetupToken = await createVaultSetupToken();   // ← consumes the activation
  await saveSession.start({ presentationMode: 'auto' }, { vaultSetupToken });
});
```

### 18.3 `presentationMode` values

| Value | Behavior |
| :--- | :--- |
| `'auto'` | The SDK decides the most suitable presentation per device and browser (recommended). |
| `'modal'` | Forces an in-page modal. |
| `'popup'` | Forces a pop-up. |

---
## 19. Tokenization with Vaulting V3

### 19.1 Setup Token creation

```http
POST {PAYPAL_API_BASE}/v3/vault/setup-tokens
Authorization: Bearer <ACCESS_TOKEN>
Content-Type: application/json
PayPal-Request-Id: <SETUP_TOKEN_REQUEST_ID>
```

Reference payload:

```json
{
  "customer": { "id": "<CUSTOMER_ID>" },
  "payment_source": {
    "paypal": {
      "description":                    "Vaulting Branded — save PayPal account",
      "usage_type":                     "MERCHANT",
      "customer_type":                  "CONSUMER",
      "usage_pattern":                  "IMMEDIATE",
      "permit_multiple_payment_tokens": true,
      "experience_context": {
        "brand_name":                 "<MERCHANT_NAME>",
        "locale":                     "<locale_BCP-47>",
        "shipping_preference":        "SET_PROVIDED_ADDRESS",
        "payment_method_preference":  "IMMEDIATE_PAYMENT_REQUIRED",
        "return_url":                 "https://<domain>/returnUrl",
        "cancel_url":                 "https://<domain>/cancelUrl"
      },
      "shipping": {
        "name":    { "full_name": "<FULL_NAME>" },
        "address": {
          "address_line_1": "<STREET_AND_NUMBER>",
          "admin_area_2":   "<CITY>",
          "admin_area_1":   "<STATE>",
          "postal_code":    "<POSTAL_CODE>",
          "country_code":   "<ISO_ALPHA2>"
        }
      }
    }
  }
}
```

### 19.2 Semantics of `usage_type`, `customer_type`, and `usage_pattern`

| Attribute | Value | Meaning | When to use it |
| :--- | :--- | :--- | :--- |
| `usage_type` | `MERCHANT` | Single-merchant integration. | Standard Vaulting Branded case. |
| `usage_type` | `PLATFORM` | Marketplace / aggregator integration. | Only if the merchant operates as a platform. |
| `customer_type` | `CONSUMER` | Individual-person buyer. | Standard B2C case. |
| `customer_type` | `BUSINESS` | Business buyer. | B2B; same technical flow. |
| `usage_pattern` | `IMMEDIATE` | Immediate charge after tokenization. | One-time purchase with save for the future. |
| `usage_pattern` | `DEFERRED` | Deferred charge without a recurring schedule. | Reservations, dropshipping, future fulfillment. |
| `usage_pattern` | `RECURRING_PREPAID` | Fixed-amount subscription. | Standard subscription. |
| `usage_pattern` | `RECURRING_POSTPAID` | Variable-amount, post-usage subscription. | Metered services. |
| `usage_pattern` | `THRESHOLD` | Charge on reaching a threshold. | Balance wallets, pay-per-use. |
| `usage_pattern` | `INSTALLMENTS` | Installment payments. | Applies with MSI. |

### 19.3 Operational rules

- **Do not send `PayPal-Client-Metadata-Id` to Vaulting V3.** The CMID is injected only on STC and Orders V2.
- **`PayPal-Request-Id` must be unique** per logical creation operation. Reuse it on a retry of the same Setup Token.
- **`brand_name`** is shown to the buyer in PayPal's hosted UI.

### 19.4 Exchange for a Payment Token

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
      "id":   "<APPROVED_SETUP_TOKEN>",
      "type": "SETUP_TOKEN"
    }
  }
}
```

Response:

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

## 20. Token Lookup and Deletion

### 20.1 Listing

```http
GET {PAYPAL_API_BASE}/v3/vault/payment-tokens?customer_id=<CUSTOMER_ID>
Authorization: Bearer <ACCESS_TOKEN>
```

Client rules (web/mobile):

- Render only tokens with `payment_source.paypal`.
- Keep just-exchanged tokens optimistically until the listing propagates.
- Filter out just-deleted tokens locally.

### 20.2 Deletion

```http
DELETE {PAYPAL_API_BASE}/v3/vault/payment-tokens/<PAYMENT_TOKEN_ID>
Authorization: Bearer <ACCESS_TOKEN>
```

PayPal responds `204 No Content` on successful deletion.

### 20.3 Defensive auto-delete

See Appendix B.

---

## 21. Financing for Buyer Present (MSI)

MSI financing (*Meses Sin Intereses* — months without interest) **applies only in Buyer Present** (web or mobile): it requires the buyer to be in the session, select a token, and choose the term interactively.

### 21.1 Eligible-options lookup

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

### 21.2 Response and filtering

```json
{
  "financing_options": [
    { "credit_financing": { "term": 1, "interval_duration": "P1M" }, "monthly_payment": { "value": "1500.00", "currency_code": "MXN" } },
    { "credit_financing": { "term": 3, "interval_duration": "P1M" }, "monthly_payment": { "value": "500.00",  "currency_code": "MXN" } },
    { "credit_financing": { "term": 6, "interval_duration": "P1M" }, "monthly_payment": { "value": "250.00",  "currency_code": "MXN" } }
  ]
}
```

Rules:

- Filter options with `term > 1` to present the MSI selector (term = 1 is a single payment).
- If there are no options with `term > 1`, offer single payment only.
- Show the `monthly_payment` computed by PayPal for each option.
- Persist the selected option until order creation.

### 21.3 Propagation to the order payload

When the buyer selects an option, the client includes the `fee_reference_id` and the term in the Create Order payload. PayPal returns the `fee_reference_id` in the financing response; it is mapped to the corresponding attribute of `payment_source.token.attributes.financing` according to the API version. Coordinate the exact structure accepted by the account with the Integration Engineer.

---

## 22. Order Creation and Capture with Per-Operation Idempotency

The main flow creates an Orders V2 order with `intent: CAPTURE` and `payment_source.token`. PayPal processes creation and capture in the same call when the token is valid (**single-step capture**).

### 22.1 Create Order — call to PayPal

```http
POST {PAYPAL_API_BASE}/v2/checkout/orders
Authorization:              Bearer <ACCESS_TOKEN>
Content-Type:               application/json
PayPal-Client-Metadata-Id:  <CMID>                  ← same CMID as in STC
PayPal-Request-Id:          <CREATE_REQUEST_ID>     ← idempotency, unique per Create
PayPal-Mock-Response:       {...}                   ← only in Sandbox negative testing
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
      "description": "Item bought at <MERCHANT_NAME>",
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

The BFF builds this body from the authenticated cart (BP) or the subscription engine (BNP) — never from raw client values. The buyer only hands its BFF a cart reference and the `cmid`; the name of that internal route and its request shape are the merchant's choice (§25).

### 22.3 Per-operation idempotency

| Operation | Recommended key | Reuse |
| :--- | :--- | :--- |
| `POST /v3/vault/setup-tokens` | `setupTokenRequestId` | Retries of the same setup. |
| `POST /v3/vault/payment-tokens` (exchange) | `paymentTokenRequestId` | Retries of the same exchange. |
| `POST /v2/checkout/orders` | `createRequestId` | Retries of the same Create. |
| `POST /v2/checkout/orders/{id}/capture` | `captureRequestId` | Retries of the same Capture. |
| `POST /v2/payments/captures/{id}/refund` | `refundRequestId` | Retries of the same Refund. |

> **MANDATORY**: Do not use the same UUID across distinct operations.

### 22.4 Reference helpers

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

### 22.5 Capture fallback

If an order is left in `APPROVED` state without a completed capture:

```http
POST {PAYPAL_API_BASE}/v2/checkout/orders/<ORDER_ID>/capture
Authorization:              Bearer <ACCESS_TOKEN>
Content-Type:               application/json
PayPal-Client-Metadata-Id:  <CMID>                  ← same CMID as in Create
PayPal-Request-Id:          <CAPTURE_REQUEST_ID>    ← different from createRequestId
```

Body: `{}` (empty).

### 22.6 Payload construction — integrity rules

- `breakdown.item_total + breakdown.shipping − breakdown.discount = amount.value` (mathematically exact, two decimals).
- `currency_code` must be identical in `amount` and in each `breakdown.*`.
- `invoice_id` must correspond to a valid merchant order (avoids IDOR).
- `custom_id` may be used for internal reconciliation.

---

## 23. Server-side Refunds

Refunds run **exclusively server-side**. The client must never specify arbitrary amounts.

### 23.1 Call to PayPal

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
  "note_to_payer": "Partial refund authorized by the merchant"
}
```

### 23.2 Refund types

| Type | Body | Behavior |
| :--- | :--- | :--- |
| **Full refund** | Omit `amount`. | PayPal refunds the full amount. |
| **Partial refund** | Include `amount`. | PayPal refunds the specified amount. |
| **Cumulative partial refunds** | Multiple calls, each with a distinct `refundRequestId`. | The cumulative sum may not exceed the original capture amount. |

### 23.3 Operational rules

- Validate `capture_id` against the backoffice before invoking PayPal.
- `PayPal-Request-Id` unique per refund attempt.
- Verify the capture's current `status` before refunding.
- Record a complete audit trail.
- Do not allow the client to specify arbitrary amounts without validation.
- Notify the buyer via a transactional email.

### 23.4 Common errors

| Code | Cause | Mitigation |
| :--- | :--- | :--- |
| `CAPTURE_FULLY_REFUNDED` | Capture already fully refunded. | Validate `status` before invoking. |
| `REFUND_AMOUNT_EXCEEDS_CAPTURE_AMOUNT` | Sum exceeds the capture. | Validate the cumulative sum server-side. |
| `REFUND_NOT_ALLOWED` | Capture not eligible (e.g. > 180 days). | Communicate to the buyer. |
| `INVALID_RESOURCE_ID` | `capture_id` malformed or nonexistent. | Validate against the backoffice. |

---
# Part IV — Integration and Operation

## 24. End-to-End Orchestration

> **NOTE**: In the flows below, the `/api/*` steps are the BFF's **internal routes** (illustrative; named by the merchant) and the `/v1/...`, `/v2/...`, `/v3/...` steps are the **fixed PayPal calls**.

### 24.1 Buyer Present web — checkout moments

**Moment 1 — Initialization**

```
1. Frontend: generateCMID() → cmid
2. Frontend: GET /api/config → { clientId, sdkUrl, customerId, currency, locale }
3. Frontend: POST /api/vault/client-token → { clientToken }
4. Frontend: loadSDK(sdkUrl) → window.paypal available
5. Frontend: paypal.createInstance({ clientToken, components: ['paypal-payments'], pageType: 'checkout', locale })
6. Frontend: sdkInstance.findEligibleMethods({ currencyCode, paymentFlow: 'VAULT_WITHOUT_PAYMENT' })
7. Frontend: if !isEligible('paypal') → degrade UX
```

**Moment 2 — Tokenization**

```
1. Buyer: clicks the "Save PayPal account" button
2. Frontend (in the click handler, with NO preceding await):
     const setupTokenPromise = POST /api/vault/setup-token
                                  .then(d => ({ vaultSetupToken: d.vaultSetupToken }));
     saveSession.start({ presentationMode: 'auto' }, setupTokenPromise);
3. PayPal hosted: buyer approves
4. Frontend: onApprove({ vaultSetupToken })
5. Frontend: POST /api/vault/payment-token { vaultSetupToken }
6. BFF: POST /v3/vault/payment-tokens → PAYMENT_METHOD_TOKEN
7. Frontend: optimistic render of the just-saved token
```

**Moment 3 — Token charge (one-click)**

```
1. Buyer: selects a saved token and the cart amount
2. Frontend: loadFraudnet(cmid, merchantId, env)
3. (Optional) Frontend: POST /api/financing-options → shows MSI selector
4. Frontend: createRequestId = uuid()
5. Frontend: POST /api/orders { cmid, requestId: createRequestId, payload }
6. BFF (strict order):
     a) Validate isValidCMID(cmid)
     b) callSTC(cmid, additionalData, STC_MODE)
     c) Build orderPayload from the authenticated cart
     d) POST /v2/checkout/orders + headers (PayPal-Client-Metadata-Id, PayPal-Request-Id)
     e) Persist { orderId, cartId, cmid, createRequestId }
     f) If PayPal returns a token-attributable signal → auto-delete (Appendix B)
     g) Respond to the frontend with the masked result
7. Frontend: if capture COMPLETED → show success; if error → guide re-linking
```

**Moment 4 — Capture fallback (rare case)**

```
If the order was left APPROVED without a COMPLETED capture:
1. Frontend: POST /api/orders/{orderId}/capture { cmid, captureRequestId: uuid() }
2. BFF: POST /v2/checkout/orders/{orderId}/capture + headers
        PayPal-Client-Metadata-Id: cmid           ← SAME cmid as in Create
        PayPal-Request-Id:         captureRequestId ← DIFFERENT from createRequestId
3. Persist captureRequestId alongside the order.
```

**Moment 5 — Enriched lookup and backoffice record**

```
1. Frontend (non-blocking): GET /api/orders/{orderId}
2. BFF: GET /v2/checkout/orders/{orderId}
3. Persist in the backoffice: order_id, capture_id, status, payment_source,
   invoice_id, custom_id, CMID, createRequestId, captureRequestId,
   payment_token_id, customer_id, timestamp.
```

### 24.2 Buyer Present mobile — checkout moments

**Moment 1 — Initialization (app launch)**

```
1. App: MagnesSDK.shared().setUp() | MagnesSDK.getInstance().setUp(magnesSettings)
2. App: GET /api/config → { customerId, currency, locale }
3. App: shows native UI with saved tokens (queries GET /api/vault/payment-tokens)
```

**Moment 2 — Tokenization**

```
1. Buyer: taps "Save PayPal account"
2. App: MagnesSDK.collectAndSubmit() → MagnesResult { paypalClientMetaDataId = cmid }
3. App: POST /api/vault/setup-token { cmid }
4. BFF: POST /v3/vault/setup-tokens → SETUP_TOKEN
5. App: open WebView / SFSafariViewController / Chrome Custom Tab with the hosted approval URL
6. PayPal hosted: buyer approves
7. App: return callback with the approved vaultSetupToken
8. App: POST /api/vault/payment-token { vaultSetupToken, cmid }
9. BFF: POST /v3/vault/payment-tokens → PAYMENT_METHOD_TOKEN
10. App: render the just-saved token
```

**Moment 3 — Token charge (one-click in the app)**

```
1. Buyer: taps "Pay with saved account"
2. App: MagnesSDK.collectAndSubmit(withPayPalClientMetadataId: cmid, ...) → re-sends telemetry with the same CMID
3. App: createRequestId = uuid()
4. App: POST /api/orders { cmid, requestId: createRequestId, payload }
5. BFF (strict order, identical to web):
     a) Validate isValidCMID(cmid)
     b) callSTC(cmid, additionalData, STC_MODE)
     c) Build orderPayload
     d) POST /v2/checkout/orders + headers
     e) If PayPal returns a token-attributable signal → auto-delete
     f) Respond to the app with the result
6. App: if COMPLETED → confirmation; if error → CTA to re-link
```

### 24.3 Buyer Not Present — scheduled charges

```mermaid
sequenceDiagram
    autonumber
    participant Engine as Server-side engine
    participant BFF as Merchant BFF
    participant PayPal as PayPal APIs
    participant Buyer as Buyer (notification)

    Engine->>Engine: Identifies an authorized scheduled charge (payment_token_id)
    Engine->>BFF: Requests charge { payment_token_id, amount, customerId, additionalData }
    BFF->>BFF: Generates CMID server-side, isValidCMID()
    BFF->>BFF: getOrCreateCreateRequestId(scheduledChargeId)
    BFF->>PayPal: PUT /v1/risk/transaction-contexts/{mid}/{cmid} (STC mandatory)
    PayPal-->>BFF: STC accepted or retry per STC_MODE
    BFF->>PayPal: POST /v2/checkout/orders + headers (CMID, createRequestId)
    PayPal-->>BFF: Charge result
    alt Capture COMPLETED
        BFF-->>Engine: Success; persist order_id, capture_id, refresh cycle
    else Token-attributable decline
        BFF->>PayPal: DELETE /v3/vault/payment-tokens/{id}  (auto-delete, Appendix B)
        BFF->>Engine: Failure; pause subscription
        Engine->>Buyer: Transactional email requesting re-authorization
    else Transient 5xx error
        BFF->>BFF: Exponential backoff (3 attempts, same createRequestId)
        BFF->>Engine: Reschedule retry if it persists
    end
```

### 24.4 Mnemonic rule — frequency of each component

| Component | Frequency |
| :--- | :--- |
| **CMID** | Once per checkout session (BP web), once per transaction session (BP mobile via Magnes), once per charge attempt (BNP). Reused across STC, Create, and Capture of the same attempt. |
| **`createInstance` + `findEligibleMethods`** (web) | Once per checkout session. |
| **`saveSession.start(...)`** (web) | Once per tokenization attempt, inside the click handler, with no preceding `await`. |
| **`MagnesSDK.setUp()`** (mobile) | Once per singleton lifecycle (ideally at app launch). |
| **`MagnesSDK.collectAndSubmit()`** (mobile) | Before each token transaction. |
| **STC server-side** | Before **every** Create Order. |
| **Fraudnet** (web) | Lazy, before the token charge. Idempotent by CMID. |
| **`createRequestId`** | One UUID per charge attempt. Reuse on retries of the same Create. |
| **`captureRequestId`** | One UUID per fallback-capture attempt. **Different** from `createRequestId`. |
| **`refundRequestId`** | One UUID per refund attempt. |
| **`setupTokenRequestId` / `paymentTokenRequestId`** | One UUID per tokenization attempt and per exchange attempt. |
| **`PayPal-Client-Metadata-Id`** | Same CMID across STC, Create, and Capture of the same attempt. |
| **`access_token` Bearer** | Cached up to 90% of `expires_in`. |
| **`client_token`** (web) | Issued per buyer; not shared; not cached. |

---

## 25. Recommended BFF Endpoint Catalog

> **NOTE**: These `/api/*` paths are **internal to the BFF, optional and illustrative**: each merchant chooses its own names and request shapes. What is fixed and mandatory is the PayPal REST contract in §§11–23. This table only suggests one way to organize the BFF.

| Endpoint | Method | Function | Idempotency |
| :--- | :---: | :--- | :--- |
| `/api/health` | GET | BFF health check. | N/A |
| `/api/config` | GET | Returns public configuration: `clientId`, `sdkUrl`, `apiBase`, `customerId`, `currency`, `locale`. | N/A |
| `/api/vault/client-token` | POST | Issues an ephemeral client token associated with `CUSTOMER_ID` (web only). | N/A |
| `/api/vault/setup-token` | POST | Creates a Vaulting V3 Setup Token. | `setupTokenRequestId` |
| `/api/vault/payment-token` | POST | Exchanges an approved Setup Token for a persistent Payment Token. | `paymentTokenRequestId` |
| `/api/vault/payment-tokens` | GET | Lists saved tokens by `customer_id`. | N/A (read) |
| `/api/vault/payment-tokens/:id` | DELETE | Deletes an individual saved token. | N/A (idempotent by nature) |
| `/api/vault/payment-tokens/bulk` | DELETE | Mass revocation. Restricted administrative access. | N/A |
| `/api/financing-options` | POST | Looks up eligible MSI options. | N/A (read) |
| `/api/orders` | POST | Creates an Orders V2 order and processes single-step capture. | `createRequestId` |
| `/api/orders/:id` | GET | Looks up order detail. | N/A (read) |
| `/api/orders/:id/capture` | POST | Capture fallback for `APPROVED` orders. | `captureRequestId` |
| `/api/refunds` | POST | Full or partial server-side refund. | `refundRequestId` |
| `/api/stc` | PUT | (Optional) STC proxy from the client. Recommended: invoke STC server-side inside `POST /api/orders`. | N/A |

---

## 26. Security and Compliance

### 26.1 Credential custody (NFR-VLT-02, NFR-VLT-12)

| Asset | Storage | Transmission |
| :--- | :--- | :--- |
| `PAYPAL_CLIENT_SECRET` | **Corporate secrets manager** (AWS Secrets Manager, GCP Secret Manager, HashiCorp Vault, Azure Key Vault, or equivalent). Never in source code. Never in unencrypted container images. | BFF only → `/v1/oauth2/token` encoded in `Authorization: Basic`. |
| `PAYPAL_MERCHANT_ID` | BFF environment variable or secrets manager. | BFF only → STC URL. |
| `access_token` | BFF process memory with TTL at 90% of `expires_in`. Never persisted. | BFF only → PayPal's REST APIs. |
| `client_token` (web) | BFF process memory during the response. Not cached across buyers. | BFF only → web frontend. |

### 26.2 Sensitive-data isolation (NFR-VLT-01)

- No buyer financial data enters the DOM, the backend, or the mobile-app storage. Authorization happens in PayPal's hosted UI (pop-up or WebView depending on the platform).
- The merchant works exclusively with opaque tokenized identifiers (`PAYMENT_METHOD_TOKEN`).
- Automated QA tests must validate (via web and mobile traffic inspection) that no merchant payload contains sensitive financial patterns.
- **PCI DSS SAQ A scope**: because payment-credential capture happens entirely on PayPal-hosted surfaces and the merchant handles only opaque tokens, this architecture is designed to keep the merchant at the **PCI DSS SAQ A** compliance level (the lowest). The merchant must confirm its specific SAQ level with its QSA or acquiring bank.

### 26.3 Transport (NFR-VLT-03)

- TLS 1.2 minimum in production; TLS 1.3 recommended.
- HSTS enabled (web): `Strict-Transport-Security: max-age=31536000; includeSubDomains; preload`.
- ATS enabled (iOS) with no insecure exceptions.
- Cert pinning recommended in mobile apps for BFF connections (configure carefully so as not to break rotations).

### 26.4 Web Content Security Policy (NFR-VLT-04)

```
script-src   'self' https://www.paypal.com https://www.paypalobjects.com https://c.paypal.com;
frame-src    https://www.paypal.com;
connect-src  'self' https://api-m.paypal.com;
img-src      'self' https://www.paypalobjects.com data:;
style-src    'self' https://www.paypalobjects.com 'unsafe-inline';
form-action  'self';
base-uri     'self';
```

In Sandbox, add `https://www.sandbox.paypal.com`.

### 26.5 Mobile permissions and configuration (NFR-VLT-25)

- **Android**: declare only the manifest permissions the merchant decides to enable for Magnes. `INTERNET` is mandatory. The rest are optional and must be justified in the app's privacy notice.
- **iOS**: declare the usages required by Magnes's frameworks (e.g. `NSLocationWhenInUseUsageDescription` if `CoreLocation` is used). Clear, justified description strings.
- Document in the app's privacy policy that Magnes is used for PayPal risk analysis.

### 26.6 Logging and sensitive-data handling (NFR-VLT-10, NFR-VLT-12)

**Allowed** in logs:

- `customer_id`, `payment_token_id`, `order_id`, `capture_id`, `refund_id`, CMID, `createRequestId`, `captureRequestId`, `refundRequestId`, `invoice_id`, `custom_id`.
- `status`, PayPal error code, validation messages.
- Endpoint, HTTP method, status code, latency.

**Prohibited** in logs:

- `access_token`, `client_secret`, `client_token`, the full `Authorization` header.
- `nonce`, `app_id`, or any unmasked secret.
- Full buyer PII. Mask to `j****@example.com`, `951****8216`.

> **MANDATORY**: A centralized logging wrapper that applies masking by default.

### 26.7 Input validation in the BFF

- **CMID**: alphanumeric, 1–32 characters, no separators (§12.5).
- **Amount, currency, breakdown**: consistent with the authenticated cart.
- **`invoice_id`**: corresponds to a valid order of the user in session (avoid IDOR).
- **`payment_token_id`**: belongs to the `customer_id` of the authenticated session.
- **`capture_id`** in refunds: exists in the backoffice and corresponds to this `customer_id`.

### 26.8 Credential rotation

- **`PAYPAL_CLIENT_SECRET`**: rotation coordinated with the PayPal Developer Dashboard. Invalidates the `access_token` cache; the BFF refreshes automatically on the first `401`. Tested in Sandbox at least once a year.
- **`PAYPAL_CLIENT_ID`**: rare changes; also update the value the frontend receives in `GET /api/config` and reload the page after the change.
- **`PAYPAL_MERCHANT_ID`**: exceptional changes; plan a mass re-authorization if it occurs.

### 26.9 Sandbox → Live promotion

| Point | Change |
| :--- | :--- |
| `PAYPAL_API_BASE` | `https://api-m.sandbox.paypal.com` → `https://api-m.paypal.com` |
| `PAYPAL_SDK_URL` | `https://www.sandbox.paypal.com/web-sdk/v6/core` → `https://www.paypal.com/web-sdk/v6/core` |
| `PAYPAL_CLIENT_ID` / `PAYPAL_CLIENT_SECRET` | Live credentials. |
| `PAYPAL_MERCHANT_ID` | Live Merchant ID. |
| **Magnes `Environment`** (iOS/Android) | `Environment.SANDBOX` → `Environment.LIVE` (production app build). |
| `experience_context.return_url` / `cancel_url` | Real production-domain URLs. |
| STC `additional_data` | Real authenticated-user data. |
| Web CSP | Remove Sandbox domains. |
| Enablements | Confirm Vaulting V3, STC, MSI, Refunds, and Magnes active in Live. |

> **MANDATORY**: The web SDK v6 registers *custom elements* on initialization; it is **not possible** to toggle Sandbox/Live without reloading the page. On mobile, Magnes's `Environment` is fixed at build time.

---
## 27. Operational Best Practices for Token Payments

### 27.1 Buyer Authentication

| Practice | Applies to | Description |
| :--- | :---: | :--- |
| **Strong passwords + Captcha** | Web / Mobile | Complex password policy (≥ 12 characters, mixed). Captcha on registration and login to mitigate credential stuffing and ATO. |
| **2FA / OTP** | Web / Mobile | OTP by SMS or email for sensitive operations: changing the payment method, deleting a token, high-value purchase, address change. On mobile, consider biometrics (Face ID, Touch ID, Android BiometricPrompt) in addition to OTP. |
| **Validation against password leaks** | Web / Mobile | Validate the buyer's credentials against public leak databases (HIBP / equivalents). Force a reset on a match. |
| **Lockout on failed attempts** | Web / Mobile | Temporary lockout after N failed attempts (5–10) with exponential backoff. |
| **Buyer notification** | Web / Mobile / BNP | Transactional email on sensitive changes: new saved token, token deletion, login from a new device. On mobile, consider additional push notifications. |

### 27.2 Goods Delivery Controls

| Practice | Description |
| :--- | :--- |
| **Validation on delivery-address change** | Notify the buyer and request verification (OTP) when the physical address is modified. |
| **Token renewal on critical-data change** | If the buyer changes their phone, email, or primary address, delete saved tokens and request re-linking. |
| **BOPIS / In-store pickup** | For orders with physical pickup: inject the `{S2S}` prefix into STC's `additional_data` and the payload's `custom_id` (e.g. `{S2S}-STORE-MX-CDMX-001`); issue a unique OTP that the buyer presents in person; staff validates the OTP before release. |
| **Reinforced authentication for digital goods** | For products with no physical delivery, apply mandatory 2FA before the token charge. |
| **Geographic consistency** | Cross-check the buyer's country, shipping country, and IP country. Significant anomalies → manual review. |

### 27.3 Token lifecycle management

| Practice | Description |
| :--- | :--- |
| **Automatic purge of inactive tokens** | Daily cron that deletes tokens with no successful transaction in the last 60 days. Persist an audit log. |
| **Defensive auto-delete on decline** | Appendix B. Applies identically on web, mobile, and BNP. |
| **Mass revocation on ATO** | Administrative script capable of revoking 100% of active tokens in < 15 minutes. Semi-annual drill. |
| **Token ownership validation** | Before charging, validate that `payment_token_id` belongs to the authenticated `customer_id`. |
| **Subscription state coupled to the token** | If a token is deleted, pause all subscriptions that depend on it. |

### 27.4 Mass ATO response plan

1. **Mass revocation** via `DELETE /api/vault/payment-tokens/bulk`.
2. **Pause the BNP engine** — stop scheduled charges during the window.
3. **Notify affected buyers** with email + push notification (mobile).
4. **Force password reset + 2FA**.
5. **Communicate to PayPal Risk**.
6. **Documented postmortem** within 5 business days.

---

## 28. Operation, Monitoring and Reconciliation

### 28.1 Minimum metrics

| Metric | Granularity | Suggested alarm |
| :--- | :--- | :--- |
| Success rate of `POST /v1/oauth2/token` | Per minute | < 99% over 5 min. |
| p95 latency Create / Capture / Refund | Per minute | Exceeds the NFR-VLT-08 SLO. |
| STC ≠ 200 rate | Per minute | > 5% over 5 min. |
| Capture success rate | Per hour | Drop > 10% WoW. |
| `INSTRUMENT_DECLINED` rate | Per hour | > 3% over 24h. |
| `TRANSACTION_REFUSED` rate | Per hour | > 1% over 24h. |
| `INVALID_PAYMENT_TOKEN` rate | Per hour | > 0.5%. |
| Auto-deletes executed | Per hour | Spike > 3× baseline. |
| Cleanup cron runs | Daily | 0 runs = failure. |
| Tokenization (exchange) success rate | Per hour | < 95%. |
| `MagnesSDK.collectAndSubmit` success rate (mobile) | Per hour | Anomaly vs baseline. |
| Crash rate from the Magnes SDK (mobile) | Daily | > 0.1% of sessions affected. |

### 28.2 Persistence for reconciliation

For each transaction, the backoffice must record:

- `customer_id`, `payment_token_id`.
- `cart_id` or `subscription_id`.
- `order_id`, `capture_id`, `refund_id`.
- CMID, `createRequestId`, `captureRequestId`, `refundRequestId`.
- `invoice_id`, `custom_id`.
- Final `status` (`COMPLETED`, `DECLINED`, `REFUNDED`).
- `amount.value`, `currency_code`.
- ISO 8601 timestamp.
- Masked `payment_source.paypal.email_address`.
- Origin platform: `web`, `ios`, `android`, `server-bnp`.
- Version of the web SDK / Magnes used.

### 28.3 Reconciliation with settlement reports

- Reconcile daily via Reports API or Settlement Reports.
- Detect discrepancies and resolve them within 48h.

### 28.4 Fault tolerance

| Service | Strategy |
| :--- | :--- |
| `POST /v1/oauth2/token` | Retry once after `401/5xx`; if it persists, abort and alert. |
| `POST /v3/vault/setup-tokens` | Retry with the same `setupTokenRequestId`. |
| `POST /v3/vault/payment-tokens` (exchange) | Retry with the same `paymentTokenRequestId`. |
| `POST /v2/checkout/orders` | Retry with the same `createRequestId`. Auto-delete if the response is token-attributable. |
| `POST /v2/checkout/orders/{id}/capture` | Retry with the same `captureRequestId`. |
| `POST /v2/payments/captures/{id}/refund` | Retry with the same `refundRequestId`. |
| `DELETE /v3/vault/payment-tokens/{id}` | Retry; idempotent. `404` is treated as success. |
| `PUT /v1/risk/transaction-contexts/...` (STC) | Per `STC_MODE`. |
| Web SDK v6 load | Degradation message if it fails to load. |
| Magnes `collectAndSubmit` failure | The app allows the transaction to continue; PayPal Risk will evaluate with fewer signals. Log the failure. |

### 28.5 Incident runbook

- **OAuth down** → degraded mode (no new tokenizations), escalate to the Integration Engineer.
- **Anomalous `INSTRUMENT_DECLINED` rate** → investigate the segment; consider pausing affected charges.
- **Auto-delete spike** → check whether it is an attack.
- **Cleanup cron failure** → run it manually; investigate.
- **Settlement discrepancy** → reconciliation within 48h.
- **Credential compromise** → rotation, cache invalidation.
- **Mass ATO** → §27.4.
- **Magnes crash on mobile** → review the release notes (§14.2), update to the most recent version, communicate to the Integration Engineer.

---
# Part V — Validation and Governance

## 29. Testing Strategy and Sandbox Environment

### 29.1 Sandbox environment configuration

| Variable | Sandbox value |
| :--- | :--- |
| `PAYPAL_API_BASE` | `https://api-m.sandbox.paypal.com` |
| `PAYPAL_SDK_URL` | `https://www.sandbox.paypal.com/web-sdk/v6/core` |
| `PAYPAL_CLIENT_ID` / `PAYPAL_CLIENT_SECRET` | **Sandbox** app. |
| `PAYPAL_MERCHANT_ID` | Sandbox Merchant ID. |
| Magnes `Environment` (iOS/Android) | `Environment.SANDBOX` in QA builds. |

### 29.2 Sandbox buyer accounts

Minimum configuration:

| Account | Type | Purpose |
| :--- | :--- | :--- |
| Personal `buyer-mx-01@personal.test` | Personal — Mexico (MXN) | BP with an MX account and MSI eligibility. |
| Personal `buyer-us-01@personal.test` | Personal — USA (USD) | BP with a US account, no MSI. |
| Personal `buyer-br-01@personal.test` | Personal — Brazil (BRL) | Additional market if applicable. |
| Business `merchant-sandbox@business.test` | Business | Merchant account in Sandbox. |

### 29.3 Negative-scenario injection with `PayPal-Mock-Response`

```http
PayPal-Mock-Response: {"mock_application_codes": "INSTRUMENT_DECLINED"}
```

Commonly simulable codes: `INSTRUMENT_DECLINED`, `TRANSACTION_REFUSED`, `INVALID_PAYMENT_TOKEN`, `PAYMENT_SOURCE_DECLINED_BY_PROCESSOR`, `PAYEE_ACCOUNT_RESTRICTED`.

### 29.4 Test devices for mobile

- **iOS**: at least one physical iPhone on the latest iOS version and a physical iPad on the second-to-latest. Xcode Simulator for quick regressions; Magnes correctly detects and reports simulated environments.
- **Android**: at least one physical device on the latest stable Android version, one on the second-to-latest, and a low-end device to validate performance. Emulator for quick regressions.

### 29.5 Test-case matrix

| ID | Case | Expected result | Covers |
| :--- | :--- | :--- | :--- |
| **TC-VLT-01** | Obtain public configuration | `GET /api/config` contains no secrets. | RF-VLT-01, NFR-VLT-02 |
| **TC-VLT-02** | Issue client token (web) | `POST /api/vault/client-token` responds with a `clientToken` tied to `target_customer_id`. | RF-VLT-02 |
| **TC-VLT-03** | Initialize web SDK | `createInstance` and `findEligibleMethods` resolve; PayPal eligible. | RF-VLT-03, RF-VLT-04 |
| **TC-VLT-04** | Magnes `setUp` on iOS Swift | Magnes initializes without errors; no passive data collection. | RF-VLT-13, NFR-VLT-24 |
| **TC-VLT-05** | Magnes `setUp` on iOS Objective-C | Same as TC-VLT-04 in an Obj-C build. | RF-VLT-13 |
| **TC-VLT-06** | Magnes `setUp` on Android | `MagnesSDK.getInstance().setUp(...)` runs once at launch. | RF-VLT-13, RF-VLT-24 |
| **TC-VLT-07** | `MagnesSDK.collectAndSubmit` returns `paypalClientMetaDataId` | The CMID is 32 alphanumeric characters. | RF-VLT-13, §12.5 |
| **TC-VLT-08** | Successful tokenization web | Setup Token + approval + exchange to Payment Token. | RF-VLT-05, RF-VLT-06, RF-VLT-07 |
| **TC-VLT-09** | Successful tokenization mobile iOS | App opens WebView with authorization; returns an approved Setup Token; exchanges for a Payment Token. | RF-VLT-05, RF-VLT-07 |
| **TC-VLT-10** | Successful tokenization mobile Android | Same as TC-VLT-09 on Android. | RF-VLT-05, RF-VLT-07 |
| **TC-VLT-11** | List tokens (web and mobile) | `GET /api/vault/payment-tokens` returns tokens with `payment_source.paypal`. | RF-VLT-08, RF-VLT-09 |
| **TC-VLT-12** | Delete token | `DELETE /api/vault/payment-tokens/{id}` deletes; PayPal `204`. | RF-VLT-09 |
| **TC-VLT-13** | Pay with token (single-step capture) | `POST /api/orders` with `payment_source.token` returns a `COMPLETED` capture. CMID propagated. | RF-VLT-10, RF-VLT-11 |
| **TC-VLT-14a** | Idempotent retry of Create (same `cartId`) | Same CMID, same `createRequestId`, same `orderId`. | NFR-VLT-07 |
| **TC-VLT-14b** | New attempt (same cart after cancellation) | Same CMID if still in the same session, **new** `createRequestId`, new order. | NFR-VLT-07 |
| **TC-VLT-15** | Idempotent fallback capture | The same `captureRequestId` returns the same capture. | NFR-VLT-07 |
| **TC-VLT-16** | Distinct idempotency keys | `createRequestId` and `captureRequestId` are distinct UUIDs. | NFR-VLT-07 |
| **TC-VLT-17** | `INSTRUMENT_DECLINED` → auto-delete | Mock returns `INSTRUMENT_DECLINED`; token auto-deleted. | RF-VLT-16, Appendix B |
| **TC-VLT-18** | `TRANSACTION_REFUSED` → auto-delete | Mock returns `TRANSACTION_REFUSED`; token deleted. | RF-VLT-16, Appendix B |
| **TC-VLT-19** | `INVALID_PAYMENT_TOKEN` → auto-delete + UI | Token deleted + re-link CTA. | RF-VLT-16 |
| **TC-VLT-20** | Malformed CMID rejected | `400 INVALID_CMID`; no token deleted. | §12.5, Appendix B |
| **TC-VLT-21** | STC `BEST_EFFORT` fails | Payment continues; warning logged. | NFR-VLT-06 |
| **TC-VLT-22** | STC `BLOCKING` fails 3 times | Charge aborted and rescheduled. | NFR-VLT-06 |
| **TC-VLT-23** | Transient error (timeout) | Retry with the same `createRequestId` produces a single capture. | NFR-VLT-23 |
| **TC-VLT-24** | Web transient activation | Pop-up opens unblocked in Chrome/Firefox/Safari/Edge. | NFR-VLT-20 |
| **TC-VLT-25** | WebView/SFSafariViewController/Custom Tab mobile | Hosted UI opens correctly on iOS and Android. | RF-VLT-13 |
| **TC-VLT-26** | MSI selector web | `POST /api/financing-options` returns `term > 1`; UI shows the selector. | RF-VLT-19 |
| **TC-VLT-27** | MSI selector mobile | Native UI shows months-without-interest options. | RF-VLT-19 |
| **TC-VLT-28** | BNP server-to-server charge | The BNP engine generates a CMID, runs STC, creates an order with a token; capture `COMPLETED`. | RF-VLT-10, RF-VLT-14 |
| **TC-VLT-29** | BNP auto-delete + subscription pause + email | Token deleted; subscription paused; transactional email sent. | RF-VLT-16, RF-VLT-18 |
| **TC-VLT-30** | Partial refund | `POST /api/refunds` partial → `refund_id` and status `COMPLETED`. | RF-VLT-17 |
| **TC-VLT-31** | Cumulative refund exceeding capture | The BFF rejects beforehand; PayPal would return `REFUND_AMOUNT_EXCEEDS_CAPTURE_AMOUNT`. | RF-VLT-17 |
| **TC-VLT-32** | Idempotent refund | The same `refundRequestId` returns the same `refund_id`. | NFR-VLT-07 |
| **TC-VLT-33** | Cron cleanup of tokens > 60 days | Tokens deleted from Vault and local DB; audit persisted. | RF-VLT-20, NFR-VLT-21 |
| **TC-VLT-34** | Mass revocation on ATO | ≥ 1000 tokens in < 15 min. | RF-VLT-21, NFR-VLT-22 |
| **TC-VLT-35** | Token crossed between buyers | User A cannot charge against B's token; BFF responds `403`. | §26.7, RG-VLT-07 |
| **TC-VLT-36** | Eligibility: account without Vaulting | `findEligibleMethods` does not return PayPal; the client hides the button. | RF-VLT-22 |
| **TC-VLT-37** | Web CSP validation | No CSP violations. | NFR-VLT-04 |
| **TC-VLT-38** | iOS ATS with no insecure exceptions | ATS enabled in the production build. | NFR-VLT-05 |
| **TC-VLT-39** | Consistent CMID in logs | Same CMID in Fraudnet/Magnes config, STC, Create, Capture. | RF-VLT-12, RF-VLT-13, §12.3 |
| **TC-VLT-40** | Sandbox → Live switch (web) | After the switch + reload, the SDK operates against Live. | §26.9 |
| **TC-VLT-41** | Sandbox → Live switch (mobile) | A production build with `Environment.LIVE` operates correctly. | §26.9 |
| **TC-VLT-42** | Backoffice reconciles with settlement | A Sandbox transaction reconciles with the Reports API. | RF-VLT-23, NFR-VLT-11 |

### 29.6 Recommended manual checks

- **Web DevTools → Network**: no browser call goes directly to PayPal APIs.
- **Web DevTools → Application → Storage**: no sensitive token persisted in `localStorage`.
- **Web DevTools → Console**: no CSP violations.
- **Mobile network proxy (Charles / mitmproxy)**: no app call goes directly to `api-m.paypal.com` (except Magnes to Risk Services, which is expected).
- **Mobile storage**: the app does not persist merchant secrets or the `access_token` in NSUserDefaults / SharedPreferences / an inappropriate keychain.
- **BFF → Logs**: no secrets in logs.
- **Web DOM inspection**: no financial-data input exists in the merchant's HTML.
- **Mobile native UI inspection**: no financial-data field on the merchant's screens.

---

## 30. REST vs SDK Conventions

| Concept | REST API (`snake_case`) | Web SDK v6 (`camelCase`) | Magnes (Android Java / iOS Swift) | HTTP Header |
| :--- | :--- | :--- | :--- | :--- |
| Order identifier | `id` / `order_id` | `orderId` | — | — |
| Buyer identifier | `customer.id` / `target_customer_id` | `customerId` | — | — |
| Token identifier | `payment_method_token` / `id` | `paymentTokenId` | — | — |
| Vault Setup Token | `id` (with `type: SETUP_TOKEN`) | `vaultSetupToken` | — | — |
| Currency code | `currency_code` | `currencyCode` | — | — |
| Country code | `country_code` | `countryCode` | — | — |
| Payment flow | `payment_flow` | `paymentFlow` | — | — |
| SDK component | (n/a) | `components: ['paypal-payments']` | — | — |
| Page type | (n/a) | `pageType: 'checkout'` | — | — |
| Presentation mode | (n/a) | `presentationMode: 'auto'` | — | — |
| Payment commitment | (n/a) | `commit: false` | — | — |
| Client token (web) | `access_token` with `response_type=client_token` | `clientToken` | — | — |
| Magnes `AppGuid` | (n/a) | (n/a) | `setAppGuid` (Java) / `setOptionalAppGuid` (Swift) | — |
| Magnes result | (n/a) | (n/a) | `MagnesResult.getPaypalClientMetaDataId()` (Java) / `getPayPalClientMetaDataId()` (Swift) | — |
| Risk correlation header | — | (n/a) | (n/a) | `PayPal-Client-Metadata-Id` |
| Idempotency header | — | (n/a) | (n/a) | `PayPal-Request-Id` |
| Mock header | — | (n/a) | (n/a) | `PayPal-Mock-Response` |

---

## 31. Assumptions, Dependencies and Constraints

### 31.1 Assumptions

| ID | Assumption |
| :--- | :--- |
| **A-VLT-01** | The merchant has a backend under its control where it can custody `PAYPAL_CLIENT_SECRET`, `PAYPAL_MERCHANT_ID`, and issue the `access_token`. |
| **A-VLT-02** | The merchant has an authentication system with a stable `customer_id` and a cart service with a consistent breakdown. |
| **A-VLT-03** | The target market supports the currency and the eligibility of Vaulting V3 and MSI (when applicable). |
| **A-VLT-04** | Buyers use modern browsers (web) and iOS/Android devices with an OS supported by Magnes (mobile). |
| **A-VLT-05** | The PayPal account has the enablements of §10.1 active, including Magnes access. |
| **A-VLT-06** | The merchant manages the Sandbox → Live environment switch via BFF variables (web/server) and build configuration (mobile). |
| **A-VLT-07** | The merchant brings its own subscription engine and consumes Vaulting Branded as a charging layer. |
| **A-VLT-08** | The merchant has a transactional communication system (email/SMS, optionally mobile push notifications). |

### 31.2 External dependencies

| ID | Dependency | Type |
| :--- | :--- | :--- |
| **D-VLT-01** | PayPal REST APIs. | Critical. |
| **D-VLT-02** | PayPal Web SDK v6 (web). | Critical for web. |
| **D-VLT-03** | Magnes SDK (iOS / Android). | Critical for mobile. |
| **D-VLT-04** | OAuth2 (`/v1/oauth2/token`). | Critical. |
| **D-VLT-05** | Vaulting V3. | Critical. |
| **D-VLT-06** | Orders V2. | Critical. |
| **D-VLT-07** | STC. | Mandatory. |
| **D-VLT-08** | Fraudnet (web). | Recommended. |
| **D-VLT-09** | Calculated Financing Options. | Optional (only if MSI). |
| **D-VLT-10** | Refunds API. | Recommended. |
| **D-VLT-11** | PayPal domains reachable from the client and allowed in CSP/ATS. | Critical. |
| **D-VLT-12** | Corporate secrets manager. | Critical. |

### 31.3 Constraints

| ID | Constraint |
| :--- | :--- |
| **R-VLT-01** | The web SDK v6 does not accept query strings or `data-*` attributes. All configuration goes through `createInstance(...)`. |
| **R-VLT-02** | The web SDK v6 registers *custom elements* and cannot be re-initialized on the same page. |
| **R-VLT-03** | The callback that produces the Setup Token cannot be `await`-ed inside the web click handler. |
| **R-VLT-04** | The CMID is unique per session (web) or per attempt (mobile / BNP). |
| **R-VLT-05** | `PayPal-Request-Id` with **independent keys per operation**. |
| **R-VLT-06** | `client_secret` and `merchant_id` never reach the client (web or mobile). |
| **R-VLT-07** | Exclusively `intent: CAPTURE`. |
| **R-VLT-08** | Installments exclusively **MSI**. |
| **R-VLT-09** | Fraudnet does not apply in BNP or on mobile. |
| **R-VLT-10** | Financing does not apply when no buyer is interacting. |
| **R-VLT-11** | The `client_token` must not be shared across buyers. |
| **R-VLT-12** | No buyer financial data is persisted in any merchant system. |
| **R-VLT-13** | Mass revocation requires restricted administrative access. |
| **R-VLT-14** | Magnes `setUp` must run only once per singleton lifecycle (mobile). |
| **R-VLT-15** | Magnes performs no passive collection; only on explicitly invoked methods. |
| **R-VLT-16** | Magnes's `Environment` is fixed at build time; it is not toggled at runtime. |

---

## 32. Risk Matrix and Rollback Plan

### 32.1 Risk matrix

| ID | Risk | Probability | Impact | Mitigation |
| :--- | :--- | :---: | :---: | :--- |
| **RG-VLT-01** | Exposure of `PAYPAL_CLIENT_SECRET` via accidental commit. | Medium | Critical | Pre-commit hooks (TruffleHog, GitLeaks); mandatory secrets manager; immediate rotation if detected. |
| **RG-VLT-02** | Exposure of `access_token` to the client via a bug. | Low | Critical | Automated audit tests; code review; centralized masking. |
| **RG-VLT-03** | Web pop-up blocked by an `await` before `saveSession.start`. | **High** | High | Code review with a checklist; custom lint rule; E2E test. |
| **RG-VLT-04** | Mixing Sandbox/Live credentials. | Low | Critical | Coherence validation at BFF boot; alarm. |
| **RG-VLT-05** | Duplicate order or capture from a retry without idempotency. | Medium | High | Separate keys per operation; tests TC-VLT-14, TC-VLT-15, TC-VLT-16. |
| **RG-VLT-06** | Orphan token (exists in PayPal, not in the local DB). | Medium | Medium | Daily reconciliation. |
| **RG-VLT-07** | Token crossed between buyers. | Low | **Critical** | Mandatory `payment_token_id ↔ customer_id` validation in the BFF. |
| **RG-VLT-08** | Accidental mass auto-delete. | Low | High | Policy restricted to specific codes (Appendix B). |
| **RG-VLT-09** | Checkout blocked by an STC error in a misconfigured `BLOCKING` mode. | Medium | High | Default `BEST_EFFORT`; switch to `BLOCKING` only with Risk approval. |
| **RG-VLT-10** | Web CSP failure blocks the SDK. | Medium | High | CSP tested in staging; violation alarm. |
| **RG-VLT-11** | Obsolete Magnes version with known bugs in production. | Medium | Medium | Pin the current release-notes version (§14.2); semi-annual review. |
| **RG-VLT-12** | Magnes crash on old devices. | Low | Medium | Validate in the physical-device matrix; graceful fallback: the transaction can continue without Magnes. |
| **RG-VLT-13** | Web SDK initialization against the wrong environment. | Low | Critical | `GET /api/config` as the single source; validation at boot. |
| **RG-VLT-14** | Magnes with a crossed `Environment` in a production build. | Low | High | CI/CD validates `Environment.LIVE` in production builds; staging with `SANDBOX`. |
| **RG-VLT-15** | Re-initialization of the web SDK without reloading the page. | Low | High | Force `location.reload()` when switching environments. |
| **RG-VLT-16** | Inconsistent `breakdown` → `422`. | Medium | Medium | Pure server-side function with mathematical validation. |
| **RG-VLT-17** | Logs leak secrets. | Medium | Critical | Wrapper with centralized masking; monthly audit. |
| **RG-VLT-18** | Mass compromise of the merchant portal (ATO). | Very low | Critical | Documented mass revocation; RTO ≤ 15 min. |
| **RG-VLT-19** | Refund discrepancy. | Low | High | Daily reconciliation; 48h tolerance. |
| **RG-VLT-20** | Malformed `additional_data` in STC. | Low | Medium | Type validation in the BFF; monitoring of STC ≠ 200. |
| **RG-VLT-21** | `client_token` cached across buyers. | Low | **Critical** | The BFF never caches the `client_token`. |
| **RG-VLT-22** | Accidental persistence of the `client_token` in `localStorage`. | Low | Critical | E2E test auditing storage. |
| **RG-VLT-23** | Magnes collects data without an adequately declared permission. | Low | High | Updated privacy notice; justified permissions; privacy audit. |

### 32.2 Rollback Plan

**Pre-conditions to activate:**
- Sustained error rate > 5% over 10 min with no root cause within 30 min.
- Confirmed credential compromise.
- Confirmed mass ATO.
- Financial discrepancy > 1% of daily volume.

**Steps:**

1. **Feature flag `VAULTING_BRANDED_ENABLED=false`** in the BFF; the Vaulting Branded button is hidden on web and mobile.
2. **Pause the BNP engine**; subscriptions move to `paused_for_incident`.
3. **(If applicable) Rotate `CLIENT_SECRET`**, invalidate the cache, communicate to PayPal Risk.
4. **(If applicable) Mass revocation** filtering by incident criteria.
5. **Notify stakeholders**; status page if applicable.
6. **Diagnosis** (< 2 hours).
7. **Remediation plan**; validation in Sandbox.
8. **Gradual promotion**: canary 1% → 10% → 50% → 100% with continuous monitoring.
9. **Postmortem** within 5 business days.

**Degraded mode during rollback:**
- New buyers: alternative methods only.
- Existing buyers: subscriptions paused; communication sent.
- In-flight refunds: continue processing (they do not require the Vault).

---

## 33. Acceptance Criteria and Pre-Production Checklist

### 33.1 Security

- [ ] `CLIENT_SECRET` only in the secrets manager; never in source code or unencrypted container images.
- [ ] `MERCHANT_ID` only in environment variables or the secrets manager.
- [ ] `.env` and equivalents excluded from version control.
- [ ] `GET /api/config` does not expose secrets.
- [ ] Logs record no secrets or full PII.
- [ ] Web CSP allows the required PayPal domains.
- [ ] TLS 1.2+ enabled; HSTS configured.
- [ ] ATS enabled on iOS with no insecure exceptions.
- [ ] Logging wrapper with masking implemented.
- [ ] Pre-commit hooks detect secrets.

### 33.2 Configuration

- [ ] `API_BASE`, `SDK_URL`, `CLIENT_ID`, `CLIENT_SECRET`, `MERCHANT_ID` point to Live.
- [ ] Magnes `Environment.LIVE` in production mobile builds.
- [ ] `experience_context.return_url` / `cancel_url` are real URLs.
- [ ] `components: ['paypal-payments']` exactly.
- [ ] `paymentFlow: 'VAULT_WITHOUT_PAYMENT'`.
- [ ] `commit: false` in the save session.
- [ ] Coherence validation between `API_BASE`, `SDK_URL`, and `CLIENT_ID` at BFF boot.
- [ ] Magnes version pinned per current release notes (§14.2).

### 33.3 Functional — web

- [ ] `findEligibleMethods` invoked before rendering.
- [ ] Click handler with no `await` before `saveSession.start`.
- [ ] Promise resolves to `{ vaultSetupToken }`.
- [ ] Fraudnet lazy load with the propagated CMID.
- [ ] Listing filters `payment_source.paypal`.
- [ ] Orders V2 uses `payment_source.token`.
- [ ] `breakdown` intact per §22.6.
- [ ] Error handling in all callbacks.

### 33.4 Functional — mobile (iOS / Android)

- [ ] Magnes `setUp` invoked only once at launch.
- [ ] Frameworks (iOS) or manifest permissions (Android) declared correctly.
- [ ] `collectAndSubmit` invoked before each transaction.
- [ ] CMID returned by Magnes propagated to the BFF.
- [ ] WebView / SFSafariViewController / Chrome Custom Tab opens the hosted approval URL.
- [ ] Render of the just-saved token after exchange.
- [ ] App privacy notice updated with the Magnes declaration.

### 33.5 Functional — BFF and BNP

- [ ] Issuance of `client_token` with `target_customer_id`.
- [ ] Setup Tokens with `usage_type: MERCHANT`, `customer_type: CONSUMER`, appropriate `usage_pattern`.
- [ ] Exchange with a unique `PayPal-Request-Id`.
- [ ] `PayPal-Request-Id` independent per operation.
- [ ] Refunds server-side only.
- [ ] Backoffice records all the IDs in §28.2 including the origin platform.
- [ ] BNP engine pauses subscriptions on auto-delete.

### 33.6 Risk

- [ ] CMID generated once per session (web) or per transaction (mobile) or per charge (BNP).
- [ ] CMID validated (`isValidCMID`).
- [ ] STC before every Create Order with the same CMID.
- [ ] `STC_MODE` configured.
- [ ] `PayPal-Client-Metadata-Id` header on Create and Capture.
- [ ] Fraudnet with the correct CMID (web).
- [ ] Magnes with the correct CMID (mobile).
- [ ] Defensive auto-delete implemented (Appendix B).
- [ ] `payment_token_id ↔ customer_id` validation.

### 33.7 Testing

- [ ] TC-VLT-01..TC-VLT-42 matrix executed and green in Sandbox.
- [ ] Tests on physical iOS and Android devices.
- [ ] Negative testing with `PayPal-Mock-Response`.
- [ ] Web and mobile traffic inspection with no direct calls to PayPal APIs (except Magnes to Risk).
- [ ] No secrets in `GET /api/config` or in mobile storage.
- [ ] Web pop-up opens unblocked in Chrome/Firefox/Safari/Edge.
- [ ] Load tests validate the NFR-VLT-08 p95.
- [ ] Cleanup cron executed and validated.
- [ ] Mass revocation executed and validated.

### 33.8 Operation

- [ ] §28.1 metrics instrumented.
- [ ] Alarms configured.
- [ ] Incident runbook documented.
- [ ] `CLIENT_SECRET` rotation plan documented.
- [ ] Sandbox → Live procedure documented.
- [ ] Mass-revocation procedure documented.
- [ ] Rollback plan documented and validated.
- [ ] Daily reconciliation configured.
- [ ] Daily cleanup cron configured.
- [ ] `VAULTING_BRANDED_ENABLED` feature flag implemented.
- [ ] Magnes update procedure documented (periodic releases).

---
# Appendices

## Appendix A — Frequent Error Diagnosis

| Symptom | Most likely cause | How to diagnose | Mitigation |
| :--- | :--- | :--- | :--- |
| `401 Unauthorized` on `/v1/oauth2/token` | Mis-copied credentials or crossed environment. | Verify variable coherence. | Validation at BFF boot. |
| PayPal pop-up blocked (web) | `await` before `saveSession.start(...)`. | Inspect the handler. | Correct pattern (§18.1); lint rule. |
| `NOT_ENABLED_TO_VAULT_PAYMENT_SOURCE` | Vaulting V3 not enabled or `usage_type` not allowed. | Validate with the Integration Engineer. | Coordinate enablement. |
| `INVALID_PAYMENT_TOKEN` | Token nonexistent, revoked, or not associated. | Verify local persistence. | Auto-delete + re-authorization. |
| `PAYMENT_TOKEN_NOT_FOUND` | Token already deleted or from another customer. | Sync the local DB. | Remove local reference. |
| `INSTRUMENT_DECLINED` | Underlying source declined. | Inspect `processor_response`. | Auto-delete + re-authorization. |
| `TRANSACTION_REFUSED` | PayPal Risk denied. | Verify STC, CMID, Fraudnet/Magnes. | Auto-delete + review STC. |
| `PAYMENT_SOURCE_DECLINED_BY_PROCESSOR` | Processor declined. | Same as `INSTRUMENT_DECLINED`. | Auto-delete. |
| `PAYMENT_SOURCE_CANNOT_BE_USED` | PayPal account restricted. | Communicate to the buyer. | Auto-delete + alternative method. |
| `PAYEE_ACCOUNT_RESTRICTED` | Merchant account restricted. | Coordinate urgently with PayPal. | Pause; degraded mode. |
| `PAYER_ACTION_REQUIRED` | Additional buyer action. | Inspect `links.payer-action`. | Redirect the buyer to the URL. |
| `DUPLICATE_INVOICE_ID` | `invoice_id` already used. | Verify uniqueness in the BFF. | Generate a unique one per attempt. |
| `UNPROCESSABLE_ENTITY` (422) | `breakdown` does not reconcile. | PayPal returns the inconsistent field. | Pure server-side function. |
| `Invalid CMID` (400 BFF) | CMID empty or malformed. | Inspect the body. | `generateCMID()` + `isValidCMID()`. |
| `CAPTURE_FULLY_REFUNDED` | Capture already fully refunded. | Verify status in the backoffice. | Validate server-side. |
| `REFUND_AMOUNT_EXCEEDS_CAPTURE_AMOUNT` | Sum exceeds the capture. | Compute the cumulative sum. | Persisted cap. |
| `REFUND_NOT_ALLOWED` | Capture not eligible (e.g. > 180 days). | Verify the timestamp. | Communicate to the buyer. |
| `paypal.createInstance is not a function` | SDK not loaded before invocation. | Wait for `onload`. | Use the `loadSDK` helper. |
| `findEligibleMethods` empty set | Combination without enablement. | Verify in the Developer Dashboard. | Coordinate with the Integration Engineer. |
| `data.orderId` `undefined` (web) | Wrong promise shape. | Validate that it resolves to `{ vaultSetupToken }` or `{ orderId }`. | Ensure the correct shape. |
| Just-exchanged token not in the listing | Propagation latency. | Wait 1–3 s. | Optimistic render. |
| Sandbox ↔ Live switch breaks the page | Re-initialization without reload. | Force `location.reload()`. | Document it. |
| `GET /api/config` returns secrets | Serialization bug. | Field allowlist. | Automated test. |
| STC `400 Bad Request` | Incorrect field type. | Validate §15.4. | Validator in the BFF. |
| STC `401 Unauthorized` | Incorrect `MERCHANT_ID` or no permission. | Verify `MERCHANT_ID`; refresh the token. | Coordinate with the Integration Engineer. |
| STC `5xx` interrupts checkout in `BEST_EFFORT` | Handler propagates the error. | `try/catch`. | Helper §15.6. |
| Frontend calls `api-m.paypal.com` directly | Implementation error. | Inspect Network. | Refactor: route through the BFF. |
| Logs show full tokens | Logger without masking. | Inspect the configuration. | Centralized wrapper. |
| SDK does not show UI in the expected language (web) | Malformed `locale`. | Use BCP-47 with a hyphen. | Whitelist when building. |
| Magnes `NetworkOnMainThreadException` (Android) | `enableNetworkOnCallerThread(true)` invoked from the main thread. | Run Magnes off the main thread. | Keep `enableNetworkOnCallerThread(false)`. |
| Magnes `setUp` not invoked before `collectAndSubmit` | Out-of-order call. | Inspect the launch flow. | Ensure `setUp` in `Application.onCreate()` / `application(_:didFinishLaunchingWithOptions:)`. |
| Magnes with a malformed CMID passed by the merchant | App sends a CMID > 32 characters or with hyphens. | Validate before passing to Magnes. | Reuse `isValidCMID` before passing to `collectAndSubmit`. |
| Magnes in `Environment.SANDBOX` in a production build | Misconfigured build. | Inspect the build flavor / target. | CI validation: `Environment.LIVE` in production. |
| Approval WebView stays blank (iOS/Android) | The return domain's CSP blocks PayPal or a malformed URL. | Inspect the WebView logs. | Validate `return_url` / `cancel_url`; allow PayPal domains. |

---

## Appendix B — Token Auto-Delete Policy

Applies identically on web (BP), mobile (BP), and server-to-server (BNP).

### B.1 Signals that **must** delete the token

- Capture with a status other than `COMPLETED` when it was already processed with `payment_source.token`.
- PayPal codes:
  - `INSTRUMENT_DECLINED`
  - `TRANSACTION_REFUSED`
  - `INVALID_PAYMENT_TOKEN`
  - `PAYMENT_TOKEN_NOT_FOUND`
  - `PAYMENT_SOURCE_CANNOT_BE_USED`
  - `PAYMENT_SOURCE_DECLINED_BY_PROCESSOR`
  - `PAYMENT_NOT_APPROVED_FOR_EXECUTION`
- `403` or `422` responses when `details[*].issue` points to `payment_source`, `instrument`, or `token`.

### B.2 Signals that must **not** delete the token

- Network error with no HTTP status.
- Transient `5xx` errors.
- `400` errors caused by local BFF validation.
- Explicit buyer cancellation (`onCancel` web or WebView close on mobile).
- Errors unrelated to the payment source.

### B.3 Mandatory actions

1. `DELETE /v3/vault/payment-tokens/{payment_token_id}` via the BFF.
2. Remove the local reference in the merchant's DB.
3. Notify the buyer (web: UI message; mobile: native alert + optional push; BNP: transactional email).
4. Pause the associated subscription (BNP).
5. Record an audit entry: reason, error code, IDs, timestamp.

### B.4 Reference helper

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

## Appendix C — `additional_data` Field Map for STC by Vertical

PayPal Risk supports extended sets per vertical.

### C.1 Retail

```json
{
  "additional_data": [
    { "key": "sender_account_id",   "value": "<BUYER_HASH>" },
    { "key": "sender_first_name",   "value": "<FIRST_NAME>" },
    { "key": "sender_last_name",    "value": "<LAST_NAME>" },
    { "key": "sender_email",        "value": "<EMAIL>" },
    { "key": "sender_phone",        "value": "<PHONE>" },
    { "key": "sender_country_code", "value": "<ISO_ALPHA2>" },
    { "key": "sender_create_date",  "value": "<ISO_8601>" },
    { "key": "highrisk_txn_flag",   "value": "0" },
    { "key": "vertical",            "value": "Retail" },
    { "key": "product_category",    "value": "<CATEGORY>" },
    { "key": "shipping_address",    "value": "<ADDRESS>" },
    { "key": "order_total",         "value": "<AMOUNT>" }
  ]
}
```

### C.2 Digital Goods

Additional fields:
- `delivery_type: "DIGITAL"`
- `product_id: "<SKU>"`
- `license_duration_days: "<DAYS>"`
- `subscription_renewal_flag: "0" | "1"`

### C.3 Travel

Additional fields:
- `trip_type: "ONE_WAY" | "ROUND_TRIP" | "MULTI_CITY"`
- `departure_date: "<ISO_8601>"`
- `departure_city: "<IATA_3>"`
- `arrival_city: "<IATA_3>"`
- `passenger_count: "<N>"`

### C.4 Gaming

Additional fields:
- `game_publisher`
- `in_game_currency_flag: "1"` if applicable
- `account_level`
- `playtime_hours`

### C.5 Financial Services

Additional fields:
- `kyc_completed: "1"`
- `account_funded_date`
- `transaction_purpose`

### C.6 BOPIS

- `delivery_type: "BOPIS"`
- `pickup_store_id: "{S2S}-STORE-MX-CDMX-001"`
- `pickup_store_address`
- `pickup_otp_required: "1"`

> **NOTE**: The current set evolves; coordinate with the Integration Engineer.

---

## Appendix D — Official Magnes References

Official PayPal resources for the Magnes integration:

| Resource | URL |
| :--- | :--- |
| Magnes overview | <https://developer.paypal.com/limited-release/magnes/> |
| Android integration guide | <https://developer.paypal.com/limited-release/magnes/integrate/android> |
| iOS Swift integration guide | <https://developer.paypal.com/limited-release/magnes/integrate/ios-swift/> |
| iOS Objective-C integration guide | <https://developer.paypal.com/limited-release/magnes/integrate/ios-objective-c/> |
| Reference (payload, parameters, methods) | <https://developer.paypal.com/limited-release/magnes/reference/> |
| **Release notes and download — Android** | <https://developer.paypal.com/limited-release/magnes/release-notes/android> |
| **Release notes and download — iOS** | <https://developer.paypal.com/limited-release/magnes/release-notes/ios> |

> **MANDATORY**: The merchant must download the Magnes libraries from the release-notes links (Android and iOS). Pin the version in the dependency manager and review the release notes at least semi-annually to incorporate security fixes and telemetry improvements.

---

*Solution Design Document — Vaulting Branded with the PayPal JavaScript SDK v6. Full coverage of web (Fraudnet), iOS/Android mobile (Magnes), and server-to-server (STC). Professional, stack-agnostic version, ready for production implementation.*
