// Puts Vault's add-on into the owner's own Google Chrome for them, and connects it: the steps `vault browser chrome` would
// otherwise tell them to do by hand. It presses the buttons through macOS's Accessibility, so it needs the terminal app to
// be allowed there. It looks only at Chrome's own windows, finds things by their names in Chrome's code (any language),
// checks each step before the next, and stops at the first one that isn't as expected. It presses and fills things in
// directly, with no mouse or keyboard, so nothing can land in another app.
//   chrome-setup check   exit 0 if it can go ahead; 3 if macOS doesn't let this app control others (it doesn't ask for it)
//   chrome-setup which   the process number of the owner's Chrome, if it is running
//   chrome-setup start   starts the owner's Chrome in the background, if it isn't running
//   chrome-setup add     the pairing code comes on stdin; only ever the add-on this Vault came with, in ../addon.
//                        [--pid N] this Chrome, whichever it is, left out of sight if it is (for a test)
import AppKit
import ApplicationServices

let args = CommandLine.arguments, ADDON = "chrome-extension://fgmbpjabgmjmabcfakenmoklimolbgeh/", PAGE = "chrome://extensions", SETTINGS = "chrome://settings"
func stop(_ why: String, _ code: Int32 = 1) -> Never { FileHandle.standardError.write(Data((why + "\n").utf8)); exit(code) }
guard args.count > 1, ["check", "which", "start", "add"].contains(args[1]) else { stop("usage: chrome-setup check | which | start | add", 2) }

