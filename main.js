/**
 * B2B Cold Outreach Bot
 * Finds businesses via Google, writes AI cold emails, sends via Gmail
 * Runs 24/7 on GitHub Actions — zero manual work
 */

const Anthropic  = require("@anthropic-ai/sdk");
const https      = require("https");
const nodemailer = require("nodemailer");
const fs         = require("fs");

const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const GMAIL_ADDR    = process.env.GMAIL_ADDRESS || "jawadhussainofficial1499@gmail.com";
const GMAIL_PASS    = process.env.GMAIL_APP_PASSWORD;
const CONTACTED_FILE = "contacted.txt";
const LOG_FILE       = "outreach_log.csv";

// ─── TARGET NICHES + LOCATIONS ────────────────────────────────────────────────
const TARGETS = [
  // UAE businesses
  { query: "digital marketing agency Dubai email contact",  niche: "Marketing Agency", location: "Dubai, UAE" },
  { query: "real estate agency Dubai automation AI",        niche: "Real Estate",      location: "Dubai, UAE" },
  { query: "ecommerce store Dubai owner contact email",     niche: "E-commerce",       location: "Dubai, UAE" },
  { query: "restaurant chain Dubai owner email",            niche: "Restaurant",       location: "Dubai, UAE" },
  { query: "hotel booking system Dubai tech contact",       niche: "Hospitality",      location: "Dubai, UAE" },
  // UK businesses
  { query: "marketing agency London contact email AI",      niche: "Marketing Agency", location: "London, UK" },
  { query: "ecommerce UK shopify store owner email",        niche: "E-commerce",       location: "UK" },
  { query: "recruitment agency UK contact automation",      niche: "Recruitment",      location: "UK" },
  { query: "dental clinic UK appointment booking system",   niche: "Healthcare",       location: "UK" },
  { query: "property management company UK email contact",  niche: "Real Estate",      location: "UK" },
  // US businesses
  { query: "SaaS startup US contact AI automation help",    niche: "SaaS",             location: "USA" },
  { query: "mortgage broker US CRM automation email",       niche: "Finance",          location: "USA" },
  { query: "insurance agency US lead generation AI",        niche: "Insurance",        location: "USA" },
  { query: "gym fitness studio owner email US chatbot",     niche: "Fitness",          location: "USA" },
  { query: "law firm US contact email automation CRM",      niche: "Legal",            location: "USA" },
];

const JAWAD_BIO = `
Name: Jawad Hussain | Company: JAIDI
Specialty: AI Automation Systems for Business Growth
Services: AI Chatbots, AI Voice Agents, GoHighLevel CRM, Sales Funnel Automation, n8n Workflows
Proof: Helped a Dubai cafe go from 8 to 23 bookings/month in 6 weeks with AI
WhatsApp: +923105625839 | Email: jawadhussainofficial1499@gmail.com
`;

// ─── GOOGLE SEARCH FOR LEADS ─────────────────────────────────────────────────
function googleSearch(query) {
  return new Promise((resolve) => {
    const encoded = encodeURIComponent(query);
    const url = `https://www.google.com/search?q=${encoded}&num=10`;
    https.get(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
      },
      timeout: 15000,
    }, res => {
      let d = "";
      res.on("data", c => d += c);
      res.on("end", () => resolve(d));
    }).on("error", () => resolve("")).on("timeout", () => resolve(""));
  });
}

function extractEmails(html) {
  const emailRegex = /[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}/g;
  const matches = html.match(emailRegex) || [];
  return [...new Set(matches)].filter(e =>
    !e.includes("example.") && !e.includes("domain.") && !e.includes("sentry.") &&
    !e.includes("google.") && !e.includes("schema.") && !e.includes("w3.org") &&
    !e.includes("openssl") && e.length < 60
  );
}

