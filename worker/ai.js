const MODEL = "@cf/google/gemma-4-26b-a4b-it";

function getMessage(body) {
  let value = body.message || body.question || body.prompt || "";
  if (Array.isArray(body.messages)) {
    const last = [...body.messages].reverse().find(x => x && x.role === "user");
    if (last) value = last.content || last.text || value;
  }
  return String(value).trim().slice(0, 1800);
}

async function runAI(env, system, message, maxTokens = 450) {
  if (!env.AI || typeof env.AI.run !== "function") {
    throw new Error("Workers AI binding unavailable");
  }

  const result = await env.AI.run(
    env.HUBBOOSTER_AI_MODEL || MODEL,
    {
      messages: [
        { role: "system", content: system },
        { role: "user", content: message }
      ],
      max_tokens: maxTokens,
      temperature: 0.25
    }
  );

  const answer = result?.response ||
    result?.result?.response ||
    result?.output_text ||
    result?.choices?.[0]?.message?.content;

  if (!answer || typeof answer !== "string") {
    throw new Error("AI returned an empty response");
  }
  return answer.trim();
}

const CUSTOMER_RULES = `
You are Hubbooster's friendly customer support assistant.
Help customers understand social media services, prices, ordering,
payments and order tracking.

Rules:
- Use only the service catalogue supplied in the conversation.
- Service prices are per 1,000 units unless the catalogue says otherwise.
- Never invent services, prices, delivery times or guarantees.
- Explain that customers order through the website order form.
- For order tracking, direct customers to the Track Order section.
  They need their order number and the phone number used at checkout.
- PesaPal payment confirmation does not itself mean an order is delivered.
- Never claim to create orders, receive payments or deliver services.
- Never ask for passwords, cookies, API keys or recovery codes.
- Do not provide fake engagement or bot activity as genuine growth.
- If unsure, direct the customer to WhatsApp support: +254798633512.
- Be concise, polite and helpful.
`;

export async function publicAiChat(request, env, json) {
  const body = await request.json().catch(() => ({}));
  const message = getMessage(body);

  if (!message) {
    return json({ error: "Please enter a message." }, 400);
  }

  let catalogue = [];
  try {
    const rows = await env.DB.prepare(
      "SELECT name, platform, description, price FROM services WHERE active = 1 ORDER BY platform, name LIMIT 100"
    ).all();
    catalogue = rows.results || [];
  } catch (e) {
    console.error("AI catalogue lookup:", e.message);
  }

  const context = catalogue.length
    ? JSON.stringify(catalogue)
    : "The service catalogue is temporarily unavailable. Do not invent prices.";

  try {
    const reply = await runAI(
      env,
      CUSTOMER_RULES + "\nCURRENT ACTIVE SERVICE CATALOGUE:\n" + context,
      message,
      450
    );
    return json({ reply });
  } catch (e) {
    console.error("Customer AI unavailable:", e.message);
    return json({
      reply: "Our AI assistant is temporarily unavailable. You can still browse services, place orders and track existing orders on this website. For help, contact WhatsApp support at +254798633512.",
      unavailable: true
    });
  }
}

const ADMIN_RULES = `
You are Hubbooster's private administrator assistant.
Analyse only the aggregate business statistics provided.
Help with sales, paid revenue, order counts, service performance
and operational trends.

Rules:
- Use only the supplied statistics. Never invent numbers.
- Paid revenue includes only orders marked paid.
- Admin-free orders are not paid revenue.
- Payment does not prove service delivery.
- Do not change orders, payments, prices or customer accounts.
- Do not reveal or request customer names, phone numbers, emails,
  passwords, payment credentials, API keys or other personal data.
- Clearly state when statistics are unavailable.
- Give practical, concise business insights.
`;

export async function adminAiChat(request, env, json) {
  const body = await request.json().catch(() => ({}));
  const message = getMessage(body);

  if (!message) {
    return json({ error: "Enter a question for the admin assistant." }, 400);
  }

  let stats = {};
  let topServices = [];

  try {
    const result = await env.DB.prepare(`
      SELECT
        COUNT(*) AS total_orders,
        COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total ELSE 0 END), 0) AS paid_revenue,
        COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END), 0) AS paid_orders,
        COALESCE(SUM(CASE WHEN payment_status = 'unpaid' THEN 1 ELSE 0 END), 0) AS unpaid_orders,
        COALESCE(SUM(CASE WHEN payment_status = 'admin_free' THEN 1 ELSE 0 END), 0) AS free_orders,
        COALESCE(SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END), 0) AS completed_orders,
        COALESCE(SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END), 0) AS processing_orders,
        COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending_orders,
        COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelled_orders
      FROM orders
    `).first();

    stats = result || {};

    const services = await env.DB.prepare(`
      SELECT
        s.name,
        s.platform,
        COUNT(o.id) AS order_count,
        COALESCE(SUM(
          CASE WHEN o.payment_status = 'paid' THEN o.total ELSE 0 END
        ), 0) AS paid_revenue
      FROM services s
      LEFT JOIN orders o ON o.service_id = s.id
      GROUP BY s.id, s.name, s.platform
      ORDER BY order_count DESC
      LIMIT 10
    `).all();

    topServices = services.results || [];
  } catch (e) {
    console.error("Admin AI analytics:", e.message);
    return json({
      reply: "I could not retrieve the business statistics. Please check the database and try again.",
      unavailable: true
    });
  }

  try {
    const context = JSON.stringify({
      generated_at: new Date().toISOString(),
      aggregate_order_statistics: stats,
      service_performance: topServices
    });

    const reply = await runAI(
      env,
      ADMIN_RULES + "\nCURRENT BUSINESS STATISTICS:\n" + context,
      message,
      650
    );

    return json({ reply, statistics: stats });
  } catch (e) {
    console.error("Admin AI unavailable:", e.message);
    return json({
      reply: "The AI model is temporarily unavailable. Your order statistics were retrieved successfully. Please try the AI question again shortly.",
      statistics: stats,
      unavailable: true
    });
  }
}
