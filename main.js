/**
 * B2B Cold Outreach Bot
 * Finds real businesses from Clutch.co + Manta.com + Yell.com
 * Generates email patterns, sends AI cold emails via Gmail
 * Runs 24/7 on GitHub Actions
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

const JAWAD_BIO = `
Name: Jawad Hussain | Company: JAIDI
Specialty: AI Automation Systems for Business Growth
Services: AI Chatbots, AI Voice Agents, GoHighLevel CRM, Sales Funnel Automation, n8n Workflows
Proof: Helped a Dubai cafe go from 8 to 23 bookings/month in 6 weeks with AI
WhatsApp: +923105625839 | Email: jawadhussainofficial1499@gmail.com
`;

// ─── TARGET SOURCES (real B2B directories) ───────────────────────────────────
const SOURCES = [
  // Clutch.co — verified agency listings
  { url: "https://clutch.co/agencies/digital-marketing/uae",      niche: "Marketing Agency",  location: "UAE" },
  { url: "https://clutch.co/real-estate/uae",                      niche: "Real Estate",       location: "UAE" },
  { url: "https://clutch.co/agencies/digital-marketing/gb",        niche: "Marketing Agency",  location: "UK" },
  { url: "https://clutch.co/agencies/digital-marketing/us/new-york", niche: "Marketing Agency", location: "USA" },
  { url: "https://clutch.co/developers/artificial-intelligence",   niche: "AI/Tech",           location: "Global" },
  { url: "https://clutch.co/agencies/seo",                         niche: "SEO Agency",        location: "Global" },
  // AppFutura — development company directory
  { url: "https://www.appfutura.com/app-developers/united-arab-emirates", niche: "Tech Company", location: "UAE" },
  { url: "https://www.appfutura.com/app-developers/united-kingdom",       niche: "Tech Company", location: "UK" },
  // GoodFirms — software company directory
  { url: "https://www.goodfirms.co/directory/country/top-software-development-companies/ae", niche: "Software Agency", location: "UAE" },
  { url: "https://www.goodfirms.co/directory/country/top-software-development-companies/gb", niche: "Software Agency", location: "UK" },
];

// ─── HTTP HELPER ──────────────────────────────────────────────────────────────
function httpGet(url, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const lib = url.startsWith("https") ? https : http;
    try {
      const req = lib.get(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
          "Accept": "text/html,application/xhtml+xml,*/*;q=0.9",
          "Accept-Language": "en-US,en;q=0.9",
          "Cache-Control": "no-cache",
        },
        timeout: timeoutMs,
      }, res => {
        if ([301,302,303,307,308].includes(res.statusCode) && res.headers.location) {
          return httpGet(res.headers.location, timeoutMs).then(resolve);
        }
        let d = "";
        res.setEncoding("utf8");
        res.on("data", c => { d += c; if (d.length > 300000) res.destroy(); });
        res.on("end", () => resolve(d));
        res.on("error", () => resolve(""));
      });
      req.on("error", () => resolve(""));
      req.on("timeout", () => { req.destroy(); resolve(""); });
    } catch { resolve(""); }
  });
}

// ─── DOMAIN + EMAIL EXTRACTION ───────────────────────────────────────────────
function extractDomains(html) {
  const domains = new Set();
  // Find website links in directory listings
  const patterns = [
    /href="(https?:\/\/(?!clutch|appfutura|goodfirms|google|bing|facebook|linkedin|twitter|youtube|instagram|amazon|wikipedia)[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,6})[^"]*"/g,
    /website[^>]*>[^<]*<a[^>]+href="(https?:\/\/[a-zA-Z0-9.\-]{5,60})[^"]*"/gi,
  ];
  for (const p of patterns) {
    let m;
    while ((m = p.exec(html)) !== null) {
      try {
        const parsed = new URL(m[1]);
        const domain = parsed.hostname.replace("www.", "");
        if (domain.length > 4 && domain.includes(".") && !domain.includes("..")) {
          domains.add(domain);
        }
      } catch {}
    }
  }
  return [...domains].slice(0, 20);
}

