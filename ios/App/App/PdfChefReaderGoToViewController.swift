import UIKit

/// What the person chose in the "Go to" sheet.
enum PdfChefReaderGoToChoice {
    case page(Int)
    case back(Int)
    /// An index into the bookmarks the sheet was given.
    case bookmark(Int)
}

/// The reader's "Go to" sheet, opened from the page count: a page number to type, the way back
/// after a jump, how the pages are shown, and the PDF's own bookmarks when it has them. It holds plain values and no
/// document. Mirrors components/Tools/ReaderGoTo.tsx.
final class PdfChefReaderGoToViewController: UIViewController, UITableViewDataSource, UITableViewDelegate, UITextFieldDelegate {
    private static let margin: CGFloat = 20

    private let pageCount: Int
    private let currentPage: Int
    /// The page the last jump left, or nil.
    private let backPage: Int?
    private let bookmarks: [PdfChefReaderBookmark]
    private let currentBookmark: Int?
    private let pageByPage: Bool
    private let onChoice: (PdfChefReaderGoToChoice) -> Void
    private let onView: (Bool) -> Void
    private let onClosed: () -> Void
    private var hasChosen = false

    private let formScroll = UIScrollView()
    private let form = UIStackView()
    private let pageRow = UIStackView()
    private let field = UITextField()
    private let errorLabel = UILabel()
    private let viewControl = UISegmentedControl()
    private let tableView = UITableView(frame: .zero, style: .plain)
    private lazy var fieldWidth = field.widthAnchor.constraint(greaterThanOrEqualToConstant: 72)

