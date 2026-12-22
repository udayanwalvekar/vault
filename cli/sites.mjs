// Sorts the Chrome saved logins of the person running it into groups, so the risky ones stay out of the vault.
// Reads only site addresses, usernames and how often each was used, from Chrome's own files opened read-only.
// Never reads a password, except in export mode, which hands Chrome's still-encrypted values down a pipe.
//   node cli/sites.mjs --summary    groups and counts, as JSON
//   node cli/sites.mjs --export     one JSON line per login that goes in: { origin, username, blob }
//   node cli/sites.mjs --export --all   the same for every https site, risky kinds included (the owner's choice)
// The lists are generic: well-known services by kind. Anything not matched counts as everyday and goes in.
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const CHROME = join(homedir(), 'Library/Application Support/Google/Chrome');

// Every Chrome profile (Default, Profile 1, ...) and both of its password files (on this Mac, and synced to the account).
export function loginFiles() {
  if (!existsSync(CHROME)) return [];
  const profiles = readdirSync(CHROME).filter(d => d === 'Default' || /^Profile \d+$/.test(d));
  return profiles.flatMap(p => ['Login Data', 'Login Data For Account'].map(f => join(CHROME, p, f))).filter(existsSync);
}

function rows(file, withBlob) {
  // immutable=1: read as a snapshot without taking Chrome's lock, so Chrome can stay open.
  const db = new DatabaseSync(new URL('file://' + encodeURI(file) + '?immutable=1'), { readOnly: true });
  try {
    return db.prepare(`select signon_realm, origin_url, username_value, times_used${withBlob ? ', password_value, max(date_created, date_password_modified) / 1000000 as changed' : ''}
                       from logins where blacklisted_by_user = 0 and length(password_value) > 0`).all();
  } finally { db.close(); }
}

const list = (...hosts) => new RegExp('(^|\\.)(' + hosts.map(h => h.replace(/\./g, '\\.')).join('|') + ')$', 'i');

