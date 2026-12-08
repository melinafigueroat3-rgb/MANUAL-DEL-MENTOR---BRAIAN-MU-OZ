const { PRODUCTS, isLive, getToken, tokenName, buildExternalReference, json } = require("../lib/mp.js");

exports.handler = async (event) => {
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers: { Allow: "POST" }, body: "Method not allowed" };
  }

  const token = getToken();
  if (!token) return json(500, { error: `Falta configurar ${tokenName()} en Netlify.` });

  let input;
  try { input = JSON.parse(event.body || "{}"); }
  catch { return json(400, { error: "Solicitud inválida." }); }

  const product = PRODUCTS[input.product_id];
  if (!product) return json(400, { error: "Producto inválido." });

  // En producción usa SITE_URL; en vistas previas, la dirección de esa versión.
  const baseUrl = (isLive() && process.env.SITE_URL) || process.env.DEPLOY_PRIME_URL || process.env.URL;
  if (!baseUrl) return json(500, { error: "No se pudo determinar la URL del sitio." });
  const site = baseUrl.replace(/\/+$/, "");

  // Datos para que Meta reconozca al comprador cuando llegue el aviso del pago.
  const headers = lowerKeys(event.headers);
  const metadata = {
    product_id: input.product_id,
    fbp: clean(input.fbp, /^fb\.\d+\.\d+\.\d+$/),
    fbc: clean(input.fbc, /^fb\.\d+\.\d+\..+$/),
    client_user_agent: clean(headers["user-agent"]),
    client_ip: clean(headers["x-nf-client-connection-ip"] || (headers["x-forwarded-for"] || "").split(",")[0].trim()),
    source_url: clean(input.source_url, /^https:\/\//)
  };
  Object.keys(metadata).forEach((k) => { if (!metadata[k]) delete metadata[k]; });

  try {
    const response = await fetch("https://api.mercadopago.com/checkout/preferences", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        items: [{
          id: input.product_id,
          title: product.title,
          quantity: 1,
          currency_id: "ARS",
          unit_price: product.price
        }],
        external_reference: buildExternalReference(token, input.product_id),
        metadata,
        notification_url: `${site}/.netlify/functions/mp-webhook`,
        back_urls: {
          success: `${site}/gracias.html`,
          pending: `${site}/gracias.html`,
          failure: `${site}/gracias.html`
        },
        auto_return: "approved"
      })
    });

    const data = await response.json();
    if (!response.ok) {
      return json(502, { error: "Mercado Pago no pudo crear el checkout.", detail: data.message || data.error || "Error de API" });
    }

    // Modo prueba: solo el checkout de prueba. Modo real: solo el checkout real.
    const checkoutUrl = isLive() ? data.init_point : data.sandbox_init_point;
    const allowedHosts = isLive()
      ? new Set(["www.mercadopago.com.ar", "mercadopago.com.ar"])
      : new Set(["sandbox.mercadopago.com.ar", "sandbox.mercadopago.com"]);

    let parsedUrl;
    try { parsedUrl = new URL(checkoutUrl); } catch {}
    if (!parsedUrl || parsedUrl.protocol !== "https:" || !allowedHosts.has(parsedUrl.hostname)) {
      return json(502, { error: "El enlace recibido no corresponde al entorno de pago esperado. No se abrió ningún checkout." });
    }

    return json(200, { checkout_url: parsedUrl.href });
  } catch {
    return json(502, { error: "No se pudo conectar con Mercado Pago." });
  }
};

function lowerKeys(obj) {
  const out = {};
  Object.keys(obj || {}).forEach((k) => { out[k.toLowerCase()] = obj[k]; });
  return out;
}

function clean(value, pattern) {
  if (typeof value !== "string") return "";
  const v = value.trim().slice(0, 500);
  if (!v || (pattern && !pattern.test(v))) return "";
  return v;
}
