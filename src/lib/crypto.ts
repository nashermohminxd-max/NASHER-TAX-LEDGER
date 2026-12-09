function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

export function randomHex(byteLength = 32): string {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength));
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function hashPassword(
  password: string,
  existingSaltB64?: string
): Promise<{ hash: string; salt: string }> {
  const saltBytes = existingSaltB64
    ? fromBase64(existingSaltB64)
    : crypto.getRandomValues(new Uint8Array(16));
  const saltBuffer = new Uint8Array(saltBytes).buffer;

  const encoder = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    encoder.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );

  const derived = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltBuffer,
      iterations: 120000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );

  return {
    hash: toBase64(new Uint8Array(derived)),
    salt: toBase64(saltBytes),
  };
}

export async function verifyPassword(
  password: string,
  storedHash: string,
  storedSalt: string
): Promise<boolean> {
  const { hash } = await hashPassword(password, storedSalt);
  if (hash.length !== storedHash.length) return false;
  let diff = 0;
  for (let i = 0; i < hash.length; i++) {
    diff |= hash.charCodeAt(i) ^ storedHash.charCodeAt(i);
  }
  return diff === 0;
}

async function deriveAesKeyFromPassword(password: string, saltBytes: Uint8Array): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: new Uint8Array(saltBytes).buffer,
      iterations: 120000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptSecretWithPassword(
  plaintext: string,
  password: string
): Promise<{ wrapSalt: string; wrappedIv: string; wrappedVaultKey: string }> {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const ivBytes = crypto.getRandomValues(new Uint8Array(12));
  const aesKey = await deriveAesKeyFromPassword(password, saltBytes);
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: new Uint8Array(ivBytes).buffer },
    aesKey,
    encoded
  );
  return {
    wrapSalt: toBase64(saltBytes),
    wrappedIv: toBase64(ivBytes),
    wrappedVaultKey: toBase64(new Uint8Array(cipherBuffer)),
  };
}

export async function decryptSecretWithPassword(
  wrappedVaultKeyB64: string,
  wrappedIvB64: string,
  wrapSaltB64: string,
  password: string
): Promise<string> {
  const saltBytes = fromBase64(wrapSaltB64);
  const ivBytes = fromBase64(wrappedIvB64);
  const cipherBytes = fromBase64(wrappedVaultKeyB64);
  const aesKey = await deriveAesKeyFromPassword(password, saltBytes);
  const plainBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(ivBytes).buffer },
    aesKey,
    new Uint8Array(cipherBytes).buffer
  );
  return new TextDecoder().decode(plainBuffer);
}

export async function generateAdminKeyPair(): Promise<{
  publicKeyB64: string;
  privateKeyB64: string;
}> {
  const keyPair = await crypto.subtle.generateKey(
    {
      name: 'RSA-OAEP',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['encrypt', 'decrypt']
  );
  const spki = await crypto.subtle.exportKey('spki', keyPair.publicKey);
  const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey);
  return {
    publicKeyB64: toBase64(new Uint8Array(spki)),
    privateKeyB64: toBase64(new Uint8Array(pkcs8)),
  };
}

export async function encryptWithAdminPublicKey(
  publicKeyB64: string,
  plaintext: string
): Promise<string> {
  const spkiBytes = fromBase64(publicKeyB64);
  const publicKey = await crypto.subtle.importKey(
    'spki',
    new Uint8Array(spkiBytes).buffer,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['encrypt']
  );
  const encrypted = await crypto.subtle.encrypt(
    { name: 'RSA-OAEP' },
    publicKey,
    new TextEncoder().encode(plaintext)
  );
  return toBase64(new Uint8Array(encrypted));
}

export async function decryptWithAdminPrivateKey(
  privateKeyB64: string,
  ciphertextB64: string
): Promise<string> {
  const pkcs8Bytes = fromBase64(privateKeyB64);
  const privateKey = await crypto.subtle.importKey(
    'pkcs8',
    new Uint8Array(pkcs8Bytes).buffer,
    { name: 'RSA-OAEP', hash: 'SHA-256' },
    false,
    ['decrypt']
  );
  const decrypted = await crypto.subtle.decrypt(
    { name: 'RSA-OAEP' },
    privateKey,
    new Uint8Array(fromBase64(ciphertextB64)).buffer
  );
  return new TextDecoder().decode(decrypted);
}