// Order matters: the first matching group wins (so ads.tiktok.com is an ad account before tiktok.com is social). Every group here stays out unless the owner adds a site by hand.
export const GROUPS = [
  ['google', 'Google', "Your Google account opens your email, files and every site you use Google to sign in to.",
    h => /(^|\.)google\.[a-z.]+$|(^|\.)(youtube|gmail)\.com$/.test(h)],
  ['money', 'Banks, payments, investing, crypto', 'Money can move.',
    h => /\.bank$|(^|\.)[a-z0-9-]*bank[a-z0-9-]*\.[a-z.]+$|(^|\.)(hsbc|binance|icicidirect|hdfcsec|paypal)\.[a-z.]+$/.test(h) || list('chase.com', 'wellsfargo.com', 'citi.com', 'capitalone.com', 'americanexpress.com', 'discover.com',
      'usbank.com', 'schwab.com', 'fidelity.com', 'vanguard.com', 'etrade.com', 'robinhood.com', 'paypal.com', 'venmo.com', 'stripe.com', 'wise.com', 'revolut.com',
      'monzo.com', 'n26.com', 'coinbase.com', 'binance.com', 'kraken.com', 'gemini.com', 'cash.app', 'klarna.com', 'affirm.com', 'mercury.com', 'brex.com', 'ramp.com',
      'payoneer.com', 'sbi.co.in', 'onlinesbi.sbi', 'sbicard.com', 'kotak.com', 'paytm.com', 'phonepe.com', 'razorpay.com', 'cred.club', 'zerodha.com', 'groww.in',
      'upstox.com', 'angelone.in', 'dhan.co', 'payu.in', 'cashfree.com', 'billdesk.com', 'instamojo.com', 'mobikwik.com', 'bharatpe.com', 'indmoney.com', 'kuvera.in', 'policybazaar.com', 'intuit.com', 'quickbooks.com', 'xero.com').test(h)],
  ['gov', 'Government, IDs, signatures, phones', 'Tax, identity, signatures and phone numbers do real harm and are hard to undo.',
    h => /\.gov(\.[a-z]{2})?$|(^|\.)(gov|nic)\.[a-z]{2}$|\.mil$/.test(h) || list('docusign.com', 'docusign.net', 'adobesign.com', 'hellosign.com', 'dropboxsign.com', 'pandadoc.com',
      'signnow.com', 'verizon.com', 'att.com', 't-mobile.com', 'vodafone.com', 'airtel.in', 'jio.com', 'myvi.in').test(h)],
  ['reset', 'Email, cloud, code, domains, Apple', 'They can reset or take over all your other accounts.',
    h => /^(mail|webmail|email|imap|smtp|owa)\./.test(h) || /(^|\.)(yahoo|zoho|ovh|ovhcloud|yandex|gmx)\.[a-z.]+$/.test(h) || list('apple.com', 'icloud.com', 'microsoft.com', 'live.com', 'outlook.com', 'office.com', 'office365.com', 'microsoftonline.com', 'aol.com', 'proton.me',
      'protonmail.com', 'fastmail.com', 'hey.com', 'mail.com', 'mail.ru', 'naver.com', 'rediff.com', 'web.de', 'qq.com', '163.com', 'tuta.com', 'godaddy.com', 'namecheap.com', 'cloudflare.com', 'squarespace.com', 'porkbun.com', 'gandi.net', 'name.com', 'hover.com',
      'amazonaws.com', 'aws.amazon.com', 'azure.com', 'digitalocean.com', 'linode.com', 'vultr.com', 'hetzner.com', 'heroku.com', 'render.com', 'netlify.com', 'vercel.com',
      'fly.io', 'railway.app', 'supabase.com', 'supabase.co', 'scaleway.com', 'cloud.oracle.com', 'firebase.google.com', 'mongodb.com', 'github.com', 'gitlab.com', 'bitbucket.org', 'npmjs.com', 'pypi.org', 'docker.com',
      '1password.com', 'bitwarden.com', 'lastpass.com', 'dashlane.com', 'keepersecurity.com', 'okta.com', 'auth0.com', 'onelogin.com', 'twilio.com', 'sendgrid.com',
      'mailgun.com', 'postmarkapp.com', 'resend.com', 'expo.dev', 'developer.apple.com', 'appstoreconnect.apple.com').test(h)],
  ['admin', 'Admin panels and company systems', 'These change live systems, company data or websites other people use.',
    (h, path) => /^(admin|dashboard|console|manage|cms|backoffice|portal|panel|gitlab|git|jenkins|ci|grafana|kibana|argocd|vault|sentry|jira|confluence|wiki|intranet|vpn)\./.test(h)
      || /(^|\.)admin\./.test(h) || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h === 'localhost' || /\.(local|internal|corp|lan)$/.test(h)
      || /\/(wp-admin|wp-login|admin)(\/|$|\.php)/.test(path) || list('salesforce.com', 'hubspot.com', 'zendesk.com', 'intercom.com', 'retool.com', 'zapier.com',
      'make.com', 'webflow.com', 'wix.com', 'wordpress.com', 'shopify.com', 'myshopify.com', 'bigcommerce.com', 'ghost.io', 'segment.com', 'amplitude.com', 'mixpanel.com',
      'datadoghq.com', 'sentry.io', 'newrelic.com', 'openai.com', 'anthropic.com', 'atlassian.net', 'atlassian.com').test(h)],
  ['ads', 'Ad accounts', 'Ad accounts hold a card and can spend fast.',
    h => /^ads?\./.test(h) || list('ads.google.com', 'business.facebook.com', 'adsmanager.facebook.com', 'ads.linkedin.com', 'ads.x.com', 'ads.tiktok.com', 'taboola.com', 'outbrain.com', 'criteo.com').test(h)],
  ['people', 'Social, chat, email lists, events', 'Social, chat, email campaigns, events and communities: nothing should reach people without you.',
    h => list('x.com', 'twitter.com', 'linkedin.com', 'instagram.com', 'facebook.com', 'messenger.com', 'threads.net', 'threads.com', 'reddit.com', 'quora.com', 'medium.com',
      'substack.com', 'tiktok.com', 'snapchat.com', 'pinterest.com', 'tumblr.com', 'bsky.app', 'mastodon.social', 'discord.com', 'telegram.org', 'whatsapp.com', 'slack.com',
      'teams.microsoft.com', 'producthunt.com', 'ycombinator.com', 'mailchimp.com', 'mailerlite.com', 'brevo.com', 'sendinblue.com', 'activecampaign.com', 'customer.io',
      'beehiiv.com', 'convertkit.com', 'kit.com', 'klaviyo.com', 'hootsuite.com', 'buffer.com', 'later.com', 'calendly.com', 'cal.com', 'zoom.us', 'eventbrite.com', 'lu.ma',
      'meetup.com', 'circle.so', 'skool.com', 'patreon.com', 'youtube.com', 'twitch.tv', 'vimeo.com', 'dribbble.com', 'behance.net').test(h)],
  ['shop', 'Shopping, food, travel, rides', 'A saved card can mean a purchase with no payment step for the vault to stop.',
    h => /(^|\.)amazon\.[a-z.]+$|(^|\.)ebay\.[a-z.]+$/.test(h) || list('walmart.com', 'target.com', 'bestbuy.com', 'costco.com', 'etsy.com', 'aliexpress.com', 'temu.com',
      'shein.com', 'ikea.com', 'nike.com', 'zara.com', 'hm.com', 'uniqlo.com', 'flipkart.com', 'myntra.com', 'ajio.com', 'nykaa.com', 'meesho.com', 'bigbasket.com',
      'blinkit.com', 'zeptonow.com', 'swiggy.com', 'zomato.com', 'doordash.com', 'ubereats.com', 'grubhub.com', 'instacart.com', 'deliveroo.com', 'uber.com', 'lyft.com',
      'olacabs.com', 'rapido.bike', 'airbnb.com', 'booking.com', 'expedia.com', 'hotels.com', 'agoda.com', 'kayak.com', 'tripadvisor.com', 'makemytrip.com', 'goibibo.com',
      'cleartrip.com', 'ixigo.com', 'irctc.co.in', 'redbus.in', 'marriott.com', 'hilton.com', 'hyatt.com', 'ihg.com', 'accor.com', 'delta.com', 'united.com', 'aa.com',
      'southwest.com', 'emirates.com', 'qatarairways.com', 'singaporeair.com', 'britishairways.com', 'lufthansa.com', 'airindia.com', 'goindigo.in', 'ticketmaster.com',
      'stubhub.com', 'bookmyshow.com', 'steampowered.com', 'playstation.com', 'xbox.com', 'nintendo.com', 'epicgames.com').test(h)],
  ['private', 'Health, jobs, dating, school, pay', 'Private records, applications and pay.',
    h => /\.edu(\.[a-z]{2})?$|\.ac\.[a-z]{2}$/.test(h) || list('mychart.org', 'practo.com', '1mg.com', 'pharmeasy.in', 'apollo247.com', 'teladoc.com', 'zocdoc.com', 'myfitnesspal.com',
      'indeed.com', 'glassdoor.com', 'naukri.com', 'monster.com', 'workday.com', 'myworkdayjobs.com', 'greenhouse.io', 'lever.co', 'tinder.com', 'bumble.com', 'hinge.co',
      'match.com', 'okcupid.com', 'adp.com', 'gusto.com', 'rippling.com', 'deel.com', 'remote.com', 'justworks.com', 'bamboohr.com', 'turbotax.com', 'hrblock.com',
      'cleartax.in', 'keka.com', 'greythr.com', 'darwinbox.com').test(h)],
];
export const GROUP_INFO = {
  ...Object.fromEntries(GROUPS.map(([id, name, why]) => [id, { name, why, goesIn: false }])),
  http: { name: 'Not secure (http only)', why: 'The vault only types on secure (https) pages.', goesIn: false },
  everyday: { name: 'Everyday sites', why: 'Tools, news, learning, subscriptions and the rest.', goesIn: true },
};

