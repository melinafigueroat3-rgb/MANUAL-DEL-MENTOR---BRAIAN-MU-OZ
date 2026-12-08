// Aviso de Mercado Pago: registra la venta en Meta aunque el comprador no vuelva a la página de gracias.
const crypto = require("node:crypto");
const { verifyPayment, sendCapiPurchase, purchaseEventId, json } = require("../lib/mp.js");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers: { Allow: "POST" }, body: "Method not allowed" };
  }

  const query = event.queryStringParameters || {};
  let body = {};
  try { body = JSON.parse(event.body || "{}"); } catch {}

  const type = query.type || query.topic || body.type || body.topic || "";
  const dataId = String(query["data.id"] || (body.data && body.data.id) || query.id || "");

  // Validar la firma (x-signature) con la clave secreta de los webhooks.
  const headers = lowerKeys(event.headers);
  const secret = process.env.MP_WEBHOOK_SECRET;
  if (headers["x-signature"]) {
    if (!secret || !validSignature(headers["x-signature"], headers["x-request-id"], query["data.id"] || dataId, secret)) {
      console.warn("mp-webhook: firma inválida");
      return json(401, { ok: false });
    }
  } else if (secret) {
    // Sin firma: seguimos igual, porque el pago se consulta directo a Mercado Pago con nuestro token
    // y un aviso falso no puede crear una venta.
    console.warn("mp-webhook: aviso sin x-signature");
  }

  if (type !== "payment" || !/^\d+$/.test(dataId)) {
    return json(200, { ok: true, ignored: true });
  }

  let result;
  try {
    result = await verifyPayment(dataId);
  } catch (error) {
    console.error("mp-webhook: no se pudo consultar el pago", dataId, error.message);
    return json(500, { ok: false }); // Mercado Pago reintenta más tarde.
  }

  if (!result.verified || !result.approved) {
    return json(200, { ok: true, status: result.status, sent: false });
  }

  // Sin token de la API de Conversiones: la venta se mide solo con el píxel en la página de gracias.
  if (!process.env.META_PIXEL_ID || !process.env.META_CAPI_TOKEN) {
    console.log("mp-webhook: pago aprobado, API de Conversiones sin configurar", purchaseEventId(result.paymentId));
    return json(200, { ok: true, sent: false, reason: "capi_not_configured" });
  }

  try {
    await sendCapiPurchase(result);
    console.log("mp-webhook: Purchase enviado a Meta", purchaseEventId(result.paymentId), result.amount, result.currency);
    return json(200, { ok: true, sent: true });
  } catch (error) {
    console.error("mp-webhook: error enviando a Meta", error.message);
    return json(500, { ok: false }); // Reintento: Meta descarta duplicados por event_id.
  }
};

// Según la documentación de webhooks de Mercado Pago:
// plantilla "id:[data.id];request-id:[x-request-id];ts:[ts];" firmada con HMAC-SHA256.
function validSignature(signatureHeader, requestId, dataId, secret) {
  const parts = {};
  String(signatureHeader).split(",").forEach((piece) => {
    const [k, v] = piece.split("=").map((s) => (s || "").trim());
    if (k && v) parts[k] = v;
  });
  if (!parts.ts || !parts.v1) return false;

  let manifest = "";
  if (dataId) manifest += `id:${/^[a-z0-9]+$/i.test(dataId) ? String(dataId).toLowerCase() : dataId};`;
  if (requestId) manifest += `request-id:${requestId};`;
  manifest += `ts:${parts.ts};`;

  const expected = Buffer.from(crypto.createHmac("sha256", secret).update(manifest).digest("hex"), "hex");
  const received = Buffer.from(parts.v1, "hex");
  return received.length === expected.length && crypto.timingSafeEqual(received, expected);
}

function lowerKeys(obj) {
  const out = {};
  Object.keys(obj || {}).forEach((k) => { out[k.toLowerCase()] = obj[k]; });
  return out;
}
