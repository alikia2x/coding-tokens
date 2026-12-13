import AppKit

private struct Model: Decodable {
    struct Provider: Decodable {
        struct Row: Decodable {
            let title, value, reset, note, forecast, hint: String
            let fill, marker: CGFloat?
            let warning: Bool
        }
        struct Detail: Decodable { let title, value, time: String }
        let id, name, plan, status, color: String
        let fill: CGFloat?
        let rows: [Row]
        let details: [Detail]
        var accent: NSColor {
            let hex = Int(color.dropFirst(), radix: 16) ?? 0
            return NSColor(srgbRed: CGFloat(hex >> 16) / 255, green: CGFloat(hex >> 8 & 255) / 255,
                           blue: CGFloat(hex & 255) / 255, alpha: 1)
        }
    }
    struct Command: Decodable { let label, key: String; let disabled: Bool? }
    struct Bounds: Decodable { let x, y, width: CGFloat }
    let providers: [Provider]
    let overview, empty, icons: String
    let selected: String?
    let bounds: Bounds?
    let actions: [Command]
}

private final class Meter: NSView {
    var fill: CGFloat = 0
    var marker: CGFloat?
    var warning = false
    var accent = NSColor.controlAccentColor
    override func draw(_ dirtyRect: NSRect) {
        NSColor.labelColor.withAlphaComponent(0.12).setFill()
        let track = NSBezierPath(roundedRect: bounds, xRadius: 3, yRadius: 3)
        track.fill()
        track.addClip()
        accent.setFill()
        NSBezierPath(roundedRect: NSRect(x: 0, y: 0, width: bounds.width * fill / 100,
                                         height: bounds.height), xRadius: 3, yRadius: 3).fill()
        if let marker {
            let x = round(bounds.width * marker / 100)
            NSColor.windowBackgroundColor.setFill()
            NSRect(x: x - 2, y: 0, width: 4, height: bounds.height).fill()
            (warning ? NSColor.systemRed : .systemGreen).setFill()
            NSRect(x: x - 1, y: 0, width: 2, height: bounds.height).fill()
        }
    }
}

private let width: CGFloat = 310

private final class Section: NSView {
    override var isFlipped: Bool { true }
    init(_ height: CGFloat) { super.init(frame: NSRect(x: 0, y: 0, width: width, height: height)) }
    required init?(coder: NSCoder) { fatalError() }

    func line(_ values: [String], y: CGFloat, small: Bool = false) {
        var right = width - 15
        for (i, text) in values.enumerated().reversed() where !text.isEmpty {
            let label = NSTextField(labelWithString: text)
            let primary = i == 0 && !small
            label.font = .systemFont(ofSize: primary ? 13 : 10.5, weight: primary ? .semibold : .regular)
            label.textColor = primary ? .labelColor : .secondaryLabelColor
            label.lineBreakMode = .byTruncatingTail
            label.sizeToFit()
            let length = i == 0 ? right - 15 : min(label.frame.width, (right - 15) * 0.56)
            label.frame = NSRect(x: right - length, y: y + (primary || small ? 0 : 2),
                                 width: length, height: 17)
            label.toolTip = text
            addSubview(label)
            right -= length + 7
        }
    }
}

private final class TabContent: NSStackView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

private final class QuotaMenu: NSObject {
    let menu = NSMenu()
    let model: Model
    var selected = 0
    var action = 0
    var tabs = [NSButton]()
    var groups = [(Int, NSMenuItem)]()