    init(
        pageCount: Int,
        currentPage: Int,
        backPage: Int?,
        bookmarks: [PdfChefReaderBookmark],
        pageByPage: Bool,
        onChoice: @escaping (PdfChefReaderGoToChoice) -> Void,
        onView: @escaping (Bool) -> Void,
        onClosed: @escaping () -> Void
    ) {
        self.pageCount = pageCount
        self.currentPage = currentPage
        self.backPage = backPage == currentPage ? nil : backPage
        self.bookmarks = bookmarks
        self.currentBookmark = PdfChefReaderBookmarks.currentIndex(in: bookmarks, page: currentPage)
        self.pageByPage = pageByPage
        self.onChoice = onChoice
        self.onView = onView
        self.onClosed = onClosed
        super.init(nibName: nil, bundle: nil)
        // A sheet from the bottom on iPhone, a centred form sheet on iPad.
        modalPresentationStyle = .formSheet
        if let sheet = sheetPresentationController {
            sheet.detents = [.medium(), .large()]
            sheet.prefersGrabberVisible = true
            // Without this a phone on its side shows the sheet over the whole screen, where it
            // cannot be swiped away.
            sheet.prefersEdgeAttachedInCompactHeight = true
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = PdfChefBrand.raised
        view.tintColor = PdfChefBrand.accentText
        configureForm()
        configureLayout()
        applyTraits()
        registerForTraitChanges(
            [UITraitPreferredContentSizeCategory.self, UITraitUserInterfaceStyle.self]
        ) { (self: Self, _: UITraitCollection) in
            self.applyTraits()
            self.tableView.reloadData()
        }
    }

    /// The list opens at the section being read.
    override func viewIsAppearing(_ animated: Bool) {
        super.viewIsAppearing(animated)
        guard let currentBookmark else { return }
        view.layoutIfNeeded()
        tableView.scrollToRow(at: IndexPath(row: currentBookmark, section: 0), at: .middle, animated: false)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        // With bookmarks the list is what is wanted first, and a focused field would bring the
        // keyboard up over it. Without them the number is ready to type over.
        if bookmarks.isEmpty { field.becomeFirstResponder() }
        UIAccessibility.post(notification: .screenChanged, argument: field)
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        if isBeingDismissed { onClosed() }
    }

    override func accessibilityPerformEscape() -> Bool {
        close()
        return true
    }

    private func configureForm() {
        field.font = .preferredFont(forTextStyle: .body)
        field.adjustsFontForContentSizeCategory = true
        field.textColor = PdfChefBrand.ink
        field.textAlignment = .center
        field.backgroundColor = PdfChefBrand.paper
        field.layer.cornerRadius = 10
        field.layer.borderWidth = 1
        field.keyboardType = .numberPad
        // For a hardware keyboard; the number pad has no such key.
        field.returnKeyType = .go
        field.autocorrectionType = .no
        field.text = Self.number(currentPage)
        field.accessibilityLabel = localized("Go to")
        field.delegate = self
        field.addTarget(self, action: #selector(typed), for: .editingChanged)
        field.setContentHuggingPriority(.required, for: .horizontal)
        field.setContentCompressionResistancePriority(.required, for: .horizontal)

        let countLabel = UILabel()
        countLabel.font = .preferredFont(forTextStyle: .body)
        countLabel.adjustsFontForContentSizeCategory = true
        countLabel.textColor = PdfChefBrand.inkSecondary
        countLabel.numberOfLines = 0
        countLabel.text = localized("of %lld", pageCount)
        // Takes the free room, so Go stands at the far edge.
        countLabel.setContentHuggingPriority(.defaultLow, for: .horizontal)

        let numberRow = UIStackView(arrangedSubviews: [field, countLabel])
        numberRow.axis = .horizontal
        numberRow.alignment = .center
        numberRow.spacing = 10

        let goButton = UIButton(type: .system)
        var go = UIButton.Configuration.filled()
        go.title = localized("Go")
        go.titleLineBreakMode = .byTruncatingTail
        go.baseBackgroundColor = PdfChefBrand.accent
        go.baseForegroundColor = .white
        go.cornerStyle = .capsule
        go.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 20, bottom: 8, trailing: 20)
        goButton.configuration = go
        goButton.addTarget(self, action: #selector(submit), for: .touchUpInside)
        goButton.setContentHuggingPriority(.required, for: .horizontal)
        goButton.setContentCompressionResistancePriority(.required, for: .horizontal)

        pageRow.addArrangedSubview(numberRow)
        pageRow.addArrangedSubview(goButton)
        pageRow.spacing = 12

        errorLabel.font = .preferredFont(forTextStyle: .footnote)
        errorLabel.adjustsFontForContentSizeCategory = true
        errorLabel.textColor = PdfChefBrand.dangerText
        errorLabel.numberOfLines = 0
        errorLabel.text = localized("Enter a page from 1 to %lld.", pageCount)
        errorLabel.isHidden = true

        form.axis = .vertical
        form.spacing = 12
        form.addArrangedSubview(pageRow)
        form.addArrangedSubview(errorLabel)

        if pageCount > 1 {
            viewControl.insertSegment(withTitle: localized("Scroll"), at: 0, animated: false)
            viewControl.insertSegment(withTitle: localized("Page by page"), at: 1, animated: false)
            viewControl.selectedSegmentIndex = pageByPage ? 1 : 0
            viewControl.accessibilityLabel = localized("View")
            viewControl.addTarget(self, action: #selector(viewChosen), for: .valueChanged)
            viewControl.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            form.addArrangedSubview(viewControl)
        }

        if let backPage {
            let backButton = UIButton(type: .system)
            var back = UIButton.Configuration.plain()
            back.title = localized("Back to page %lld", backPage)
            back.titleLineBreakMode = .byWordWrapping
            back.image = UIImage(systemName: "arrow.uturn.backward")
            back.imagePadding = 8
            back.preferredSymbolConfigurationForImage = UIImage.SymbolConfiguration(textStyle: .subheadline)
            back.baseForegroundColor = PdfChefBrand.accentText
            back.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 0, bottom: 8, trailing: 0)
            backButton.configuration = back
            backButton.contentHorizontalAlignment = .leading
            backButton.addTarget(self, action: #selector(goBack), for: .touchUpInside)
            backButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            form.addArrangedSubview(backButton)
        }

        if !bookmarks.isEmpty {
            let heading = UILabel()
            heading.font = UIFontMetrics(forTextStyle: .headline).scaledFont(for: PdfChefBrand.displayFont(size: 17))
            heading.adjustsFontForContentSizeCategory = true
            heading.textColor = PdfChefBrand.ink
            heading.numberOfLines = 0
            heading.text = localized("Bookmarks")
            heading.accessibilityTraits.insert(.header)
            form.addArrangedSubview(heading)
        }

        NSLayoutConstraint.activate([
            fieldWidth,
            field.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            goButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            goButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])
    }

    /// The page field stays in place and only the bookmarks scroll. At the largest text sizes the
    /// form can be taller than the room above the keyboard: then it scrolls too, and the list
    /// keeps a third of the height.
    private func configureLayout() {
        for subview in [formScroll, form] { subview.translatesAutoresizingMaskIntoConstraints = false }
        view.addSubview(formScroll)
        formScroll.addSubview(form)
        // The list runs to the bottom edge while the keyboard is away; its own inset clears the
        // home indicator.
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        let bottom = view.keyboardLayoutGuide.topAnchor
        let formHeight = formScroll.heightAnchor.constraint(equalTo: form.heightAnchor)
        formHeight.priority = .defaultHigh
        NSLayoutConstraint.activate([
            formScroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 24),
            formScroll.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            formScroll.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            formHeight,
            form.topAnchor.constraint(equalTo: formScroll.contentLayoutGuide.topAnchor),
            form.bottomAnchor.constraint(equalTo: formScroll.contentLayoutGuide.bottomAnchor),
            form.leadingAnchor.constraint(equalTo: formScroll.contentLayoutGuide.leadingAnchor, constant: Self.margin),
            form.trailingAnchor.constraint(equalTo: formScroll.contentLayoutGuide.trailingAnchor, constant: -Self.margin),
            form.widthAnchor.constraint(equalTo: formScroll.frameLayoutGuide.widthAnchor, constant: -2 * Self.margin)
        ])
        guard !bookmarks.isEmpty else {
            formScroll.bottomAnchor.constraint(lessThanOrEqualTo: bottom).isActive = true
            return
        }

        tableView.translatesAutoresizingMaskIntoConstraints = false
        tableView.backgroundColor = .clear
        tableView.separatorColor = PdfChefBrand.hairline
        tableView.separatorInset = UIEdgeInsets(top: 0, left: Self.margin, bottom: 0, right: 0)
        tableView.rowHeight = UITableView.automaticDimension
        tableView.estimatedRowHeight = 48
        // No lines under the last bookmark.
        tableView.tableFooterView = UIView()
        tableView.keyboardDismissMode = .onDrag
        tableView.register(PdfChefBookmarkCell.self, forCellReuseIdentifier: PdfChefBookmarkCell.reuseIdentifier)
        tableView.dataSource = self
        tableView.delegate = self
        view.addSubview(tableView)
        NSLayoutConstraint.activate([
            tableView.topAnchor.constraint(equalTo: formScroll.bottomAnchor, constant: 8),
            tableView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            tableView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            tableView.bottomAnchor.constraint(equalTo: bottom),
            tableView.heightAnchor.constraint(greaterThanOrEqualTo: formScroll.heightAnchor, multiplier: 0.5)
        ])
    }

    /// At the accessibility text sizes Go moves under the number, so neither is squeezed.
    private func applyTraits() {
        let stacked = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        pageRow.axis = stacked ? .vertical : .horizontal
        pageRow.alignment = stacked ? .fill : .center
        // The control's own text does not grow; past this size "Page by page" would not fit a phone.
        let viewFont = UIFontMetrics(forTextStyle: .subheadline)
            .scaledFont(for: .systemFont(ofSize: 15, weight: .medium), maximumPointSize: 22, compatibleWith: traitCollection)
        viewControl.setTitleTextAttributes([.font: viewFont, .foregroundColor: PdfChefBrand.inkSecondary], for: .normal)
        viewControl.setTitleTextAttributes([.font: viewFont, .foregroundColor: PdfChefBrand.accentText], for: .selected)
        fieldWidth.constant = UIFontMetrics(forTextStyle: .body).scaledValue(for: 72, compatibleWith: traitCollection)
        applyFieldBorder()
    }

    private func applyFieldBorder() {
        let colour = errorLabel.isHidden ? PdfChefBrand.hairline : PdfChefBrand.dangerText
        field.layer.borderColor = colour.resolvedColor(with: traitCollection).cgColor
    }

    private func showError(_ shown: Bool) {
        guard errorLabel.isHidden == shown else { return }
        errorLabel.isHidden = !shown
        applyFieldBorder()
    }

    @objc private func typed() { showError(false) }

    @objc private func submit() {
        guard let page = PdfChefReaderBookmarks.pageNumber(from: field.text ?? "", pageCount: pageCount) else {
            showError(true)
            field.becomeFirstResponder()
            field.selectAll(nil)
            // High priority: the move of focus to the field would otherwise cut it off.
            UIAccessibility.post(notification: .announcement, argument: NSAttributedString(
                string: errorLabel.text ?? "",
                attributes: [.accessibilitySpeechAnnouncementPriority: UIAccessibilityPriority.high]
            ))
            return
        }
        choose(.page(page))
    }

    @objc private func goBack() {
        guard let backPage else { return }
        choose(.back(backPage))
    }

    @objc private func viewChosen() {
        guard !hasChosen else { return }
        hasChosen = true
        onView(viewControl.selectedSegmentIndex == 1)
        close()
    }

    private func choose(_ choice: PdfChefReaderGoToChoice) {
        // A second tap while the sheet slides away is not a second jump.
        guard !hasChosen else { return }
        hasChosen = true
        onChoice(choice)
        close()
    }

    private func close() {
        guard !isBeingDismissed else { return }
        field.resignFirstResponder()
        dismiss(animated: !UIAccessibility.isReduceMotionEnabled)
    }

    /// A page number in the digits of the app's language, as the page count shows it.
    fileprivate static func number(_ page: Int) -> String {
        String(format: "%lld", locale: PdfChefLocalization.locale, page)
    }

    // MARK: Page field

    func textFieldDidBeginEditing(_ textField: UITextField) {
        // After the tap has placed its cursor, so the number is ready to type over.
        DispatchQueue.main.async { [weak textField] in textField?.selectAll(nil) }
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        submit()
        return false
    }

    // MARK: Bookmarks

    func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
        bookmarks.count
    }

    func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: PdfChefBookmarkCell.reuseIdentifier, for: indexPath)
        if let cell = cell as? PdfChefBookmarkCell {
            cell.show(
                bookmarks[indexPath.row],
                isCurrent: indexPath.row == currentBookmark,
                rightToLeft: tableView.effectiveUserInterfaceLayoutDirection == .rightToLeft,
                largeText: traitCollection.preferredContentSizeCategory.isAccessibilityCategory
            )
        }
        return cell
    }

    func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: false)
        choose(.bookmark(indexPath.row))
    }
}