function extractDirectEmails(html) {
  if (!html) return [];
  const mailtoRe = /mailto:([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/gi;
  const emailRe  = /\b([a-zA-Z0-9._%+\-]{2,30}@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,6})\b/g;
  const found = [];
  let m;
  while ((m = mailtoRe.exec(html)) !== null) found.unshift(m[1]);
  while ((m = emailRe.exec(html))   !== null) found.push(m[1]);
  return [...new Set(found)].filter(e =>
    !e.includes("example.") && !e.includes("domain.") && !e.includes("sentry.") &&
    !e.includes("google.") && !e.includes("schema.") && !e.includes("w3.") &&
    !e.includes("openssl") && !e.includes("your@") && !e.includes("user@") &&
    !e.includes("email@") && !e.includes("name@") && !e.includes("test@") &&
    !e.includes("wordpress") && !e.includes("wix.") && !e.includes("noreply") &&
    !e.includes("@2x") && !e.includes("@3x") && e.length > 6 && e.length < 60
  );
}

// Generate likely email patterns for a domain
function emailPatterns(domain) {
  return [
    `info@${domain}`,
    `contact@${domain}`,
    `hello@${domain}`,
    `business@${domain}`,
  ];
}

// Scrape a business website for actual emails
async function scrapeWebsiteEmails(domain) {
  const pages = [
    `https://${domain}`,
    `https://${domain}/contact`,
    `https://${domain}/contact-us`,
    `https://${domain}/about`,
  ];
  for (const url of pages) {
    try {
      const html = await httpGet(url, 8000);
      const emails = extractDirectEmails(html);
      if (emails.length > 0) return emails;
      await delay(400);
    } catch {}
  }
  return [];
}

async function findLeadsFromSource(source) {
  const leads = []; // [{ email, domain, company }]

  // Step 1: Scrape directory page
  const html = await httpGet(source.url, 15000);
  if (!html || html.length < 500) return leads;

  // Step 2: Extract direct emails from directory page
  const directEmails = extractDirectEmails(html);
  directEmails.forEach(e => leads.push({ email: e, domain: e.split("@")[1], company: "" }));

  // Step 3: Extract company website domains
  const domains = extractDomains(html);
  console.log(`    found ${domains.length} company domains, ${directEmails.length} direct emails`);

  // Step 4: For each domain, try to find real emails, fallback to patterns
  for (const domain of domains.slice(0, 8)) {
    if (leads.length >= 10) break;
    const found = await scrapeWebsiteEmails(domain);
    if (found.length > 0) {
      found.slice(0, 2).forEach(e => leads.push({ email: e, domain, company: domain }));
    } else {
      // Use email patterns as fallback
      emailPatterns(domain).slice(0, 2).forEach(e => leads.push({ email: e, domain, company: domain }));
    }
    await delay(800);
  }

  return leads;
}

// ─── CLAUDE AI ────────────────────────────────────────────────────────────────
const ai = new Anthropic({ apiKey: ANTHROPIC_KEY });

async function writeColdEmail(email, niche, location, company) {
  const m = await ai.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 300,
    messages: [{ role: "user", content:
      `Write a cold email from Jawad Hussain to the owner/decision maker of a ${niche} company in ${location}.

Company: ${company || "a " + niche + " company"}
Email: ${email}
BIO: ${JAWAD_BIO}

Rules:
1. Subject: specific pain point for ${niche} (not generic)
2. Opening: one real problem ${niche} businesses face
3. ONE result from the bio proving you solve this
4. CTA: "5-min WhatsApp call? +923105625839"
5. Max 80 words body. Sound human, not corporate. No "I hope this email finds you well".

Format:
SUBJECT: [subject here]
BODY:
[body here]`
    }]
  });
  const text = m.content[0].text.trim();
  const sub  = text.match(/SUBJECT:\s*(.+)/);
  const body = text.match(/BODY:\s*([\s\S]+)/);
  return {
    subject: sub  ? sub[1].trim()  : `Quick question about your ${niche} business`,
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
    console.log(`    Email failed: ${e.message}`);
    return false;
  }
}

// ─── LOGGING ─────────────────────────────────────────────────────────────────
function loadContacted() {
  try { return new Set(fs.readFileSync(CONTACTED_FILE, "utf8").split("\n").filter(Boolean)); }
  catch { return new Set(); }
}
function saveContacted(s) { fs.writeFileSync(CONTACTED_FILE, [...s].join("\n")); }
function appendLog(email, niche, location, company, subject, sent) {
  if (!fs.existsSync(LOG_FILE))
    fs.writeFileSync(LOG_FILE, "Time,Email,Niche,Location,Company,Subject,Sent\n");
  fs.appendFileSync(LOG_FILE,
    `"${new Date().toISOString()}","${email}","${niche}","${location}","${company}","${subject.replace(/"/g,"'")}","${sent}"\n`);
}

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

// ─── MAIN ─────────────────────────────────────────────────────────────────────
async function main() {
  console.log(`\n${"═".repeat(60)}\n  OUTREACH BOT  ${new Date().toISOString()}\n${"═".repeat(60)}\n`);

  const contacted = loadContacted();
  let sent = 0;
  const MAX_PER_RUN = 15;

  for (const source of SOURCES) {
    if (sent >= MAX_PER_RUN) break;
    process.stdout.write(`[SOURCE] ${source.niche} / ${source.location} (${source.url.split("/")[2]}) ... `);

    const leads = await findLeadsFromSource(source);
    console.log(`${leads.length} leads`);

    for (const lead of leads) {
      if (sent >= MAX_PER_RUN) break;
      if (contacted.has(lead.email)) continue;
      contacted.add(lead.email);

      try {
        const { subject, body } = await writeColdEmail(lead.email, source.niche, source.location, lead.company);
        const ok = await sendEmail(lead.email, subject, body);
        appendLog(lead.email, source.niche, source.location, lead.company, subject, ok);
        if (ok) {
          sent++;
          console.log(`  ✉  Sent to ${lead.email} [${source.niche}]`);
        }
      } catch (e) {
        console.log(`  [ERR] ${lead.email}: ${e.message}`);
      }

      await delay(2000);
    }
  }

  saveContacted(contacted);
  console.log(`\n${"═".repeat(60)}\n  Sent: ${sent} emails\n${"═".repeat(60)}\n`);
}

main().catch(console.error);
