// Run with xcrun swift from a logged-in desktop session.
import AppKit
import ApplicationServices
import CryptoKit

struct CheckFailed: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

func wait<T>(_ label: String, timeout: TimeInterval = 35, until read: () throws -> T?) throws -> T {
    let deadline = ProcessInfo.processInfo.systemUptime + timeout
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

func readObject(_ file: URL) throws -> [String: Any] {
    guard let value = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any] else {
        throw CheckFailed("Invalid JSON object in \(file.lastPathComponent)")
    }
    return value
}

func saveObject(_ value: [String: Any], to file: URL) throws {
    try JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys]).write(to: file, options: .atomic)
}

func names(_ element: AXUIElement) -> [String] {
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXPlaceholderValueAttribute]
        .compactMap { attribute(element, $0) as? String }
}

// Export short messages from this offline test profile, omitting launch arguments and tokens.
func diagnosticLines(_ lines: [String], limit: Int = 20) -> [String] {
    lines.flatMap { $0.components(separatedBy: .newlines) }.compactMap { line -> String? in
        let text = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.range(of: #"(?i)(--|classpath|access.?token|refresh.?token|authorization|bearer |password|client.?secret)"#,
                                         options: .regularExpression) == nil else { return nil }
        return String(text.prefix(400))
    }.suffix(limit).map { $0 }
}

func accessibleText(_ element: AXUIElement) -> [String] {
    var pending = [element], seen = Set<String>(), result = [String]()
    while let next = pending.popLast(), result.count < 100 {
        for text in diagnosticLines(names(next) + [attribute(next, kAXHelpAttribute) as? String ?? ""]) where seen.insert(text).inserted {
            result.append(text)
        }
        pending.append(contentsOf: (attribute(next, kAXChildrenAttribute) as? [AXUIElement] ?? []).reversed())
    }
    return result
}

func gameWindows(_ pid: Int32) -> [[String: Any]] {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return windows.filter { window in
        let owner = window[kCGWindowOwnerName as String] as? String ?? ""
        // GLFW can display its error in a separate osascript dialog.
        return window[kCGWindowLayer as String] as? Int == 0 &&
            (window[kCGWindowOwnerPID as String] as? Int32 == pid || owner.lowercased() == "osascript")
    }
}

func gameWindowText(_ windows: [[String: Any]]) -> [String] {
    let pids = Set(windows.compactMap { $0[kCGWindowOwnerPID as String] as? Int32 })
    return pids.flatMap { pid in
        let ax = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(ax, 1)
        return (attribute(ax, kAXWindowsAttribute) as? [AXUIElement] ?? []).flatMap(accessibleText)
    }
}

func closeWindow(_ app: NSRunningApplication) throws {
    try press(button("关闭窗口", in: AXUIElementCreateApplication(app.processIdentifier)), "关闭窗口")
    _ = try wait("launcher exit") { app.isTerminated ? true : nil }
}

func installedVersion(_ bundle: URL) throws -> String {
    let plist = try PropertyListSerialization.propertyList(from: Data(contentsOf: bundle.appendingPathComponent("Contents/Info.plist")),
                                                           format: nil) as? [String: Any]
    guard let version = plist?["CFBundleShortVersionString"] as? String else { throw CheckFailed("Missing bundle version") }
    return version
}

