import { getEnts, setEnts } from "./d1.js";
import type { Env } from "./cf-types.js";

// Apple Root CA - G3 & G2 SHA-256 fingerprints (DER)
const APPLE_ROOT_SHA256 = new Set<string>([
  "63343abfb89a6a03ebb57e9b3f5fa7be7c4f5c756f3017b3a8c488c3653e9179", // Apple Root CA - G3
  "c2b9b042dd57830e7d117dac55ac8ae19407d38e41d88f3215bc3a890444a050", // Apple Root CA - G2
]);

const KNOWN_PRODUCTS = new Set<string>([
  "topspots.2027",
  "topspots.2026",
  "all",
  "goliatmusseron_solo",
  "blandad_korg_1",
  "blandad_korg_2",
  "blandad_korg_3",
  "blandad_korg_4",
  "blandad_korg_5",
  "blandad_korg_6",
  "blandad_korg_7",
  "blandad_korg_8",
  "syd_adellov_kalk",
  "nordlig_fuktig_profil",
  "single.species",
]);

interface DerTlv {
  tag: number;
  headerLen: number;
  len: number;
  valueStart: number;
  end: number;
  raw: Uint8Array;
  value: Uint8Array;
}

function readDerTlv(buf: Uint8Array, offset: number): DerTlv {
  if (offset >= buf.length) throw new Error("DER EOF");
  const tag = buf[offset];
  let idx = offset + 1;
  if (idx >= buf.length) throw new Error("DER truncated length");
  const firstLen = buf[idx++];
  let len = 0;
  if ((firstLen & 0x80) === 0) {
    len = firstLen;
  } else {
    const numBytes = firstLen & 0x7f;
    if (numBytes === 0 || numBytes > 4 || idx + numBytes > buf.length) {
      throw new Error("DER invalid length");
    }
    for (let i = 0; i < numBytes; i++) {
      len = (len << 8) | buf[idx++];
    }
  }
  const valueStart = idx;
  const end = valueStart + len;
  if (end > buf.length) throw new Error("DER element exceeds buffer");
  return {
    tag,
    headerLen: valueStart - offset,
    len,
    valueStart,
    end,
    raw: buf.subarray(offset, end),
    value: buf.subarray(valueStart, end),
  };
}

function readDerChildren(buf: Uint8Array): DerTlv[] {
  const out: DerTlv[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const tlv = readDerTlv(buf, pos);
    out.push(tlv);
    pos = tlv.end;
  }
  return out;
}

