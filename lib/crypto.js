/* 凭据加解密 - 使用 Web Crypto API (AES-GCM)
 *
 * v2 主密钥派生：固定 secret + 固定盐 → PBKDF2 → AES-GCM 256
 *   - 不再依赖 chrome.runtime.id，扩展卸载重装后仍能解密
 *   - 加密结果前缀 "v2:" 以便区分
 *
 * v1（旧）：扩展ID + 固定盐 → PBKDF2
 *   - 解密时作为兼容回退
 */
const CH_CRYPTO_SALT = "scau-course-helper-v1-fixed-salt";
const CH_CRYPTO_SECRET = "scau-course-helper-v2-static-secret-9c2f5";

async function _deriveKeyFromMaterial(material) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(material),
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

async function _deriveKeyV2() {
  return _deriveKeyFromMaterial(CH_CRYPTO_SECRET + "::" + CH_CRYPTO_SALT);
}

async function _deriveKeyV1() {
  const extId = (chrome?.runtime?.id) || "unknown-extension";
  return _deriveKeyFromMaterial(extId + "::" + CH_CRYPTO_SALT);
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
  const key = await _deriveKeyV2();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    enc.encode(plain)
  );
  return "v2:" + _bufToB64(iv) + ":" + _bufToB64(ct);
}

async function decryptText(payload) {
  if (!payload) return "";
  let version = "v1";
  let ivB64, ctB64;
  if (payload.startsWith("v2:")) {
    version = "v2";
    [, ivB64, ctB64] = payload.split(":");
  } else {
    [ivB64, ctB64] = payload.split(":");
  }
  if (!ivB64 || !ctB64) return "";

  // 先按声明的版本尝试，失败再回退
  const tryDecrypt = async (key) => {
    const pt = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(_b64ToBuf(ivB64)) },
      key,
      _b64ToBuf(ctB64)
    );
    return new TextDecoder().decode(pt);
  };

  try {
    const key = version === "v2" ? await _deriveKeyV2() : await _deriveKeyV1();
    return await tryDecrypt(key);
  } catch (e1) {
    // 反向回退一次
    try {
      const key = version === "v2" ? await _deriveKeyV1() : await _deriveKeyV2();
      return await tryDecrypt(key);
    } catch (e2) {
      console.error("[CourseHelper] decrypt failed", e1, e2);
      return "";
    }
  }
}

/* 暴露到全局以便 background / options 使用 */
if (typeof self !== "undefined") {
  self.CHCrypto = { encryptText, decryptText };
}
