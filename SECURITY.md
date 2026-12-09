# Security

## What Vault protects against

**An agent reading your passwords, or a web page tricking an agent into it.** The agent never gets a password. It talks to the Vault gateway over a local socket, and the gateway runs as a separate, hidden macOS account (`_agentvault`) whose files your own account can't read. The gateway's browser is controlled over a private pipe, so it has no debugging port anything else could attach to. Agents have no command that runs code in a page, password boxes are never shown to them, and the agent's tab is paused while Vault types.

**A look-alike site.** Vault types a password only when the page's real address matches the saved site exactly (scheme, host and port), and only into a password box in the page itself, never in a frame. If the cursor jumps out of the password box while it types, it stops and clears what it typed.

**A copied disk.** Every password is sealed with AES-256-GCM under one data key, bound to its site and username. The data key is sealed to two keys made inside your Mac's Secure Enclave, ML-KEM-768 (post-quantum) and P-256, so both would have to be broken. Those keys can't leave the chip, so a copy of the vault folder opens on no other Mac.

**A fake update.** An installed Vault only updates to a release signed with both of the maker's keys (ML-DSA-65 and P-256). Those keys live in the maker's Secure Enclave and only sign with his Touch ID, so a stolen GitHub login can't ship an update. An older release is never installed, even with a good signature. The Node.js and Google Chrome copies Vault runs must carry their makers' signatures. If a new version doesn't answer with every login still there, the old one is put back.

**Locked accounts.** At most 15 sign-ins an hour, and 2 failed tries per site an hour.

## What it doesn't protect against

- Once an agent is signed in, it can do anything on that site that you could. Vault guards the password, not what happens after. That's why the Chrome import keeps banks, email, cloud, admin panels, social, shopping and government sites out by default.
- Anyone who is an administrator on your Mac, or knows your Mac password, can read the vault.
- The first install trusts GitHub and HTTPS, like any installer. Every update after that needs the maker's signature.
- If the maker's Mac is lost, no new signed release can come out until you reinstall with new keys.
- Sites that send one-time codes by text message or an authenticator app still need you.

## Report a problem

Please use GitHub's private vulnerability reporting on this repo (the Security tab, then "Report a vulnerability"), not a public issue.