// Whether a group's logins go in. With all (the owner chose vault import --all), every https site goes in; http
// never does, because the vault only types on https pages.
export function goesIn(group, all = false) { return all ? group !== 'http' : GROUP_INFO[group].goesIn; }

export function groupOf(origin, path = '') {
  const u = new URL(origin);
  if (u.protocol !== 'https:') return 'http';
  const h = u.hostname.toLowerCase();
  for (const [id, , , test] of GROUPS) if (test(h, path)) return id;
  return 'everyday';
}

const originOf = realm => { try { const u = new URL(realm); return /^https?:$/.test(u.protocol) && u.hostname ? u.origin : null; } catch { return null; } };

export function sites() {
  const out = new Map();
  for (const f of loginFiles()) {
    for (const r of rows(f, false)) {
      const origin = originOf(r.signon_realm); if (!origin) continue;   // android:// apps and the like
      let path = ''; try { path = new URL(r.origin_url || '').pathname; } catch {}
      const s = out.get(origin) || { origin, group: groupOf(origin, path), usernames: new Set(), used: 0 };
      if (r.username_value) s.usernames.add(r.username_value);
      s.used += Number(r.times_used) || 0; out.set(origin, s);
    }
  }
  return [...out.values()];
}

export function summary() {
  const groups = {};
  for (const s of sites()) {
    const g = groups[s.group] || (groups[s.group] = { ...GROUP_INFO[s.group], sites: 0, logins: 0 });
    g.sites++; g.logins += s.usernames.size;
  }
  return groups;
}

