// mac-overlay.swift — native macOS subtitle overlay.
//
// Why a separate helper instead of Tkinter:
//   * The plugin's Python venv on macOS has no working Tk build, so the generic
//     Tk overlay cannot open a window there.
//   * AppKit gives us a real always-on-top, click-through, multi-space window
//     with no Dock icon and no focus stealing.
//
// Protocol: one JSON object per line on stdin, replies/logs on stderr.
//
//   {"cmd":"show","translation":"…","source":"…"}
//   {"cmd":"hide"}
//   {"cmd":"configure","fontSize":32,"position":"top","opacity":0.95}
//   {"cmd":"quit"}
//
// EOF on stdin terminates the helper, so the Python parent can simply close the
// pipe when it shuts down.

import AppKit
import Foundation

// ---------------------------------------------------------------- helpers

func log(_ message: String) {
    FileHandle.standardError.write(("mac-overlay: " + message + "\n").data(using: .utf8)!)
}

// ---------------------------------------------------------------- controller

final class OverlayController {
    static let shared = OverlayController()

    private let container = NSView()
    private let translationField = NSTextField(labelWithString: "")
    private let sourceField = NSTextField(labelWithString: "")
    private var window: NSWindow?

    private var fontSize: CGFloat = 30
    private var position = "bottom"
    private var opacity: CGFloat = 0.9
    private var hideTimer: Timer?

    private static let horizontalPadding: CGFloat = 30
    private static let verticalPadding: CGFloat = 18
    private static let sourceGap: CGFloat = 6
    private static let minimumWidth: CGFloat = 520
    private static let widthRatio: CGFloat = 0.78
    private static let autoHideSeconds: TimeInterval = 6.5

    // ---------------------------------------------------------------- setup

