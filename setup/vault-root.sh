#!/bin/bash
# Vault's owner commands, run as root through sudo by `vault add | how | 2fa | codes | share | browser | docs | items | categories | frames | import | list | remove | unlock | update |
# updates on|off | repair | uninstall`, and every hour by the self-update job (`update --background`).
# Installed as /Library/AgentVault/bin/vault-root, owned by root, so nothing running as you can change it.
set -euo pipefail
# Root's own home and a neutral folder: nothing from the owner's home (~/.curlrc) may steer what root does.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin HOME=/var/root
cd /
umask 022
fail() { echo "vault: $*" >&2; exit 1; }
[ "$(id -u)" = 0 ] || fail "run through sudo"
APP=$(cd "$(dirname "$0")/.." && pwd -P)
[ -f "$APP/config" ] && [ "$(stat -f %u "$APP/config")" = 0 ] || fail "$APP is not an installed vault"
. "$APP/config"

# `vault update` and `vault repair` draw a live screen (cli/update.mjs), and ask for it with the word --screen. Only
# then does this side say where it is, in lines like "@vault step download Downloading Vault 1.2.3" that the screen
# reads. Without the word nothing here prints, so the hourly self-update and the installer see what they always saw.
# A line that can't be written (the screen went away) never stops an update. Only plain words and variables go into
# a mark, never a command: it must not be able to fail. It is written by a shell of its own, in brackets: written
# from this shell, a mark that failed would stay in its memory and come out later in the update log.
SCREEN=''
mark() { [ -z "$SCREEN" ] || ( printf '@vault %s\n' "$*" 2>/dev/null ) || true; }

ASKED=''   # set below when an agent started the command for the owner (--owner-asked): the log then says so
BRIEF=''   # set for the hourly self-update: apply.sh then writes one line a part into the job's output file
admin() { sudo -u "$ACCT" env VAULT_DIR="$DATA" VAULT_APP="$APP" HOME="$DATA/home" ${ASKED:+VAULT_ASKED=1} "$APP/node" "$APP/cli/vault-admin.mjs" "$@"; }
log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >> "$STATE/update.log"; }
stop() {
  if launchctl print "system/$1" >/dev/null 2>&1; then
    launchctl bootout "system/$1" 2>/dev/null || true
    for _ in $(seq 1 30); do launchctl print "system/$1" >/dev/null 2>&1 || break; sleep 0.5; done
  fi
}
newer() {   # is version $1 above $2?
  local a1 a2 a3 b1 b2 b3
  IFS=. read -r a1 a2 a3 <<<"$1"; IFS=. read -r b1 b2 b3 <<<"$2"
  [ "$a1" -gt "$b1" ] && return 0; [ "$a1" -lt "$b1" ] && return 1
  [ "$a2" -gt "$b2" ] && return 0; [ "$a2" -lt "$b2" ] && return 1
  [ "$a3" -gt "$b3" ]
}
chrome_version() { { plutil -extract CFBundleShortVersionString raw -o - "$1/Contents/Info.plist" 2>/dev/null || echo 0; } | LC_ALL=C sed -n 1p | LC_ALL=C tr -cd '0-9.'; }   # its first line, digits and dots only: it is printed
version_lt() {   # is dotted version $1 below $2?
  local IFS=.; local -a a=($1) b=($2); local i
  for i in 0 1 2 3; do
    [ "${a[i]:-0}" -lt "${b[i]:-0}" ] && return 0
    [ "${a[i]:-0}" -gt "${b[i]:-0}" ] && return 1
  done
  return 1
}
# One update, repair or install at a time. A lock older than an hour was left by one that was cut off (a shutdown).
take_lock() {
  mkdir -p "$STATE"; chmod 700 "$STATE"
  if ! mkdir "$STATE/lock" 2>/dev/null; then
    if [ -z "$(find "$STATE/lock" -maxdepth 0 -mmin +60 2>/dev/null)" ]; then
      mark end busy
      echo "Another update or repair is running; try again in a few minutes."
      [ "${1:-}" = --background ] && exit 0 || exit 1
    fi
    touch "$STATE/lock"
  fi
}
repair() {
  local R; R=$(mktemp -d /Library/.AgentVault-repair.XXXXXX)
  cp "$APP/setup/apply.sh" "$R/apply.sh"
  trap : INT HUP TERM   # apply.sh decides when it can be stopped; this script waits for it, whatever is sent
  local rc=0; VAULT_SCREEN=$SCREEN VAULT_BRIEF=$BRIEF /bin/bash "$R/apply.sh" --release "$APP/release" --repair ${INST:+--instance "$INST"} || rc=$?
  rm -rf "$R"; return $rc
}

