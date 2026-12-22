// The Rune desktop app has no Chromium page. Bind capture AND input to one
// application window. Never fall back to a display or the system event queue.
import AppKit
import ScreenCaptureKit

// The global location alone leaves background AppKit events at (-1, -1).
@_silgen_name("CGEventSetWindowLocation")
func setWindowLocation(_ event: CGEvent, _ point: CGPoint)


@available(macOS 14, *)
@MainActor
final class Window {
    let app: NSRunningApplication
    let id: CGWindowID
    let filter: SCContentFilter
    var size: CGSize = .zero
    private var inputGeneration: UInt = 0

    init(bundle: String) async throws {
        let apps = NSRunningApplication.runningApplications(withBundleIdentifier: bundle)
        guard apps.count == 1, let app = apps.first else { fail("Open the desktop app first.") }
        guard CGPreflightScreenCaptureAccess(), CGPreflightPostEventAccess() else {
            fail("Allow Screen Recording and Accessibility for the terminal, then reopen it.")
        }
        let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: true)
        let windows = content.windows.filter {
            $0.owningApplication?.processID == app.processIdentifier && $0.windowLayer == 0
        }
        guard windows.count == 1, let window = windows.first else {
            fail("Keep exactly one application window open and visible.")
        }
        self.app = app
        id = window.windowID
        filter = SCContentFilter(desktopIndependentWindow: window)
    }

    func bounds() -> CGRect {
        guard !app.isTerminated,
              let all = CGWindowListCopyWindowInfo(.optionOnScreenOnly, kCGNullWindowID) as? [[String: Any]]
        else { fail("Application closed.") }
        let own = all.filter {
            ($0[kCGWindowOwnerPID as String] as? pid_t) == app.processIdentifier &&
            ($0[kCGWindowLayer as String] as? Int) == 0
        }
        guard own.count == 1, let w = own.first,
              (w[kCGWindowNumber as String] as? CGWindowID) == id,
              let raw = w[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: raw),
              rect.width > 1, rect.height > 1 else { fail("application window changed.") }
        return rect
    }

    func capture() async throws {
        var previous: Data?
        var unchanged = 0
        while true {
            let generation = inputGeneration
            let rect = bounds()
            let config = SCStreamConfiguration()
            let scale = min(1, 2048 / rect.width, 1440 / rect.height)
            config.width = Int(rect.width * scale)
            config.height = Int(rect.height * scale)
            config.showsCursor = false
            config.ignoreShadowsSingleWindow = true
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            guard bounds().size == rect.size else { continue }
            let encoded = autoreleasepool {
                NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
            }
            guard let png = encoded else { fail("Cannot encode frame.") }
            if size == rect.size, previous == png {
                unchanged = min(unchanged + 1, 12)
            } else {
                unchanged = 0
                previous = png
                size = rect.size
                let header = "\(Int(size.width)) \(Int(size.height)) \(png.count)\n"
                FileHandle.standardOutput.write(Data(header.utf8))
                FileHandle.standardOutput.write(png)
            }
            // Idle windows need fewer captures. Check for input every 70 ms
            // so typing or scrolling does not wait through the idle interval.
            let intervals = unchanged >= 12 ? 6 : (unchanged >= 5 ? 3 : 1)
            for _ in 0..<intervals {
                try await Task.sleep(nanoseconds: 70_000_000)
                if generation != inputGeneration {
                    unchanged = 0
                    break
                }
            }
        }
    }

    func input(_ data: Data) {
        guard let e = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = e["type"] as? String else { return }
        let rect = bounds()
        guard size == rect.size else { return }
        inputGeneration &+= 1
        let pid = app.processIdentifier
        var flags: CGEventFlags = []
        let mods = e["modifiers"] as? Int ?? 0
        if mods & 8 != 0 { flags.insert(.maskShift) }
        if mods & 1 != 0 { flags.insert(.maskAlternate) }
        if type == "text", let text = e["text"] as? String {
            for scalar in text.unicodeScalars {
                let chars = Array(String(scalar).utf16)
                for down in [true, false] {
                    let key = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
                    key?.flags = []
                    key?.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: chars)
                    key?.postToPid(pid)
                }
            }
            return
        }
        if type == "keyDown" || type == "keyUp" {
            let keys: [String: CGKeyCode] = [
                "Enter":36, "Tab":48, "Backspace":51, "Escape":53, "Delete":117,
                "Home":115, "End":119, "PageUp":116, "PageDown":121,
                "ArrowLeft":123, "ArrowRight":124, "ArrowDown":125, "ArrowUp":126
            ]
            let code: CGKeyCode
            let editing: [String: CGKeyCode] = [
                "KeyA": 0, "KeyZ": 6, "KeyX": 7, "KeyC": 8, "KeyV": 9
            ]
            if let shortcut = e["code"] as? String, let key = editing[shortcut],
               mods == 4 || (mods == 12 && shortcut == "KeyZ") {
                code = key
                flags.insert(.maskCommand)
            } else if let name = e["key"] as? String, let special = keys[name] {
                code = special
            } else { return }
            let key = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: type == "keyDown")
            key?.flags = flags
            key?.postToPid(pid)
            return
        }
        guard let x = e["x"] as? Double, let y = e["y"] as? Double,
              x >= 0, y >= 0, x < rect.width, y < rect.height else { return }
        let point = CGPoint(x: rect.minX + x, y: rect.minY + y)
        let event: CGEvent?
        if type == "mouseWheel", let dx = e["deltaX"] as? Double, let dy = e["deltaY"] as? Double {
            event = NSEvent.mouseEvent(with: .mouseMoved, location: .zero, modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: Int(id),
                context: nil, eventNumber: 0, clickCount: 0, pressure: 0)?.cgEvent
            event?.type = .scrollWheel
            event?.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
            event?.setIntegerValueField(.scrollWheelEventPointDeltaAxis1, value: Int64(-dy))
            event?.setIntegerValueField(.scrollWheelEventPointDeltaAxis2, value: Int64(-dx))
            event?.setIntegerValueField(.scrollWheelEventDeltaAxis1, value: Int64(-dy / 10))
            event?.setIntegerValueField(.scrollWheelEventDeltaAxis2, value: Int64(-dx / 10))
            event?.location = point
        } else {
            let right = (e["button"] as? String) == "right"
            let action: NSEvent.EventType
            switch type {
            case "mousePressed": action = right ? .rightMouseDown : .leftMouseDown
            case "mouseReleased": action = right ? .rightMouseUp : .leftMouseUp
            case "mouseMoved": action = (e["buttons"] as? Int) == 1 ? .leftMouseDragged : .mouseMoved
            default: return
            }
            event = NSEvent.mouseEvent(with: action,
                location: CGPoint(x: x, y: rect.height - y), modifierFlags: [],
                timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: Int(id),
                context: nil, eventNumber: 0, clickCount: e["clickCount"] as? Int ?? 1,
                pressure: 1)?.cgEvent
            event?.location = point
        }
        event?.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(id))
        event?.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(id))
        guard let event else { return }
        setWindowLocation(event, CGPoint(x: x, y: y))
        event.flags = flags
        event.postToPid(pid)
    }
}

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

@main
struct Helper {
    @MainActor static func main() async {
        _ = NSApplication.shared
        guard #available(macOS 14, *) else { fail("Native sharing requires macOS 14+.") }
        do {
            guard CommandLine.arguments.count == 3 else { fail("Missing application.") }
            let bundle: String
            switch CommandLine.arguments[1] {
            case "opencode": bundle = "ai.opencode.desktop"
            case "antigravity": bundle = "com.google.antigravity"
            default: fail("Unknown application.")
            }
            let window = try await Window(bundle: bundle)
            let identity = "\(window.app.processIdentifier):\(window.id)"
            if CommandLine.arguments.last == "probe" { print(identity); return }
            guard CommandLine.arguments.last == identity else { fail("application window changed.") }
            DispatchQueue.global().async {
                while let line = readLine() {
                    DispatchQueue.main.sync { window.input(Data(line.utf8)) }
                }
                exit(0)
            }
            try await window.capture()
        } catch { fail("Cannot capture application window.") }
    }
}
