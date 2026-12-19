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
        guard bounds.width > 0, bounds.height > 0 else { return }
        let clampedFill = max(0, min(100, fill))
        NSColor.labelColor.withAlphaComponent(0.12).setFill()
        let radius = bounds.height / 2
        let track = NSBezierPath(roundedRect: bounds, xRadius: radius, yRadius: radius)
        track.fill()
        track.addClip()
        if clampedFill > 0 {
            accent.setFill()
            let filled = NSRect(x: 0, y: 0, width: bounds.width * clampedFill / 100, height: bounds.height)
            if isTabIndicator {
                filled.fill()
            } else {
                NSBezierPath(roundedRect: filled, xRadius: radius, yRadius: radius).fill()
            }
        }
        if let marker {
            let clampedMarker = max(0, min(100, marker))
            let x = round(bounds.width * clampedMarker / 100)
            NSColor.windowBackgroundColor.setFill()
            NSRect(x: x - 2, y: 0, width: 4, height: bounds.height).fill()
            (warning ? NSColor.systemRed : .systemGreen).setFill()
            NSRect(x: x - 1, y: 0, width: 2, height: bounds.height).fill()
        }
    }
}

private final class Hairline: NSView {
    override func draw(_ dirtyRect: NSRect) {
        let scale = max(window?.backingScaleFactor ?? 2, 1)
        let thickness = 1 / scale
        let rect = NSRect(x: 0, y: (bounds.height - thickness) / 2, width: bounds.width, height: thickness)
        NSColor.separatorColor.withAlphaComponent(0.7).setFill()
        rect.fill()
    }
}

private let width: CGFloat = 316
private let horizontalInset: CGFloat = 20
private let contentWidth: CGFloat = width - horizontalInset * 2
private let tabMargin: CGFloat = 16
private let tabGap: CGFloat = 4

private final class Section: NSView {
    override var isFlipped: Bool { true }
    init(_ height: CGFloat) { super.init(frame: NSRect(x: 0, y: 0, width: width, height: height)) }
    required init?(coder: NSCoder) { fatalError() }

