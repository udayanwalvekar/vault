# Vault

Give your AI agents the ability to use passwords, 2FA & important docs without looking at them directly. Locally hosted, and post-quantum encrypted.

- Signs your agents in to websites with your saved passwords.
- Runs as a normal program, not AI.
- Works with Claude Code and Codex.
- Types your authenticator app (2FA) codes too.
- Imports your Chrome passwords in one go.
- Keeps your passport, licence and more. Agents upload them where you allow, unseen.
- Types your PAN, Aadhaar or passport number into a form where you allow, without the agent holding it.
- Types your card, your address or any other detail you save, the same way. You add new categories yourself, no update needed.
- Types your card at a shop's checkout in your own Chrome, also when the card boxes sit in the payment company's frame.
- Looks twice before any button is pressed while your card is in a form.
- Brings in the cards and addresses Chrome already saved, one by one, each named by you.
- Reminds your agents to use it, so they stop asking you to log in.
- Downloads files for your agents from sites they're signed in to.
- Seals your passwords, codes and documents with post-quantum encryption (ML-KEM plus P-256).
- Keeps it all on your Mac. No cloud.

```
curl -fsSL https://raw.githubusercontent.com/udayanwalvekar/vault/main/install.sh | bash
```

Needs a Mac with Apple silicon on macOS 26 or newer, and Google Chrome.

What your Mac will ask you:

- **To install:** your Mac password or Touch ID, once. macOS may also ask to let your terminal app "administer your computer". Allow it: that's for making Vault's hidden account.
- **To bring in your Chrome passwords, if you say yes:** your Mac password once more, then Allow. (Doing this later with `vault import` asks twice: for Vault, then for Chrome.)
- **After that, nothing.** Your agents sign in and Vault updates itself without asking you. Only your own commands (the table below) ask, and only when you run them in your Terminal. The exceptions: when you ask your agent to connect your Chrome, or to do a form that needs one of your documents on a site you haven't allowed yet, it can start that for you. It tells you first what it is for, your Mac asks for your fingerprint, and for a document Vault then shows a window naming the document and the site, where you press Allow.

<img src="docs/welcome.png" width="760" alt="Vault's first run in Terminal: installed, updates itself, and one question about bringing in your Chrome passwords">

## What it does

Vault does five things:

