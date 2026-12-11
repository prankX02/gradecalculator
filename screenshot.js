// Vercel serverless function behind the "Import Screenshot" button (the page calls POST /api/screenshot).
//
// Your API key lives in Vercel, never in this file, GitHub, or the browser:
//   Vercel dashboard -> your project -> Settings -> Environment Variables
//     LLM_API_KEY   your key
//     LLM_BASE_URL  your router's OpenAI-compatible URL (ends in /v1, or the full .../chat/completions URL)
//     LLM_MODEL     a model that accepts IMAGE input
// Save, then redeploy so the new values take effect.

const hits = new Map(); // best-effort per-IP limit; resets when the function instance restarts
const MAX_PER_HOUR = 10;

const PROMPT = `This is a screenshot of a student's online grade book. Read the assignment table and reply with ONLY a JSON object, no other text:
{"assignments":[{"name":"assignment name","category":"Assignment Type column","earned":number or null,"possible":number,"dropped":true or false,"date":"YYYY-MM-DD or empty string"}],"categories":[{"name":"category name","weight":number}]}
Rules: keep rows in the same order as the screenshot. Use the Score column ("X out of Y") for earned and possible. If the Points column says Dropped, set dropped true. If there is no score yet, earned is null. Two-digit years mean 20xx. Only include "categories" if a category weighting is visible (weight is the "% Of Grade" value); otherwise use an empty list. Copy numbers exactly; do not guess. Ignore the student's name, ID and other personal details.`;

module.exports = async (req, res) => {
  const fail = (code, msg) => res.status(code).setHeader("Content-Type", "text/plain; charset=utf-8").send(msg);
  if (req.method !== "POST") return fail(405, "Use POST.");

  const { LLM_API_KEY: key, LLM_BASE_URL: base, LLM_MODEL: model } = process.env;
  if (!key || !base || !model) return fail(500, "The server is missing LLM_API_KEY, LLM_BASE_URL or LLM_MODEL in Vercel's environment variables.");

  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "unknown", now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 3600e3);
  if (recent.length >= MAX_PER_HOUR) return fail(429, "Too many screenshots from this connection. Try again in an hour.");
  recent.push(now); hits.set(ip, recent);

  let body = req.body;
  if (typeof body === "string") { try { body = JSON.parse(body); } catch (e) { body = null; } }
  const image = body && body.image;
  if (typeof image !== "string" || !/^data:image\/(png|jpeg|webp);base64,/.test(image) || image.length > 4e6)
    return fail(400, "Send one PNG, JPEG or WebP screenshot under about 3 MB.");

  try {
    const url = /chat\/completions/.test(base) ? base : base.replace(/\/+$/, "") + "/chat/completions";
    const r = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
      body: JSON.stringify({ model, temperature: 0, max_tokens: 4000,
        messages: [{ role: "user", content: [{ type: "text", text: PROMPT }, { type: "image_url", image_url: { url: image } }] }] }),
    });
    const txt = await r.text();
    if (!r.ok) return fail(502, `The model service returned an error (${r.status}): ${txt.slice(0, 200)}`);
    let out = "";
    try { out = JSON.parse(txt).choices[0].message.content || ""; } catch (e) { return fail(502, "Unexpected reply from the model service."); }
    res.status(200).setHeader("Content-Type", "text/plain; charset=utf-8").send(out.replace(/<think>[\s\S]*?<\/think>/g, ""));
  } catch (e) {
    fail(502, "Could not reach the model service.");
  }
};