function parseAsn1Time(tlv: DerTlv): number {
  const txt = new TextDecoder().decode(tlv.value).trim();
  if (tlv.tag === 0x17) {
    // UTCTime: YYMMDDHHMMSSZ
    const m = /^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(txt);
    if (!m) throw new Error("Ogiltig UTCTime");
    const yy = Number(m[1]);
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  }
  if (tlv.tag === 0x18) {
    // GeneralizedTime: YYYYMMDDHHMMSSZ
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/.exec(txt);
    if (!m) throw new Error("Ogiltig GeneralizedTime");
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  }
  throw new Error("Okänt datumformat i certifikat");
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function containsBytes(haystack: Uint8Array, needle: Uint8Array): boolean {
  if (needle.length === 0 || needle.length > haystack.length) return false;
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

// OID 1.2.840.10045.3.1.7 (prime256v1 / P-256) = 06 08 2a 86 48 ce 3d 03 01 07
const OID_P256 = new Uint8Array([0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07]);
// OID 1.3.132.0.34 (secp384r1 / P-384) = 06 05 2b 81 04 00 22
const OID_P384 = new Uint8Array([0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x22]);
// Apple StoreKit Leaf OID 1.2.840.113635.100.6.11.1 = 06 0a 2a 86 48 86 f7 63 64 06 0b 01
const OID_APPLE_STOREKIT_LEAF = new Uint8Array([0x06, 0x0a, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x63, 0x64, 0x06, 0x0b, 0x01]);
// Apple WWDR Intermediate OID 1.2.840.113635.100.6.2.1 = 06 0a 2a 86 48 86 f7 63 64 06 02 01
const OID_APPLE_WWDR_INT = new Uint8Array([0x06, 0x0a, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x63, 0x64, 0x06, 0x02, 0x01]);

interface ParsedCert {
  der: Uint8Array;
  tbsRaw: Uint8Array;
  issuerRaw: Uint8Array;
  subjectRaw: Uint8Array;
  notBefore: number;
  notAfter: number;
  spkiRaw: Uint8Array;
  curve: "P-256" | "P-384";
  sigDer: Uint8Array;
}

function parseX509(der: Uint8Array): ParsedCert {
  const root = readDerTlv(der, 0);
  if (root.tag !== 0x30) throw new Error("Certifikat saknar yttre SEQUENCE");
  const top = readDerChildren(root.value);
  if (top.length < 3) throw new Error("Certifikat saknar fält");
  const tbs = top[0];
  const sigBitStr = top[2];
  if (tbs.tag !== 0x30 || sigBitStr.tag !== 0x03 || sigBitStr.value.length < 2) {
    throw new Error("Ogiltig certifikatstruktur");
  }
  const tbsChildren = readDerChildren(tbs.value);
  const idx = tbsChildren[0]?.tag === 0xa0 ? 1 : 0;
  if (tbsChildren.length < idx + 6) throw new Error("TBSCertificate saknar fält");

  const issuerRaw = tbsChildren[idx + 2].raw;
  const validity = readDerChildren(tbsChildren[idx + 3].value);
  if (validity.length < 2) throw new Error("Certifikat saknar validity");
  const notBefore = parseAsn1Time(validity[0]);
  const notAfter = parseAsn1Time(validity[1]);
  const subjectRaw = tbsChildren[idx + 4].raw;
  const spki = tbsChildren[idx + 5];
  const curve: "P-256" | "P-384" = containsBytes(spki.raw, OID_P384)
    ? "P-384"
    : containsBytes(spki.raw, OID_P256)
      ? "P-256"
      : (() => {
          throw new Error("Ej stödd EC-kurva i certifikat");
        })();

  return {
    der,
    tbsRaw: tbs.raw,
    issuerRaw,
    subjectRaw,
    notBefore,
    notAfter,
    spkiRaw: spki.raw,
    curve,
    sigDer: sigBitStr.value.subarray(1), // hoppa över unused-bits byte
  };
}

function derEcdsaToP1363(derSig: Uint8Array, coordLen: number): Uint8Array {
  const seq = readDerTlv(derSig, 0);
  if (seq.tag !== 0x30) throw new Error("ECDSA-signatur ej SEQUENCE");
  const parts = readDerChildren(seq.value);
  if (parts.length !== 2 || parts[0].tag !== 0x02 || parts[1].tag !== 0x02) {
    throw new Error("ECDSA-signatur saknar r/s INTEGER");
  }
  const out = new Uint8Array(coordLen * 2);
  for (let p = 0; p < 2; p++) {
    let v = parts[p].value;
    while (v.length > 0 && v[0] === 0x00) v = v.subarray(1);
    if (v.length > coordLen) throw new Error("ECDSA-koordinat för lång");
    out.set(v, p * coordLen + (coordLen - v.length));
  }
  return out;
}

function b64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64UrlToBytes(b64url: string): Uint8Array {
  const pad = b64url.length % 4 === 0 ? "" : "=".repeat(4 - (b64url.length % 4));
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + pad;
  return b64ToBytes(b64);
}

function toBuf(u: Uint8Array): ArrayBuffer {
  const out = new Uint8Array(u.byteLength);
  out.set(u);
  return out.buffer;
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", toBuf(data));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function verifyCertSignature(subjectCert: ParsedCert, issuerCert: ParsedCert): Promise<boolean> {
  const key = await crypto.subtle.importKey(
    "spki",
    toBuf(issuerCert.spkiRaw),
    { name: "ECDSA", namedCurve: issuerCert.curve },
    false,
    ["verify"],
  );
  const coordLen = issuerCert.curve === "P-384" ? 48 : 32;
  const hash = issuerCert.curve === "P-384" ? "SHA-384" : "SHA-256";
  const rawSig = derEcdsaToP1363(subjectCert.sigDer, coordLen);
  return await crypto.subtle.verify({ name: "ECDSA", hash }, key, toBuf(rawSig), toBuf(subjectCert.tbsRaw));
}

export interface VerifiedStoreKitPayload {
  transactionId: string;
  originalTransactionId: string;
  bundleId: string;
  productId: string;
  purchaseDate?: number;
  expiresDate?: number;
  revocationDate?: number;
  environment?: string;
  appAccountToken?: string;
}

export async function verifyAppleStoreKitJws(
  jws: string,
  env: Env,
  nowMs = Date.now(),
): Promise<VerifiedStoreKitPayload> {
  const parts = jws.trim().split(".");
  if (parts.length !== 3) throw new Error("Ogiltigt JWS-format");
  const [headerB64, payloadB64, sigB64] = parts;

  const header = JSON.parse(new TextDecoder().decode(b64UrlToBytes(headerB64))) as {
    alg?: string;
    x5c?: string[];
  };
  const payload = JSON.parse(new TextDecoder().decode(b64UrlToBytes(payloadB64))) as VerifiedStoreKitPayload;

  if (header.alg !== "ES256") throw new Error(`Otillåten JWS-algoritm: ${header.alg ?? "saknas"}`);

  const expectedBundle = (env.APP_BUNDLE_ID || "se.naturradar.svampradar").trim();
  if (payload.bundleId !== expectedBundle) {
    throw new Error(`Fel bundleId: ${payload.bundleId ?? "saknas"}`);
  }
  if (!payload.productId || !KNOWN_PRODUCTS.has(payload.productId)) {
    throw new Error(`Okänt productId: ${payload.productId ?? "saknas"}`);
  }
  if (!payload.transactionId || !payload.originalTransactionId) {
    throw new Error("Saknar transactionId");
  }
  if (payload.revocationDate != null) {
    throw new Error("Transaktionen är återkallad (revoked)");
  }

  // Tillåt lokal Xcode .storekit-testning endast när ALLOW_QUERY_ENTS === "1"
  if (payload.environment === "Xcode") {
    if (env.ALLOW_QUERY_ENTS !== "1") {
      throw new Error("Xcode-testkvitto avvisat i produktionsläge");
    }
    return payload;
  }

  if (!Array.isArray(header.x5c) || header.x5c.length < 2 || header.x5c.length > 5) {
    throw new Error("Saknar x5c-certifikatkedja");
  }

  const certs = header.x5c.map((b64) => parseX509(b64ToBytes(b64)));
  for (let i = 0; i < certs.length; i++) {
    if (nowMs < certs[i].notBefore || nowMs > certs[i].notAfter) {
      throw new Error(`Certifikat ${i} utgånget eller ej giltigt ännu`);
    }
  }

  // Verifiera Apple-specifika StoreKit/WWDR-extensions på leaf & intermediate
  if (!containsBytes(certs[0].der, OID_APPLE_STOREKIT_LEAF)) {
    throw new Error("Leaf-certifikat saknar Apple StoreKit OID");
  }
  if (!containsBytes(certs[1].der, OID_APPLE_WWDR_INT)) {
    throw new Error("Intermediate-certifikat saknar Apple WWDR OID");
  }

  // Verifiera hela kedjan: leaf -> intermediate -> ... -> root
  for (let i = 0; i < certs.length - 1; i++) {
    if (!bytesEqual(certs[i].issuerRaw, certs[i + 1].subjectRaw)) {
      throw new Error(`Issuer/Subject-mismatch vid länk ${i}`);
    }
    const okLink = await verifyCertSignature(certs[i], certs[i + 1]);
    if (!okLink) throw new Error(`Ogiltig certifikatsignatur vid länk ${i}`);
  }

  // Verifiera root mot pinnad Apple Root CA - G3 / G2 + självsignatur
  const rootCert = certs[certs.length - 1];
  const rootFp = await sha256Hex(rootCert.der);
  if (!APPLE_ROOT_SHA256.has(rootFp)) {
    throw new Error(`Opålitlig root-CA (${rootFp.slice(0, 12)})`);
  }
  const okRootSelf = await verifyCertSignature(rootCert, rootCert);
  if (!okRootSelf) throw new Error("Ogiltig root-självsignatur");

  // Verifiera JWS-payloadens ES256-signatur mot leaf-certifikatets publika nyckel
  if (certs[0].curve !== "P-256") throw new Error("Leaf-nyckel måste vara P-256 för ES256");
  const leafKey = await crypto.subtle.importKey(
    "spki",
    toBuf(certs[0].spkiRaw),
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const sigBytes = b64UrlToBytes(sigB64);
  if (sigBytes.length !== 64) throw new Error("Ogiltig ES256-signaturlängd");
  const signedInput = new TextEncoder().encode(`${headerB64}.${payloadB64}`);
  const validJws = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, leafKey, toBuf(sigBytes), toBuf(signedInput));
  if (!validJws) throw new Error("Ogiltig JWS-signatur");

  return payload;
}

let txSchemaReady = false;
async function ensureVerifiedTxSchema(env: Env): Promise<void> {
  if (txSchemaReady || !env.DB) return;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS verified_transactions (
      app_id TEXT NOT NULL,
      transaction_id TEXT NOT NULL,
      original_transaction_id TEXT NOT NULL,
      device TEXT NOT NULL,
      product_id TEXT NOT NULL,
      entitlement TEXT NOT NULL,
      environment TEXT NOT NULL,
      expires_at INTEGER,
      verified_at INTEGER NOT NULL,
      PRIMARY KEY (app_id, transaction_id)
    )`
  ).run();
  txSchemaReady = true;
}

export async function handleVerifyReceipt(
  request: Request,
  env: Env,
  securityHeaders: Record<string, string>,
): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    device?: string;
    jws?: string;
    species?: string;
    transactions?: Array<{ jws?: string; species?: string }>;
    ents?: string[];
  } | null;

  const device = String(body?.device ?? "").trim();
  if (!device) {
    return Response.json({ ok: false, error: "device krävs" }, { status: 400, headers: securityHeaders });
  }

  // Dev-fallback endast när ALLOW_QUERY_ENTS === "1" och ingen JWS skickats
  if (!body?.jws && !Array.isArray(body?.transactions)) {
    if (env.ALLOW_QUERY_ENTS === "1" && Array.isArray(body?.ents)) {
      await setEnts(env, device, body.ents);
      return Response.json({ ok: true, entitlements: body.ents, mode: "dev" }, { headers: securityHeaders });
    }
    return Response.json(
      { ok: false, error: "jws_required", message: "Signerad StoreKit 2 JWS krävs." },
      { status: 400, headers: securityHeaders },
    );
  }

  const items: Array<{ jws: string; species?: string }> = [];
  if (typeof body?.jws === "string" && body.jws.trim()) {
    items.push({ jws: body.jws.trim(), species: body.species });
  }
  if (Array.isArray(body?.transactions)) {
    for (const it of body.transactions.slice(0, 30)) {
      if (it && typeof it.jws === "string" && it.jws.trim()) {
        items.push({ jws: it.jws.trim(), species: it.species });
      }
    }
  }
  if (!items.length) {
    return Response.json({ ok: false, error: "empty_jws_list" }, { status: 400, headers: securityHeaders });
  }

  await ensureVerifiedTxSchema(env);
  const appId = (env.APP_ID || "svampradar").trim();
  const nowMs = Date.now();
  const currentEnts = new Set<string>(await getEnts(env, device));
  const verifiedList: Array<{ productId: string; entitlement: string; transactionId: string; active: boolean }> = [];

  for (const item of items) {
    let tx: VerifiedStoreKitPayload;
    try {
      tx = await verifyAppleStoreKitJws(item.jws, env, nowMs);
    } catch (e) {
      return Response.json(
        { ok: false, error: "invalid_jws", detail: (e as Error).message },
        { status: 403, headers: securityHeaders },
      );
    }

    const isExpired = typeof tx.expiresDate === "number" && Number.isFinite(tx.expiresDate) && tx.expiresDate <= nowMs;
    let entitlement = tx.productId;

    if (tx.productId === "single.species") {
      // Kontrollera om denna transactionId redan är bunden till en art i D1
      const existing = await env.DB.prepare(
        "SELECT entitlement FROM verified_transactions WHERE app_id = ?1 AND (transaction_id = ?2 OR original_transaction_id = ?3) LIMIT 1"
      )
        .bind(appId, tx.transactionId, tx.originalTransactionId)
        .first<{ entitlement: string }>();

      if (existing?.entitlement) {
        entitlement = existing.entitlement;
      } else {
        const cleanSpecies = String(item.species || "")
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, "");
        const canonical = cleanSpecies === "goliatmusseron" ? "jattemusseron" : cleanSpecies;
        if (!canonical || canonical === "jattemusseron") {
          return Response.json(
            { ok: false, error: "invalid_single_species", message: "Giltig art krävs för single.species." },
            { status: 400, headers: securityHeaders },
          );
        }
        entitlement = `species:${canonical}`;
      }
    }

    await env.DB.prepare(
      `INSERT INTO verified_transactions (app_id, transaction_id, original_transaction_id, device, product_id, entitlement, environment, expires_at, verified_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
       ON CONFLICT(app_id, transaction_id) DO UPDATE SET device = excluded.device, expires_at = excluded.expires_at, verified_at = excluded.verified_at`
    )
      .bind(
        appId,
        tx.transactionId,
        tx.originalTransactionId,
        device,
        tx.productId,
        entitlement,
        tx.environment || "Production",
        tx.expiresDate ?? null,
        nowMs,
      )
      .run();

    if (isExpired) {
      currentEnts.delete(entitlement);
      if (entitlement.startsWith("topspots.")) {
        currentEnts.delete("topspots:" + entitlement.slice(9));
      }
    } else {
      currentEnts.add(entitlement);
    }

    verifiedList.push({
      productId: tx.productId,
      entitlement,
      transactionId: tx.transactionId,
      active: !isExpired,
    });
  }

  const nextEnts = [...currentEnts];
  await setEnts(env, device, nextEnts);

  return Response.json(
    {
      ok: true,
      entitlements: nextEnts,
      verified: verifiedList,
    },
    { headers: { ...securityHeaders, "Cache-Control": "no-store" } },
  );
}
