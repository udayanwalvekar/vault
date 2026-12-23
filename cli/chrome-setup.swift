// Puts Vault's add-on into the owner's own Google Chrome for them, and connects it: the steps `vault browser chrome` would
// otherwise tell them to do by hand. It presses the buttons through macOS's Accessibility, so it needs the terminal app to
// be allowed there. It looks only at Chrome's own windows, finds things by their names in Chrome's code (any language),
// checks each step before the next, and stops at the first one that isn't as expected. It presses and fills things in
// directly, with no mouse or keyboard, so nothing can land in another app.
//   chrome-setup check   exit 0 if it can go ahead; 3 if macOS doesn't let this app control others (it doesn't ask for it);
//                        4 if more than one Google Chrome is running, so it can't tell which is the owner's
//   chrome-setup add     the pairing code comes on stdin; only ever the add-on this Vault came with, in ../addon.
//                        [--pid N] a Chrome already at chrome://extensions
import AppKit
import ApplicationServices

let args = CommandLine.arguments, ADDON = "chrome-extension://fgmbpjabgmjmabcfakenmoklimolbgeh/", PAGE = "chrome://extensions"
func stop(_ why: String, _ code: Int32 = 1) -> Never { FileHandle.standardError.write(Data((why + "\n").utf8)); exit(code) }
guard args.count > 1, ["check", "add"].contains(args[1]) else { stop("usage: chrome-setup check | add", 2) }
if !AXIsProcessTrusted() { exit(3) }
let chromes = { NSWorkspace.shared.runningApplications.filter { $0.bundleIdentifier == "com.google.Chrome" && !$0.isTerminated } }
if args[1] == "check" { exit(chromes().count > 1 ? 4 : 0) }
guard let me = Bundle.main.executableURL?.resolvingSymlinksInPath() else { stop("no add-on folder") }
let folder = me.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("addon").path, code = (readLine() ?? "").trimmingCharacters(in: .whitespaces)
guard code.range(of: "^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$", options: .regularExpression) != nil else { stop("no code to type") }
let given = args.firstIndex(of: "--pid").flatMap { args.count > $0 + 1 ? pid_t(args[$0 + 1]) : nil }

func open(_ url: String) { let p = Process(); p.executableURL = URL(fileURLWithPath: "/usr/bin/open"); p.arguments = ["-b", "com.google.Chrome", url]; try? p.run(); p.waitUntilExit() }
// Everything together gets a minute; after that it gives up tidily.
let END = Date().addingTimeInterval(60); var giveUp: () -> Never = { stop("it took too long") }
func wait<T>(_ s: Double, _ f: () -> T?) -> T? { let end = Date().addingTimeInterval(s); while true { if let v = f() { return v }; if Date() > END { giveUp() }; if Date() > end { return nil }; usleep(150_000) } }
let already = given == nil && !chromes().isEmpty   // was the owner's Chrome open before this?
if given == nil { if chromes().count > 1 { stop("more than one Google Chrome is running") }; if !already { open(PAGE + "/") } }
guard let pid = given ?? wait(15, { chromes().first?.processIdentifier }) else { stop("Google Chrome did not open") }
let app = AXUIElementCreateApplication(pid); AXUIElementSetMessagingTimeout(app, 3)

