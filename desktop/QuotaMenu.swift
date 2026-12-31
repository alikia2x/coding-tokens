import AppKit
import QuartzCore
import ServiceManagement
import SwiftUI

private struct Model: Decodable {
    struct Provider: Decodable {
        struct Row: Decodable {
            let title, value, reset, note, forecast, hint: String
            let fill, marker: CGFloat?
            let warning: Bool
        }
        struct Detail: Decodable {
            let title, value, time: String
        }
        let token: Int
        let id, name, plan, status, color: String
        let fill: CGFloat?
        let rows: [Row]
        let details: [Detail]

        var nsAccent: NSColor {
            let hex = Int(color.dropFirst(), radix: 16) ?? 0
            return NSColor(
                srgbRed: CGFloat((hex >> 16) & 255) / 255,
                green: CGFloat((hex >> 8) & 255) / 255,
                blue: CGFloat(hex & 255) / 255,
                alpha: 1
            )
        }

        var accent: Color {
            Color(nsColor: nsAccent)
        }
    }
    struct Command: Decodable {
        let label, key: String
        let disabled: Bool?
    }
    struct Readout: Decodable {
        let key, title, imagePath: String
    }
    let providers: [Provider]
    let overview, empty, icons: String
    let refreshingLabel: String?
    let selected: String?
    let items, choices: [Readout]
    let actions: [Command]
}

private enum CardLayout {
    static let baseWidth: CGFloat = 310
    static let horizontalPadding: CGFloat = 16
    static let sectionTopPadding: CGFloat = 6
    static let headerContentSpacing: CGFloat = 6
    static let usageSectionTopPadding: CGFloat = 10
    static let sectionBottomPadding: CGFloat = 6
    static let headerLineSpacing: CGFloat = 4
    static let headerColumnSpacing: CGFloat = 12
    static let metricGroupSpacing: CGFloat = 12
    static let metricRowSpacing: CGFloat = 6
    static let detailGroupSpacing: CGFloat = 10
    static let noteSpacing: CGFloat = 2
    static let barHeight: CGFloat = 6
    static let paceCutoutWidth: CGFloat = 6
    static let paceStrokeWidth: CGFloat = 2
}

// MARK: - SwiftUI Card Views (macOS 12+)

private struct UsageProgressBar: View {
    let fill: CGFloat
    let marker: CGFloat?
    let warning: Bool
    let accent: Color

    @Environment(\.displayScale) private var displayScale

    var body: some View {
        Canvas { context, size in
            guard size.width > 0, size.height > 0 else { return }
            let scale = max(displayScale, 1)
            let align: (CGFloat) -> CGFloat = { ($0 * scale).rounded() / scale }
            let clampedFill = max(0, min(100, fill))
            let renderedFill: CGFloat
            if clampedFill.rounded() <= 0 {
                renderedFill = 0
            } else if clampedFill.rounded() >= 100 {
                renderedFill = 100
            } else {
                renderedFill = clampedFill
            }
            let radius = size.height / 2
            let trackRect = CGRect(origin: .zero, size: size)
            let trackPath = Path { path in
                path.addRoundedRect(in: trackRect, cornerSize: CGSize(width: radius, height: radius))
            }

            context.clip(to: trackPath)
            context.fill(trackPath, with: .color(Color.primary.opacity(0.12)))

            if renderedFill > 0 {
                let fillWidth = min(size.width, size.width * renderedFill / 100)
                let fillRadius = min(radius, fillWidth / 2)
                let fillRect = CGRect(x: 0, y: 0, width: fillWidth, height: size.height)
                let fillPath = Path { path in
                    path.addRoundedRect(in: fillRect, cornerSize: CGSize(width: fillRadius, height: fillRadius))
                }
                context.fill(fillPath, with: .color(accent))
            }

            if let marker {
                let clampedMarker = max(0, min(100, marker))
                let rawX = size.width * clampedMarker / 100
                let cutoutWidth = CardLayout.paceCutoutWidth
                let strokeWidth = CardLayout.paceStrokeWidth
                let strokeX = max(0, min(size.width - strokeWidth, align(rawX - strokeWidth / 2)))
                let cutoutX = align(strokeX - (cutoutWidth - strokeWidth) / 2)
                let extend = size.height * 2

                let cutoutRect = CGRect(
                    x: cutoutX,
                    y: -extend,
                    width: cutoutWidth,
                    height: size.height + extend * 2
                )
                let strokeRect = CGRect(
                    x: strokeX,
                    y: -extend,
                    width: strokeWidth,
                    height: size.height + extend * 2
                )

                context.blendMode = .destinationOut
                context.fill(Path(cutoutRect), with: .color(.white.opacity(0.9)))
                context.blendMode = .normal
                context.fill(
                    Path(strokeRect),
                    with: .color(Color(nsColor: warning ? .systemRed : .systemGreen))
                )
            }
        }
        .frame(height: CardLayout.barHeight)
    }
}

private struct ProviderHeaderView: View {
    let provider: Model.Provider

