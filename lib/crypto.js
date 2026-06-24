/* 凭据加解密 - 使用 Web Crypto API (AES-GCM)
 * 主密钥派生：扩展ID + 固定盐 → PBKDF2 → AES-GCM 256
 * 注意：本机加密只为防止误导出泄露，并非绝对安全。
 */
const CH_CRYPTO_SALT = "scau-course-helper-v1-fixed-salt";

async function _deriveKey() {
  const extId = (chrome?.runtime?.id) || "unknown-extension";
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(extId + "::" + CH_CRYPTO_SALT),
    { name: "PBKDF2" },
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    {
      name: "PBKDF2",
      salt: enc.encode(CH_CRYPTO_SALT),
      iterations: 100000,
      hash: "SHA-256",
    },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

function _bufToB64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function _b64ToBuf(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

async function encryptText(plain) {
  if (plain == null || plain === "") return "";
  const key = await _deriveKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    enc.encode(plain)
  );
  return _bufToB64(iv) + ":" + _bufToB64(ct);
}

async function decryptText(payload) {
  if (!payload) return "";
  const [ivB64, ctB64] = payload.split(":");
  if (!ivB64 || !ctB64) return "";
  const key = await _deriveKey();
  try {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(_b64ToBuf(ivB64)) },
      key,
      _b64ToBuf(ctB64)
    );
    return new TextDecoder().decode(pt);
  } catch (e) {
    console.error("[CourseHelper] decrypt failed", e);
    return "";
  }
}

/* 暴露到全局以便 background / options 使用 */
if (typeof self !== "undefined") {
  self.CHCrypto = { encryptText, decryptText };
}