func get(_ e: AXUIElement, _ k: String) -> AnyObject? { var v: AnyObject?; return AXUIElementCopyAttributeValue(e, k as CFString, &v) == .success ? v : nil }
func text(_ e: AXUIElement, _ k: String) -> String { if let u = get(e, k) as? URL { return u.absoluteString }; return get(e, k) as? String ?? "" }
func on(_ e: AXUIElement) -> Bool { (get(e, "AXValue") as? NSNumber)?.boolValue ?? false }
func kids(_ e: AXUIElement) -> [AXUIElement] { get(e, "AXChildren") as? [AXUIElement] ?? [] }
func first(_ e: AXUIElement, _ depth: Int = 45, _ f: (AXUIElement) -> Bool) -> AXUIElement? { if f(e) { return e }; if depth == 0 { return nil }; for c in kids(e) { if let hit = first(c, depth - 1, f) { return hit } }; return nil }
func windows() -> [AXUIElement] { get(app, "AXWindows") as? [AXUIElement] ?? [] }
@discardableResult func press(_ e: AXUIElement) -> Bool { AXUIElementPerformAction(e, "AXPress" as CFString) == .success }
// The page in front in one of Chrome's windows, by its address, and a part of it by its name in the page's own code.
func page(_ address: String) -> (window: AXUIElement, web: AXUIElement)? { for w in windows() { if let web = first(w, 45, { text($0, "AXRole") == "AXWebArea" && text($0, "AXURL").hasPrefix(address) }) { return (w, web) } }; return nil }
func part(_ address: String, _ id: String) -> AXUIElement? { page(address).flatMap { first($0.web) { text($0, "AXDOMIdentifier") == id } } }
func panel() -> AXUIElement? { for w in windows() { if text(w, "AXIdentifier") == "open-panel" { return w }; if let s = kids(w).first(where: { text($0, "AXIdentifier") == "open-panel" }) { return s } }; return nil }
// Its own tabs go at the end, but never a window's last one: that would close the window, and the add-on with it.
func tabs(_ e: AXUIElement, _ depth: Int = 30) -> [AXUIElement] { text(e, "AXSubrole") == "AXTabButton" ? [e] : depth == 0 || text(e, "AXRole") == "AXWebArea" ? [] : kids(e).flatMap { tabs($0, depth - 1) } }
func closeTab(_ address: String) { if let p = page(address), case let all = tabs(p.window), all.count > 1, let tab = all.first(where: on), let x = first(tab, 3, { text($0, "AXRole") == "AXButton" }) { press(x); usleep(500_000) } }

// Chrome describes its pages only to an app that says it is listening. Put back as it was at the end.
let LISTEN = "AXEnhancedUserInterface" as CFString, was = (get(app, LISTEN as String) as? NSNumber)?.boolValue ?? false
AXUIElementSetAttributeValue(app, LISTEN, kCFBooleanTrue)
func done(_ why: String?) -> Never { if !was { AXUIElementSetAttributeValue(app, LISTEN, kCFBooleanFalse) }; if let why { stop(why) }; exit(0) }
giveUp = { done("it took too long") }
// An extensions page or a file picker the owner has open is theirs: the page is left open at the end, the picker is not touched.
if already { _ = wait(2) { page("") } }
let theirs = already && page(PAGE) != nil
if panel() != nil { done("a file picker is already open in Chrome") }
if already { open(PAGE + "/"); if theirs { usleep(1_500_000) } }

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
  for e in [r, get(r, "AXParent") as! AXUIElement] { AXUIElementPerformAction(e, "AXOpen" as CFString); if wait(1.5, { at() == name ? true : nil }) != nil { return } }   // it can say it failed and still open
}
let disk = FileManager.default.displayName(atPath: "/")
enter(disk, sidebar: true)
if at() != disk, let menu = named("where popup") {   // not in the sidebar: the menu of folders above this one
  press(menu); if let item = wait(2, { first(menu, 6) { text($0, "AXRole") == "AXMenuItem" && text($0, "AXTitle") == disk } }) { press(item) }; _ = wait(2) { at() == disk ? true : nil }
}
if at() == disk { for n in names { enter(n) } }
guard at() == last, let ok = named("OKButton"), get(ok, "AXEnabled") as? Bool == true else { cancel("the folder picker did not reach \(folder)") }
press(ok)

// 3. The code, on the add-on's own page. It opens by itself the first time.
if wait(6, { page(ADDON) }) == nil, given == nil { open(ADDON + "connect.html") }
guard wait(8, { page(ADDON) }) != nil else { done("the add-on's page did not open") }
guard let box = wait(4, { part(ADDON, "code") }) else { closeTab(ADDON); if !theirs { closeTab(PAGE) }; done(nil) }   // no box: it was connected before, and is again
AXUIElementSetAttributeValue(box, "AXValue" as CFString, code as CFString); usleep(200_000)
guard text(box, "AXValue").uppercased() == code, let go = part(ADDON, "go") else { done("the code could not be typed") }
press(go)
// Connected: the page puts the box away.
guard wait(15, { page(ADDON) != nil && part(ADDON, "code") == nil ? true : nil }) != nil else { done("the code was not taken") }
closeTab(ADDON); if !theirs { closeTab(PAGE) }
done(nil)
