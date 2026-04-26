/**
 * B2B Cold Outreach Bot
 * Reads real company domains from leads.json
 * Finds emails on their websites → AI cold email → sends via Gmail
 * Runs every 3 hours on GitHub Actions (24/7 without PC)
 */

const Anthropic  = require("@anthropic-ai/sdk");
const https      = require("https");
const http       = require("http");
const nodemailer = require("nodemailer");
const fs         = require("fs");

const ANTHROPIC_KEY  = process.env.ANTHROPIC_API_KEY;
const GMAIL_ADDR     = process.env.GMAIL_ADDRESS || "jawadhussainofficial1499@gmail.com";
const GMAIL_PASS     = process.env.GMAIL_APP_PASSWORD;
const CONTACTED_FILE = "contacted.txt";
const LOG_FILE       = "outreach_log.csv";
const LEADS_FILE     = "leads.json";

const JAWAD_BIO = `
Name: Jawad Hussain | Company: JAIDI
Specialty: AI Automation Systems for Business Growth
Services: AI Chatbots, AI Voice Agents, GoHighLevel CRM, Sales Funnel Automation, n8n Workflows
Proof: Helped a Dubai cafe go from 8 to 23 bookings/month in 6 weeks with AI
WhatsApp: +923105625839 | Email: jawadhussainofficial1499@gmail.com
`;

// ─── EMAIL PATTERNS ────────────────────────────────────────────────────────
// For each domain, try these patterns (most likely to exist for small businesses)
function emailPatterns(domain) {
  return [
    `info@${domain}`,
    `contact@${domain}`,
    `hello@${domain}`,
  ];
}