// The owner's own Google Chrome. Programs, agents most of all, start more of them, often out of sight, each with a profile
// folder of its own. The owner's is the one that holds the everyday profile: Chrome keeps a lock there, a link that names
// the computer and the process.
func owners() -> pid_t? {
  let lock = NSHomeDirectory() + "/Library/Application Support/Google/Chrome/SingletonLock"
  guard let pid = (try? FileManager.default.destinationOfSymbolicLink(atPath: lock))?.split(separator: "-").last.flatMap({ pid_t($0) }) else { return nil }
  return NSWorkspace.shared.runningApplications.contains { $0.processIdentifier == pid && $0.bundleIdentifier == "com.google.Chrome" && !$0.isTerminated } ? pid : nil   // a crash leaves the lock behind
}
// -n: with any other Google Chrome running, macOS would take that one for it and start nothing.
func start() { if owners() == nil { let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/bin/open"); p.arguments = ["-n", "-g", "-b", "com.google.Chrome"]; try? p.run(); p.waitUntilExit() } }
if args[1] == "which" { if let p = owners() { print(p) }; exit(0) }
if args[1] == "start" { start(); exit(0) }
if !AXIsProcessTrusted() { exit(3) }
if args[1] == "check" { exit(0) }
guard let me = Bundle.main.executableURL?.resolvingSymlinksInPath() else { stop("no add-on folder") }
let folder = me.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("addon").path, code = (readLine() ?? "").trimmingCharacters(in: .whitespaces)
guard code.range(of: "^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$", options: .regularExpression) != nil else { stop("no code to type") }
let given = args.firstIndex(of: "--pid").flatMap { args.count > $0 + 1 ? pid_t(args[$0 + 1]) : nil }

// Everything together gets a minute; after that it gives up tidily.
let END = Date().addingTimeInterval(60); var giveUp: () -> Never = { stop("it took too long") }
func wait<T>(_ s: Double, _ f: () -> T?) -> T? { let end = Date().addingTimeInterval(s); while true { if let v = f() { return v }; if Date() > END { giveUp() }; if Date() > end { return nil }; usleep(150_000) } }
if given == nil { start() }
guard let pid = given ?? wait(15, { owners() }) else { stop("Google Chrome did not open") }
let app = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(app, 3)

func get(_ e: AXUIElement, _ k: String) -> AnyObject? { var v: AnyObject?; return AXUIElementCopyAttributeValue(e, k as CFString, &v) == .success ? v : nil }
func text(_ e: AXUIElement, _ k: String) -> String { if let u = get(e, k) as? URL { return u.absoluteString }; return get(e, k) as? String ?? "" }
func on(_ e: AXUIElement) -> Bool { (get(e, "AXValue") as? NSNumber)?.boolValue ?? false }
func kids(_ e: AXUIElement) -> [AXUIElement] { get(e, "AXChildren") as? [AXUIElement] ?? [] }
func first(_ e: AXUIElement, _ depth: Int = 45, _ f: (AXUIElement) -> Bool) -> AXUIElement? { if f(e) { return e }; if depth == 0 { return nil }; for c in kids(e) { if let hit = first(c, depth - 1, f) { return hit } }; return nil }
func windows() -> [AXUIElement] { get(app, "AXWindows") as? [AXUIElement] ?? [] }
@discardableResult func press(_ e: AXUIElement) -> Bool { AXUIElementPerformAction(e, "AXPress" as CFString) == .success }
// The page in front in one of Chrome's windows, by its address, and a part of it by its name in the page's own code.
// Never by way of what is in other pages: a big one takes far too long to read.
func pages(_ e: AXUIElement, _ depth: Int = 45) -> [AXUIElement] { text(e, "AXRole") == "AXWebArea" ? [e] : depth == 0 ? [] : kids(e).flatMap { pages($0, depth - 1) } }
func page(_ address: String) -> (window: AXUIElement, web: AXUIElement)? { for w in windows() { if let web = pages(w).first(where: { text($0, "AXURL").hasPrefix(address) }) { return (w, web) } }; return nil }
func part(_ address: String, _ id: String) -> AXUIElement? { page(address).flatMap { first($0.web) { text($0, "AXDOMIdentifier") == id } } }
func panel() -> AXUIElement? { for w in windows() { if text(w, "AXIdentifier") == "open-panel" { return w }; if let s = kids(w).first(where: { text($0, "AXIdentifier") == "open-panel" }) { return s } }; return nil }
func tabs(_ e: AXUIElement, _ depth: Int = 30) -> [AXUIElement] { text(e, "AXSubrole") == "AXTabButton" ? [e] : depth == 0 || text(e, "AXRole") == "AXWebArea" ? [] : kids(e).flatMap { tabs($0, depth - 1) } }
func tabs() -> [AXUIElement] { windows().flatMap { tabs($0) } }
func has(_ all: [AXUIElement], _ one: AXUIElement) -> Bool { all.contains { CFEqual($0, one) } }

// Chrome describes its pages only to an app that says it is listening. Put back as it was at the end.
let LISTEN = "AXEnhancedUserInterface" as CFString, was = (get(app, LISTEN as String) as? NSNumber)?.boolValue ?? false
AXUIElementSetAttributeValue(app, LISTEN, kCFBooleanTrue)
func done(_ why: String?) -> Never { if !was { AXUIElementSetAttributeValue(app, LISTEN, kCFBooleanFalse) }; if let why { stop(why) }; exit(0) }
giveUp = { done("it took too long") }
// An extensions page or a file picker the owner has open is theirs: the page is left open at the end, the picker is not touched.
if given == nil { AXUIElementSetAttributeValue(app, "AXFrontmost" as CFString, kCFBooleanTrue); usleep(500_000) }   // so the owner sees what happens, and no window is missed
_ = wait(2) { page("") }
// The tabs that are there now are the owner's. Chrome can still be putting its list together, so once it stays the same.
var before = tabs(); _ = wait(3) { () -> Bool? in usleep(300_000); let now = tabs(); defer { before = now }; return !now.isEmpty && now.count == before.count && now.allSatisfy { has(before, $0) } ? true : nil }
let theirs = page(PAGE) != nil, fronts = before.filter(on)
// What this opens is written down, tab by tab, and only that is closed at the end.
var opened: [(tab: AXUIElement, address: String)] = [], replaced: AXUIElement?
func note(_ address: String) { if let p = page(address), let tab = tabs(p.window).first(where: on), !has(before, tab), !has(opened.map { $0.tab }, tab) { opened.append((tab, address)) } }
func show(_ tab: AXUIElement, _ address: String) -> Bool { if !on(tab) { press(tab) }; return wait(2) { on(tab) && page(address) != nil ? true : nil } != nil }
if panel() != nil { done("a file picker is already open in Chrome") }
// To the extensions page by way of Chrome's own menu and its settings page. macOS could open the address too, but it
// picks the Chrome itself, and with two running that can be the other one.
func menu(_ f: (AXUIElement) -> Bool) -> AXUIElement? { (get(app, "AXMenuBar") as! AXUIElement?).flatMap { first($0, 4, f) } }
if !theirs {
  let onSettings = page(SETTINGS) != nil
  guard let settings = wait(15, { menu { text($0, "AXIdentifier") == "showPreferences:" } }) else { done("Chrome's menu could not be read") }
  for _ in 0..<3 where page(SETTINGS) == nil { press(settings); _ = wait(5) { page(SETTINGS) } }
  guard let its = page(SETTINGS) else { done("Chrome's settings page did not open") }
  // In a tab of its own, or in place of the new tab the owner had in front.
  note(SETTINGS); if !onSettings, let now = tabs(its.window).first(where: on), has(fronts, now) { replaced = now }
  // In a narrow window the list on the left is behind a button.
  if wait(4, { part(SETTINGS, "extensionsLink") }) == nil, let more = part(SETTINGS, "menuButton") { press(more) }
  for _ in 0..<3 where page(PAGE) == nil { if let link = wait(4, { part(SETTINGS, "extensionsLink") }) { press(link) }; _ = wait(4) { page(PAGE) } }
}
note(PAGE)
func tidy() {
  note(ADDON)
  for o in opened.reversed() where has(tabs(), o.tab) && tabs().count > 1 && show(o.tab, o.address) {   // never the last one: that would close the window, and the add-on with it
    if let x = first(o.tab, 3, { text($0, "AXRole") == "AXButton" }) { press(x); _ = wait(2) { has(tabs(), o.tab) ? nil : true } }
  }
  if let tab = replaced, show(tab, SETTINGS), let back = menu({ text($0, "AXIdentifier") == "commandDispatch:" && text($0, "AXMenuItemCmdChar") == "[" }) { press(back); usleep(300_000) }
  for tab in fronts where has(tabs(), tab) && !on(tab) { press(tab) }   // and the owner is back where they were
}

// 1. Developer mode.
guard let toggle = wait(15, { part(PAGE, "devMode") }) else { done("Chrome's extensions page did not open") }
// A press can come before the page is ready for it, so each is checked, and pressed again if nothing came of it.
func isOn() -> Bool { on(part(PAGE, "devMode") ?? toggle) }
for _ in 0..<4 where !isOn() { press(toggle); _ = wait(1.5) { isOn() ? true : nil } }
guard isOn(), let load = wait(4, { part(PAGE, "loadUnpacked") }) else { done("developer mode could not be switched on (it may be managed by an organisation)") }

// 2. The folder, in the picker Load unpacked opens: from the disk down, folder by folder. Pressing works behind other
// windows too, and no keys are sent, so nothing can land in another app.
// Its parts, never by way of the files listed in it: a full folder takes far too long to read.
let LISTS = ["AXOutline", "AXBrowser", "AXList", "AXGrid", "AXTable"]
func bit(_ e: AXUIElement, _ depth: Int = 12, _ f: (AXUIElement) -> Bool) -> AXUIElement? { if f(e) { return e }; if depth == 0 || LISTS.contains(text(e, "AXRole")) { return nil }; for c in kids(e) { if let hit = bit(c, depth - 1, f) { return hit } }; return nil }
func named(_ id: String) -> AXUIElement? { panel().flatMap { bit($0) { text($0, "AXIdentifier") == id } } }
func at() -> String { named("where popup").map { text($0, "AXValue") } ?? "" }
for _ in 0..<3 where panel() == nil { press(load); _ = wait(3) { panel() } }
guard panel() != nil else { done("Chrome's folder picker did not open") }
usleep(600_000)
func cancel(_ why: String) -> Never { if let c = named("CancelButton") { press(c) }; done(why) }
giveUp = { cancel("it took too long") }
// The picker shows some folders in the owner's language (Library is Bibliothèque in French), so by the names it shows.
let names = { var at = ""; return folder.split(separator: "/").map { at += "/" + $0; return FileManager.default.displayName(atPath: at) } }(), last = names.last ?? ""
func row(_ name: String, sidebar: Bool) -> AXUIElement? {
  guard let p = panel(), let list = bit(p, 12, { LISTS.contains(text($0, "AXRole")) && (text($0, "AXIdentifier") != "ListView") == sidebar }) else { return nil }
  return first(list, 6) { ["AXStaticText", "AXTextField"].contains(text($0, "AXRole")) && text($0, "AXValue") == name }
}
func enter(_ name: String, sidebar: Bool = false) {
  guard let r = wait(3, { row(name, sidebar: sidebar) }) else { return }
  for e in [r, get(r, "AXParent") as! AXUIElement?].compactMap({ $0 }) { AXUIElementPerformAction(e, "AXOpen" as CFString); if wait(1.5, { at() == name ? true : nil }) != nil { return } }   // it can say it failed and still open
}
let disk = FileManager.default.displayName(atPath: "/")
enter(disk, sidebar: true)
if at() != disk, let menu = named("where popup") {   // not in the sidebar: the menu of folders above this one
  press(menu); if let item = wait(2, { first(menu, 6) { text($0, "AXRole") == "AXMenuItem" && text($0, "AXTitle") == disk } }) { press(item) }; _ = wait(2) { at() == disk ? true : nil }
}
if at() == disk { for n in names { enter(n) } }
guard at() == last, let ok = named("OKButton"), get(ok, "AXEnabled") as? Bool == true else { cancel("the folder picker did not reach \(folder)") }
press(ok)

// 3. The code, on the add-on's own page. It opens by itself when the add-on is put in and has no line to Vault.
guard wait(14, { page(ADDON) }) != nil else { tidy(); done("the add-on's page did not open") }   // nor does it when the add-on finds Vault again by itself
guard let box = wait(4, { part(ADDON, "code") }) else { tidy(); done(nil) }   // no box: it was connected before, and is again
AXUIElementSetAttributeValue(box, "AXValue" as CFString, code as CFString); usleep(200_000)
guard text(box, "AXValue").uppercased() == code, let go = part(ADDON, "go") else { done("the code could not be typed") }
press(go)
// Connected: the page puts the box away.
guard wait(15, { page(ADDON) != nil && part(ADDON, "code") == nil ? true : nil }) != nil else { done("the code was not taken") }
tidy()
done(nil)