function extractBusinessInfo(html, query) {
  // Extract business names from title tags and headings
  const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  const h3Match = html.match(/<h3[^>]*class="[^"]*LC20lb[^"]*"[^>]*>([^<]+)<\/h3>/g) || [];

  const names = h3Match.map(h => h.replace(/<[^>]+>/g, '').trim()).filter(n => n.length > 3);
  return names.slice(0, 5);
}

// ─── CLAUDE AI ────────────────────────────────────────────────────────────────
const ai = new Anthropic({ apiKey: ANTHROPIC_KEY });

async function writeColdEmail(email, niche, location, businessName) {
  const m = await ai.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 300,
    messages: [{ role: "user", content:
      `Write a cold email from Jawad Hussain to a ${niche} business owner in ${location}.

Business: ${businessName || "a " + niche + " business"}
Email recipient: ${email}
BIO: ${JAWAD_BIO}

Rules:
1. Subject line: specific pain point for ${niche} (not generic)
2. Opening: one specific problem ${niche} businesses face (bookings, leads, follow-up, etc.)
3. ONE result from the bio proving you solve this
4. One line CTA: "5-min WhatsApp call? +923105625839"
5. Max 80 words body. Sound human, no corporate speak.

Format:
SUBJECT: [subject line here]
BODY:
[email body here]`
    }]
  });
  const text = m.content[0].text.trim();
  const subjectMatch = text.match(/SUBJECT:\s*(.+)/);
  const bodyMatch = text.match(/BODY:\s*([\s\S]+)/);
  return {
    subject: subjectMatch ? subjectMatch[1].trim() : `Quick question about ${niche} automation`,
    body: bodyMatch ? bodyMatch[1].trim() : text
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
    console.log(`    Email failed to ${toEmail}: ${e.message}`);
    return false;
  }
}

// ─── LOGGING ─────────────────────────────────────────────────────────────────
function loadContacted() {
  try { return new Set(fs.readFileSync(CONTACTED_FILE, "utf8").split("\n").filter(Boolean)); }
  catch { return new Set(); }
}
function saveContacted(s) { fs.writeFileSync(CONTACTED_FILE, [...s].join("\n")); }
function appendLog(email, niche, location, subject, sent) {
  if (!fs.existsSync(LOG_FILE)) fs.writeFileSync(LOG_FILE, "Time,Email,Niche,Location,Subject,Sent\n");
  fs.appendFileSync(LOG_FILE, `"${new Date().toISOString()}","${email}","${niche}","${location}","${subject.replace(/"/g,"'")}","${sent}"\n`);
}

// ─── MAIN ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n${"═".repeat(60)}\n  OUTREACH BOT  ${new Date().toISOString()}\n${"═".repeat(60)}\n`);

  const contacted = loadContacted();
  let sent = 0;
  const MAX_PER_RUN = 15; // Gmail limit ~500/day, GitHub Actions runs every 3hr = 15 per run

  for (const target of TARGETS) {
    if (sent >= MAX_PER_RUN) break;
    process.stdout.write(`[SEARCH] ${target.niche} in ${target.location} ... `);

    const html = await googleSearch(target.query);
    const emails = extractEmails(html);
    const businesses = extractBusinessInfo(html, target.query);
    console.log(`${emails.length} emails found`);

    for (let i = 0; i < emails.length && sent < MAX_PER_RUN; i++) {
      const email = emails[i];
      if (contacted.has(email)) continue;
      contacted.add(email);

      try {
        const { subject, body } = await writeColdEmail(email, target.niche, target.location, businesses[i] || "");
        const ok = await sendEmail(email, subject, body);
        appendLog(email, target.niche, target.location, subject, ok);
        if (ok) {
          sent++;
          console.log(`  ✉  Sent to ${email} [${target.niche}]`);
        }
      } catch (e) {
        console.log(`  [ERR] ${email}: ${e.message}`);
      }

      await new Promise(r => setTimeout(r, 2000));
    }
  }

  saveContacted(contacted);
  console.log(`\n${"═".repeat(60)}\n  Sent: ${sent} emails\n${"═".repeat(60)}\n`);
}

main().catch(console.error);
