/**
 * B2B Cold Outreach Bot
 * Finds businesses via DuckDuckGo → visits their websites → extracts emails → sends AI cold emails
 * Runs 24/7 on GitHub Actions — zero manual work
 */

const Anthropic  = require("@anthropic-ai/sdk");
const https      = require("https");
const http       = require("http");
const nodemailer = require("nodemailer");
const fs         = require("fs");

const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY;
const GMAIL_ADDR    = process.env.GMAIL_ADDRESS || "jawadhussainofficial1499@gmail.com";
const GMAIL_PASS    = process.env.GMAIL_APP_PASSWORD;
const CONTACTED_FILE = "contacted.txt";
const LOG_FILE       = "outreach_log.csv";

// ─── TARGET NICHES + LOCATIONS ────────────────────────────────────────────────
const TARGETS = [
  { niche: "Marketing Agency",  location: "Dubai UAE",   query: "digital marketing agency Dubai contact email site" },
  { niche: "Real Estate",       location: "Dubai UAE",   query: "real estate agency Dubai contact email website" },
  { niche: "E-commerce",        location: "Dubai UAE",   query: "ecommerce store Dubai owner contact email" },
  { niche: "Restaurant",        location: "Dubai UAE",   query: "restaurant Dubai owner email contact website" },
  { niche: "Hospitality",       location: "Dubai UAE",   query: "hotel Dubai booking contact email website" },
  { niche: "Marketing Agency",  location: "London UK",   query: "marketing agency London contact email website" },
  { niche: "E-commerce",        location: "UK",          query: "ecommerce shopify store UK owner email contact" },
  { niche: "Recruitment",       location: "UK",          query: "recruitment agency UK contact email website" },
  { niche: "Healthcare",        location: "UK",          query: "dental clinic UK appointment email contact" },
  { niche: "Real Estate",       location: "UK",          query: "property management UK email contact website" },
  { niche: "SaaS",              location: "USA",          query: "SaaS startup USA founder contact email website" },
  { niche: "Finance",           location: "USA",          query: "mortgage broker USA CRM contact email" },
  { niche: "Insurance",         location: "USA",          query: "insurance agency USA lead generation email contact" },
  { niche: "Fitness",           location: "USA",          query: "gym fitness studio USA owner email website" },
  { niche: "Legal",             location: "USA",          query: "law firm USA contact email website" },
];

const JAWAD_BIO = `
Name: Jawad Hussain | Company: JAIDI
Specialty: AI Automation Systems for Business Growth
Services: AI Chatbots, AI Voice Agents, GoHighLevel CRM, Sales Funnel Automation, n8n Workflows
Proof: Helped a Dubai cafe go from 8 to 23 bookings/month in 6 weeks with AI
WhatsApp: +923105625839 | Email: jawadhussainofficial1499@gmail.com
`;