update() {
  mkdir -p "$STATE"; chmod 700 "$STATE"
  local mode=${1:-}
  if [ "$mode" = --background ]; then
    BRIEF=1
    [ -f "$STATE/updates-off" ] && return 0
    [ -n "$(find "$STATE/checked" -mmin -1200 2>/dev/null)" ] && return 0   # once a day is enough
    # Never in the middle of an agent's work: only with no tab open, or after 30 minutes with no command.
    local s tabs idle
    # Ten seconds by this script's own clock: a gateway that takes the call and never answers must not stop the
    # self-update for good. "silent" is said for that one, so it is not taken for no gateway being there at all.
    s=$(VAULT_SOCK="$RUN/gateway.sock" "$APP/node" "$APP/cli/vault.mjs" status 2>/dev/null & pid=$!; end=$((SECONDS + 10))
      while kill -0 "$pid" 2>/dev/null && [ "$SECONDS" -lt "$end" ]; do sleep 0.2; done
      if kill -0 "$pid" 2>/dev/null; then echo silent; fi; kill -9 "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true)
    # A gateway that took the call and did not answer may be busy with an agent's work: no update this hour. Three such
    # hours in a row and it goes on at the next: a gateway silent that long is doing nobody's work, and an update or the
    # repair in it is what brings it back. Any answer starts the count again.
    if [ "$s" = silent ]; then
      local quiet; quiet=$(cat "$STATE/silent" 2>/dev/null || true)
      case "$quiet" in ''|*[!0-9]*) quiet=0 ;; esac
      if [ "$quiet" -lt 3 ]; then
        echo $((quiet + 1)) > "$STATE/silent"
        log "the gateway took the call and did not answer: no update this hour ($((quiet + 1)) of 3 in a row)"
        return 0
      fi
      log "the gateway has not answered for three hours in a row: going on"
    fi
    rm -f "$STATE/silent"
    tabs=$(printf '%s' "$s" | sed -n 's/.*"tabs":\([0-9]*\).*/\1/p'); idle=$(printf '%s' "$s" | sed -n 's/.*"idle":\([0-9]*\).*/\1/p')
    if [ "${tabs:-0}" -gt 0 ] && [ "${idle:-0}" -lt 1800 ]; then return 0; fi
  fi
  take_lock "$mode"
  mark step ask "Asking GitHub for the newest version"
  W=$(mktemp -d "$STATE/dl.XXXXXX")
  trap 'rm -rf "$W"; rmdir "$STATE/lock" 2>/dev/null || true' EXIT
  local proto='=https'
  if [ -n "$INST" ]; then   # a test copy reads its releases only from the folder root owns
    [ "$RELEASES" = file:///Library/AgentVault-testrel ] && [ -z "$(find /Library/AgentVault-testrel \( ! -user root -o -perm -g+w -o -perm -o+w \) -print -quit 2>/dev/null)" ] || fail "test releases must be in a root-only folder"
    proto='=file'
  fi
  get() { curl -q -fsSL --proto "$proto" --proto-redir '=https' --max-time 600 -A vault-updater -o "$2" "$1"; }
  if ! get "$RELEASES/latest/download/manifest.json" "$W/manifest.json" || ! get "$RELEASES/latest/download/manifest.sig" "$W/manifest.sig"; then
    mark end offline; log "could not reach $RELEASES"; fail "could not reach $RELEASES"
  fi
  touch "$STATE/checked"
  if ! "$APP/gateway/vaultkey" release-verify "$APP/release-keys.pub" "$W/manifest.json" "$W/manifest.sig" >/dev/null 2>&1; then
    mark end unsigned; log "refused: the latest release is not signed by Vault's maker"; fail "the latest release is not signed by Vault's maker, so it was not installed"
  fi
  local v cur
  v=$(plutil -extract version raw -o - "$W/manifest.json" 2>/dev/null || true); cur=$(cat "$APP/VERSION")
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || fail "the latest release has no proper version"
  if newer "$v" "$cur"; then
    mark ok "Vault $v is out"
    mark more 7
    mark step download "Downloading Vault $v"
    get "$RELEASES/download/v$v/vault-$v.tar.gz" "$W/vault-$v.tar.gz" || { mark end offline; log "could not download $v"; fail "could not download $v"; }
    [ "$(shasum -a 256 "$W/vault-$v.tar.gz" | awk '{print $1}')" = "$(plutil -extract sha256 raw -o - "$W/manifest.json")" ] \
      || { mark end mismatch; log "refused $v: the download does not match its signed manifest"; fail "the download does not match its signed manifest"; }
    mark ok "it matches its signed manifest"
    # The new release's own apply step runs (it is signed); it checks everything again against the pinned keys.
    mkdir "$W/x"; tar -xzf "$W/vault-$v.tar.gz" -C "$W/x" --no-same-owner setup/apply.sh
    trap : INT HUP TERM   # apply.sh decides when it can be stopped; this script waits for it, whatever is sent
    if VAULT_SCREEN=$SCREEN VAULT_BRIEF=$BRIEF /bin/bash "$W/x/setup/apply.sh" --release "$W" ${INST:+--instance "$INST"}; then log "updated $cur -> $v"; else log "update to $v failed; $cur kept"; return 1; fi
  elif version_lt "$(chrome_version "$APP/chrome/Google Chrome.app")" "$(chrome_version "/Applications/Google Chrome.app")"; then
    # Chrome updated itself to a newer version: give the vault's browser the same fixes. (Never an older one.)
    mark ok "Vault $cur is the newest; its browser gets your newer Google Chrome"
    if repair; then mark end browser; log "browser updated to $(chrome_version "$APP/chrome/Google Chrome.app")"; else log "browser update failed"; return 1; fi
  elif [ "$mode" = --or-repair ]; then
    echo "Vault $cur is the newest; repairing it."
    repair
  else
    mark end newest "version=$cur"
    echo "Vault $cur is the newest."
  fi
}

cmd=${1:-}; [ $# -gt 0 ] && shift
case "$cmd" in
  add)
    [ $# -ge 1 ] || fail "usage: vault add https://site.example [you@example.com] [label]"
    if [ "${2:-}" = --same-as ]; then   # the logins saved for one address of a site go in for another address of it; nothing is typed
      [ $# -eq 3 ] || fail "usage: vault add https://new.site.example --same-as https://old.site.example"
      [ -n "$INST" ] || { : </dev/tty; } 2>/dev/null || fail "run vault add in your own Terminal"
      admin same "$1" "$3"; exit
    fi
    user=${2:-}
    if [ -z "$user" ]; then   # so a line Vault printed for you (vault missing) can be pasted whole
      printf 'Username or email for %s: ' "$(printf '%s' "$1" | LC_ALL=C tr -d '\000-\037\177')" >/dev/tty
      IFS= read -r user </dev/tty || user=''
      [ -n "$user" ] || fail "no username typed; nothing saved"
    fi
    printf 'Password for %s on %s (not shown): ' "$(printf '%s' "$user" | LC_ALL=C tr -d '\000-\037\177')" "$(printf '%s' "$1" | LC_ALL=C tr -d '\000-\037\177')" >/dev/tty
    IFS= read -rs secret </dev/tty || secret=''; printf '\n' >/dev/tty
    [ -n "$secret" ] || fail "no password typed; nothing saved"
    printf '%s' "$secret" | admin add "$1" "$user" ${3:+"$3"}; secret=''
    ;;
  how)   # how you sign in to sites that have no password to save: site, way, account (or -), for each; nothing after it lists them
    [ $(( $# % 3 )) -eq 0 ] || fail "usage: vault how [https://site.example <way> [account]]"
    # Saving needs a Terminal, which an agent's own shell doesn't have. A program can fake one, so this only stops
    # accidents: the Touch ID prompt is what decides.
    [ $# -eq 0 ] || [ -n "$INST" ] || { : </dev/tty; } 2>/dev/null || fail "run vault how in your own Terminal"
    admin how "$@"
    ;;
  2fa)
    { [ $# -eq 2 ] || { [ $# -eq 3 ] && [ "$3" = off ]; }; } || fail "usage: vault 2fa https://site.example you@example.com [off]"
    if [ "${3:-}" = off ]; then admin 2fa "$1" "$2" off; exit; fi
    printf 'Authenticator key for %s on %s\n(the code the site shows next to its QR code, or an otpauth:// link; not shown): ' "$(printf '%s' "$2" | LC_ALL=C tr -d '\000-\037\177')" "$(printf '%s' "$1" | LC_ALL=C tr -d '\000-\037\177')" >/dev/tty
    IFS= read -rs key </dev/tty || key=''; printf '\n' >/dev/tty
    [ -n "$key" ] || fail "nothing typed; nothing saved"
    printf '%s' "$key" | admin 2fa "$1" "$2"; key=''
    ;;
  list|unlock) admin "$cmd" ;;
  codes)   # authenticator codes between two of your Macs, over Tailscale; vault resolves the addresses before sudo
    case "${1:-}" in
      '') admin codes ;;
      serve) [ $# -eq 3 ] || fail "usage: vault codes serve"; admin codes serve "$2" "$3" ;;
      from)   # the pairing code is typed here, never on a command line (other programs can read those)
        [ $# -eq 4 ] || fail "usage: vault codes from <the other Mac's Tailscale name>"
        printf 'Pairing code shown on %s by vault codes serve: ' "$(printf '%s' "$4" | LC_ALL=C tr -d '\000-\037\177')" >/dev/tty
        IFS= read -r code </dev/tty || code=''
        [ -n "$code" ] || fail "no pairing code typed; nothing changed"
        printf '%s' "$code" | admin codes from "$2" "$3"; code=''
        ;;
      stop) admin codes stop ;;
      *) fail "usage: vault codes [serve | from <the other Mac> | stop]" ;;
    esac
    ;;
  share)
    [ $# -eq 2 ] || fail "usage: vault share https://site.example <debugging port | off>"
    # Allowing a site needs a Terminal, which an agent's own shell doesn't have. A program can fake one, so this only
    # stops accidents: the Touch ID prompt is what decides.
    [ "$2" = off ] || [ -n "$INST" ] || { : </dev/tty; } 2>/dev/null || fail "run vault share in your own Terminal"
    admin share "$1" "$2"
    ;;
  browser)   # a browser of yours the vault may sign in to directly; the Touch ID prompt is what decides
    { [ $# -eq 1 ] || { [ $# -eq 2 ] && [ "$2" = off ]; }; } || fail "usage: vault browser <debugging port, or chrome> [off]"
    admin browser "$@"
    ;;
  remove) [ $# -eq 2 ] || fail "usage: vault remove https://site.example you@example.com"; admin remove "$1" "$2" ;;
  docs)
    # Your files are read as you, never as root, so a path can only reach what you can open yourself. An opened
    # document goes from the vault account straight to a private folder of yours, through a pipe, never a terminal.
    [ "${SUDO_USER:-}" = "$OWNER" ] || fail "run vault docs from $OWNER's account"
    OWNER_HOME=$(dscl . -read "/Users/$OWNER" NFSHomeDirectory | awk '{print $2}')
    # --disable-sigusr1: anything running as you could otherwise send it a signal that opens a debugger into its memory.
    yours() { sudo -u "$OWNER" env HOME="$OWNER_HOME" ${INST:+VAULT_DOCS_TEST=1 VAULT_DOCS_MINUTES=0.05} "$APP/node" --disable-sigusr1 "$APP/cli/docs-files.mjs" "$@"; }   # test copies: nothing pops up
    # Opening and removing need a Terminal, which an agent's own shell doesn't have. A program can fake one, so this only
    # stops accidents: the Touch ID prompt is what decides.
    you_here() { [ -n "$INST" ] || { : </dev/tty; } 2>/dev/null || fail "run vault docs $1 in your own Terminal"; }
    # A window on the owner's own screen, as them: the site and the items about to be allowed (a document, a card, an
    # address), each with its category, whose it is and every field by name (allowing a card allows its security code
    # too; a field an agent saved, and a category an agent made, say so). The site stands above the names, so nothing a name holds can
    # move it or pass for it. The word after the site is Vault's own (pays: one of them can pay; shared: the site is a
    # checkout every shop of a payment company uses; plain: neither): the window then says so in Vault's own words.
    # Prints what the owner answered: Allow, Don't allow (the button the Return key presses), timed out, unseen, or nothing it knows.
    # The site and the names go in as arguments, so whatever they hold is shown as text and can never run as script.
    # With "say" in place of "show" the script only gives back the words it would show (the tests read them that way).
    owner_says() {
      [ "$(stat -f %Su /dev/console)" = "$OWNER" ] || { echo unseen; return 0; }   # nobody, or someone else, is at the screen
      launchctl asuser "$(id -u "$OWNER")" sudo -u "$OWNER" osascript - show "$@" 2>/dev/null <<'EOS' || echo failed
on run argv
	set names to ""
	repeat with i from 4 to (count of argv)
		set names to names & "    " & (item i of argv) & linefeed
	end repeat
	set what to "one of your saved items"
	set listed to "The item:"
	set these to "it"
	set scans to "its scans"
	set pays to " This one can pay: what Vault types into a checkout there can be charged. In your Chrome it can be typed for the next 15 minutes; in Vault's own browser until you take this back."
	if (count of argv) > 4 then
		set what to "some of your saved items"
		set listed to "The items:"
		set these to "them"
		set scans to "their scans"
		set pays to " One of these can pay: what Vault types into a checkout there can be charged. In your Chrome it can be typed for the next 15 minutes; in Vault's own browser until you take this back."
	end if
	if (item 3 of argv) does not contain "pays" then set pays to ""
	set shared to ""
	if (item 3 of argv) contains "shared" then set shared to " Every shop that uses this checkout shares this address: this allows them all."
	set msg to "Vault was asked to let your agents use " & what & " on this website:" & linefeed & linefeed & "    " & (item 2 of argv) & linefeed & linefeed & listed & linefeed & linefeed & names & linefeed & "Allow lets Vault type every field named there into forms on that website, and upload " & scans & " there." & shared & pays & " Press Allow only if you asked for this."
	if (item 1 of argv) is "say" then return msg
	set answer to display dialog msg with title "Vault" buttons {"Allow", "Don't allow"} default button "Don't allow" giving up after 120 with icon caution
	if gave up of answer then return "timed out"
	return button returned of answer
end run
EOS
    }
    # One field of an item, asked of the owner. $1 the field, $2 what kind it is (text, number, date, month), $3 1 for a
    # hidden one, $4 the item's name. A hidden field is typed twice and nothing shows what was typed; any other is typed
    # once and shown, since an address typed blind is a wrong address. Leaves it in $value (empty: skipped); fails if
    # two tries of a hidden one differ.
    ask_field() {
      local again hint=''
      case "$2" in date) hint='as DD-MM-YYYY; ' ;; month) hint='as MM/YY; ' ;; esac
      if [ "$3" = 1 ]; then
        printf '%s of %s (not shown; %sEnter to skip): ' "$(printf '%s' "$1" | LC_ALL=C tr -d '\000-\037\177')" "$(printf '%s' "$4" | LC_ALL=C tr -d '\000-\037\177')" "$hint" >/dev/tty
        IFS= read -rs value </dev/tty || value=''; printf '\n' >/dev/tty
        value=$(printf '%s' "$value" | LC_ALL=C tr -d '\000-\037\177')
        [ -n "$value" ] || return 0
        printf 'Once more, to be sure: ' >/dev/tty
        IFS= read -rs again </dev/tty || again=''; printf '\n' >/dev/tty
        [ "$value" = "$(printf '%s' "$again" | LC_ALL=C tr -d '\000-\037\177')" ] && return 0
        value=''; echo "Those two were not the same. Again." >/dev/tty; return 1
      fi
      printf '%s of %s (%sEnter to skip): ' "$(printf '%s' "$1" | LC_ALL=C tr -d '\000-\037\177')" "$(printf '%s' "$4" | LC_ALL=C tr -d '\000-\037\177')" "$hint" >/dev/tty
      IFS= read -r value </dev/tty || value=''
      value=$(printf '%s' "$value" | LC_ALL=C tr -d '\000-\037\177')
    }
    # Goes through an item's fields and saves what is typed. $1 the item's name, $2 whose, $3 one field's name, or
    # nothing for every field that has nothing saved yet. The vault itself finds a named field (its own folding of
    # capitals). A value the vault refuses is said, and asked for again. A field that was added at the agents' door is
    # marked as such where it is asked for, and with no field named it is not asked for at all: an agent can add a field
    # called anything ("ATM PIN") to any category, and this prompt speaks in Vault's voice. Those are named at the end.
    fill_fields() {
      local list fname ftype fhidden fsaved fagent asked=0 theirs='' label
      list=$(admin docs fields "$1" "$2" ${3:+"$3"}) || exit 1
      while IFS=$'\t' read -r fname ftype fhidden fsaved fagent <&3; do
        [ -n "$fname" ] || continue
        label=$fname
        if [ -z "${3:-}" ]; then
          [ "$fsaved" = 0 ] || continue
          if [ "$fagent" = 1 ]; then theirs="$theirs${theirs:+, }$fname"; continue; fi
        elif [ "$fagent" = 1 ]; then label="$fname (added by an agent, not by you)"; fi
        asked=$((asked + 1))
        while :; do
          until ask_field "$label" "$ftype" "$fhidden" "$1"; do :; done
          [ -n "$value" ] || break
          if printf '%s' "$value" | admin docs set "$1" "$2" "$fname"; then value=''; break; fi
          value=''
        done
      done 3<<<"$list"
      [ "$asked" != 0 ] || [ -n "$theirs" ] || echo "Every field of $(printf '%s' "$1" | LC_ALL=C tr -d '\000-\037\177') has something saved. To change one: vault items set \"<its name>\" \"<the field>\""
      [ -z "$theirs" ] || echo "Not asked for: $(printf '%s' "$theirs" | LC_ALL=C tr -d '\000-\037\177'). An agent added $([ "${theirs#*, }" = "$theirs" ] && printf 'that field' || printf 'those fields') to the category, not you. If you want one: vault items set \"<its name>\" \"<the field>\""
    }
    case "${1:-}" in
      new)   # docs new <name> <whose|me> <until|-> <category> <new|replace> [file]...: vault items add --category, at the owner's Terminal
        [ $# -ge 6 ] || fail "usage: vault items add \"Main card\" --category Card [files] [--for <company>] [--until YYYY-MM-DD] [--replace]"
        you_here add
        name=$2 whose=$3 until=$4 kind=$5 mode=$6; shift 6
        [ "$mode" = replace ] || mode=new   # a name that is there is replaced only when you said --replace; the vault refuses it otherwise, before anything changes
        if [ $# -gt 0 ]; then { printf '\n'; yours read "$@"; } | admin docs add "$name" "$whose" "$until" "$kind" "$mode"
        else printf '\n{"files":[]}\n' | admin docs add "$name" "$whose" "$until" "$kind" "$mode"; fi
        fill_fields "$name" "$whose"
        ;;
      propose)   # docs propose <id>: what an agent proposed (vault items add ... --owner-asked), shown to you whole before anything is saved
        [ $# -eq 2 ] || fail "usage: vault items add \"<name>\" --category <category> --owner-asked   (an agent's; the details come on its standard input)"
        # Started by an agent, as an allow can be: there is no Terminal then. So after the fingerprint Vault itself shows
        # you everything that would be saved, every value in full (this is the one place a value is shown, on your own
        # screen: you have to be able to compare it with what you were sent), and nothing is kept unless you press Save.
        # The lines go to the window on its standard input, never as arguments: what a program was started with can be
        # read by every other program on this Mac. Whatever they hold is shown as text and can never run as script.
        ASKED=1
        saved=$(admin docs propose-check "$2") || exit 2
        left=${saved%%$'\n'*}; saved=${saved#*$'\n'}   # the first line: how many seconds the window may stay up (what is left of the proposal's two minutes)
        drop() { admin docs propose-drop "$2" >/dev/null 2>&1 || true; }
        case "$left" in ''|*[!0-9]*) drop "$@"; echo "vault: the vault gave no proposal to show. Nothing was saved." >&2; exit 4 ;; esac
        if [ "$(stat -f %Su /dev/console)" != "$OWNER" ]; then drop "$@"; echo "vault: Vault's window could not be shown: $OWNER is not at this Mac's screen. Nothing was saved." >&2; exit 4; fi
        # (read, not $(cat ...): the old bash this Mac comes with counts the quotes of a heredoc inside $( ) and stops on an odd one)
        IFS= read -r -d '' window <<'EOP' || true
use framework "Foundation"
use scripting additions
on run argv
	set fed to current application's NSFileHandle's fileHandleWithStandardInput()'s readDataToEndOfFile()
	set got to paragraphs of ((current application's NSString's alloc()'s initWithData:fed encoding:(current application's NSUTF8StringEncoding)) as text)
	set fieldLines to ""
	repeat with i from 8 to (count of got)
		if (item i of got) is not "" then set fieldLines to fieldLines & "    " & (item i of got) & linefeed
	end repeat
	set topLine to "An agent asked Vault to save this. Nothing is saved yet."
	set endLine to "Save keeps it in Vault, as yours to use. Press it only if every line is right."
	set saveWord to "Save"
	if (item 1 of got) is not "-" then
		set topLine to "An agent asked Vault to save this, and to let your agents use it on this website:" & linefeed & linefeed & "    " & (item 1 of got) & linefeed & linefeed & "Nothing is saved yet. What would be saved:"
		set endLine to "Save and allow keeps it in Vault, as yours to use, and lets Vault type it into forms on that website. Press it only if every line is right and you asked for this."
		set saveWord to "Save and allow"
	end if
	set fromLine to "The agent did not say where it took these from."
	if (item 5 of got) is not "-" then set fromLine to "The agent says it took these from (the agent's words, not Vault's): " & (item 5 of got)
	-- Vault's own lines hold no word of the agent's: the warning names nobody, and the line about one that is already
	-- there is made by the vault from what it holds.
	set checkLine to ""
	if (item 6 of got) is "check" then set checkLine to linefeed & linefeed & "Check every number here against what you were sent, digit by digit. A changed account number sends your money to someone else."
	if (item 6 of got) is "check-own" then set checkLine to linefeed & linefeed & "Check every number here, digit by digit, before you save it."
	set heldLine to ""
	if (item 7 of got) is not "-" then set heldLine to linefeed & (item 7 of got) & linefeed
	set msg to topLine & linefeed & linefeed & "    Name: " & (item 2 of got) & linefeed & "    Whose: " & (item 3 of got) & linefeed & "    Category: " & (item 4 of got) & linefeed & heldLine & linefeed & "The labels and values below are the agent's words, not Vault's." & linefeed & linefeed & fieldLines & linefeed & fromLine & checkLine & linefeed & linefeed & endLine
	if (item 1 of argv) is "say" then return msg
	set answer to display dialog msg with title "Vault" buttons {"Don't save", saveWord} giving up after ((item 2 of argv) as integer) with icon caution
	if gave up of answer then return "timed out"
	return button returned of answer
end run
EOP
        answer=$(printf '%s\n' "$saved" | launchctl asuser "$(id -u "$OWNER")" sudo -u "$OWNER" osascript -e "$window" show "$left" 2>/dev/null || echo failed)
        case "$answer" in
          Save|"Save and allow") admin docs propose "$2" ;;
          "Don't save") drop "$@"; echo "vault: Don't save was pressed in Vault's window. Nothing was saved." >&2; exit 3 ;;
          'timed out') drop "$@"; echo "vault: Vault's window got no answer in time. Nothing was saved." >&2; exit 4 ;;
          *) drop "$@"; echo "vault: Vault's window could not be shown. Nothing was saved." >&2; exit 4 ;;
        esac
        ;;
      set)   # docs set <whose|-> <name> [field]: one field of an item, or every field of it that has nothing saved yet
        { [ $# -eq 3 ] || [ $# -eq 4 ]; } || fail "usage: vault items set \"Main card\" [field] [--for <company>]"
        you_here set
        fill_fields "$3" "$2" "${4:-}"
        ;;
      add)   # docs add <name> <whose|me> <until|-> <ask for the number: 0|1> <file>...
        [ $# -ge 6 ] || fail "usage: vault docs add \"PAN card\" <file> [more files] [--for <company>] [--until YYYY-MM-DD] [--number] [--replace]"
        you_here add   # replacing a document or saving its number is yours alone (a new one needs no Touch ID: vault docs add)
        name=$2 whose=$3 until=$4 ask=$5; shift 5
        number=''
        if [ "$ask" = 1 ]; then
          printf 'Number on %s (not shown; Enter to skip): ' "$(printf '%s' "$name" | LC_ALL=C tr -d '\000-\037\177')" >/dev/tty
          IFS= read -rs number </dev/tty || number=''; printf '\n' >/dev/tty
          number=$(printf '%s' "$number" | LC_ALL=C tr -d '\000-\037\177')
        fi
        { printf '%s\n' "$number"; yours read "$@"; } | admin docs add "$name" "$whose" "$until"; number=''
        ;;
      open) [ $# -eq 3 ] || fail "usage: vault docs open \"PAN card\" [--for <company>]"; you_here open; admin docs open "$2" "$3" | yours write ;;
      remove) [ $# -eq 3 ] || fail "usage: vault docs remove \"PAN card\" [--for <company>]"; you_here remove; admin docs remove "$2" "$3" ;;
      number)   # docs number <whose|-> [name]: save or change a document's number; with no name, every document that has none yet
        { [ $# -eq 2 ] || [ $# -eq 3 ]; } || fail "usage: vault docs number [\"PAN card\"] [--for <company>]"
        you_here number
        # Typed twice, so a slip is caught: nothing shows what was typed. Leaves it in $number (empty: skipped); fails if the two differ.
        ask_number() {
          local again
          printf 'Number on %s (not shown; Enter to skip): ' "$(printf '%s' "$1" | LC_ALL=C tr -d '\000-\037\177')" >/dev/tty
          IFS= read -rs number </dev/tty || number=''; printf '\n' >/dev/tty
          number=$(printf '%s' "$number" | LC_ALL=C tr -d '\000-\037\177')
          [ -n "$number" ] || return 0
          printf 'Once more, to be sure: ' >/dev/tty
          IFS= read -rs again </dev/tty || again=''; printf '\n' >/dev/tty
          [ "$number" = "$(printf '%s' "$again" | LC_ALL=C tr -d '\000-\037\177')" ] && return 0
          number=''; echo "Those two were not the same. Again." >/dev/tty; return 1
        }
        if [ $# -eq 3 ]; then
          until ask_number "$3"; do :; done
          [ -n "$number" ] || fail "no number typed; nothing saved"
          printf '%s' "$number" | admin docs number "$3" "$2"; number=''
        else
          list=$(admin docs unnumbered "$2")   # $2: whose (--for), or - for everyone's
          [ -n "$list" ] || { echo "Every document$([ "$2" = - ] || { [ "$2" = me ] && printf ' of yours'; } || printf ' for %s' "$(printf '%s' "$2" | LC_ALL=C tr -d '\000-\037\177')") has its number saved. To change one: vault docs number \"<its name>\""; exit 0; }
          missed=0
          while IFS=$'\t' read -r name whose <&3; do
            until ask_number "$name$([ "$whose" = me ] || printf ' (%s)' "$whose")"; do :; done
            [ -n "$number" ] || continue
            printf '%s' "$number" | admin docs number "$name" "$whose" || missed=$((missed + 1)); number=''
          done 3<<<"$list"
          [ "$missed" = 0 ] || fail "$missed of those numbers could not be saved: the reason is above each. Run vault docs number again for them"
        fi
        ;;
      allow)   # docs allow <site> <whose|-> <name>... | off: which items agents may use on that site (have their fields typed, their scans uploaded)
        [ $# -ge 4 ] || fail "usage: vault docs allow https://site.example \"PAN card\" [more names] [--for <company>]   (or: off)"
        shift
        # An agent may start this when the owner asked for it (--owner-asked, as with vault browser chrome): there is no
        # Terminal then, and the log says an agent started it. The Touch ID prompt does not say what it is for, and an
        # agent with a terminal of its own can pass for the owner typing. So after the fingerprint, whoever started it,
        # Vault itself shows the owner the documents and the site, as they will be saved, and waits for their Allow.
        # The words in that window are Vault's, never the agent's.
        if [ "$1" = --owner-asked ]; then shift; ASKED=1; else you_here allow; fi
        if ! { [ $# -eq 3 ] && [ "$3" = off ]; }; then   # stopping a site needs no second yes
          saved=$(admin docs allow-check "$@") || exit 2   # the site, then each document: a name the vault doesn't have ends it here
          what=(); while IFS= read -r line; do what+=("$line"); done <<<"$saved"
          case "$(owner_says "${what[@]}")" in
            Allow) ;;
            "Don't allow") echo "vault: Don't allow was pressed in Vault's window. Nothing was allowed." >&2; exit 3 ;;
            'timed out') echo "vault: Vault's window got no answer in two minutes. Nothing was allowed." >&2; exit 4 ;;
            unseen) echo "vault: Vault's window could not be shown: $OWNER is not at this Mac's screen. Nothing was allowed." >&2; exit 4 ;;
            *) echo "vault: Vault's window could not be shown. Nothing was allowed." >&2; exit 4 ;;
          esac
        fi
        admin docs allow "$@" ;;
      *) fail "usage: vault docs add | open | number | remove | allow, or vault items add | set | open | remove | allow" ;;
    esac
    ;;
  frames)   # frames add|remove <https://frame> <https://shop|->: a payment company's form frame the vault may type into in your Chrome, on one shop. Yours alone
    { [ $# -eq 3 ] && { [ "$1" = add ] || [ "$1" = remove ]; }; } || fail "usage: vault frames add https://pay.example --on https://shop.example   (or: remove https://pay.example)"
    [ -n "$INST" ] || { : </dev/tty; } 2>/dev/null || fail "run vault frames $1 in your own Terminal"
    if [ "$1" = add ]; then
      # An agent may have handed you this line, with an address a page chose. So after the fingerprint Vault itself
      # shows you the shop and the frame's address, as they will be saved, and waits for your Allow.
      saved=$(admin frames add-check "$2" "$3") || exit 2
      if [ "$saved" != known ]; then
        what=(); while IFS= read -r line; do what+=("$line"); done <<<"$saved"
        [ "$(stat -f %Su /dev/console)" = "$OWNER" ] || { echo "vault: Vault's window could not be shown: $OWNER is not at this Mac's screen. Nothing was added." >&2; exit 4; }
        answer=$(launchctl asuser "$(id -u "$OWNER")" sudo -u "$OWNER" osascript - show "${what[@]}" 2>/dev/null <<'EOW' || echo failed
on run argv
	set msg to "Vault was asked to type what you allowed on this website:" & linefeed & linefeed & "    " & (item 2 of argv) & linefeed & linefeed & "also into boxes that belong to this other address, inside that website's pages:" & linefeed & linefeed & "    " & (item 3 of argv) & linefeed & linefeed & "Whoever runs that other address gets what is typed there: a card, if you allowed one. Press Allow only if you know it is the company this website takes payments through."
	if (item 1 of argv) is "say" then return msg
	set answer to display dialog msg with title "Vault" buttons {"Allow", "Don't allow"} default button "Don't allow" giving up after 120 with icon caution
	if gave up of answer then return "timed out"
	return button returned of answer
end run
EOW
)
        case "$answer" in
          Allow) ;;
          "Don't allow") echo "vault: Don't allow was pressed in Vault's window. Nothing was added." >&2; exit 3 ;;
          *) echo "vault: Vault's window got no Allow. Nothing was added." >&2; exit 4 ;;
        esac
      fi
    fi
    admin frames "$@"
    ;;
  categories)   # categories add <pays|cannot|-> <name> <field>... | remove <name>: a category of your own; saying one can pay or cannot, and removing one, are yours
    { [ $# -ge 2 ] && { [ "$1" = remove ] || [ $# -ge 3 ]; }; } || fail "usage: vault categories add \"<name>\" <field>... [--pays | --cannot-pay]   (or: remove \"<name>\")"
    [ -n "$INST" ] || { : </dev/tty; } 2>/dev/null || fail "run vault categories $1 in your own Terminal"
    if [ "$1" = add ] && [ "$2" = cannot ]; then
      # Saying that a category cannot pay takes a guard off (the stop before paying, the short time in your Chrome), and a
      # program with a terminal of its own can type this line. So after the fingerprint Vault itself shows you the
      # category by name and waits for your Allow.
      shown=$(printf '%s' "$3" | LC_ALL=C tr -d '\000-\037\177')
      [ "$(stat -f %Su /dev/console)" = "$OWNER" ] || { echo "vault: Vault's window could not be shown: $OWNER is not at this Mac's screen. Nothing was changed." >&2; exit 4; }
      answer=$(launchctl asuser "$(id -u "$OWNER")" sudo -u "$OWNER" osascript - show "$shown" 2>/dev/null <<'EOC' || echo failed
on run argv
	set msg to "Vault was asked to stop treating what is saved in this category as something that can pay:" & linefeed & linefeed & "    " & (item 2 of argv) & linefeed & linefeed & "After that, Vault no longer stops an agent before a button is pressed once something from it was typed, and types it in your Chrome for as long as it is allowed. An item that holds a card number, or a value in a field an agent added to the category, stays one that can pay all the same. Press Allow only if you asked for this."
	if (item 1 of argv) is "say" then return msg
	set answer to display dialog msg with title "Vault" buttons {"Allow", "Don't allow"} default button "Don't allow" giving up after 120 with icon caution
	if gave up of answer then return "timed out"
	return button returned of answer
end run
EOC
)
      case "$answer" in
        Allow) ;;
        "Don't allow") echo "vault: Don't allow was pressed in Vault's window. Nothing was changed." >&2; exit 3 ;;
        *) echo "vault: Vault's window got no Allow. Nothing was changed." >&2; exit 4 ;;
      esac
    fi
    admin categories "$@"
    ;;
  import)
    # Chrome's list and key are read as you (macOS asks you once), decrypted in memory and piped straight to the
    # vault account. Nothing touches the disk on the way, and nothing is printed but counts.
    [ "${SUDO_USER:-}" = "$OWNER" ] || fail "run vault import from $OWNER's account"
    OWNER_HOME=$(dscl . -read "/Users/$OWNER" NFSHomeDirectory | awk '{print $2}')
    # vault import cards | addresses: what Chrome saved besides passwords. Read as you, shown to you one by one on your own
    # screen, and what you name goes down a pipe to the vault account. Only in your own Terminal: it asks you for names.
    if [ "${1:-}" = cards ] || [ "${1:-}" = addresses ]; then
      [ $# -eq 1 ] || fail "usage: vault import cards   (or: vault import addresses)"
      [ -n "$INST" ] || { : </dev/tty; } 2>/dev/null || fail "run vault import $1 in your own Terminal"
      # Allow lets this one import use Chrome's key. Always Allow would let any program that runs this helper read the
      # cards later with no prompt at all: the one wall there is would be gone.
      [ "$1" = addresses ] || echo "macOS will ask once to let Vault read the cards Chrome saved: type your Mac password, then press Allow. Never press Always Allow: any program on this Mac could then read those cards without asking you."
      # (After cards came in, the last line says that Chrome keeps its own copies, and where to delete them.)
      admin docs names | sudo -u "$OWNER" env HOME="$OWNER_HOME" "$APP/node" --disable-sigusr1 "$APP/cli/import-details.mjs" "$1" | admin docs import "$1"
      exit 0
    fi
    echo "macOS will ask once to let Vault read Chrome's passwords: type your Mac password, then Allow."
    ALL=''; [ "${1:-}" = --all ] && ALL=--all
    sudo -u "$OWNER" env HOME="$OWNER_HOME" "$APP/node" --disable-sigusr1 "$APP/cli/sites.mjs" --export $ALL \
      | sudo -u "$OWNER" env HOME="$OWNER_HOME" "$APP/node" --disable-sigusr1 "$APP/cli/import-chrome.mjs" \
      | admin import
    ;;
  update)
    if [ "${1:-}" = --screen ]; then SCREEN=1; shift; fi   # --screen: said by `vault update`, never by the self-update job
    update "${1:-}"
    ;;
  updates)
    mkdir -p "$STATE"
    case "${1:-}" in
      on) rm -f "$STATE/updates-off"; echo "Self-updates are on." ;;
      off) touch "$STATE/updates-off"; echo "Self-updates are off. vault update still updates when you ask." ;;
      *) fail "usage: vault updates on|off" ;;
    esac
    ;;
  repair)
    if [ "${1:-}" = --screen ]; then SCREEN=1; fi
    take_lock; trap 'rmdir "$STATE/lock" 2>/dev/null || true' EXIT; repair
    ;;
  uninstall)
    if [ -n "$INST" ] && [ "${1:-}" = --yes ]; then ok=DELETE   # test copies only
    else printf 'This deletes Vault and every password in it. Type DELETE to go on: ' >/dev/tty; IFS= read -r ok </dev/tty || ok=''; fi
    [ "$ok" = DELETE ] || fail "stopped; nothing changed"
    stop "$LABEL"; stop "$LABEL.update"
    rm -f "/Library/LaunchDaemons/$LABEL.plist" "/Library/LaunchDaemons/$LABEL.update.plist"
    L=/usr/local/bin/$LINK
    if [ -L "$L" ] && [ "$(readlink "$L")" = "$APP/bin/vault" ]; then rm -f "$L"; fi
    dseditgroup -o edit -d "$OWNER" -t user "$USERS_GROUP" 2>/dev/null || true
    dscl . -delete "/Users/$ACCT" 2>/dev/null || true
    dscl . -delete "/Groups/$ACCT" 2>/dev/null || true
    dscl . -delete "/Groups/$USERS_GROUP" 2>/dev/null || true
    rm -rf "$DATA" "$RUN" "$STATE" "$APP"
    echo "Vault is removed, with every password that was in it."
    ;;
  *) fail "owner commands: add, how, 2fa, codes, share, browser, docs, categories, frames, import, list, remove, unlock, update, updates on|off, repair, uninstall" ;;
esac