/// One bookmark: its title, indented by its level, and its page at the far edge.
private final class PdfChefBookmarkCell: UITableViewCell {
    static let reuseIdentifier = "PdfChefBookmarkCell"
    private static let margin: CGFloat = 20

    private let titleLabel = UILabel()
    private let pageLabel = UILabel()
    private lazy var indent = titleLabel.leadingAnchor.constraint(
        equalTo: contentView.leadingAnchor,
        constant: PdfChefBookmarkCell.margin
    )

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        let pressed = UIView()
        pressed.backgroundColor = PdfChefBrand.sunken
        selectedBackgroundView = pressed

        titleLabel.adjustsFontForContentSizeCategory = true
        titleLabel.lineBreakMode = .byTruncatingTail
        pageLabel.font = .preferredFont(forTextStyle: .subheadline)
        pageLabel.adjustsFontForContentSizeCategory = true
        pageLabel.setContentHuggingPriority(.required, for: .horizontal)
        pageLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
        for label in [titleLabel, pageLabel] {
            label.translatesAutoresizingMaskIntoConstraints = false
            contentView.addSubview(label)
        }
        // The table gives a cell its height a moment before it asks for the right one.
        let bottom = titleLabel.bottomAnchor.constraint(equalTo: contentView.bottomAnchor, constant: -10)
        bottom.priority = UILayoutPriority(999)
        let height = contentView.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        height.priority = UILayoutPriority(999)
        NSLayoutConstraint.activate([
            indent,
            titleLabel.topAnchor.constraint(equalTo: contentView.topAnchor, constant: 10),
            bottom,
            height,
            pageLabel.leadingAnchor.constraint(equalTo: titleLabel.trailingAnchor, constant: 12),
            pageLabel.trailingAnchor.constraint(equalTo: contentView.trailingAnchor, constant: -Self.margin),
            pageLabel.centerYAnchor.constraint(equalTo: titleLabel.centerYAnchor)
        ])
        isAccessibilityElement = true
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func show(_ bookmark: PdfChefReaderBookmark, isCurrent: Bool, rightToLeft: Bool, largeText: Bool) {
        let page = PdfChefReaderGoToViewController.number(bookmark.page)
        titleLabel.text = bookmark.title
        titleLabel.numberOfLines = largeText ? 4 : 2
        titleLabel.font = bookmark.level == 0
            ? UIFontMetrics(forTextStyle: .subheadline).scaledFont(for: UIFont.systemFont(ofSize: 15, weight: .semibold))
            : UIFont.preferredFont(forTextStyle: .subheadline)
        // The row keeps the app's direction; the title keeps its own inside it, so an Arabic
        // title in an English app still starts at the row's leading edge.
        titleLabel.textAlignment = rightToLeft ? .right : .left
        pageLabel.text = page
        indent.constant = Self.margin + 16 * CGFloat(min(bookmark.level, 3))
        backgroundColor = isCurrent ? PdfChefBrand.accentQuiet : .clear
        titleLabel.textColor = isCurrent ? PdfChefBrand.onAccentQuiet : PdfChefBrand.ink
        pageLabel.textColor = isCurrent ? PdfChefBrand.onAccentQuiet : PdfChefBrand.inkTertiary
        accessibilityLabel = localized("%@, page %lld", bookmark.title, bookmark.page)
        accessibilityTraits = isCurrent ? [.button, .selected] : .button
    }
}
