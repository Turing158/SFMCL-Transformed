// Run with xcrun swift from a logged-in desktop session.
import AppKit
import ApplicationServices

struct CheckFailed: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

func wait<T>(_ label: String, until read: () throws -> T?) throws -> T {
    let deadline = ProcessInfo.processInfo.systemUptime + 35
    repeat {
        if let value = try read() { return value }
        RunLoop.current.run(until: Date(timeIntervalSinceNow: 0.2))
    } while ProcessInfo.processInfo.systemUptime < deadline
    throw CheckFailed("Timed out waiting for \(label)")
}

func launch(_ bundle: URL, profile: URL) throws -> NSRunningApplication {
    let config = NSWorkspace.OpenConfiguration()
    config.createsNewApplicationInstance = true
    config.environment = ["SFMCL_T_DATA_DIR": profile.path]
    var result: Result<NSRunningApplication, Error>?
    NSWorkspace.shared.openApplication(at: bundle, configuration: config) { app, error in
        DispatchQueue.main.async {
            if let app = app { result = .success(app) }
            else { result = .failure(error ?? CheckFailed("Launch Services returned no application")) }
        }
    }
    return try wait("Launch Services") { try result?.get() }
}

func visibleWindow(_ app: NSRunningApplication) throws -> [String: Any]? {
    if app.isTerminated { throw CheckFailed("Application exited before showing its window") }
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    return windows?.first { window in
        guard let bounds = window[kCGWindowBounds as String] as? [String: NSNumber] else { return false }
        return window[kCGWindowOwnerPID as String] as? Int32 == app.processIdentifier
            && window[kCGWindowLayer as String] as? Int == 0
            && (bounds["Width"]?.intValue ?? 0) >= 800 && (bounds["Height"]?.intValue ?? 0) >= 550
    }
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else { return nil }
    return value
}

func find(in roots: [AXUIElement], matching: (AXUIElement) -> Bool) -> AXUIElement? {
    var stack = roots
    while let element = stack.popLast() {
        if matching(element) { return element }
        stack.append(contentsOf: attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [])
    }
    return nil
}

func find(_ app: AXUIElement, matching: (AXUIElement) -> Bool) -> AXUIElement? {
    find(in: attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? [], matching: matching)
}

func press(_ element: AXUIElement, _ label: String) throws {
    let status = AXUIElementPerformAction(element, kAXPressAction as CFString)
    if status != .success { throw CheckFailed("Could not press \(label) (\(status.rawValue))") }
}

func button(_ title: String, in app: AXUIElement) throws -> AXUIElement {
    try wait(title) {
        find(app) { element in
            attribute(element, kAXRoleAttribute) as? String == kAXButtonRole &&
                [kAXTitleAttribute, kAXDescriptionAttribute].contains { attribute(element, $0) as? String == title }
        }
    }
}

func screenshot(_ window: [String: Any], to file: URL) throws {
    guard CGPreflightScreenCaptureAccess(), let number = window[kCGWindowNumber as String] as? NSNumber else { return }
    let capture = Process()
    capture.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    capture.arguments = ["-x", "-o", "-l", number.stringValue, file.path]
    try capture.run()
    capture.waitUntilExit()
    if capture.terminationStatus != 0 { throw CheckFailed("Could not capture the launcher window") }
}

func panelCancelButton(_ app: AXUIElement) -> AXUIElement? {
    guard let panel = find(app, matching: { element in
        attribute(element, kAXRoleAttribute) as? String == kAXSheetRole ||
            attribute(element, kAXSubroleAttribute) as? String == kAXDialogSubrole
    }) else { return nil }
    if let cancel = attribute(panel, kAXCancelButtonAttribute),
       CFGetTypeID(cancel) == AXUIElementGetTypeID() { return (cancel as! AXUIElement) }
    // The system Open sheet can expose Cancel only as a child AXButton.
    return find(in: [panel]) { element in
        attribute(element, kAXRoleAttribute) as? String == kAXButtonRole &&
            ["Cancel", "取消"].contains(attribute(element, kAXTitleAttribute) as? String ?? "")
    }
}

