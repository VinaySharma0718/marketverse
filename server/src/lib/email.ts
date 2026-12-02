import { config } from "../config.js";

/**
 * Transactional email. Uses Resend's HTTP API when RESEND_API_KEY is set; otherwise (local dev)
 * prints the message — including any verification/reset link — to the server console.
 */
export async function sendEmail(to: string, subject: string, text: string) {
  if (!config.resendApiKey) {
    console.log(`\n[email:dev] To: ${to}\nSubject: ${subject}\n${text}\n`);
    return { delivered: false, dev: true };
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${config.resendApiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: config.emailFrom, to: [to], subject, text }),
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) { console.error("email send failed", res.status, await res.text().catch(() => "")); return { delivered: false, dev: false }; }
  return { delivered: true, dev: false };
}