func checkUpdate(bundle: URL, evidence: URL, candidate: URL) throws {
    guard let directory = ProcessInfo.processInfo.environment["SFMCL_T_DATA_DIR"] else { throw CheckFailed("Missing test profile") }
    let profile = URL(fileURLWithPath: directory)
    let version = try installedVersion(candidate)
    let executable = "Contents/MacOS/SFMCL-T"
    func digest(_ app: URL) throws -> SHA256.Digest {
        SHA256.hash(data: try Data(contentsOf: app.appendingPathComponent(executable), options: .mappedIfSafe))
    }
    let expected = try digest(candidate)
    guard try installedVersion(bundle) == "0.0.0", try digest(bundle) != expected else { throw CheckFailed("Invalid older fixture") }
    let first = try launch(bundle, profile: profile)
    defer { if !first.isTerminated { first.forceTerminate() } }
    try press(button("立即更新", in: AXUIElementCreateApplication(first.processIdentifier)), "立即更新")
    let updates = profile.appendingPathComponent("launcher-updates")
    let job = try wait("update helper result", timeout: 180) { () throws -> URL? in
        for folder in (try? FileManager.default.contentsOfDirectory(at: updates, includingPropertiesForKeys: nil)) ?? [] {
            if let result = try? readObject(folder.appendingPathComponent("result.json")) {
                guard result["error"] is NSNull else { throw CheckFailed("Update failed: \(String(describing: result["error"]))") }
                return folder
            }
        }
        return nil
    }
    guard first.isTerminated, try installedVersion(bundle) == version, try digest(bundle) == expected else {
        throw CheckFailed("The installed application does not match the release")
    }
    let app = try wait("automatic restart at the original path") {
        NSRunningApplication.runningApplications(withBundleIdentifier: "com.sfmcl-t.minecraft-launcher").first {
            $0.processIdentifier != first.processIdentifier && !$0.isTerminated && $0.bundleURL?.resolvingSymlinksInPath().path == bundle.path
        }
    }
    defer { if !app.isTerminated { app.forceTerminate() } }
    let window = try wait("restarted window") { try visibleWindow(app) }
    let ax = AXUIElementCreateApplication(app.processIdentifier)
    let downloads = try wait("downloads sidebar button") {
        find(ax) { attribute($0, kAXRoleAttribute) as? String == kAXButtonRole && names($0).contains { $0.hasPrefix("下载中心") } }
    }
    try press(downloads, "下载中心")
    _ = try button("更新启动器 v\(version)", in: ax)
    guard try readObject(profile.appendingPathComponent("settings.json"))["theme"] as? String == "dark" else {
        throw CheckFailed("Update changed the saved theme")
    }
    try screenshot(window, to: evidence.appendingPathComponent("updated.png"))
    try closeWindow(app)
    try saveObject(["version": version, "job": job.lastPathComponent, "oldPid": first.processIdentifier,
                    "restartedPid": app.processIdentifier, "recoveredJob": true, "status": "completed"],
                   to: evidence.appendingPathComponent("update.json"))
}