// ─── HTTP HELPERS ─────────────────────────────────────────────────────────────
function httpGet(url, timeoutMs = 12000) {
  return new Promise((resolve) => {
    const lib = url.startsWith("https") ? https : http;
    const opts = {
      headers: {
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,*/*;q=0.9",
        "Accept-Language": "en-US,en;q=0.9",
        "Accept-Encoding": "identity",
      },
      timeout: timeoutMs,
    };
    try {
      lib.get(url, opts, res => {
        // Follow redirects (up to 3)
        if ([301,302,303,307,308].includes(res.statusCode) && res.headers.location) {
          return httpGet(res.headers.location, timeoutMs).then(resolve);
        }
        let d = "";
        res.setEncoding("utf8");
        res.on("data", c => { d += c; if (d.length > 200000) res.destroy(); });
        res.on("end", () => resolve(d));
        res.on("error", () => resolve(""));
      }).on("error", () => resolve("")).on("timeout", function() { this.destroy(); resolve(""); });
    } catch { resolve(""); }
  });
}

// ─── DUCKDUCKGO SEARCH ────────────────────────────────────────────────────────
async function ddgSearch(query) {
  const encoded = encodeURIComponent(query);
  const html = await httpGet(`https://html.duckduckgo.com/html/?q=${encoded}&kl=us-en`);
  return html;
}

function extractResultUrls(html) {
  // DuckDuckGo HTML results have links like /l/?uddg=ENCODED_URL
  const uddgRegex = /uddg=([^&"]+)/g;
  const urls = [];
  let m;
  while ((m = uddgRegex.exec(html)) !== null) {
    try {
      const url = decodeURIComponent(m[1]);
      if (url.startsWith("http") && !url.includes("duckduckgo") && !url.includes("google")) {
        urls.push(url);
      }
    } catch {}
  }
  // Also catch direct href links
  const hrefRegex = /href="(https?:\/\/[^"]{10,150})"/g;
  while ((m = hrefRegex.exec(html)) !== null) {
    const url = m[1];
    if (!url.includes("duckduckgo") && !url.includes("google") && !url.includes("bing") &&
        !url.includes("facebook.com") && !url.includes("twitter.com") && !url.includes("youtube")) {
      urls.push(url);
    }
  }
  return [...new Set(urls)].slice(0, 8);
}

function extractEmails(html) {
  if (!html) return [];
  // Find mailto: links first (most reliable)
  const mailtoRegex = /mailto:([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})/gi;
  const emailRegex  = /\b([a-zA-Z0-9._%+\-]{2,}@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,6})\b/g;
  const found = [];
  let m;
  while ((m = mailtoRegex.exec(html)) !== null) found.unshift(m[1]); // mailto first
  while ((m = emailRegex.exec(html))  !== null) found.push(m[1]);
  return [...new Set(found)].filter(e =>
    !e.includes("example.") && !e.includes("domain.") && !e.includes("sentry.") &&
    !e.includes("google.") && !e.includes("schema.") && !e.includes("w3.org") &&
    !e.includes("openssl") && !e.includes("your@") && !e.includes("user@") &&
    !e.includes("email@") && !e.includes("name@") && !e.includes("test@") &&
    !e.includes("wordpress") && !e.includes("wix.") && !e.includes("squarespace") &&
    e.length < 60 && e.length > 6
  );
}

// Fetch a business site and look for emails on contact/about pages
async function scrapeBusinessEmails(baseUrl) {
  const emails = [];
  const pagesToTry = [baseUrl, baseUrl + "/contact", baseUrl + "/contact-us", baseUrl + "/about"];
  for (const url of pagesToTry) {
    try {
      const html = await httpGet(url, 8000);
      emails.push(...extractEmails(html));
      if (emails.length >= 3) break;
      await new Promise(r => setTimeout(r, 500));
    } catch {}
  }
  return [...new Set(emails)];
}

// ─── MAIN SEARCH FLOW ─────────────────────────────────────────────────────────
async function findLeads(target) {
  const allEmails = new Map(); // email -> business domain hint

  // Step 1: DuckDuckGo search — emails sometimes appear directly
  const ddgHtml = await ddgSearch(target.query);
  const directEmails = extractEmails(ddgHtml);
  directEmails.forEach(e => allEmails.set(e, "search"));

  // Step 2: Visit result URLs and scrape for emails
  const urls = extractResultUrls(ddgHtml);
  for (const url of urls.slice(0, 5)) {
    const siteEmails = await scrapeBusinessEmails(url);
    siteEmails.forEach(e => allEmails.set(e, url));
    if (allEmails.size >= 8) break;
    await new Promise(r => setTimeout(r, 800));
  }

  return allEmails;
}

// ─── CLAUDE AI ────────────────────────────────────────────────────────────────
const ai = new Anthropic({ apiKey: ANTHROPIC_KEY });

async function writeColdEmail(email, niche, location, sourceUrl) {
  const businessHint = sourceUrl !== "search"
    ? sourceUrl.replace(/https?:\/\/(www\.)?/, "").split("/")[0]
    : `a ${niche} business`;

  const m = await ai.messages.create({
    model: "claude-haiku-4-5-20251001",
    max_tokens: 300,
    messages: [{ role: "user", content:
      `Write a cold email from Jawad Hussain to a ${niche} business owner in ${location}.

Business: ${businessHint}
Email: ${email}
BIO: ${JAWAD_BIO}

Rules:
1. Subject line: specific pain point for ${niche} (not generic)
2. Opening: one specific problem ${niche} businesses face (bookings, leads, follow-up, etc.)
3. ONE result from the bio proving you solve this
4. CTA: "5-min WhatsApp call? +923105625839"
5. Max 80 words body. Sound human, not corporate.

Format:
SUBJECT: [subject line here]
BODY:
[email body here]`
    }]
  });
  const text = m.content[0].text.trim();
  const subjectMatch = text.match(/SUBJECT:\s*(.+)/);
  const bodyMatch    = text.match(/BODY:\s*([\s\S]+)/);
  return {
    subject: subjectMatch ? subjectMatch[1].trim() : `Quick question about your ${niche} business`,
    body:    bodyMatch    ? bodyMatch[1].trim()    : text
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
  const MAX_PER_RUN = 15;

  for (const target of TARGETS) {
    if (sent >= MAX_PER_RUN) break;
    process.stdout.write(`[SEARCH] ${target.niche} in ${target.location} ... `);

    const leads = await findLeads(target);
    console.log(`${leads.size} emails found`);

    for (const [email, sourceUrl] of leads) {
      if (sent >= MAX_PER_RUN) break;
      if (contacted.has(email)) continue;
      contacted.add(email);

      try {
        const { subject, body } = await writeColdEmail(email, target.niche, target.location, sourceUrl);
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