// ─── HTTP HELPER ──────────────────────────────────────────────────────────────
function httpGet(url, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const lib = url.startsWith("https") ? https : http;
    try {
      const req = lib.get(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,*/*;q=0.9",
          "Accept-Language": "en-US,en;q=0.9",
        },
        timeout: timeoutMs,
      }, res => {
        if ([301,302,303,307,308].includes(res.statusCode) && res.headers.location) {
          const next = res.headers.location.startsWith("http")
            ? res.headers.location
            : `https://${url.split("/")[2]}${res.headers.location}`;
          return httpGet(next, timeoutMs).then(resolve);
        }
        let d = "";
        res.setEncoding("utf8");
        res.on("data", c => { d += c; if (d.length > 150000) res.destroy(); });
        res.on("end", () => resolve(d));
        res.on("error", () => resolve(""));
      });
      req.on("error", () => resolve(""));
      req.on("timeout", () => { req.destroy(); resolve(""); });
    } catch { resolve(""); }
  });
}

// ─── EMAIL EXTRACTION FROM WEBSITE ───────────────────────────────────────────
function extractEmails(html) {
  if (!html || html.length < 100) return [];
  const mailtoRe = /mailto:([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/gi;
  const emailRe  = /\b([a-zA-Z0-9._%+\-]{2,30}@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,6})\b/g;
  const found = [];
  let m;
  while ((m = mailtoRe.exec(html)) !== null) found.unshift(m[1]); // mailto: first (more reliable)
  while ((m = emailRe.exec(html))  !== null) found.push(m[1]);
  return [...new Set(found)].filter(e =>
    !e.includes("example.") && !e.includes("domain.") && !e.includes("sentry.") &&
    !e.includes("google.") && !e.includes("schema.") && !e.includes("w3.") &&
    !e.includes("noreply") && !e.includes("no-reply") && !e.includes("your@") &&
    !e.includes("user@") && !e.includes("email@") && !e.includes("name@") &&
    !e.includes("test@") && !e.includes("wordpress") && !e.includes("@2x") &&
    e.length > 6 && e.length < 60
  );
}

async function findEmailsOnWebsite(domain) {
  const pages = [
    `https://${domain}`,
    `https://${domain}/contact`,
    `https://${domain}/contact-us`,
    `https://${domain}/about`,
    `https://www.${domain}`,
    `https://www.${domain}/contact`,
  ];
  for (const url of pages) {
    try {
      const html = await httpGet(url, 9000);
      const emails = extractEmails(html).filter(e => e.includes(domain.split(".")[0]) ||
        e.startsWith("info@") || e.startsWith("contact@") || e.startsWith("hello@") ||
        e.startsWith("business@") || e.startsWith("admin@"));
      if (emails.length > 0) return emails.slice(0, 2);
      await delay(400);
    } catch {}
  }
  return [];
}

// ─── CLAUDE AI ────────────────────────────────────────────────────────────────
const ai = new Anthropic({ apiKey: ANTHROPIC_KEY });

async function writeColdEmail(email, company, niche, location) {
  const m = await ai.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 300,
    messages: [{ role: "user", content:
      `Write a cold email from Jawad Hussain to the owner/decision maker at ${company}, a ${niche} company in ${location}.

Email: ${email}
BIO: ${JAWAD_BIO}

Rules:
1. Subject: specific pain point for ${niche} (make it curiosity-driven, not generic)
2. First line: acknowledge ONE real problem ${niche} businesses have right now
3. ONE proof point from the bio that shows you solved it
4. CTA: "5-min WhatsApp call? +923105625839"
5. Max 80 words body. Sound like a human. No "I hope this finds you well". No fluff.

Format:
SUBJECT: [subject]
BODY:
[body]`
    }]
  });
  const text = m.content[0].text.trim();
  const sub  = text.match(/SUBJECT:\s*(.+)/);
  const body = text.match(/BODY:\s*([\s\S]+)/);
  return {
    subject: sub  ? sub[1].trim()  : `Quick question for ${company}`,
    body:    body ? body[1].trim() : text,
  };
}

// ─── EMAIL SENDING ─────────────────────────────────────────────────────────────
async function sendEmail(toEmail, subject, body) {
  if (!GMAIL_PASS) return false;
  try {
    const t = nodemailer.createTransport({ service: "gmail", auth: { user: GMAIL_ADDR, pass: GMAIL_PASS } });
    await t.sendMail({
      from: `Jawad Hussain | JAIDI <${GMAIL_ADDR}>`,
      to: toEmail,
      subject,
      text: body + "\n\n---\nJawad Hussain | JAIDI\nAI Automation Specialist\nWhatsApp: +923105625839",
    });
    return true;
  } catch (e) {
    console.log(`    Send failed: ${e.message}`);
    return false;
  }
}

// ─── LOGGING ─────────────────────────────────────────────────────────────────
function loadContacted() {
  try { return new Set(fs.readFileSync(CONTACTED_FILE, "utf8").split("\n").filter(Boolean)); }
  catch { return new Set(); }
}
function saveContacted(s) { fs.writeFileSync(CONTACTED_FILE, [...s].join("\n")); }
function appendLog(email, company, niche, location, subject, sent) {
  if (!fs.existsSync(LOG_FILE))
    fs.writeFileSync(LOG_FILE, "Time,Email,Company,Niche,Location,Subject,Sent\n");
  fs.appendFileSync(LOG_FILE,
    `"${new Date().toISOString()}","${email}","${company}","${niche}","${location}","${subject.replace(/"/g,"'")}","${sent}"\n`);
}

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

// ─── MAIN ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n${"═".repeat(60)}\n  OUTREACH BOT  ${new Date().toISOString()}\n${"═".repeat(60)}\n`);

  // Load leads from file
  let leads = [];
  try { leads = JSON.parse(fs.readFileSync(LEADS_FILE, "utf8")); }
  catch { console.log("[WARN] leads.json not found"); process.exit(0); }

  const contacted = loadContacted();
  let sent = 0;
  const MAX_PER_RUN = 15;

  // Shuffle leads so we rotate through them on each run
  leads.sort(() => Math.random() - 0.5);

  for (const lead of leads) {
    if (sent >= MAX_PER_RUN) break;
    const { domain, company, niche, location } = lead;

    process.stdout.write(`[${company}] (${domain}) ... `);

    // Step 1: Try to find real email on their website
    const realEmails = await findEmailsOnWebsite(domain);

    // Step 2: Fallback to email patterns if no real email found
    const candidates = realEmails.length > 0
      ? realEmails
      : emailPatterns(domain);

    // Filter already contacted
    const newEmails = candidates.filter(e => !contacted.has(e));
    console.log(`${newEmails.length > 0 ? newEmails[0] : "all contacted"}`);

    for (const email of newEmails.slice(0, 2)) {
      if (sent >= MAX_PER_RUN) break;
      contacted.add(email);

      try {
        const { subject, body } = await writeColdEmail(email, company, niche, location);
        const ok = await sendEmail(email, subject, body);
        appendLog(email, company, niche, location, subject, ok);
        if (ok) {
          sent++;
          console.log(`  ✉  Sent → ${email} [${company}]`);
        }
      } catch (e) {
        console.log(`  [ERR] ${email}: ${e.message}`);
      }

      await delay(2000);
    }
  }

  saveContacted(contacted);
  console.log(`\n${"═".repeat(60)}\n  Sent: ${sent} cold emails\n${"═".repeat(60)}\n`);
}

main().catch(console.error);
