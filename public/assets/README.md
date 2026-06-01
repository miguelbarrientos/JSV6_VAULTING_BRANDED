# Static assets

Imágenes estáticas que el demo sirve desde `/assets/...`.

## Archivos

### `PayPal-Monogram-FullColor-RGB.png`

Logo monograma oficial double-P de PayPal (brand asset). Se renderiza en
cada item de la lista de cuentas guardadas (`renderSavedTokens` en
`public/app.js`).

- **URL pública**: `/assets/PayPal-Monogram-FullColor-RGB.png`
- **Tamaño en pantalla**: 18×18 px (centro de un chip blanco 36×24).

Si el archivo no está, la UI hace fallback automático a un SVG inline
(`getPayPalLogoSvgFallback()` en `app.js`). El path al PNG se configura en
la constante `PAYPAL_MONOGRAM_PNG` arriba de `getPayPalLogoHTML()`.