// The site a host belongs to, so www.linkedin.com and premium.linkedin.com count as one (a rough registrable domain).
export function siteOf(host) {
  const p = host.toLowerCase().split('.');
  const two = p.length > 2 && /^(co|com|org|net|gov|ac|edu|gen|firm|ind|ltd|plc)$/.test(p[p.length - 2]) && p[p.length - 1].length === 2;
  return p.slice(two ? -3 : -2).join('.');
}

// Google takes its password on one page, accounts.google.com. Chrome often saved a Google account's password on another
// Google page (the Workspace sign-up, myaccount): a login with an email for a username saved on any https *.google.com page
// also goes in for accounts.google.com, so the vault can type it there. Google already has that password either way.
const GOOGLE_SIGNIN = 'https://accounts.google.com';
const isGoogle = origin => { try { const h = new URL(origin).hostname; return origin.startsWith('https://') && siteOf(h) === 'google.com'; } catch { return false; } };

// Which saved logins go in. rows: { origin (null for app rows), user, blob, changed (when the password was last set) } from
// Chrome's files; keep: the sites that go in.
export function pick(rows, keep, everything = false) {
  // Default import: Chrome's saved values aren't tied to their site, and the same password always encrypts to the same
  // bytes. So a value also saved for a site that stays out (a bank, say) never goes in under an everyday site's name:
  // something running as you could have planted that row to have the vault type your bank password into its own page.
  // With everything (vault import --all), the owner chose to bring in every saved password (21 Dec 2026): nothing is held
  // back, so a planted row is not caught either. That risk is the owner's, written in SECURITY.md.
  const outside = new Set();
  if (!everything) for (const { origin, blob } of rows) if (!origin || !keep.has(origin)) outside.add(blob);
  const seen = new Set(); const out = []; let held = 0;
  const add = (origin, user, blob) => { const key = origin + '\n' + user; if (seen.has(key)) return; seen.add(key); out.push({ origin, username: user, blob }); };
  for (const { origin, user, blob } of rows) {
    if (!origin || !keep.has(origin) || !user) continue;
    if (outside.has(blob)) { held++; continue; }
    add(origin, user, blob);
  }
  // Google logins saved on other Google pages, for the sign-in page. Email addresses ignore case. A real accounts.google.com
  // row for that address wins; otherwise the password set most recently on any Google page.
  if (everything) {
    const real = new Set(out.filter(l => l.origin === GOOGLE_SIGNIN).map(l => l.username.toLowerCase()));
    const newest = new Map();
    for (const r of rows) {
      if (!r.origin || r.origin === GOOGLE_SIGNIN || !keep.has(r.origin) || !isGoogle(r.origin) || !r.user || !r.user.includes('@')) continue;
      const k = r.user.toLowerCase(); if (real.has(k)) continue;
      const was = newest.get(k); if (!was || (Number(r.changed) || 0) > (Number(was.changed) || 0)) newest.set(k, r);
    }
    for (const r of newest.values()) add(GOOGLE_SIGNIN, r.user, r.blob);
  }
  return { logins: out, held };
}

function exportIn(everything = false) {
  const keep = new Set(sites().filter(s => goesIn(s.group, everything)).map(s => s.origin));
  const all = [];
  for (const f of loginFiles()) for (const r of rows(f, true))
    all.push({ origin: originOf(r.signon_realm), user: r.username_value, blob: Buffer.from(r.password_value).toString('base64'), changed: r.changed });
  const { logins, held } = pick(all, keep, everything);
  for (const l of logins) process.stdout.write(JSON.stringify(l) + '\n');
  process.stderr.write(`${logins.length} saved logins selected from ${keep.size} sites` + (held ? `; ${held} left out because the same password is saved for a site that stays out (give each site its own password, or add it with vault add)` : '') + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--export')) exportIn(process.argv.includes('--all'));
  else process.stdout.write(JSON.stringify(summary()) + '\n');
}
