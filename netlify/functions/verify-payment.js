const { verifyPayment, purchaseEventId, json } = require("../lib/mp.js");

exports.handler = async (event) => {
  if (event.httpMethod !== "GET") {
    return { statusCode: 405, headers: { Allow: "GET" }, body: "Method not allowed" };
  }

  const paymentId = event.queryStringParameters && event.queryStringParameters.payment_id;
  if (!paymentId || !/^\d+$/.test(paymentId)) {
    return json(400, { verified: false, error: "Falta un identificador de pago válido." });
  }

  try {
    const result = await verifyPayment(paymentId);
    if (!result.verified) return json(200, { verified: false, status: result.status });

    return json(200, {
      verified: result.approved,
      status: result.status,
      amount: result.amount,
      currency: result.currency,
      product: result.productId,
      product_name: result.productTitle,
      payment_id: result.paymentId,
      event_id: purchaseEventId(result.paymentId)
    });
  } catch {
    return json(502, { verified: false, error: "Error al verificar el pago." });
  }
};
