// `simctl` can't tap. This UI test stays running and does what files in DRIVE_DIR
// ask, so that exploring a screen needs no rebuild. `drive.cjs` is the other end.
import XCTest

final class Drive: XCTestCase {
  func testDrive() {
    continueAfterFailure = true
    let dir = ProcessInfo.processInfo.environment["DRIVE_DIR"]!
    let inbox = dir + "/in", outbox = dir + "/out"
    let files = FileManager.default
    try? "ready".write(toFile: dir + "/ready", atomically: true, encoding: .utf8)
    var idleSince = Date()
    while Date().timeIntervalSince(idleSince) < 900 {
      guard let line = try? String(contentsOfFile: inbox, encoding: .utf8) else {
        Thread.sleep(forTimeInterval: 0.3)
        continue
      }
      try? files.removeItem(atPath: inbox)
      let words = line.trimmingCharacters(in: .newlines).components(separatedBy: "\t")
      if words[0] == "quit" { break }
      try? run(words).write(toFile: outbox, atomically: true, encoding: .utf8)
      idleSince = Date()
    }
  }

  private func run(_ words: [String]) -> String {
    let verb = words[0]
    if verb == "home" { XCUIDevice.shared.press(.home); return "ok" }
    if verb == "rotate" {
      XCUIDevice.shared.orientation = ["left": .landscapeLeft, "right": .landscapeRight][words[1]] ?? .portrait
      return "ok"
    }
    let app = XCUIApplication(bundleIdentifier: words[1])
    let rest = Array(words.dropFirst(2))
    // Asking anything of an app that isn't running fails the whole run.
    if verb != "activate" && verb != "terminate" && app.state == .notRunning { return "not running: \(words[1])" }
    switch verb {
    case "activate": app.activate()
    case "terminate": app.terminate()
    case "tree": return app.debugDescription
    case "tap", "press":
      let match = app.descendants(matching: .any)
        .matching(NSPredicate(format: "label == %@ OR identifier == %@", rest[0], rest[0]))
      let index = rest.count > 1 ? Int(rest[1])! : 0
      let element = match.element(boundBy: index)
      if !element.waitForExistence(timeout: 8) { return "not found: \(rest[0])" }
      // By coordinate: web content often says it can't be hit when it can.
      let point = element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
      if verb == "press" { point.press(forDuration: 1.5) } else { point.tap() }
    case "at":
      app.coordinate(withNormalizedOffset: .zero)
        .withOffset(CGVector(dx: Double(rest[0])!, dy: Double(rest[1])!)).tap()
    case "left": app.swipeLeft()
    // With a number: that many flings, for a page that is very long at the largest text size.
    case "up":
      if rest.isEmpty { app.swipeUp() } else { for _ in 0..<Int(rest[0])! { app.swipeUp(velocity: .fast) } }
    case "down":
      if rest.isEmpty { app.swipeDown() } else { for _ in 0..<Int(rest[0])! { app.swipeDown(velocity: .fast) } }
    case "pinch": app.pinch(withScale: Double(rest[0])!, velocity: Double(rest[0])! > 1 ? 1 : -1)
    case "type": app.typeText(rest[0])
    default: return "unknown: \(verb)"
    }
    return "ok"
  }
}