1. **Your agents sign in by themselves.** When Claude Code or Codex hits a login page, it asks Vault. Vault types the password and the agent carries on with the job. If the site then wants a code from an authenticator app, Vault types that too, once you've saved the site's key with `vault 2fa`. On a site you use "Continue with Google" for, the agent presses that button and picks your account; Vault signs in to Google first, in its own browser. When nothing is saved for a page, Vault tells the agent why and which ways in the page offers (Google, GitHub, a code by email), so it doesn't stop at "not saved". The keys can also live on a second Mac of yours instead, which hands this one only the codes, over Tailscale (`vault codes`). No more stopping to ask you for a password, and no more pasting one into a chat.
2. **They never see the password.** Vault runs in its own hidden account on your Mac, with its own browser. It types a password only on the exact site it was saved for, and the agent's tab is paused while it types. The agent can read the page, click and type, but it can't run code in the page or look inside the password box. (If you let Vault sign in inside another browser too, that wall isn't there: see `vault browser` below.)
3. **Your Chrome passwords come in with one question.** Vault sorts them first. Well-known banks, email, cloud, admin panels, social, shopping and government sites stay out, and you can add any of those by hand. The lists can't know every site, so `vault import --list` shows where each one goes before you say yes.
4. **Your important documents live there too, and agents can hand them in for you.** Scans of your ID card, passport, driving licence or tax card, and company papers, sealed like your passwords. `vault docs open "Passport"` opens one in Preview, and the copies delete themselves after 30 minutes. When a form wants one uploaded, your agent puts it into the upload box on a site you allowed for that document (`vault docs allow`), without ever getting the file. When a form wants its number typed, Vault types it (`vault fill`), in its own browser or in your Chrome, where forms that end with a step only you can do have to be. Agents see only which documents you have, when they expire and where you allowed each one.

   The same goes for anything else a form asks for: a card, an address, your date of birth, a bank account. Each is an item in a category, and a category is only a list of fields (a Card has a number, an expiry, a security code and the name on it). Vault starts with Document, Card, Address, Bank account and Personal details. `vault categories add` makes a new one whenever you want, with nothing to update, and an agent can add one when you ask it to. `vault items add "HDFC card" --category Card` asks you for each field in turn. On a site you allowed for that item, Vault types one field into one box, picks it in a dropdown, or sets a date the way the box wants it. Agents see the names of the fields, never what is in them. And while a card is in a form in Vault's own browser, Vault stops once before any button is pressed: the agent has to say that you asked for that purchase.

   Most shops don't hold the card boxes themselves: they sit in a frame from the payment company (Stripe, Razorpay, Braintree, Adyen), inside the shop's page. In your own Chrome, Vault types into such a frame too, when it sits directly below a page of the shop you allowed the card on and its address is one Vault knows as a payment company's. `vault frames` lists those addresses, and `vault frames add` adds one. This works in your Chrome only, not in Vault's own browser.
5. **Your agents use it without being told.** A skill alone waits to be thought of, and an agent that meets a login page in the middle of a job mostly asks you to sign in instead. So Vault puts a short note in front of every Claude Code and Codex chat, and one small check into Claude Code, which speaks up when a page or a tool wants a sign-in. `vault nudges off` takes them out.

It updates itself once a day, and only to a release I signed with my fingerprint. Your passwords are sealed with keys that never leave your Mac's chip (post-quantum ML-KEM plus P-256), so a copy of the vault opens on no other Mac.

| Type | What it does |
|---|---|
| `vault add https://site.com you@mail.com` | Saves one login. You type the password and it's never shown. Leave the username out and it asks for that too. |
| `vault add https://new.site.com --same-as https://old.site.com` | For when a site moves its sign-in page: uses the logins saved for one address of a site on another address of the same site too, with nothing to type again. It shows you both addresses and waits for you to type yes: go on only if both belong to the same company. It never replaces a login already saved at the new address. |
| `vault how https://site.com google you@mail.com` | Tells Vault how you sign in to a site that has no password to save: `google`, `github`, `apple` or `microsoft` (and which account), `email` (a code or link sent to that inbox), `phone`, `owner` (only you can: a passkey, a code on your own devices) or `none` (you have no account there). Your agents hear it when they try to sign in there. You rarely need to: an agent that got in through Google leaves a note of it by itself, marked as an agent's note. `vault how` lists what you said and what agents noted; saying it yourself confirms or corrects a note, and yours always wins. `vault how --from list.txt` saves a whole list with one Touch ID, and `off` in place of the way forgets a site. |
| `vault missing` | The sites your agents asked for in the last 30 days that Vault could not sign in to, grouped by what would fix each, with the line to paste. No Touch ID, and agents can run it too. |
| `vault 2fa https://site.com you@mail.com` | Saves that login's authenticator key, so Vault types the code itself. Paste the key the site shows next to its QR code. Add `off` at the end to forget it. |
| `vault codes serve` | On a second Mac of yours: keeps your authenticator keys there instead. It shows a pairing code; the keys you save there with `vault 2fa` after this are shared. |
| `vault codes from <Mac>` | On the Mac your agents use: asks for that pairing code, then gets codes from the second Mac over Tailscale, never the keys. `vault codes` shows both sides, `vault codes stop` ends it. |
| `vault import` | Brings in your saved Chrome passwords. `vault import --list` shows every site and whether it goes in. |
| `vault import --all` | Brings in every saved Chrome password on a secure site, banks, email, Apple, Google and social included. Your choice, for when you want agents to handle everything. |
| `vault list` | Every saved login: the site and the username, never the password. |
| `vault browser chrome` | Lets Vault sign you in inside your everyday Chrome too, when an agent asks. Your Mac asks for your password or Touch ID once, then Vault puts its small add-on into Chrome by itself. For that, your terminal app has to be switched on under System Settings > Privacy & Security > Accessibility. That lets any program in that app see and control your other apps, so switch it off again afterwards. If you'd rather not, you get three steps to do by hand. You can also tell your agent "connect my Chrome to Vault": it does this for you if you use Touch ID for `sudo`, and otherwise tells you what to run. You do this once: the add-on updates with Vault, as long as Chrome's developer mode stays on. Google, bank, payment, government, email and cloud accounts never go there, and neither does a password Vault also holds for one of them. The price: another add-on or program that can read your Chrome pages could read a password while it is typed. `vault browser chrome off` stops it. |
| `vault browser 9222` | The same for another browser on this Mac that your agents drive. The number is that browser's debugging port. The price is higher there: any program running as you can drive that browser, so it could read a password while it is typed, or ask for a sign-in and learn it. Add `off` to stop it. |
| `vault share https://site.com 9222` | For a job that has to run in another browser of yours on this Mac: lets agents have this one site there, already signed in. The number is that browser's debugging port. Vault signs in on its own side and copies over only that site's sign-in, never the password. The Google, bank, payment, government, email and cloud sites on Vault's lists are refused. Put `off` instead of the number to stop it. |
| `vault downloads` | Files your agents downloaded in Vault's browser (an export, a statement), and where each one is. Agents use `vault download` for them; a page can't start one by itself. |
| `vault docs add "PAN card" front.jpg back.jpg` | Seals a new document: one or more PDFs or pictures. Add `--until 2030-03-11` for when it expires and `--for <company>` for a company's papers. No Touch ID, so your agents can file documents for you too. Add `--number` to save its number (typed, never shown) or `--replace` to swap one that's there: those two ask for Touch ID. A new scan keeps the number and the sites saved for the document before. |
| `vault docs open "PAN card"` | Opens it in Preview, with its number if you saved one. The copies delete themselves after 30 minutes. |
| `vault docs number "PAN card"` | Saves or changes the number on a document that is already there. You type it twice and it's never shown. With no name, it goes through every document that has no number yet, and Enter skips one. An agent you gave a number to can save it too, only where none is saved; `vault docs` then says an agent saved it. |
| `vault docs` | Your documents by name, whose, and when they expire. Anyone can see this list, agents too. |
| `vault docs remove "PAN card"` | Deletes one document. |
| `vault docs allow https://site.com "PAN card"` | Lets your agents use that document on that one site, when a form there asks for it: upload the scan, and have Vault type its number into a box. Name more than one document if the form wants several. They never get the file or the number from Vault, but the site does, and what it shows back an agent on it can read. Put `off` instead of the names to stop it for that site. After your fingerprint, Vault shows a window that names each document, whose it is, and the site, and nothing is allowed unless you press Allow there. An agent you asked to do a form can start this for you, and gets the same window. |
| `vault items add "HDFC card" --category Card` | Saves a card, an address or anything else that is not a document. In your Terminal it asks for each field of that category in turn: a hidden one (a card number, a security code) twice and never shown, any other once; Enter skips one. Add files if it has a scan, and `--for <company>` for a company's. An agent can file a new item too, with nothing in it, and fill a field you gave it in the chat, only where none is saved; `vault items` then says an agent saved it. |
| `vault items set "HDFC card" expiry` | Types one field again. With no field, it asks for every field that has nothing saved yet. |
| `vault items` | Everything you saved that is not a login, documents included: its category, which fields have something saved and which have not, and where you allowed it. Names only. Anyone can see this list, agents too. `vault items open`, `remove` and `allow` work as for documents; `open` shows the fields on your own screen. |
| `vault categories` | The categories and their fields. Anyone can see this list. |
| `vault categories add "Loyalty card" "number:number:hidden" "member since:date" "tier"` | A category of your own, or new fields on one that is there. A field is a name, then if it needs it `:number` (typed as letters and digits only), `:date` or `:month`, and `:hidden` (never shown as you type it). No Touch ID, so your agents can add one for you. Add `--pays` for one whose items can pay: that is yours, and asks for Touch ID. `vault categories remove` takes one out again, while nothing is saved in it. |
| `vault import cards` | Brings in the cards Google Chrome saved on this Mac, with their security codes where Chrome has them. It shows you each one by its network, its last four digits and the name on it, and you give it a name, or press Enter to leave it out. macOS asks once for the key Chrome's cards are locked with. A name that is in Vault already is never replaced. `vault import addresses` does the same for the addresses Chrome saved, and needs no key. |
| `vault frames` | The addresses of payment companies' form frames Vault types into in your Chrome, and the checkout pages that every shop of a payment company shares. Anyone can see this list. |
| `vault frames add https://host` | Adds one more such address, when a shop of yours takes cards through a company Vault does not know yet (your agent gives you this line, with the address, when it meets one). Vault then types into a frame from that address on every shop you allowed an item on, so add it only if it is that shop's payment company. `vault frames remove` takes one of yours back. |
| `vault nudges off` | Stops Vault reminding your agents to use it: its note and its check leave Claude Code and Codex, the skill stays. `vault nudges on` puts them back. No password needed: these are your own files. |
| `vault remove https://site.com you@mail.com` | Deletes one login. |
| `vault lock` | Stops every sign-in at once. Anyone can lock it, an agent too. Only you can unlock it. |
| `vault unlock` | Opens it again. |
| `vault update` | Updates right now, and shows each step as it happens and what is new at the end. You rarely need it, since it updates itself. |
| `vault updates off` | Stops the self-updates. `vault updates on` starts them again. |
| `vault uninstall` | Removes Vault and every password in it. |

The commands above are yours. Each asks for your Mac password or Touch ID (`vault nudges` doesn't), and (except connecting Chrome or allowing a document on a site, when you asked your agent to) needs a terminal, which an agent's usual shell doesn't have, so an agent doesn't make your Mac ask by accident. A few ask for nothing, and agents can run them too: `vault docs`, `vault items`, `vault categories`, `vault frames`, adding a new document, item or category, `vault downloads`, `vault missing`, `vault lock` and `vault import --list`. Agents use the rest (open, see, click, type, login), and the installer gives Claude Code and Codex a skill that explains them. If you have your own rules for agents, like which account to use for work or where your one-time codes arrive, write them in `~/.config/vault/notes.md` and agents read it first.

## Why I built it

I run Claude Code and Codex all day, and they kept stopping at login pages to ask me for a password. I wanted something like 1Password that my agents could use to log in with my passwords, on their own, without me in the loop. So I looked at what's out there. The tools I found either keep your passwords in their cloud, or work only inside their own browser, or let the agent run code in the same page where the password sits, which means a tricked agent can read it.

So I built one where the agent can't see the password even if it tries. The password lives in a separate, locked account on my Mac. Only that account types it, only on the site it belongs to, and the agent waits while it does. My own laptop runs it with a few hundred logins, and my agents now sign in without asking me.

It's new, and nobody outside has audited it yet. [SECURITY.md](SECURITY.md) says what it protects against, what it doesn't, and how to report a problem.
