# Security

## What Vault protects against

**An agent reading your passwords, or a web page tricking an agent into it.** The agent never gets a password. It talks to the Vault gateway over a local socket, and the gateway runs as a separate, hidden macOS account (`_agentvault`) whose files your own account can't read. The gateway's browser is controlled over a private pipe, so it has no debugging port anything else could attach to. Agents have no command that runs code in a page, what is in a box is never shown to them, and the agent's tab is paused while Vault types. Errors and the log never repeat what an agent typed. While Vault sends a sign-in form, any request that would carry the password in its address is stopped before it leaves the browser, and after each sign-in every password box on the page is emptied.

**A look-alike site, or a form that points elsewhere.** Vault types a password only when the page's real address matches the saved site exactly (scheme, host and port), only into a password box in the page itself (never in a frame), and only when that box's form sends to the same site. If the cursor jumps out of the password box while it types, it stops and clears what it typed.

**Authenticator codes.** A key you save with `vault 2fa` is sealed like a password and never shown again. Vault makes the code itself and types it only as part of its own sign-in: in the password's own form, on the page its password led to, or once, within 3 minutes and one click from that page (a site that first asks how to send the code). The box must clearly ask for a one-time or authenticator code, sit in the site's own page, and send to the same site, on a page that doesn't say the code was sent by text or email. While the code is sent, a request that would carry it in its address is stopped, and the box is emptied afterwards. Agents never get the key, and no reply carries a code.

**Authenticator keys on another Mac.** With `vault codes`, the keys can live on a second Mac of yours instead. The Mac your agents use then asks that Mac for a code over Tailscale, and gets only the code, never the key. Only keys you save there after `vault codes serve` are shared. The two Macs pair once with a one-time code (12 characters, open 10 minutes, five tries), which you type at a prompt, never on a command line. The code itself is never sent: the two vaults do a key exchange (X25519) and each proves it knows the code, so something in the middle, such as a fake `tailscale` tool, learns nothing and can't finish a pairing. They come out with a secret only the two vaults hold, sealed like a password. Every request and answer after that is encrypted and authenticated with it (AES-256-GCM), with the time and a one-off number, so a copied or replayed request is refused, and an answer that doesn't come from the paired vault never reaches an agent as text. The key Mac answers only the paired Mac's Tailscale address, gives at most 10 codes an hour for one site and 30 for one Mac, and logs every code it gives (never the code). `vault codes stop` or `vault lock` there cuts the other Mac off at once.

**A copied disk.** Every password is sealed with AES-256-GCM under one data key, bound to its site and username. The data key is sealed to two keys made inside your Mac's Secure Enclave, ML-KEM-768 (post-quantum) and P-256, so both would have to be broken. Those keys can't leave the chip, so a copy of the vault folder opens on no other Mac.

**A fake update.** An installed Vault only updates to a release signed with both of the maker's keys (ML-DSA-65 and P-256). Those keys live in the maker's Secure Enclave and only sign with his Touch ID, so a stolen GitHub login can't ship an update. An older release is never installed, even with a good signature. Everything that runs as administrator runs from folders only root can write, with root's own settings (never your `~/.curlrc` or the like). The Node.js and Google Chrome copies Vault runs must carry their makers' signatures, and the browser copy never moves to an older Chrome or one below the release's signed minimum. If a new version doesn't answer with every login still there, the old one is put back.

**The Chrome import.** Chrome's saved values aren't tied to their site, so something running as you could copy your bank password's saved value under a site of its own. The import leaves out any value that is also saved for a site that stays out. With `vault import --all` no site stays out, so instead any value saved for more than one site (www and its sub-sites count as one) stays out; app rows don't count, because the vault never types into an app.

**Its own browser, apart from yours.** The gateway's browser is a copy of your Google Chrome, checked for Google's signature first. The copy then gets its own name (`club.udayan.agent-vault.chrome`), so macOS never takes it for your Chrome or hands it a link you click. That name change means Vault seals the copy's outer layer itself, so its small launcher runs without Google's extra hardening flags (it stays root-owned and nothing else can change it); Google's signed program inside it is untouched and checked again at every update.

**Locked accounts.** At most 15 sign-ins an hour, and 2 failed tries per site an hour.

## What it doesn't protect against

- Once an agent is signed in, it can do anything on that site that you could. Vault guards the password, not what happens after. That's why the Chrome import keeps well-known banks, email, cloud, admin panels, social, shopping and government sites out by default. Its lists can't know every site: check `vault import --list` before you say yes.
- The site's own pages are trusted. If a saved site itself is broken into, its own scripts can read what is typed into it, as they could from you.
- Anything running as you can watch what you type into your own Terminal. If an agent you don't trust has run on this Mac, run owner commands like `vault add` by their full path (`/Library/AgentVault/bin/vault add …`) in a fresh Terminal window. The Touch ID prompt for sudo doesn't say which command it approves.
- Your passwords stay in Chrome too. Vault copies them; it doesn't take them out. If Chrome asks to let something read "Chrome Safe Storage", only allow it when you just ran `vault import`, and never choose "Always Allow".
- The import trusts Chrome's files as they are in your account. Something running as you before an import could add a row of its own; check `vault import --list`.
- A site whose sign-in form sends the password in the page address (rare) leaves it in the vault browser's own history, inside the vault account.
- Anyone who is an administrator on your Mac, or knows your Mac password, can read the vault.
- The first install trusts GitHub and HTTPS, like any installer. Every update after that needs the maker's signature.
- Releases are built and signed on the maker's own Mac, from the commit on GitHub. If the maker's Mac is lost, no new signed release can come out until you reinstall with new keys. Someone who controls GitHub can also stop updates from reaching you, though not change them.
- An agent that keeps a Vault tab open and busy can put off the daily update. `vault update` installs it at once.
- With an authenticator key saved, the password and the second step live on the same Mac, so that site's two-step sign-in no longer protects you from someone who controls this Mac. Save keys only where that is fine; keep banks and your main email on your phone.
- Keeping the keys on another Mac (`vault codes`) takes the keys off this Mac, but not the codes: the key Mac can't see which page a code is for, so someone who controls the agents' Mac can ask it for codes, up to its limits, while the two are paired. What you gain is that the keys aren't here, every code is logged there, and one command there stops it.
- Codes sent by text message still need you.

## Report a problem

Please use GitHub's private vulnerability reporting on this repo (the Security tab, then "Report a vulnerability"), not a public issue.
