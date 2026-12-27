# Tesseract OCR (bundled)

Used by ocr/offscreen.js to read subtitles that are burned into the video picture.

- tesseract.min.js, worker.min.js: tesseract.js 7.0.0, Apache License 2.0 (LICENSE in this folder),
  https://github.com/naptha/tesseract.js
- tesseract-core-simd-lstm.wasm.js: tesseract.js-core 7.0.0 (Tesseract 5 compiled to WebAssembly,
  LSTM engine only, SIMD build), Apache License 2.0, https://github.com/naptha/tesseract.js-core

Language models are not bundled. The first time a language is read, its model
(about 1.5 to 3 MB, `4.0.0_best_int`) is downloaded once from jsDelivr
(https://cdn.jsdelivr.net/npm/@tesseract.js-data/) and kept in the extension's
own IndexedDB. They are data files, not code.

## Local MV3 patches applied (Subtwin 1.10.2)

For Chrome Web Store Manifest V3 compliance (Blue Argon), unused upstream CDN
code fallbacks and dynamic-code shims were removed while keeping runtime
behavior identical (`ocr/offscreen.js` already supplies local `workerPath`,
`corePath`, and `workerBlobURL: false`):

- `tesseract.min.js`: removed default `workerPath` jsDelivr URL, changed
  default `workerBlobURL` to `false`, and removed the `Blob` + `importScripts`
  worker launcher.
- `worker.min.js`: removed default `corePath` jsDelivr URL and replaced
  webpack's `new Function("return this")` shim with `globalThis` (Chrome 111+).