    init(_ data: Model) {
        model = data
        super.init()
        menu.autoenablesItems = false
        selected = data.providers.firstIndex { $0.id == data.selected }.map { $0 + 1 } ?? 0
        if data.providers.count == 1 { selected = 1 }
        if data.providers.count > 1 {
            let columns = min(4, data.providers.count + 1)
            let cell = (width - 10) / CGFloat(columns)
            let stacked = data.providers.count > 2
            let height: CGFloat = stacked ? 38 : 30
            let stride = height + 4
            let header = Section(CGFloat(data.providers.count / columns + 1) * stride)
            for index in 0...data.providers.count {
                let provider = index == 0 ? nil : data.providers[index - 1]
                let tab = NSButton(title: provider?.name ?? data.overview, target: self, action: #selector(selectTab))
                tab.tag = index
                tab.frame = NSRect(x: 5 + cell * CGFloat(index % columns), y: CGFloat(index / columns) * stride,
                                   width: cell - 2, height: height)
                tab.isBordered = false
                let title = tab.title
                tab.toolTip = title
                tab.setAccessibilityLabel(title)
                tab.title = ""
                let icon = NSImageView()
                icon.image = provider.flatMap { NSImage(contentsOfFile: data.icons + "/" + $0.id + "Template@2x.png") }
                    ?? NSImage(systemSymbolName: "square.grid.2x2", accessibilityDescription: title)
                icon.image?.isTemplate = true
                icon.imageScaling = .scaleProportionallyUpOrDown
                let label = NSTextField(labelWithString: title)
                label.font = .systemFont(ofSize: stacked ? 9 : 11, weight: .medium)
                label.lineBreakMode = .byTruncatingTail
                let content = TabContent(views: [icon, label])
                content.orientation = stacked ? .vertical : .horizontal
                content.alignment = stacked ? .centerX : .centerY
                content.spacing = stacked ? 1 : 4
                content.translatesAutoresizingMaskIntoConstraints = false
                tab.addSubview(content)
                NSLayoutConstraint.activate([
                    icon.widthAnchor.constraint(equalToConstant: 13),
                    icon.heightAnchor.constraint(equalToConstant: 13),
                    content.centerXAnchor.constraint(equalTo: tab.centerXAnchor),
                    content.centerYAnchor.constraint(equalTo: tab.centerYAnchor, constant: -1),
                    content.widthAnchor.constraint(lessThanOrEqualTo: tab.widthAnchor, constant: -8)
                ])
                tab.wantsLayer = true
                tab.layer?.cornerRadius = 7
                if let provider, let fill = provider.fill {
                    let bar = Meter()
                    bar.translatesAutoresizingMaskIntoConstraints = false
                    bar.fill = fill
                    bar.accent = provider.accent
                    tab.addSubview(bar)
                    NSLayoutConstraint.activate([
                        bar.leadingAnchor.constraint(equalTo: tab.leadingAnchor, constant: 8),
                        bar.trailingAnchor.constraint(equalTo: tab.trailingAnchor, constant: -8),
                        bar.bottomAnchor.constraint(equalTo: tab.bottomAnchor, constant: -2),
                        bar.heightAnchor.constraint(equalToConstant: 2)
                    ])
                }
                tabs.append(tab)
                header.addSubview(tab)
            }
            add(header)
        }
        if data.providers.isEmpty {
            let item = menu.addItem(withTitle: data.empty, action: nil, keyEquivalent: "")
            item.isEnabled = false
        }
        for (index, provider) in data.providers.enumerated() {
            let group = index + 1
            if !tabs.isEmpty { divider(group) }
            let heading = Section(43)
            heading.line([provider.name], y: 4)
            heading.line([provider.status, provider.plan], y: 23, small: true)
            add(heading, group)
            for row in provider.rows {
                let notes = [row.note, row.forecast, row.hint]
                let hasNotes = notes.contains { !$0.isEmpty }
                let section = Section((row.fill == nil ? 24 : 37) + (hasNotes ? 18 : 0))
                section.line([row.title + " " + row.value, row.reset], y: 2)
                if let fill = row.fill {
                    let bar = Meter(frame: NSRect(x: 15, y: 24, width: width - 30, height: 6))
                    bar.fill = fill
                    bar.marker = row.marker
                    bar.warning = row.warning
                    bar.accent = provider.accent
                    section.addSubview(bar)
                }
                if hasNotes { section.line(notes, y: row.fill == nil ? 21 : 35, small: true) }
                add(section, group)
            }
            for detail in provider.details {
                divider(group)
                let section = Section(43)
                section.line([detail.title], y: 3)
                section.line([detail.value, detail.time], y: 23, small: true)
                add(section, group)
            }
        }
        for (i, command) in data.actions.enumerated() {
            if i == 0 || i == 4 || i == 5 { divider(0) }
            let item = menu.addItem(withTitle: command.label, action: #selector(run), keyEquivalent: command.key)
            item.target = self
            item.tag = i + 1
            item.isEnabled = command.disabled != true
        }
        update()
    }

    func add(_ view: NSView, _ group: Int = 0) {
        let item = NSMenuItem()
        item.view = view
        menu.addItem(item)
        if group > 0 { groups.append((group, item)) }
    }
    func divider(_ group: Int) {
        let item = NSMenuItem.separator()
        menu.addItem(item)
        if group > 0 { groups.append((group, item)) }
    }
    @objc func run(_ sender: NSMenuItem) { action = sender.tag }
    @objc func selectTab(_ sender: NSButton) {
        selected = sender.tag
        update()
    }
    func update() {
        for tab in tabs {
            let active = tab.tag == selected
            tab.layer?.backgroundColor = active ? NSColor.controlAccentColor.cgColor : nil
            let tint: NSColor = active ? .white : .secondaryLabelColor
            for content in tab.subviews.compactMap({ $0 as? TabContent }) {
                for view in content.arrangedSubviews {
                    (view as? NSTextField)?.textColor = tint
                    (view as? NSImageView)?.contentTintColor = tint
                }
            }
            tab.setAccessibilitySelected(active)
        }
        for (group, item) in groups { item.isHidden = selected != 0 && group != selected }
    }
    func present() {
        var point = NSEvent.mouseLocation
        if let b = model.bounds, b.width > 0 {
            point = NSPoint(x: b.x + b.width / 2, y: b.y)
        }
        // Use the clicked display even when the tray reports a stale vertical origin.
        if let screen = NSScreen.screens.first(where: { $0.frame.contains(NSEvent.mouseLocation) }) {
            point.y = screen.visibleFrame.maxY - 6
        }
        point.x -= width / 2
        menu.popUp(positioning: nil, at: point, in: nil)
    }
}

// AppKit runs on the main thread. Bun polls only while the menu is tracking.
private let lock = NSLock()
private var result: Int32 = 0

@_cdecl("showQuotaMenu")
public func showQuotaMenu(_ json: UnsafePointer<CChar>) -> Bool {
    guard let data = try? JSONDecoder().decode(Model.self, from: Data(String(cString: json).utf8)) else { return false }
    lock.lock()
    defer { lock.unlock() }
    if result == -1 { return true }
    result = -1
    DispatchQueue.main.async {
        let popup = QuotaMenu(data)
        popup.present()
        lock.lock()
        result = Int32(popup.selected * 100 + popup.action)
        lock.unlock()
    }
    return true
}

@_cdecl("quotaMenuResult")
public func quotaMenuResult() -> Int32 {
    lock.lock()
    defer { lock.unlock() }
    return result
}