    var body: some View {
        VStack(alignment: .leading, spacing: CardLayout.headerLineSpacing) {
            Text(provider.name)
                .font(.headline.weight(.semibold))
                .foregroundStyle(.primary)
                .lineLimit(1)
                .truncationMode(.tail)

            if !provider.status.isEmpty || !provider.plan.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: CardLayout.headerColumnSpacing) {
                    if !provider.status.isEmpty {
                        Text(provider.status)
                            .font(.footnote.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .layoutPriority(1)
                    }
                    Spacer(minLength: 0)
                    if !provider.plan.isEmpty {
                        Text(provider.plan)
                            .font(.footnote.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                            .layoutPriority(2)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct MetricRowView: View {
    let row: Model.Provider.Row
    let accent: Color
    let contentWidth: CGFloat

    private var titleText: String {
        row.value.isEmpty ? row.title : row.title + " " + row.value
    }

    private var wrapsReset: Bool {
        Self.shouldWrapReset(titleText: titleText, resetText: row.reset, contentWidth: contentWidth)
    }

    private static func shouldWrapReset(titleText: String, resetText: String, contentWidth: CGFloat) -> Bool {
        guard !resetText.isEmpty else { return false }
        let titleFont = NSFont.monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .medium)
        let resetFont = NSFont.monospacedDigitSystemFont(ofSize: 10, weight: .regular)
        let titleWidth = ceil((titleText as NSString).size(withAttributes: [.font: titleFont]).width)
        let resetWidth = ceil((resetText as NSString).size(withAttributes: [.font: resetFont]).width)
        let minGap: CGFloat = 8
        let safetyMargin: CGFloat = 4
        return titleWidth + minGap + resetWidth + safetyMargin > contentWidth
    }

    private var titleLabel: some View {
        Text(titleText)
            .font(.body.weight(.medium).monospacedDigit())
            .foregroundStyle(.primary)
            .lineLimit(1)
            .truncationMode(.tail)
    }

    private var resetLabel: some View {
        Text(row.reset)
            .font(.footnote.monospacedDigit())
            .foregroundStyle(.secondary)
            .lineLimit(2)
            .fixedSize(horizontal: false, vertical: true)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: CardLayout.metricRowSpacing) {
            if row.reset.isEmpty {
                titleLabel
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else if wrapsReset {
                VStack(alignment: .leading, spacing: 2) {
                    titleLabel
                        .frame(maxWidth: .infinity, alignment: .leading)
                    resetLabel
                        .multilineTextAlignment(.trailing)
                        .frame(maxWidth: .infinity, alignment: .trailing)
                }
            } else {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    titleLabel
                        .fixedSize(horizontal: true, vertical: false)
                    Spacer(minLength: 8)
                    resetLabel
                        .fixedSize(horizontal: true, vertical: false)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            if let fill = row.fill {
                UsageProgressBar(
                    fill: fill,
                    marker: row.marker,
                    warning: row.warning,
                    accent: accent
                )
            }

            if !row.note.isEmpty || !row.forecast.isEmpty || !row.hint.isEmpty {
                VStack(alignment: .leading, spacing: CardLayout.noteSpacing) {
                    if !row.note.isEmpty && !row.forecast.isEmpty {
                        HStack(alignment: .firstTextBaseline, spacing: 0) {
                            Text(row.note)
                                .font(.footnote.monospacedDigit())
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
                                .multilineTextAlignment(.leading)
                            Spacer(minLength: 8)
                            Text(row.forecast)
                                .font(.footnote.monospacedDigit())
                                .foregroundStyle(.secondary)
                                .lineLimit(2)
                                .fixedSize(horizontal: false, vertical: true)
                                .multilineTextAlignment(.trailing)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    } else if !row.note.isEmpty || !row.forecast.isEmpty {
                        Text(row.note.isEmpty ? row.forecast : row.note)
                            .font(.footnote.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    if !row.hint.isEmpty {
                        Text(row.hint)
                            .font(.footnote.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .lineLimit(2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct DetailRowView: View {
    let detail: Model.Provider.Detail

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(detail.title)
                .font(.body.weight(.medium))
                .foregroundStyle(.primary)
                .lineLimit(1)
                .truncationMode(.tail)

            if !detail.value.isEmpty || !detail.time.isEmpty {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    if !detail.value.isEmpty {
                        Text(detail.value)
                            .font(.footnote.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                    Spacer(minLength: 0)
                    if !detail.time.isEmpty {
                        Text(detail.time)
                            .font(.footnote.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct ProviderCardView: View {
    let provider: Model.Provider
    let width: CGFloat

    var body: some View {
        let hasBody = !provider.rows.isEmpty || !provider.details.isEmpty
        let contentWidth = max(0, width - CardLayout.horizontalPadding * 2)
        VStack(alignment: .leading, spacing: 0) {
            ProviderHeaderView(provider: provider)

            if hasBody {
                Divider()
                    .padding(.top, CardLayout.headerContentSpacing)
                    .padding(.bottom, CardLayout.usageSectionTopPadding)

                VStack(alignment: .leading, spacing: CardLayout.metricGroupSpacing) {
                    if !provider.rows.isEmpty {
                        ForEach(Array(provider.rows.enumerated()), id: \.offset) { _, row in
                            MetricRowView(row: row, accent: provider.accent, contentWidth: contentWidth)
                        }
                    }

                    if !provider.rows.isEmpty && !provider.details.isEmpty {
                        Divider()
                    }

                    if !provider.details.isEmpty {
                        VStack(alignment: .leading, spacing: CardLayout.detailGroupSpacing) {
                            ForEach(Array(provider.details.enumerated()), id: \.offset) { _, detail in
                                DetailRowView(detail: detail)
                            }
                        }
                    }
                }
            }
        }
        .padding(.horizontal, CardLayout.horizontalPadding)
        .padding(.top, CardLayout.sectionTopPadding)
        .padding(.bottom, CardLayout.sectionBottomPadding)
        .frame(width: width, alignment: .leading)
    }
}

// MARK: - AppKit Menu Hosting Bridge

private final class MenuCardMenuItem: NSMenuItem {
    override var isHighlighted: Bool {
        get { false }
        set {}
    }

    init(view: NSView, isEnabled: Bool = false) {
        super.init(title: "", action: nil, keyEquivalent: "")
        self.view = view
        self.isEnabled = isEnabled
    }

    @available(*, unavailable)
    required init(coder: NSCoder) {
        fatalError()
    }
}

private final class MenuHostingView<Content: View>: NSHostingView<Content> {
    private var fixedWidth: CGFloat
    private var cachedHeight: CGFloat?
    private var isMeasuring = false
    private let makeRootView: (CGFloat) -> Content

    override var allowsVibrancy: Bool { true }

    init(width: CGFloat, rootView: @escaping (CGFloat) -> Content) {
        self.fixedWidth = width
        self.makeRootView = rootView
        super.init(rootView: rootView(width))
        autoresizingMask = [.width]
        let height = computeHeight()
        cachedHeight = height
        frame = NSRect(origin: .zero, size: NSSize(width: width, height: height))
    }

    func updateContent(makeRootView: @escaping (CGFloat) -> Content) {
        self.updatedRootViewBuilder = makeRootView
        cachedHeight = nil
        rootView = makeRootView(fixedWidth)
        let height = computeHeight()
        cachedHeight = height
        frame = NSRect(origin: .zero, size: NSSize(width: fixedWidth, height: height))
        invalidateIntrinsicContentSize()
    }

    private var updatedRootViewBuilder: ((CGFloat) -> Content)?

    func updateWidth(_ newWidth: CGFloat) {
        let targetWidth = ceil(newWidth)
        guard targetWidth > fixedWidth + 0.5 else { return }
        fixedWidth = targetWidth
        cachedHeight = nil
        rootView = (updatedRootViewBuilder ?? makeRootView)(targetWidth)
        let height = computeHeight()
        cachedHeight = height
        frame = NSRect(origin: .zero, size: NSSize(width: targetWidth, height: height))
        invalidateIntrinsicContentSize()
    }

    @available(*, unavailable)
    required init(rootView: Content) {
        fatalError()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError()
    }

    override var intrinsicContentSize: NSSize {
        if let cachedHeight {
            return NSSize(width: fixedWidth, height: cachedHeight)
        }
        if isMeasuring {
            return NSSize(width: fixedWidth, height: super.intrinsicContentSize.height)
        }
        let height = computeHeight()
        cachedHeight = height
        return NSSize(width: fixedWidth, height: height)
    }

    private func computeHeight() -> CGFloat {
        isMeasuring = true
        defer { isMeasuring = false }
        let saved = cachedHeight
        cachedHeight = nil
        frame = NSRect(origin: .zero, size: NSSize(width: fixedWidth, height: 1))
        layoutSubtreeIfNeeded()
        let height = fittingSize.height
        cachedHeight = saved
        return max(1, ceil(height) + 1)
    }
}

// MARK: - AppKit Provider Switcher

private final class TabContent: NSStackView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}

private final class ProviderSwitcherView: NSView {
    private struct Indicator {
        let track: NSView
        let fill: NSView
        let fillColor: NSColor
        let ratio: CGFloat
    }

    private let onSelect: (Int) -> Void
    private let columns: Int
    private let gap: CGFloat = 4
    private let tabHeight: CGFloat
    private let rowSpacing: CGFloat
    private let preferredHeight: CGFloat
    private var preferredWidth: CGFloat
    private var lastLayoutWidth: CGFloat = 0
    private var buttons = [NSButton]()
    private var indicators = [ObjectIdentifier: Indicator]()
    private var hoverTrackingArea: NSTrackingArea?
    private var selectedTag: Int
    private var hoveredTag: Int?
    private var pressedTag: Int?

    override var intrinsicContentSize: NSSize {
        NSSize(width: preferredWidth, height: preferredHeight)
    }

    init(
        data: Model,
        selected: Int,
        width: CGFloat,
        onSelect: @escaping (Int) -> Void
    ) {
        self.selectedTag = selected
        self.onSelect = onSelect
        self.preferredWidth = width

        let segmentCount = data.providers.count + 1
        let stacked = data.providers.count > 2
        let rows = max(1, Int(ceil(Double(segmentCount) / 4.0)))
        let columns = max(1, Int(ceil(Double(segmentCount) / Double(rows))))
        let tabHeight: CGFloat = stacked ? 36 : 30
        let rowSpacing: CGFloat = stacked ? 4 : 2
        let topPad: CGFloat = 0
        let bottomPad: CGFloat = 0
        let totalHeight = topPad + CGFloat(rows) * tabHeight + CGFloat(max(0, rows - 1)) * rowSpacing + bottomPad
        self.columns = columns
        self.tabHeight = tabHeight
        self.rowSpacing = rowSpacing
        self.preferredHeight = totalHeight

        super.init(frame: NSRect(x: 0, y: 0, width: width, height: totalHeight))
        autoresizingMask = [.width]
        wantsLayer = true
        layer?.masksToBounds = false

        let iconSize: CGFloat = 16
        let labelFontSize: CGFloat = stacked ? 9 : 11

        for index in 0..<segmentCount {
            let provider = index == 0 ? nil : data.providers[index - 1]
            let title = provider?.name ?? data.overview

            let button = NSButton(frame: .zero)
            button.tag = index
            button.title = ""
            button.isBordered = false
            button.bezelStyle = .regularSquare
            button.setButtonType(.toggle)
            button.controlSize = .small
            button.toolTip = title
            button.setAccessibilityRole(.button)
            button.setAccessibilityLabel(title)
            button.wantsLayer = true
            button.layer?.cornerRadius = 6

            let icon = NSImageView()
            let loadedImage = provider.flatMap {
                NSImage(contentsOfFile: data.icons + "/" + $0.id + "Template@2x.png")
            } ?? NSImage(systemSymbolName: "square.grid.2x2", accessibilityDescription: title)
            loadedImage?.size = NSSize(width: iconSize, height: iconSize)
            loadedImage?.isTemplate = true
            icon.image = loadedImage
            icon.imageScaling = .scaleProportionallyUpOrDown
            icon.translatesAutoresizingMaskIntoConstraints = false

            let label = NSTextField(labelWithString: title)
            label.font = .systemFont(ofSize: labelFontSize, weight: .regular)
            label.lineBreakMode = .byTruncatingTail
            label.alignment = stacked ? .center : .left
            label.maximumNumberOfLines = 1
            label.usesSingleLineMode = true
            label.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
            label.setContentHuggingPriority(.defaultLow, for: .horizontal)

            let content = TabContent(views: [icon, label])
            content.orientation = stacked ? .vertical : .horizontal
            content.alignment = stacked ? .centerX : .centerY
            content.spacing = stacked ? 1 : 4
            content.translatesAutoresizingMaskIntoConstraints = false
            button.addSubview(content)

            let hasBar = provider?.fill != nil
            let centerYConstraint: NSLayoutConstraint
            if stacked {
                centerYConstraint = content.centerYAnchor.constraint(equalTo: button.centerYAnchor, constant: -2)
                centerYConstraint.priority = .defaultHigh
                NSLayoutConstraint.activate([
                    icon.widthAnchor.constraint(equalToConstant: iconSize),
                    icon.heightAnchor.constraint(equalToConstant: iconSize),
                    content.centerXAnchor.constraint(equalTo: button.centerXAnchor),
                    content.topAnchor.constraint(greaterThanOrEqualTo: button.topAnchor, constant: 2),
                    content.bottomAnchor.constraint(lessThanOrEqualTo: button.bottomAnchor, constant: hasBar ? -6 : -3),
                    content.leadingAnchor.constraint(greaterThanOrEqualTo: button.leadingAnchor, constant: 3),
                    content.trailingAnchor.constraint(lessThanOrEqualTo: button.trailingAnchor, constant: -3),
                    centerYConstraint,
                ])
            } else {
                centerYConstraint = content.centerYAnchor.constraint(
                    equalTo: button.centerYAnchor,
                    constant: hasBar ? -1.5 : 0
                )
                centerYConstraint.priority = .defaultHigh
                NSLayoutConstraint.activate([
                    icon.widthAnchor.constraint(equalToConstant: iconSize),
                    icon.heightAnchor.constraint(equalToConstant: iconSize),
                    content.centerXAnchor.constraint(equalTo: button.centerXAnchor),
                    content.topAnchor.constraint(greaterThanOrEqualTo: button.topAnchor, constant: 2),
                    content.bottomAnchor.constraint(lessThanOrEqualTo: button.bottomAnchor, constant: hasBar ? -6 : -2),
                    content.leadingAnchor.constraint(greaterThanOrEqualTo: button.leadingAnchor, constant: 5),
                    content.trailingAnchor.constraint(lessThanOrEqualTo: button.trailingAnchor, constant: -5),
                    centerYConstraint,
                ])
            }

            if let provider, let fillValue = provider.fill {
                let ratio = CGFloat(max(0, min(1, fillValue / 100)))
                let track = NSView()
                track.wantsLayer = true
                track.layer?.cornerRadius = 1
                track.layer?.masksToBounds = true
                track.translatesAutoresizingMaskIntoConstraints = false
                button.addSubview(track)

                let fillView = NSView()
                fillView.wantsLayer = true
                fillView.layer?.backgroundColor = provider.nsAccent.cgColor
                fillView.layer?.cornerRadius = 1
                fillView.isHidden = ratio <= 0
                fillView.translatesAutoresizingMaskIntoConstraints = false
                track.addSubview(fillView)

                let fillWidthConstraint = ratio > 0
                    ? fillView.widthAnchor.constraint(equalTo: track.widthAnchor, multiplier: ratio)
                    : fillView.widthAnchor.constraint(equalToConstant: 0)

                NSLayoutConstraint.activate([
                    track.leadingAnchor.constraint(equalTo: button.leadingAnchor, constant: 8),
                    track.trailingAnchor.constraint(equalTo: button.trailingAnchor, constant: -8),
                    track.bottomAnchor.constraint(equalTo: button.bottomAnchor, constant: -2),
                    track.heightAnchor.constraint(equalToConstant: 2),
                    fillView.leadingAnchor.constraint(equalTo: track.leadingAnchor),
                    fillView.topAnchor.constraint(equalTo: track.topAnchor),
                    fillView.bottomAnchor.constraint(equalTo: track.bottomAnchor),
                    fillWidthConstraint,
                ])

                indicators[ObjectIdentifier(button)] = Indicator(
                    track: track,
                    fill: fillView,
                    fillColor: provider.nsAccent,
                    ratio: ratio
                )
            }

            buttons.append(button)
            addSubview(button)
        }

        layoutButtons(for: width)
        updateButtonStyles()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError()
    }

    func updateWidth(_ newWidth: CGFloat) {
        let targetWidth = ceil(newWidth)
        guard targetWidth > preferredWidth + 0.5 else { return }
        preferredWidth = targetWidth
        frame.size = NSSize(width: targetWidth, height: preferredHeight)
        layoutButtons(for: targetWidth)
        invalidateIntrinsicContentSize()
    }

    override func layout() {
        super.layout()
        guard bounds.width > 0, abs(bounds.width - lastLayoutWidth) > 0.5 else { return }
        layoutButtons(for: bounds.width)
    }

    private func layoutButtons(for width: CGFloat) {
        guard width > 0, columns > 0 else { return }
        lastLayoutWidth = width
        let outerPad = Self.outerPadding(for: width, columns: columns, gap: gap)
        let tabWidth = max(0, (width - outerPad * 2 - gap * CGFloat(max(0, columns - 1))) / CGFloat(columns))
        for (index, button) in buttons.enumerated() {
            let row = index / columns
            let col = index % columns
            let y = preferredHeight - CGFloat(row + 1) * tabHeight - CGFloat(row) * rowSpacing
            let x = outerPad + CGFloat(col) * (tabWidth + gap)
            button.frame = NSRect(x: x, y: y, width: tabWidth, height: tabHeight)
        }
    }

    private static func outerPadding(for width: CGFloat, columns: Int, gap: CGFloat) -> CGFloat {
        let preferred: CGFloat = 14
        let reduced: CGFloat = 10
        let minimal: CGFloat = 6
        let minimumComfortable: CGFloat = columns >= 5 ? 50 : 54

        func averageWidth(_ padding: CGFloat) -> CGFloat {
            guard columns > 0 else { return 0 }
            return (width - padding * 2 - gap * CGFloat(max(0, columns - 1))) / CGFloat(columns)
        }

        if averageWidth(preferred) >= minimumComfortable { return preferred }
        if averageWidth(reduced) >= minimumComfortable { return reduced }
        return minimal
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        updateButtonStyles()
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let window {
            window.acceptsMouseMovedEvents = true
        } else if hoveredTag != nil {
            hoveredTag = nil
            updateButtonStyles()
        }
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let hoverTrackingArea {
            removeTrackingArea(hoverTrackingArea)
        }
        let area = NSTrackingArea(
            rect: .zero,
            options: [.activeAlways, .inVisibleRect, .mouseEnteredAndExited, .mouseMoved],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        hoverTrackingArea = area
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        true
    }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let hit = super.hitTest(point)
        if hit != nil, hit !== self {
            return self
        }
        return hit
    }

    override func mouseMoved(with event: NSEvent) {
        let location = convert(event.locationInWindow, from: nil)
        let tag = button(at: location)?.tag
        guard tag != hoveredTag else { return }
        hoveredTag = tag
        updateButtonStyles()
    }

    override func mouseExited(with event: NSEvent) {
        guard hoveredTag != nil else { return }
        hoveredTag = nil
        updateButtonStyles()
    }

    private func locationInView(for event: NSEvent) -> NSPoint {
        guard let eventWindow = event.window,
              let viewWindow = self.window,
              eventWindow !== viewWindow
        else {
            return convert(event.locationInWindow, from: nil)
        }
        let screenPoint = eventWindow.convertPoint(toScreen: event.locationInWindow)
        return convert(viewWindow.convertPoint(fromScreen: screenPoint), from: nil)
    }

    override func mouseDown(with event: NSEvent) {
        guard event.type == .leftMouseDown else { return }
        let location = locationInView(for: event)
        pressedTag = button(at: location)?.tag
    }

    override func mouseUp(with event: NSEvent) {
        guard event.type == .leftMouseUp else { return }
        defer { pressedTag = nil }
        guard let pressedTag else { return }
        let location = locationInView(for: event)
        guard let releasedTag = button(at: location)?.tag, releasedTag == pressedTag else { return }
        guard selectedTag != pressedTag else { return }
        selectedTag = pressedTag
        updateButtonStyles()
        onSelect(pressedTag)
    }

    private func button(at location: NSPoint) -> NSButton? {
        buttons.first { $0.frame.contains(location) }
    }

    private func isLightMode() -> Bool {
        effectiveAppearance.bestMatch(from: [.aqua, .darkAqua]) == .aqua
    }

    private func hoverPlateColor() -> CGColor {
        if isLightMode() {
            return NSColor.black.withAlphaComponent(0.095).cgColor
        }
        return NSColor.labelColor.withAlphaComponent(0.06).cgColor
    }

    func updateSelection(_ tag: Int) {
        selectedTag = tag
        updateButtonStyles()
    }

    private func updateButtonStyles() {
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        defer { CATransaction.commit() }

        for button in buttons {
            let active = button.tag == selectedTag
            let hovered = button.tag == hoveredTag
            button.state = active ? .on : .off
            button.layer?.backgroundColor = active
                ? NSColor.controlAccentColor.cgColor
                : (hovered ? hoverPlateColor() : NSColor.clear.cgColor)
            let tint: NSColor = active ? .white : .secondaryLabelColor
            for content in button.subviews.compactMap({ $0 as? TabContent }) {
                for view in content.arrangedSubviews {
                    (view as? NSTextField)?.textColor = tint
                    (view as? NSImageView)?.contentTintColor = tint
                }
            }
            if let indicator = indicators[ObjectIdentifier(button)] {
                indicator.track.layer?.backgroundColor = (
                    active
                        ? NSColor.white.withAlphaComponent(0.28)
                        : NSColor.tertiaryLabelColor.withAlphaComponent(0.22)
                ).cgColor
                indicator.fill.layer?.backgroundColor = (
                    active
                        ? NSColor.white.withAlphaComponent(0.9)
                        : indicator.fillColor
                ).cgColor
                indicator.fill.isHidden = indicator.ratio <= 0
            }
            button.setAccessibilitySelected(active)
        }
    }
}

// MARK: - QuotaMenu Controller

// MARK: - Persistent Refresh Row & Menu Subclass

private final class PersistentRefreshMenuView: NSView {
    private let onTrigger: () -> Void
    private let titleField: NSTextField
    private let shortcutField: NSTextField?
    private let highlightView = NSVisualEffectView()
    private var trackingArea: NSTrackingArea?
    private var preferredWidth: CGFloat
    private let rowHeight: CGFloat = 24
    private var isEnabled: Bool
    private var isHovered = false
    private var isPressed = false

    override var allowsVibrancy: Bool { true }

    override var intrinsicContentSize: NSSize {
        NSSize(width: preferredWidth, height: rowHeight)
    }

    static func minimumWidth(title: String, shortcut: String) -> CGFloat {
        let titleFont = NSFont.menuFont(ofSize: 0)
        let titleWidth = ceil((title as NSString).size(withAttributes: [.font: titleFont]).width)
        let shortcutWidth = shortcut.isEmpty
            ? 0
            : ceil((shortcut as NSString).size(withAttributes: [.font: titleFont]).width) + 24
        return max(CardLayout.baseWidth, 28 + titleWidth + shortcutWidth)
    }

    init(
        title: String,
        shortcut: String,
        enabled: Bool,
        width: CGFloat,
        onTrigger: @escaping () -> Void
    ) {
        self.onTrigger = onTrigger
        self.isEnabled = enabled
        self.preferredWidth = width
        self.titleField = NSTextField(labelWithString: title)
        self.shortcutField = shortcut.isEmpty ? nil : NSTextField(labelWithString: shortcut)
        super.init(frame: NSRect(origin: .zero, size: NSSize(width: width, height: rowHeight)))
        autoresizingMask = [.width]

        highlightView.material = .selection
        highlightView.blendingMode = .withinWindow
        highlightView.state = .active
        highlightView.isEmphasized = true
        highlightView.isHidden = true
        highlightView.wantsLayer = true
        highlightView.layer?.cornerRadius = 5
        highlightView.layer?.masksToBounds = true
        addSubview(highlightView)

        let font = NSFont.menuFont(ofSize: 0)
        titleField.font = font
        titleField.lineBreakMode = .byTruncatingTail
        titleField.maximumNumberOfLines = 1
        titleField.backgroundColor = .clear
        addSubview(titleField)

        if let shortcutField {
            shortcutField.font = font
            shortcutField.alignment = .right
            shortcutField.maximumNumberOfLines = 1
            shortcutField.backgroundColor = .clear
            addSubview(shortcutField)
        }

        setAccessibilityRole(.button)
        setAccessibilityLabel(title)
        layoutContent()
        updateAppearance()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError()
    }

    func update(title: String, enabled: Bool) {
        titleField.stringValue = title
        setAccessibilityLabel(title)
        isEnabled = enabled
        if !enabled {
            isHovered = false
            isPressed = false
        }
        layoutContent()
        updateAppearance()
    }

    func updateWidth(_ newWidth: CGFloat) {
        let targetWidth = ceil(newWidth)
        guard targetWidth > preferredWidth + 0.5 else { return }
        preferredWidth = targetWidth
        frame.size = NSSize(width: targetWidth, height: rowHeight)
        layoutContent()
        invalidateIntrinsicContentSize()
    }

    override func layout() {
        super.layout()
        layoutContent()
    }

    private func layoutContent() {
        let width = bounds.width > 0 ? bounds.width : preferredWidth
        highlightView.frame = NSRect(x: 5, y: 1, width: max(0, width - 10), height: max(0, rowHeight - 2))

        let leadingX: CGFloat = 14
        let trailingX: CGFloat = width - 14
        var titleMaxX = trailingX
        if let shortcutField {
            let shortcutSize = shortcutField.intrinsicContentSize
            shortcutField.frame = NSRect(
                x: trailingX - shortcutSize.width,
                y: floor((rowHeight - shortcutSize.height) / 2),
                width: shortcutSize.width,
                height: shortcutSize.height
            )
            titleMaxX = shortcutField.frame.minX - 12
        }
        let titleSize = titleField.intrinsicContentSize
        titleField.frame = NSRect(
            x: leadingX,
            y: floor((rowHeight - titleSize.height) / 2),
            width: max(0, titleMaxX - leadingX),
            height: titleSize.height
        )
    }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let trackingArea {
            removeTrackingArea(trackingArea)
        }
        let area = NSTrackingArea(
            rect: .zero,
            options: [.activeAlways, .inVisibleRect, .mouseEnteredAndExited, .mouseMoved],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingArea = area
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if let window {
            window.acceptsMouseMovedEvents = true
        } else if isHovered || isPressed {
            isHovered = false
            isPressed = false
            updateAppearance()
        }
    }

    override func viewDidChangeEffectiveAppearance() {
        super.viewDidChangeEffectiveAppearance()
        updateAppearance()
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? {
        let hit = super.hitTest(point)
        if hit != nil, hit !== self {
            return self
        }
        return hit
    }

    override func accessibilityPerformPress() -> Bool {
        guard isEnabled else { return false }
        onTrigger()
        return true
    }

    private func locationInView(for event: NSEvent) -> NSPoint {
        guard let eventWindow = event.window,
              let viewWindow = self.window,
              eventWindow !== viewWindow
        else {
            return convert(event.locationInWindow, from: nil)
        }
        let screenPoint = eventWindow.convertPoint(toScreen: event.locationInWindow)
        return convert(viewWindow.convertPoint(fromScreen: screenPoint), from: nil)
    }

    override func mouseMoved(with event: NSEvent) {
        let inside = isEnabled && bounds.contains(locationInView(for: event))
        guard inside != isHovered else { return }
        isHovered = inside
        updateAppearance()
    }

    override func mouseExited(with event: NSEvent) {
        guard isHovered else { return }
        isHovered = false
        updateAppearance()
    }

    override func mouseDown(with event: NSEvent) {
        guard event.type == .leftMouseDown, isEnabled else { return }
        isPressed = bounds.contains(locationInView(for: event))
    }

    override func mouseUp(with event: NSEvent) {
        guard event.type == .leftMouseUp else { return }
        let wasPressed = isPressed
        isPressed = false
        guard wasPressed, isEnabled else { return }
        guard bounds.contains(locationInView(for: event)) else { return }
        onTrigger()
    }

    private func updateAppearance() {
        highlightView.isHidden = !(isEnabled && isHovered)
        if !isEnabled {
            titleField.textColor = .disabledControlTextColor
            shortcutField?.textColor = .disabledControlTextColor
        } else if isHovered {
            titleField.textColor = .selectedMenuItemTextColor
            shortcutField?.textColor = .selectedMenuItemTextColor
        } else {
            titleField.textColor = .labelColor
            shortcutField?.textColor = .tertiaryLabelColor
        }
    }
}

private final class QuotaNSMenu: NSMenu {
    var onRefreshShortcut: (() -> Void)?

    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.type == .keyDown {
            let flags = event.modifierFlags.intersection([.command, .option, .control, .shift])
            if flags == .command, event.charactersIgnoringModifiers?.lowercased() == "r" {
                onRefreshShortcut?()
                return true
            }
        }
        return super.performKeyEquivalent(with: event)
    }
}

// MARK: - QuotaMenu Controller

private final class QuotaMenu: NSObject {
    let menu = QuotaNSMenu()
    var model: Model
    var selected = 0
    weak var slot: StatusSlot?
    var switcher: ProviderSwitcherView?
    var refreshView: PersistentRefreshMenuView?
    var cardViews = [MenuHostingView<ProviderCardView>]()
    var resolvedWidth: CGFloat = CardLayout.baseWidth
    var groups = [(Int, NSMenuItem)]()
    private var isRefreshing = false

    init(_ data: Model, slot: StatusSlot) {
        model = data
        self.slot = slot
        super.init()
        menu.autoenablesItems = false
        menu.onRefreshShortcut = { [weak self] in
            self?.triggerRefresh()
        }
        selected = data.providers.firstIndex { $0.id == (slot.merged ? data.selected : slot.key) }.map { $0 + 1 } ?? 0
        if data.providers.count == 1 { selected = 1 }

        if data.providers.isEmpty {
            let item = menu.addItem(withTitle: data.empty, action: nil, keyEquivalent: "")
            item.isEnabled = false
        }

        var minRefreshWidth = CardLayout.baseWidth
        for (i, command) in data.actions.enumerated() {
            if i == 0 || i == 4 || i == 5 {
                divider(0)
            }
            if i == 1 {
                let shortcutDisplay = command.key.isEmpty ? "" : "⌘" + command.key.uppercased()
                minRefreshWidth = max(
                    minRefreshWidth,
                    PersistentRefreshMenuView.minimumWidth(title: command.label, shortcut: shortcutDisplay),
                    PersistentRefreshMenuView.minimumWidth(
                        title: data.refreshingLabel ?? command.label,
                        shortcut: shortcutDisplay
                    )
                )
                isRefreshing = command.disabled == true
                let view = PersistentRefreshMenuView(
                    title: command.label,
                    shortcut: shortcutDisplay,
                    enabled: !isRefreshing,
                    width: CardLayout.baseWidth
                ) { [weak self] in
                    self?.triggerRefresh()
                }
                refreshView = view
                menu.addItem(MenuCardMenuItem(view: view, isEnabled: false))
                continue
            }
            let item = menu.addItem(withTitle: command.label, action: #selector(run), keyEquivalent: command.key)
            item.target = self
            item.tag = i + 1
            item.isEnabled = command.disabled != true
        }

        resolvedWidth = max(minRefreshWidth, ceil(menu.size.width))
        refreshView?.updateWidth(resolvedWidth)

        var insertIndex = 0
        if slot.merged && data.providers.count > 1 {
            let view = ProviderSwitcherView(
                data: data,
                selected: selected,
                width: resolvedWidth
            ) { [weak self] tag in
                self?.selectTab(tag)
            }
            switcher = view
            menu.insertItem(MenuCardMenuItem(view: view, isEnabled: false), at: insertIndex)
            insertIndex += 1
        }

        for (index, provider) in data.providers.enumerated() {
            let group = index + 1
            if switcher != nil {
                let separator = NSMenuItem.separator()
                menu.insertItem(separator, at: insertIndex)
                groups.append((group, separator))
                insertIndex += 1
            }
            let hosting = MenuHostingView(width: resolvedWidth) { width in
                ProviderCardView(provider: provider, width: width)
            }
            let item = MenuCardMenuItem(view: hosting, isEnabled: false)
            menu.insertItem(item, at: insertIndex)
            groups.append((group, item))
            cardViews.append(hosting)
            insertIndex += 1
        }

        update()
    }

    func canUpdateInPlace(with nextModel: Model) -> Bool {
        nextModel.providers.map(\.id) == model.providers.map(\.id)
            && nextModel.actions.count == model.actions.count
            && cardViews.count == nextModel.providers.count
    }

    func updateInPlace(_ nextModel: Model) {
        model = nextModel
        for (index, nextProvider) in nextModel.providers.enumerated() {
            cardViews[index].updateContent { width in
                ProviderCardView(provider: nextProvider, width: width)
            }
        }
        if nextModel.actions.count > 1 {
            let refreshAction = nextModel.actions[1]
            isRefreshing = refreshAction.disabled == true
            refreshView?.update(title: refreshAction.label, enabled: !isRefreshing)
        }
        refreshWidthIfNeeded()
    }

    func refreshWidthIfNeeded() {
        let measured = ceil(menu.size.width)
        guard measured > resolvedWidth else { return }
        resolvedWidth = measured
        switcher?.updateWidth(measured)
        refreshView?.updateWidth(measured)
        for view in cardViews {
            view.updateWidth(measured)
        }
    }

    private func triggerRefresh() {
        guard !isRefreshing else { return }
        isRefreshing = true
        if let label = model.refreshingLabel ?? (model.actions.count > 1 ? model.actions[1].label : nil) {
            refreshView?.update(title: label, enabled: false)
        }
        sendEvent(2, provider)
    }

    private func divider(_ group: Int) {
        let item = NSMenuItem.separator()
        menu.addItem(item)
        if group > 0 {
            groups.append((group, item))
        }
    }

    private var provider: Model.Provider? {
        selected == 0 ? nil : model.providers[selected - 1]
    }

    @objc func run(_ sender: NSMenuItem) {
        sendEvent(sender.tag, provider)
    }

    private func selectTab(_ tag: Int) {
        guard selected != tag else { return }
        selected = tag
        let nextProvider = provider
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0
            update()
        }
        if let readout = model.choices.first(where: { $0.key == (nextProvider?.id ?? slot?.key) }) {
            let targetSlot = slot
            DispatchQueue.main.async {
                targetSlot?.display(readout)
            }
        }
        sendEvent(0, nextProvider)
    }

    private func update() {
        switcher?.updateSelection(selected)
        for (group, item) in groups {
            item.isHidden = selected != 0 && group != selected
        }
    }
}

// MARK: - Status Bar Slot & C ABI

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
            if let content, content.canUpdateInPlace(with: model) {
                content.updateInPlace(model)
                display(readout)
                pending = nil
                return
            }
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

    func menuWillOpen(_ menu: NSMenu) {
        tracking = true
        content?.refreshWidthIfNeeded()
    }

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

private func applyAppActivation(regular: Bool, activateWindow: Bool) {
    let target: NSApplication.ActivationPolicy = regular ? .regular : .accessory
    if NSApp.activationPolicy() != target {
        NSApp.setActivationPolicy(target)
    }
    if activateWindow {
        NSApp.unhide(nil)
        NSApp.activate(ignoringOtherApps: true)
        if let window = NSApp.windows.first(where: {
            $0.level == .normal && $0.canBecomeMain && $0.isVisible && !$0.isMiniaturized
        }) {
            window.makeKeyAndOrderFront(nil)
        }
    }
}

@_cdecl("syncAppActivation")
public func syncAppActivation(_ regular: Bool, _ activateWindow: Bool) {
    if Thread.isMainThread {
        applyAppActivation(regular: regular, activateWindow: activateWindow)
    } else {
        DispatchQueue.main.async {
            applyAppActivation(regular: regular, activateWindow: activateWindow)
        }
    }
}

@_cdecl("getLaunchAtLoginStatus")
public func getLaunchAtLoginStatus() -> Int32 {
    if #available(macOS 13.0, *) {
        switch SMAppService.mainApp.status {
        case .enabled:
            return 1
        case .requiresApproval:
            return 2
        case .notRegistered, .notFound:
            return 0
        @unknown default:
            return 0
        }
    }
    return -1
}

@_cdecl("setLaunchAtLogin")
public func setLaunchAtLogin(_ enabled: Bool) -> Bool {
    if #available(macOS 13.0, *) {
        let service = SMAppService.mainApp
        do {
            if enabled {
                if service.status != .enabled {
                    try service.register()
                }
            } else {
                if service.status == .enabled || service.status == .requiresApproval {
                    try service.unregister()
                }
            }
            return true
        } catch {
            return false
        }
    }
    return false
}

@_cdecl("wasLaunchedAtLogin")
public func wasLaunchedAtLogin() -> Bool {
    guard let event = NSAppleEventManager.shared().currentAppleEvent else {
        return false
    }
    return event.eventID == kAEOpenApplication
        && event.paramDescriptor(forKeyword: keyAEPropData)?.enumCodeValue == keyAELaunchedAsLogInItem
}

@_cdecl("removeStatusItems")
public func removeStatusItems() {
    DispatchQueue.main.async {
        for slot in slots.values { slot.remove() }
        slots.removeAll()
    }
}