func onboardingVersion(_ profile: URL) -> Int? {
    guard let data = try? Data(contentsOf: profile.appendingPathComponent("settings.json")),
          let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
    return json["onboardingVersion"] as? Int
}

func check() throws {
    let args = Array(CommandLine.arguments.dropFirst())
    guard args.count == 2 || (args.count == 3 && args[2] == "--require-accessibility") else {
        throw CheckFailed("Usage: check-macos-desktop.swift <installed.app> <evidence-directory> [--require-accessibility]")
    }
    let files = FileManager.default
    let bundle = URL(fileURLWithPath: args[0]).resolvingSymlinksInPath()
    let evidence = URL(fileURLWithPath: args[1], isDirectory: true)
    try files.createDirectory(at: evidence, withIntermediateDirectories: true)
    let scratch = files.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("sfmcl desktop \(UUID())")
    try files.createDirectory(at: scratch, withIntermediateDirectories: false)
    defer { try? files.removeItem(at: scratch) }
    let profile = scratch.appendingPathComponent("user data")
    let trusted = AXIsProcessTrusted()
    for pass in ["first", "second"] {
        let app = try launch(bundle, profile: profile)
        guard app.bundleURL?.resolvingSymlinksInPath().path == bundle.path else {
            throw CheckFailed("Launch Services opened another application")
        }
        defer {
            if !app.isTerminated {
                app.forceTerminate()
                _ = try? wait("owned test process cleanup") { app.isTerminated ? true : nil }
            }
        }
        let window = try wait("visible \(pass) launcher window") { try visibleWindow(app) }
        guard let resources = Bundle(url: bundle)?.resourceURL?.appendingPathComponent("resources"),
              ["forge-install.jar", "java-wrapper.jar", "UNRAR-LICENSE.txt"].allSatisfy({
                  files.isReadableFile(atPath: resources.appendingPathComponent($0).path)
              }) else { throw CheckFailed("Cannot read the installed application's resources") }
        guard files.fileExists(atPath: profile.appendingPathComponent(".sfmcl-t-profile.lock").path) else {
            throw CheckFailed("The launcher did not open its isolated data directory")
        }
        let reportURL = evidence.appendingPathComponent("\(pass).json")
        var report: [String: Any] = ["bundle": bundle.path, "resources": resources.path, "system": ProcessInfo.processInfo.operatingSystemVersionString,
            "pid": app.processIdentifier, "bounds": window[kCGWindowBounds as String]!, "accessibility": trusted,
            "settingsAndPicker": "pending", "terminated": false]
        func save() throws {
            try JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]).write(to: reportURL, options: .atomic)
        }
        try save()
        if trusted {
            let element = AXUIElementCreateApplication(app.processIdentifier)
            if pass == "first" { try press(button("跳过", in: element), "跳过") }
            _ = try wait("persisted onboarding setting") { onboardingVersion(profile) == 1 ? true : nil }
            try press(button("设置", in: element), "设置")
            let picker = try button("选择文件夹", in: element)
            try screenshot(window, to: evidence.appendingPathComponent("\(pass)-settings.png"))
            try press(picker, "选择文件夹")
            let cancel = try wait("native folder panel") { panelCancelButton(element) }
            try press(cancel, "Cancel")
            _ = try wait("folder panel dismissal") { panelCancelButton(element) == nil ? true : nil }
            report["settingsAndPicker"] = "passed"
            try save()
            try press(button("关闭窗口", in: element), "关闭窗口")
        } else if !app.terminate() {
            throw CheckFailed("Could not request termination of the test application")
        }
        _ = try wait("normal launcher termination") { app.isTerminated ? true : nil }
        report["terminated"] = true
        try save()
    }
    if !trusted {
        let message = "Both windows opened and closed. Settings and folder picker need an Accessibility-authorized test host."
        if args.count == 3 { throw CheckFailed(message) }
        print(message)
    }
}

do { try check() }
catch {
    FileHandle.standardError.write(Data("\(error)\n".utf8))
    exit(1)
}