    func setup() {
        container.wantsLayer = true
        container.layer?.masksToBounds = true
        container.layer?.cornerRadius = 14
        // Fully opaque panel; the user's opacity setting is applied to the whole
        // window (window.alphaValue) so the panel never washes out.
        container.layer?.backgroundColor = NSColor(calibratedRed: 0.031, green: 0.035, blue: 0.047, alpha: 1).cgColor

        configureField(translationField, weight: .bold)
        configureField(sourceField, weight: .regular)
        translationField.textColor = .white
        sourceField.textColor = NSColor(calibratedWhite: 0.78, alpha: 1)

        container.addSubview(translationField)
        container.addSubview(sourceField)

        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 800, height: 160),
            styleMask: [.borderless],
            backing: .buffered,
            defer: false
        )
        window.isOpaque = false
        window.backgroundColor = .clear
        window.hasShadow = true
        window.level = .floating
        window.ignoresMouseEvents = true
        window.hidesOnDeactivate = false
        window.collectionBehavior = [
            .canJoinAllSpaces,
            .fullScreenAuxiliary,
            .stationary,
            .ignoresCycle,
        ]
        window.contentView = container
        window.orderOut(nil)
        self.window = window
        log("ready")
    }

    private func configureField(_ field: NSTextField, weight: NSFont.Weight) {
        field.isBezeled = false
        field.isEditable = false
        field.isSelectable = false
        field.drawsBackground = false
        field.alignment = .center
        field.lineBreakMode = .byWordWrapping
        field.maximumNumberOfLines = 0
        field.cell?.wraps = true
        field.cell?.usesSingleLineMode = false
        field.font = NSFont.systemFont(ofSize: fontSize, weight: weight)
    }

    // ---------------------------------------------------------------- commands

    func handle(_ line: String) {
        guard let data = line.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data),
              let command = object as? [String: Any],
              let kind = command["cmd"] as? String else {
            log("ignoring malformed command")
            return
        }

        switch kind {
        case "show":
            let translation = (command["translation"] as? String) ?? ""
            let source = (command["source"] as? String) ?? ""
            if let size = command["fontSize"] as? Double { fontSize = CGFloat(size) }
            if let value = command["position"] as? String, value == "top" || value == "bottom" { position = value }
            if let value = command["opacity"] as? Double { opacity = CGFloat(value) }
            show(translation: translation, source: source)
        case "hide":
            hide()
        case "configure":
            if let size = command["fontSize"] as? Double { fontSize = CGFloat(size) }
            if let value = command["position"] as? String, value == "top" || value == "bottom" { position = value }
            if let value = command["opacity"] as? Double { opacity = CGFloat(value) }
            relayout()
        case "quit":
            NSApp.terminate(nil)
        default:
            log("unknown command \(kind)")
        }
    }

    private func show(translation: String, source: String) {
        guard let window else { return }
        translationField.stringValue = translation
        sourceField.stringValue = source
        translationField.font = NSFont.systemFont(ofSize: fontSize, weight: .bold)
        sourceField.font = NSFont.systemFont(ofSize: max(12, fontSize - 8), weight: .regular)
        window.alphaValue = max(0.25, min(1.0, opacity))
        relayout()
        if translation.isEmpty && source.isEmpty {
            hide()
            return
        }
        window.orderFrontRegardless()
        log("show frame=\(NSStringFromRect(window.frame)) visible=\(window.isVisible) screens=\(NSScreen.screens.count)")
        scheduleHide()
    }

    private func hide() {
        hideTimer?.invalidate()
        hideTimer = nil
        window?.orderOut(nil)
    }

    private func scheduleHide() {
        hideTimer?.invalidate()
        hideTimer = Timer.scheduledTimer(
            withTimeInterval: OverlayController.autoHideSeconds,
            repeats: false
        ) { [weak self] _ in
            self?.hide()
        }
    }

    // ---------------------------------------------------------------- layout

    /// The screen the subtitles should land on: the one under the mouse cursor
    /// (that is where the user is watching), falling back to the main screen.
    private func targetScreen() -> NSScreen? {
        let mouse = NSEvent.mouseLocation
        if let screen = NSScreen.screens.first(where: { $0.frame.contains(mouse) }) {
            return screen
        }
        return NSScreen.main ?? NSScreen.screens.first
    }

    private func relayout() {
        guard let window else { return }
        let screen = targetScreen()
        let visible = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let maxTextWidth = max(240, visible.width * OverlayController.widthRatio - 2 * OverlayController.horizontalPadding)

        translationField.preferredMaxLayoutWidth = maxTextWidth
        sourceField.preferredMaxLayoutWidth = maxTextWidth

        let translationSize = translationField.sizeThatFits(
            NSSize(width: maxTextWidth, height: CGFloat.greatestFiniteMagnitude)
        )
        let hasSource = !sourceField.stringValue.isEmpty
        let sourceSize = hasSource
            ? sourceField.sizeThatFits(NSSize(width: maxTextWidth, height: CGFloat.greatestFiniteMagnitude))
            : NSSize.zero

        let textWidth = max(translationSize.width, sourceSize.width)
        let contentWidth = max(OverlayController.minimumWidth, textWidth + 2 * OverlayController.horizontalPadding)
        let textAreaWidth = contentWidth - 2 * OverlayController.horizontalPadding
        let contentHeight = translationSize.height
            + (hasSource ? OverlayController.sourceGap + sourceSize.height : 0)
            + 2 * OverlayController.verticalPadding

        translationField.frame = NSRect(
            x: OverlayController.horizontalPadding,
            y: OverlayController.verticalPadding + (hasSource ? OverlayController.sourceGap + sourceSize.height : 0),
            width: textAreaWidth,
            height: translationSize.height
        )
        sourceField.frame = NSRect(
            x: OverlayController.horizontalPadding,
            y: OverlayController.verticalPadding,
            width: textAreaWidth,
            height: sourceSize.height
        )

        container.frame = NSRect(x: 0, y: 0, width: contentWidth, height: contentHeight)
        window.setContentSize(NSSize(width: contentWidth, height: contentHeight))

        let x = max(visible.minX, visible.midX - contentWidth / 2)
        let y: CGFloat
        if position == "top" {
            y = visible.maxY - contentHeight - 24
        } else {
            y = visible.minY + 24
        }
        window.setFrameOrigin(NSPoint(x: x, y: y))
        log("layout content=\(contentWidth)x\(contentHeight) origin=(\(x),\(y)) visibleFrame=\(NSStringFromRect(visible))")
    }
}

// ---------------------------------------------------------------- entry point

let application = NSApplication.shared
application.setActivationPolicy(.accessory)
OverlayController.shared.setup()

// stdin pump (background thread) -> main queue
let reader = Thread {
    let descriptor = FileHandle.standardInput.fileDescriptor
    var buffer = Data()
    var chunk = [UInt8](repeating: 0, count: 4096)
    while true {
        let count = chunk.withUnsafeMutableBytes { pointer -> Int in
            guard let base = pointer.baseAddress else { return 0 }
            return read(descriptor, base, pointer.count)
        }
        if count <= 0 { break }
        buffer.append(contentsOf: chunk[0..<count])
        while let index = buffer.firstIndex(of: 0x0A) {
            let lineData = buffer.subdata(in: 0..<index)
            buffer.removeSubrange(0...index)
            if let line = String(data: lineData, encoding: .utf8),
               !line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                DispatchQueue.main.async {
                    OverlayController.shared.handle(line)
                }
            }
        }
    }
    DispatchQueue.main.async {
        NSApp.terminate(nil)
    }
}
reader.start()

application.run()
