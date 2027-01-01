import XCTest
final class Driver: XCTestCase {
  // Reads <dir>/do (one command), writes <dir>/done.
  func testDrive() throws {
    continueAfterFailure = true
    let dir = ProcessInfo.processInfo.environment["DRIVER_DIR"]! + "/"
    let app = XCUIApplication(bundleIdentifier: "com.officespecies.phone.dev")
    let board = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let fm = FileManager.default
    func say(_ s: String) { try? s.write(toFile: dir + "t", atomically: true, encoding: .utf8); try? fm.removeItem(atPath: dir + "done"); try? fm.moveItem(atPath: dir + "t", toPath: dir + "done") }
    func find(_ w: String, _ r: XCUIApplication) -> XCUIElement? {
      let q = r.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", w))
      for t in [XCUIElement.ElementType.button, .link, .any] { let e = t == .any ? q.firstMatch : q.matching(NSPredicate(format: "elementType == %d", t.rawValue)).firstMatch; if e.exists { return e } }
      return nil
    }
    say("ready")
    while true {
      guard let c = try? String(contentsOfFile: dir + "do", encoding: .utf8) else { Thread.sleep(forTimeInterval: 0.1); continue }
      try? fm.removeItem(atPath: dir + "do")
      let p = c.split(separator: " ", maxSplits: 1).map(String.init); let v = p.count > 1 ? p[1] : ""
      switch p[0] {
      case "launch": app.launch(); say("ok")
      case "activate": app.activate(); say("ok")
      case "kill": app.terminate(); say("ok")
      case "home": XCUIDevice.shared.press(.home); say("ok")
      case "tree": say(app.debugDescription)
      case "btree": say(board.debugDescription)
      case "tap", "btap":
        let r = p[0] == "tap" ? app : board; var e: XCUIElement?; let end = Date().addingTimeInterval(8)
        while e == nil && Date() < end { e = find(v, r) }
        if let e { var n = 0; while !e.isHittable && n < 5 { r.swipeUp(); n += 1 }; let l = e.label; e.tap(); say("tapped " + l.prefix(60)) } else { say("NOT FOUND " + v) }
      case "type": let f = app.textFields.firstMatch; f.tap(); f.typeText(v); say("typed")
      case "wait":
        let end = Date().addingTimeInterval(20); var e: XCUIElement?
        while e == nil && Date() < end { e = find(v, app) }
        say(e.map { "seen " + $0.label } ?? "NEVER SEEN " + v)
      case "up": app.swipeUp(); say("ok")
      case "quit": say("bye"); return
      default: say("?")
      }
    }
  }
}
