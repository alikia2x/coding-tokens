import AppKit

private struct Model: Decodable {
    struct Provider: Decodable {
        struct Row: Decodable {
            let title, value, reset, note, forecast, hint: String
            let fill, marker: CGFloat?
            let warning: Bool
        }
        struct Detail: Decodable { let title, value, time: String }
        let token: Int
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
    struct Readout: Decodable { let key, title, imagePath: String }
    let providers: [Provider]
    let overview, empty, icons: String
    let selected: String?
    let items, choices: [Readout]
    let actions: [Command]
}

private final class Meter: NSView {
    var isTabIndicator = false
    var fill: CGFloat = 0
    var marker: CGFloat?
    var warning = false
    var accent = NSColor.controlAccentColor
    override func draw(_ dirtyRect: NSRect) {
        NSColor.labelColor.withAlphaComponent(0.12).setFill()
        let radius = bounds.height / 2
        let track = NSBezierPath(roundedRect: bounds, xRadius: radius, yRadius: radius)
        track.fill()
        track.addClip()
        accent.setFill()
        let filled = NSRect(x: 0, y: 0, width: bounds.width * fill / 100, height: bounds.height)
        if isTabIndicator {
            filled.fill()
        } else {
            NSBezierPath(roundedRect: filled, xRadius: radius, yRadius: radius).fill()
        }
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
    weak var slot: StatusSlot?
    var tabs = [NSButton]()
    var groups = [(Int, NSMenuItem)]()

    init(_ data: Model, slot: StatusSlot) {
        model = data
        self.slot = slot
        super.init()
        menu.autoenablesItems = false
        selected = data.providers.firstIndex { $0.id == (slot.merged ? data.selected : slot.key) }.map { $0 + 1 } ?? 0
        if data.providers.count == 1 { selected = 1 }
        if slot.merged && data.providers.count > 1 {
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
                    bar.isTabIndicator = true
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
    private var provider: Model.Provider? {
        selected == 0 ? nil : model.providers[selected - 1]
    }

    @objc func run(_ sender: NSMenuItem) {
        sendEvent(sender.tag, provider)
    }
    @objc func selectTab(_ sender: NSButton) {
        guard selected != sender.tag else { return }
        selected = sender.tag
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0
            update()
            if let readout = model.choices.first(where: { $0.key == (provider?.id ?? slot?.key) }) {
                slot?.display(readout)
            }
        }
        sendEvent(0, provider)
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
}

// Keep the system status item alive across readout changes. AppKit owns positioning,
// display selection and menu tracking, including when a tab changes the menu height.
private final class StatusSlot: NSObject, NSMenuDelegate {
    let key: String
    var merged: Bool { key == "__merged__" }
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    var content: QuotaMenu?
    private var pending: (Model, Model.Readout)?
    private var tracking = false

    init(key: String) {
        self.key = key
        super.init()
    }

    func display(_ readout: Model.Readout) {
        guard let button = item.button else { return }
        let image = NSImage(contentsOfFile: readout.imagePath)
        image?.size = NSSize(width: 18, height: 18)
        image?.isTemplate = true
        button.image = image ?? NSImage(systemSymbolName: "gauge", accessibilityDescription: "Coding Tokens")
        button.imagePosition = readout.title.isEmpty ? .imageOnly : .imageLeading
        button.title = readout.title
        button.needsDisplay = true
    }

    func apply(_ model: Model, _ readout: Model.Readout) {
        if tracking {
            pending = (model, readout)
            return
        }
        pending = nil
        let next = QuotaMenu(model, slot: self)
        next.menu.delegate = self
        content = next
        item.menu = next.menu
        display(readout)
    }

    func menuWillOpen(_ menu: NSMenu) { tracking = true }

    func menuDidClose(_ menu: NSMenu) {
        tracking = false
        // AppKit dispatches the menu command after menuDidClose.
        DispatchQueue.main.async { [weak self] in
            guard let self, let (model, readout) = self.pending else { return }
            self.pending = nil
            self.apply(model, readout)
        }
    }

    func remove() {
        item.menu?.cancelTracking()
        NSStatusBar.system.removeStatusItem(item)
    }
}

private var slots = [String: StatusSlot]()
private let lock = NSLock()
private var events = [Int32]()

private func sendEvent(_ command: Int, _ provider: Model.Provider?) {
    lock.lock()
    defer { lock.unlock() }
    events.append(Int32((provider?.token ?? 0) * 100 + command))
}

@_cdecl("syncStatusItems")
public func syncStatusItems(_ json: UnsafePointer<CChar>) -> Bool {
    guard let model = try? JSONDecoder().decode(Model.self, from: Data(String(cString: json).utf8)) else { return false }
    DispatchQueue.main.async {
        for key in Array(slots.keys) where !model.items.contains(where: { $0.key == key }) {
            slots.removeValue(forKey: key)?.remove()
        }
        for readout in model.items {
            let slot = slots[readout.key] ?? StatusSlot(key: readout.key)
            slots[readout.key] = slot
            slot.apply(model, readout)
        }
    }
    return true
}

@_cdecl("nextMenuEvent")
public func nextMenuEvent() -> Int32 {
    lock.lock()
    defer { lock.unlock() }
    return events.isEmpty ? -1 : events.removeFirst()
}

@_cdecl("removeStatusItems")
public func removeStatusItems() {
    DispatchQueue.main.async {
        for slot in slots.values { slot.remove() }
        slots.removeAll()
    }
}
