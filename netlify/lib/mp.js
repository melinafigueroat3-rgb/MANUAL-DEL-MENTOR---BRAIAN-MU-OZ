// Código compartido por las funciones de Mercado Pago y Meta.
// Los tokens se leen SOLO de las variables de entorno de Netlify.
const crypto = require("node:crypto");

// El precio sale siempre del servidor, nunca del navegador.
const PRODUCTS = {
  manual: { title: "Manual del Mentor", price: 25000 },
  consultoria: { title: "Consultoría individual", price: 250000 }
};

// MP_MODE = "live" para cobrar de verdad. Cualquier otro valor (o vacío) = modo prueba.
function isLive() {
  return String(process.env.MP_MODE || "").toLowerCase() === "live";
}

function getToken() {
  return isLive() ? process.env.MP_ACCESS_TOKEN : process.env.MERCADOPAGO_ACCESS_TOKEN_TEST;
}

function tokenName() {
  return isLive() ? "MP_ACCESS_TOKEN" : "MERCADOPAGO_ACCESS_TOKEN_TEST";
}

function referencePrefix() {
  return isLive() ? "mdmpx" : "mdmpx_test";
}

function sign(token, payload) {
  return crypto.createHmac("sha256", token).update(payload).digest("hex");
}

// Identificador único y firmado por intento de compra.
function buildExternalReference(token, productId) {
  const payload = `${referencePrefix()}|${productId}|${crypto.randomUUID()}`;
  return `${payload}|${sign(token, payload)}`;
}

// Consulta el pago en Mercado Pago y comprueba que sea nuestro, con el monto y la moneda correctos.
// Devuelve { found:false } si no se pudo consultar, o el detalle del pago verificado.
async function verifyPayment(paymentId) {
  const token = getToken();
  if (!token) throw new Error(`Falta configurar ${tokenName()} en Netlify.`);
  if (!/^\d+$/.test(String(paymentId || ""))) return { found: false, verified: false, status: "unknown" };

  const response = await fetch(`https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  if (response.status === 404) return { found: false, verified: false, status: "unknown" };
  if (!response.ok) throw new Error(`Mercado Pago respondió ${response.status}`);

  const payment = await response.json();
  const status = safeStatus(payment.status);
  const reference = String(payment.external_reference || "");
  const match = reference.match(/^(mdmpx_test|mdmpx)\|(manual|consultoria)\|([0-9a-f-]{36})\|([0-9a-f]{64})$/i);
  if (!match || match[1] !== referencePrefix()) return { found: true, verified: false, status };

  const productId = match[2];
  const expected = Buffer.from(sign(token, `${match[1]}|${productId}|${match[3]}`), "hex");
  const received = Buffer.from(match[4], "hex");
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) {
    return { found: true, verified: false, status };
  }

  const product = PRODUCTS[productId];
  const ok =
    Number(payment.transaction_amount) === product.price &&
    payment.currency_id === "ARS" &&
    payment.live_mode === isLive();
  if (!ok) return { found: true, verified: false, status };

  return {
    found: true,
    verified: true,
    status,
    approved: status === "approved",
    productId,
    productTitle: product.title,
    amount: Number(payment.transaction_amount),
    currency: payment.currency_id,
    paymentId: String(payment.id),
    payment
  };
}

function safeStatus(status) {
  return ["approved", "pending", "rejected", "in_process", "cancelled"].includes(status) ? status : "unknown";
}

// El mismo event_id lo usan el navegador (píxel) y el servidor (API de Conversiones):
// así Meta cuenta una sola compra.
function purchaseEventId(paymentId) {
  return `mp-${paymentId}`;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

// Envía el Purchase a la API de Conversiones de Meta.
async function sendCapiPurchase(result) {
  const pixelId = process.env.META_PIXEL_ID;
  const capiToken = process.env.META_CAPI_TOKEN;
  if (!pixelId || !capiToken) throw new Error("Faltan META_PIXEL_ID o META_CAPI_TOKEN en Netlify.");

  const payment = result.payment;
  const meta = payment.metadata || {};
  const siteUrl = (process.env.SITE_URL || process.env.URL || "").replace(/\/+$/, "");

  const userData = {};
  if (meta.fbp) userData.fbp = String(meta.fbp);
  if (meta.fbc) userData.fbc = String(meta.fbc);
  if (meta.client_user_agent) userData.client_user_agent = String(meta.client_user_agent);
  if (meta.client_ip) userData.client_ip_address = String(meta.client_ip);
  const email = payment.payer && payment.payer.email;
  if (email) userData.em = [sha256(String(email).trim().toLowerCase())];

  const approvedAt = Date.parse(payment.date_approved || payment.date_created || "");
  const eventTime = Number.isFinite(approvedAt) ? Math.floor(approvedAt / 1000) : Math.floor(Date.now() / 1000);

  const body = {
    data: [{
      event_name: "Purchase",
      event_id: purchaseEventId(result.paymentId),
      event_time: Math.min(eventTime, Math.floor(Date.now() / 1000)),
      action_source: "website",
      event_source_url: String(meta.source_url || (siteUrl ? `${siteUrl}/` : "")),
      user_data: userData,
      custom_data: {
        value: result.amount,
        currency: result.currency,
        content_name: result.productTitle,
        content_ids: [result.productId],
        content_type: "product"
      }
    }]
  };
  // Opcional: código de "Probar eventos" del Administrador de eventos, solo mientras se prueba.
  if (process.env.META_TEST_EVENT_CODE) body.test_event_code = process.env.META_TEST_EVENT_CODE;

  const version = process.env.META_API_VERSION || "v23.0";
  const response = await fetch(
    `https://graph.facebook.com/${version}/${encodeURIComponent(pixelId)}/events?access_token=${encodeURIComponent(capiToken)}`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const msg = (data.error && data.error.message) || `HTTP ${response.status}`;
    throw new Error(`Meta rechazó el evento: ${msg}`);
  }
  return data;
}

function json(statusCode, value) {
  return {
    statusCode,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
    body: JSON.stringify(value)
  };
}

module.exports = {
  PRODUCTS,
  isLive,
  getToken,
  tokenName,
  buildExternalReference,
  verifyPayment,
  purchaseEventId,
  sendCapiPurchase,
  json
};