func checkWorld(bundle: URL, evidence: URL, terrain: URL) throws {
    let files = FileManager.default
    let work = files.temporaryDirectory.resolvingSymlinksInPath().appendingPathComponent("sfmcl-world-\(UUID())")
    let profile = work.appendingPathComponent("profile"), root = work.appendingPathComponent("游戏/.minecraft")
    let version = "1.21.1", player = "WorldTester", world = "SFMCL-Flat"
    let instance = root.appendingPathComponent("versions/\(version)")
    let settings = profile.appendingPathComponent("settings.json"), sessions = profile.appendingPathComponent("game-processes")
    try files.createDirectory(at: profile, withIntermediateDirectories: true)
    var completed = false
    defer {
        if completed {
            try? files.removeItem(at: work)
        } else {
            for folder in (try? files.contentsOfDirectory(at: sessions, includingPropertiesForKeys: nil)) ?? [] {
                _ = files.createFile(atPath: folder.appendingPathComponent("cancel").path, contents: nil)
            }
        }
    }
    try files.createDirectory(at: root, withIntermediateDirectories: true)
    guard let java = ProcessInfo.processInfo.environment["JAVA_HOME"] else { throw CheckFailed("JAVA_HOME is required") }
    let uuid = "c525e329c5fd361bb5c771a763094157" // OfflinePlayer:WorldTester
    try saveObject(["onboardingVersion": 1, "autoUpdate": false, "gameDirs": [["path": root.path, "name": "Acceptance"]],
                    "activeDir": root.path, "activePlayer": uuid, "javaPath": java + "/bin/java", "isolation": true,
                    "autoMemory": false, "memoryMb": 1536, "width": 854, "height": 480,
                    "minecraftDownloadSource": "official"], to: settings)
    let players = [["name": player, "uuid": uuid, "online": false, "skin": ""] as [String: Any]]
    try JSONSerialization.data(withJSONObject: players).write(to: profile.appendingPathComponent("players.json"))
    let installer = try launch(bundle, profile: profile)
    defer { if !installer.isTerminated { installer.forceTerminate() } }
    let ax = AXUIElementCreateApplication(installer.processIdentifier)
    try press(button("资源中心", in: ax), "资源中心")
    let search = try wait("Minecraft version search field") { find(ax) { names($0).contains("搜索可安装版本") && attribute($0, kAXRoleAttribute) as? String == kAXTextFieldRole } }
    AXUIElementSetAttributeValue(search, kAXFocusedAttribute as CFString, kCFBooleanTrue)
    installer.activate(options: [.activateAllWindows])
    let characters = Array(version.utf16)
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
        event?.keyboardSetUnicodeString(stringLength: characters.count, unicodeString: characters)
        event?.postToPid(installer.processIdentifier)
    }
    try press(button("查看 Minecraft \(version) 安装配置", in: ax), "open install options")
    try press(button("开始安装", in: ax), "开始安装")
    let client = instance.appendingPathComponent("\(version).jar")
    _ = try wait("finished Minecraft installation", timeout: 1200) {
        guard files.fileExists(atPath: client.path), files.fileExists(atPath: instance.appendingPathComponent("\(version).json").path) else { return nil as Bool? }
        return find(ax) { names($0).contains("清理 安装 \(version)") } == nil ? nil : true
    }
    let clientHash = Insecure.SHA1.hash(data: try Data(contentsOf: client, options: .mappedIfSafe)).map { String(format: "%02x", $0) }.joined()
    guard clientHash == "30c73b1c5da787909b2f73340419fdf13b9def88" else { throw CheckFailed("Unexpected Minecraft client") }
    try saveObject(["stage": "installed", "version": version, "clientSHA1": clientHash], to: evidence.appendingPathComponent("game-world.json"))
    try closeWindow(installer)
    var saved = try readObject(settings)
    saved["activeVersion"] = version
    let softwareGLFW = ProcessInfo.processInfo.environment["SFMCL_TEST_SOFTWARE_GLFW"]
    if let library = softwareGLFW {
        saved["jvmArgsEnabled"] = true
        saved["jvmArgs"] = "\"-Dorg.lwjgl.glfw.libname=\(library)\""
    }
    try saveObject(saved, to: settings)
    // World selection belongs to the instance, including when Java and memory follow global settings.
    let options = instance.appendingPathComponent(".tmcl")
    try files.createDirectory(at: options, withIntermediateDirectories: true)
    try saveObject(["useGlobal": false, "independentGroups": ["world": true],
                    "settings": ["quickPlayEnabled": true, "quickPlayWorld": world]],
                   to: options.appendingPathComponent("settings.json"))
    let save = instance.appendingPathComponent("saves/\(world)")
    try files.createDirectory(at: save, withIntermediateDirectories: true)
    try files.copyItem(at: terrain, to: save.appendingPathComponent("level.dat"))
    try "version:3955\nlang:en_us\nrenderDistance:2\nsimulationDistance:5\nmaxFps:15\ngraphicsMode:0\ntutorialStep:none\nonboardAccessibility:false\n".write(to: instance.appendingPathComponent("options.txt"), atomically: true, encoding: .utf8)
    let first = try launch(bundle, profile: profile)
    defer { if !first.isTerminated { first.forceTerminate() } }
    let view = AXUIElementCreateApplication(first.processIdentifier)
    let dock = try wait("game launch region") { find(view) { names($0).contains("游戏启动区") } }
    var launchStates = [[String]](), renderDiagnostic = [String]()
    var observedGame: Int32?
    let crash = profile.appendingPathComponent("crash-analysis")
    func children(_ folder: URL) -> [URL] {
        (try? files.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
    }
    func snapshotDetails(_ snapshot: [String: Any]) -> [String] {
        let report = snapshot["crashReport"] as? [String: Any] ?? [:]
        let messages = ["category", "title", "description"].compactMap { report[$0] as? String }
        return diagnosticLines((snapshot["log"] as? [String] ?? []) + messages +
                               ["status", "error"].compactMap { snapshot[$0] as? String })
    }
    let logs = [instance, root].map { $0.appendingPathComponent("logs/latest.log") }
    defer {
        let entries = logs.compactMap { try? String(contentsOf: $0, encoding: .utf8) }.flatMap { $0.components(separatedBy: .newlines) }
        let markers = entries.filter { $0.contains("joined the game") || $0.contains("logged in with entity id") || $0.contains("Starting integrated minecraft server") }
        if !markers.isEmpty {
            try? markers.joined(separator: "\n").write(to: evidence.appendingPathComponent("world.log"), atomically: true, encoding: .utf8)
        }
        if !completed {
            let states = children(sessions).compactMap { try? readObject($0.appendingPathComponent("state.json")) }
            let reports = children(crash).compactMap { try? readObject($0.appendingPathComponent("report.json")) }
            let reportLog = children(crash).compactMap { try? String(contentsOf: $0.appendingPathComponent("evidence.log"), encoding: .utf8) }
            let window = attribute(view, kAXWindowsAttribute) as? [AXUIElement] ?? []
            if let pid = observedGame {
                let visible = gameWindows(pid)
                for (index, item) in visible.prefix(3).enumerated() {
                    try? screenshot(item, to: evidence.appendingPathComponent("game-window-\(index).png"))
                }
                renderDiagnostic += gameWindowText(visible)
                // The VM can be alive while a native graphics dialog blocks its render thread.
                let stack = work.appendingPathComponent("jvm-threads.txt")
                let task = Process()
                task.executableURL = URL(fileURLWithPath: java + "/bin/jcmd")
                task.arguments = [String(pid), "Thread.print"]
                if files.createFile(atPath: stack.path, contents: nil), let output = try? FileHandle(forWritingTo: stack) {
                    task.standardOutput = output
                    task.standardError = FileHandle.nullDevice
                    if (try? task.run()) != nil {
                        _ = try? wait("JVM thread sample", timeout: 12) { task.isRunning ? nil : true }
                        if task.isRunning { task.terminate() }
                    }
                    try? output.close()
                    let sample = (try? String(contentsOf: stack, encoding: .utf8)) ?? ""
                    for block in sample.components(separatedBy: "\n\n") where block.contains("\"Render thread\"") {
                        renderDiagnostic += diagnosticLines(block.components(separatedBy: .newlines).prefix(18).map { $0 })
                    }
                }
            }
            try? saveObject(["launchDock": launchStates, "visibleText": window.flatMap(accessibleText),
                             "sessionCount": states.count, "sessions": states.compactMap { $0["snapshot"] as? [String: Any] }.map(snapshotDetails),
                             "crashReports": reports.map(snapshotDetails), "crashLog": diagnosticLines(reportLog),
                             "gameLogTail": diagnosticLines(entries), "gameWindowAndRenderThread": renderDiagnostic,
                             "javaExecutable": files.isExecutableFile(atPath: java + "/bin/java")],
                            to: evidence.appendingPathComponent("game-diagnostics.json"))
            if let visible = try? visibleWindow(first) {
                try? screenshot(visible, to: evidence.appendingPathComponent("launcher-failure.png"))
            }
        }
    }
    let play = try wait("enabled launch button for the selected game") {
        find(in: [dock]) { attribute($0, kAXRoleAttribute) as? String == kAXButtonRole && names($0).contains("开始游戏")
            && (attribute($0, kAXEnabledAttribute) as? NSNumber)?.boolValue == true }
    }
    launchStates.append(accessibleText(dock))
    try press(play, "开始游戏")
    let pressedAt = Date()
    var nextCheck = Date.distantPast
    let stateFile = try wait("player joining the integrated server", timeout: 600) { () throws -> URL? in
        guard Date() >= nextCheck else { return nil }
        nextCheck = Date().addingTimeInterval(1)
        let current = accessibleText(dock)
        if launchStates.last != current { launchStates.append(current) }
        if current.contains("重试启动") || current.contains("重试下载") { throw CheckFailed("Launch failed: \(current.joined(separator: " · "))") }
        if children(crash).contains(where: { files.fileExists(atPath: $0.appendingPathComponent("report.json").path) }) {
            throw CheckFailed("Launcher recorded a crash report")
        }
        let folders = children(sessions)
        if launchStates.count == 1 && folders.isEmpty && Date().timeIntervalSince(pressedAt) > 30 {
            throw CheckFailed("Launch button produced no change in launcher state")
        }
        for folder in folders {
            let file = folder.appendingPathComponent("state.json")
            guard let state = try? readObject(file) else { continue }
            if let identity = state["game"] as? [String: Any], let pid = identity["pid"] as? Int32 {
                observedGame = pid
                let dialogs = gameWindowText(gameWindows(pid))
                if dialogs.contains(where: { $0.localizedCaseInsensitiveContains("GLFW error") }) {
                    renderDiagnostic = dialogs
                    throw CheckFailed("Minecraft displayed a GLFW error")
                }
            }
            if let snap = state["snapshot"] as? [String: Any], let status = snap["status"] as? String,
               ["failed", "completed", "cancelled"].contains(status) { throw CheckFailed("Game stopped before joining the world: \(status)") }
            if let log = state["log_path"] as? String, let text = try? String(contentsOfFile: log, encoding: .utf8),
               text.contains("\(player) joined the game") && text.contains("logged in with entity id") { return file }
        }
        return nil
    }
    let before = try readObject(stateFile)
    guard let game = before["game"] as? NSDictionary, let host = before["host"] as? NSDictionary,
          let gamePid = game["pid"] as? Int32, let hostPid = host["pid"] as? Int32 else { throw CheckFailed("Missing game identities") }
    if let library = softwareGLFW {
        let check = Process()
        check.executableURL = URL(fileURLWithPath: "/usr/sbin/lsof")
        check.arguments = ["-a", "-p", String(gamePid), library]
        check.standardOutput = FileHandle.nullDevice
        try check.run()
        check.waitUntilExit()
        guard check.terminationStatus == 0 else { throw CheckFailed("The game did not load the software-renderer GLFW library") }
    }
    try saveObject(["stage": "world joined", "version": version, "clientSHA1": clientHash,
                    "gamePid": gamePid, "hostPid": hostPid], to: evidence.appendingPathComponent("game-world.json"))
    if files.fileExists(atPath: save.appendingPathComponent("icon.png").path) {
        try files.copyItem(at: save.appendingPathComponent("icon.png"), to: evidence.appendingPathComponent("world.png"))
    }
    if let window = gameWindows(gamePid).first(where: { $0[kCGWindowOwnerPID as String] as? Int32 == gamePid }) {
        try screenshot(window, to: evidence.appendingPathComponent("world-window.png"))
    }
    try closeWindow(first)
    guard kill(gamePid, 0) == 0, kill(hostPid, 0) == 0 else { throw CheckFailed("Game exited with the launcher") }
    let second = try launch(bundle, profile: profile)
    defer { if !second.isTerminated { second.forceTerminate() } }
    let stop = try button("结束游戏", in: AXUIElementCreateApplication(second.processIdentifier))
    let after = try readObject(stateFile)
    guard game.isEqual(after["game"]), host.isEqual(after["host"]), kill(gamePid, 0) == 0, kill(hostPid, 0) == 0 else { throw CheckFailed("Recovered different game processes") }
    try press(stop, "结束游戏")
    _ = try wait("recovered game and host to exit", timeout: 60) { kill(gamePid, 0) != 0 && kill(hostPid, 0) != 0 ? true : nil }
    try closeWindow(second)
    try saveObject(["version": version, "clientSHA1": clientHash, "world": world, "player": player,
                    "glfw": softwareGLFW == nil ? "Mojang bundled" : "GLFW 3.4 with Apple Software Renderer",
                    "firstLauncher": first.processIdentifier, "secondLauncher": second.processIdentifier,
                    "gamePid": gamePid, "hostPid": hostPid, "sameGameAndHost": true, "cancelled": true],
                   to: evidence.appendingPathComponent("game-world.json"))
    completed = true
}

func check() throws {
    let args = Array(CommandLine.arguments.dropFirst())
    let extended = args.count == 4 && ["--update", "--game-world"].contains(args[2])
    guard args.count == 2 || (args.count == 3 && args[2] == "--require-accessibility") || extended else {
        throw CheckFailed("Expected an installed app, evidence directory, and optionally --require-accessibility, --update <candidate.app> or --game-world <level.dat>")
    }
    let files = FileManager.default
    let bundle = URL(fileURLWithPath: args[0]).resolvingSymlinksInPath()
    let evidence = URL(fileURLWithPath: args[1], isDirectory: true)
    try files.createDirectory(at: evidence, withIntermediateDirectories: true)
    if extended {
        guard AXIsProcessTrusted() else { throw CheckFailed("Accessibility access is required") }
        let input = URL(fileURLWithPath: args[3])
        if args[2] == "--update" { try checkUpdate(bundle: bundle, evidence: evidence, candidate: input) }
        else { try checkWorld(bundle: bundle, evidence: evidence, terrain: input) }
        return
    }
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