    @discardableResult
    func line(
        _ values: [String],
        y: CGFloat,
        fontSize: CGFloat = 13,
        weight: NSFont.Weight = .medium,
        secondary: Bool = false
    ) -> CGFloat {
        let primaryFont = NSFont.monospacedDigitSystemFont(ofSize: fontSize, weight: weight)
        let secondaryFont = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .regular)
        var built: [(index: Int, label: NSTextField, primary: Bool)] = []
        for (i, text) in values.enumerated().reversed() where !text.isEmpty {
            let primary = i == 0 && !secondary
            let label = NSTextField(labelWithString: text)
            label.font = primary ? primaryFont : secondaryFont
            label.textColor = primary ? .labelColor : .secondaryLabelColor
            label.lineBreakMode = .byTruncatingTail
            label.toolTip = text
            label.sizeToFit()
            built.append((i, label, primary))
        }
        guard !built.isEmpty else { return 0 }
        let baselineOffset = built.first(where: { $0.primary })?.label.firstBaselineOffsetFromTop
            ?? built.map(\.label.firstBaselineOffsetFromTop).max()
            ?? 0
        let baselineY = y + baselineOffset
        var right = width - horizontalInset
        var maxHeight: CGFloat = 0
        for entry in built {
            let avail = max(0, right - horizontalInset)
            let length = entry.index == 0
                ? avail
                : min(ceil(entry.label.frame.width), avail * 0.52)
            let height = ceil(entry.label.frame.height)
            let labelY = round(baselineY - entry.label.firstBaselineOffsetFromTop)
            entry.label.frame = NSRect(x: right - length, y: labelY, width: length, height: height)
            addSubview(entry.label)
            right -= length + 8
            maxHeight = max(maxHeight, height)
        }
        return maxHeight
    }

    func hairline(y: CGFloat) {
        let line = Hairline(frame: NSRect(x: horizontalInset, y: y, width: contentWidth, height: 1))
        addSubview(line)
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
            let stacked = data.providers.count > 2
            let tabHeight: CGFloat = stacked ? 38 : 32
            let topPad: CGFloat = 8
            let bottomPad: CGFloat = 6
            let rowCount = data.providers.count / columns + 1
            let tabWidth = (width - tabMargin * 2 - tabGap * CGFloat(columns - 1)) / CGFloat(columns)
            let headerHeight = topPad + CGFloat(rowCount) * tabHeight + CGFloat(max(0, rowCount - 1)) * tabGap + bottomPad
            let header = Section(headerHeight)
            let iconSize: CGFloat = stacked ? 15 : 14
            for index in 0...data.providers.count {
                let provider = index == 0 ? nil : data.providers[index - 1]
                let tab = NSButton(title: provider?.name ?? data.overview, target: self, action: #selector(selectTab))
                tab.tag = index
                let col = CGFloat(index % columns)
                let row = CGFloat(index / columns)
                tab.frame = NSRect(
                    x: tabMargin + col * (tabWidth + tabGap),
                    y: topPad + row * (tabHeight + tabGap),
                    width: tabWidth,
                    height: tabHeight
                )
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
                label.font = .systemFont(ofSize: stacked ? 9.5 : 11.5, weight: .medium)
                label.lineBreakMode = .byTruncatingTail
                label.alignment = stacked ? .center : .left
                let content = TabContent(views: [icon, label])
                content.orientation = stacked ? .vertical : .horizontal
                content.alignment = stacked ? .centerX : .centerY
                content.spacing = stacked ? 2 : 4
                content.translatesAutoresizingMaskIntoConstraints = false
                tab.addSubview(content)
                let hasBar = provider?.fill != nil
                NSLayoutConstraint.activate([
                    icon.widthAnchor.constraint(equalToConstant: iconSize),
                    icon.heightAnchor.constraint(equalToConstant: iconSize),
                    content.centerXAnchor.constraint(equalTo: tab.centerXAnchor),
                    content.centerYAnchor.constraint(equalTo: tab.centerYAnchor, constant: stacked ? -1.5 : (hasBar ? -1 : 0)),
                    content.widthAnchor.constraint(lessThanOrEqualTo: tab.widthAnchor, constant: stacked ? -6 : -10)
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
        let headerTitleHeight: CGFloat = 17
        let secondaryLineHeight: CGFloat = 14
        let metricTitleHeight: CGFloat = 16
        let barHeight: CGFloat = 6
        for (index, provider) in data.providers.enumerated() {
            let group = index + 1
            if !tabs.isEmpty { divider(group) }
            // Heading: 6pt top, 14pt .semibold title, 4pt gap, 11pt .regular row 2,
            // 8pt bottom padding, inset hairline (20pt H inset), 4pt trailing (+ 6pt top on next row = 10pt gap).
            let hasRows = !provider.rows.isEmpty
            let heading = Section(6 + headerTitleHeight + 4 + secondaryLineHeight + 8 + (hasRows ? 1 + 4 : 0))
            heading.line([provider.name], y: 6, fontSize: 14, weight: .semibold)
            heading.line([provider.status, provider.plan], y: 6 + headerTitleHeight + 4, secondary: true)
            if hasRows {
                heading.hairline(y: 6 + headerTitleHeight + 4 + secondaryLineHeight + 8)
            }
            add(heading, group)
            for row in provider.rows {
                let notes = [row.note, row.forecast, row.hint]
                let hasNotes = notes.contains { !$0.isEmpty }
                let barY: CGFloat = 6 + metricTitleHeight + 7
                let notesY: CGFloat = row.fill == nil
                    ? 6 + metricTitleHeight + 4
                    : barY + barHeight + 7
                let contentBottom: CGFloat
                if hasNotes {
                    contentBottom = notesY + secondaryLineHeight
                } else if row.fill != nil {
                    contentBottom = barY + barHeight
                } else {
                    contentBottom = 6 + metricTitleHeight
                }
                let section = Section(contentBottom + 8)
                section.line([row.title + " " + row.value, row.reset], y: 6, fontSize: 13, weight: .medium)
                if let fill = row.fill {
                    let bar = Meter(frame: NSRect(x: horizontalInset, y: barY, width: contentWidth, height: barHeight))
                    bar.fill = fill
                    bar.marker = row.marker
                    bar.warning = row.warning
                    bar.accent = provider.accent
                    section.addSubview(bar)
                }
                if hasNotes {
                    section.line(notes, y: notesY, secondary: true)
                }
                add(section, group)
            }
            for detail in provider.details {
                divider(group)
                let section = Section(6 + metricTitleHeight + 4 + secondaryLineHeight + 8)
                section.line([detail.title], y: 6, fontSize: 13, weight: .medium)
                section.line([detail.value, detail.time], y: 6 + metricTitleHeight + 4, secondary: true)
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
        let shouldActivate: Bool
        switch sender.tag {
        case 1, 3, 5:
            shouldActivate = true
        case 4:
            shouldActivate = !NSApp.windows.contains {
                $0.isVisible && !$0.isMiniaturized && $0.level == .normal && $0.canBecomeMain
            }
        default:
            shouldActivate = false
        }
        sendEvent(sender.tag, provider)
        if shouldActivate {
            DispatchQueue.main.async {
                NSApp.activate(ignoringOtherApps: true)
            }
        }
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
