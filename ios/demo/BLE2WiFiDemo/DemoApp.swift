import UIKit

private enum DemoTestMode {
    case vciHex, elm327, vciECU

    static var launchMode: Self? {
        let arguments = CommandLine.arguments
        if arguments.contains("--elm327-smoke") { return .elm327 }
        if arguments.contains("--vci-ecu-smoke") { return .vciECU }
        if arguments.contains("--vci-smoke") || arguments.contains("--smoke") { return .vciHex }
        return nil
    }

    var fixture: String? {
        switch self {
        case .vciHex: return nil
        case .elm327: return "elm327"
        case .vciECU: return "vci"
        }
    }
}

@main
final class DemoAppDelegate: UIResponder, UIApplicationDelegate {}

final class DemoSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        if let mode = DemoTestMode.launchMode {
            window.rootViewController = DemoViewController(mode: mode)
        } else {
            #if BLE2WIFI
            let usesBridge = true
            #else
            let usesBridge = false
            #endif
            let console = BLEConsole(session: SwiftBLESession(), titleKey: "console.title.swift", usesBridge: usesBridge)
            window.rootViewController = UINavigationController(rootViewController: console)
        }
        window.makeKeyAndVisible()
        self.window = window
    }
}

private final class DemoViewController: UIViewController {
    private let mode: DemoTestMode
    private let endpoint = UITextField()
    private let token = UITextField()
    private let payload = UITextField()
    private let expected = UITextField()
    private let state = UILabel()
    private let output = UITextView()
    private let runButton = UIButton(type: .system)
    private var activeRun: VCIRun?
    private var started = false
    private var successMessage = ""

    init(mode: DemoTestMode) {
        self.mode = mode
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) {
        fatalError("Use init(mode:)")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        let title = label("BLE2WiFi", style: .title2)
        title.font = .preferredFont(forTextStyle: .headline).withSize(24)
        let mode: String
        #if BLE2WIFI
        mode = "Swift / CocoaPods"
        #else
        mode = "Swift / Core Bluetooth"
        #endif
        let subtitle = label(mode, style: .subheadline)
        subtitle.textColor = .secondaryLabel
        configure(endpoint, text: ProcessInfo.processInfo.environment["BLE2WIFI_DEMO_URL"] ?? "ws://127.0.0.1:8765/ble",
                  accessibility: DemoLocalization.text(forKey: "console.endpoint"))
        endpoint.keyboardType = .URL
        configure(token, text: ProcessInfo.processInfo.environment["BLE2WIFI_DEMO_TOKEN"] ?? "",
                  accessibility: DemoLocalization.text(forKey: "console.tokenAccessibility"))
        token.placeholder = DemoLocalization.text(forKey: "console.tokenPlaceholder")
        token.isSecureTextEntry = true
        let environment = ProcessInfo.processInfo.environment
        configure(payload, text: environment["BLE2WIFI_DEMO_PAYLOAD"] ?? "",
                  accessibility: DemoLocalization.text(forKey: "demo.vciRequestHex"))
        payload.placeholder = DemoLocalization.text(forKey: "demo.vciRequestHex")
        configure(expected, text: environment["BLE2WIFI_DEMO_EXPECTED"] ?? "",
                  accessibility: DemoLocalization.text(forKey: "demo.expectedVciResponseHex"))
        expected.placeholder = DemoLocalization.text(forKey: "demo.expectedVciResponseHex")
        payload.isHidden = self.mode.fixture != nil
        expected.isHidden = self.mode.fixture != nil
        runButton.setTitle(DemoLocalization.text(forKey: "demo.runVciTest"), for: .normal)
        runButton.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        runButton.addTarget(self, action: #selector(runTest), for: .touchUpInside)
        state.text = DemoLocalization.text(forKey: "status.ready")
        state.font = .preferredFont(forTextStyle: .headline)
        state.textColor = .secondaryLabel
        output.isEditable = false
        output.backgroundColor = .secondarySystemBackground
        output.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
        output.textContainerInset = UIEdgeInsets(top: 12, left: 10, bottom: 12, right: 10)
        output.textColor = .label
        output.accessibilityLabel = DemoLocalization.text(forKey: "demo.testTrace")
        output.layer.cornerRadius = 8

        let stack = UIStackView(arrangedSubviews: [title, subtitle, label(DemoLocalization.text(forKey: "demo.wsEndpointLabel")), endpoint,
                                                  payload, expected, runButton,
                                                  state, output])
        stack.axis = .vertical
        stack.spacing = 8
        stack.setCustomSpacing(22, after: subtitle)
        stack.translatesAutoresizingMaskIntoConstraints = false
        #if BLE2WIFI
        stack.insertArrangedSubview(token, at: 4)
        token.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        #endif
        view.addSubview(stack)
        let safe = view.safeAreaLayoutGuide
        NSLayoutConstraint.activate([
            stack.topAnchor.constraint(equalTo: safe.topAnchor, constant: 20),
            stack.leadingAnchor.constraint(equalTo: safe.leadingAnchor, constant: 20),
            stack.trailingAnchor.constraint(equalTo: safe.trailingAnchor, constant: -20),
            stack.bottomAnchor.constraint(equalTo: safe.bottomAnchor, constant: -20),
            endpoint.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            payload.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            expected.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            runButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
        ])
        #if !BLE2WIFI
        endpoint.isEnabled = false
        #endif
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        if !started {
            started = true
            runTest()
        }
    }

    private func label(_ text: String, style: UIFont.TextStyle = .subheadline) -> UILabel {
        let label = UILabel()
        label.text = text
        label.font = .preferredFont(forTextStyle: style)
        return label
    }

    private func configure(_ field: UITextField, text: String, accessibility: String) {
        field.text = text
        field.borderStyle = .roundedRect
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.accessibilityLabel = accessibility
        field.clearButtonMode = .whileEditing
    }

    @objc private func runTest() {
        guard activeRun == nil else { return }
        view.endEditing(true)
        output.text = ""
        let sessions: [[DiagnosticScenario.Exchange]]
        let fixture = mode.fixture
        do {
            if let fixture = fixture {
                let scenario = try DiagnosticScenario.load(fixture)
                sessions = scenario.sessions
                let count = sessions.reduce(0) { $0 + $1.count }
                successMessage = DemoLocalization.text(forKey: "vci.success.summary", arguments: [
                    "name": scenario.name, "exchanges": "\(count)", "sessions": "\(sessions.count)"
                ])
            } else {
                guard let request = DemoHexData(payload.text), let response = DemoHexData(expected.text) else {
                    throw DemoError(DemoLocalization.text(forKey: "demo.hexPairError"))
                }
                sessions = [[.init(name: DemoLocalization.text(forKey: "vci.roundTrip"), request: request, expected: response)]]
                successMessage = DemoLocalization.text(forKey: "vci.notificationMatched")
            }
        } catch {
            report(.failure(error))
            return
        }
        let address = (endpoint.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        state.text = DemoLocalization.text(forKey: "demo.state.running")
        state.textColor = .label
        runButton.isEnabled = false
        let run = VCIRun(sessions: sessions, verifyReadback: fixture != nil,
                          trace: { [weak self] in self?.append($0) },
                          finished: { [weak self] in self?.report($0) })
        activeRun = run
        let bearer = (token.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        run.start(endpoint: address, bearerToken: bearer.isEmpty ? nil : bearer)
    }

    private func append(_ line: String) {
        output.text.append(line + "\n")
        output.scrollRangeToVisible(NSRange(location: (output.text as NSString).length, length: 0))
        NSLog("BLE2WiFiDemo: %@", line)
    }

    private func report(_ result: Result<Void, Error>) {
        activeRun = nil
        runButton.isEnabled = true
        switch result {
        case .success:
            state.text = "PASS"
            state.textColor = .systemGreen
            append("PASS: \(successMessage)")
        case .failure(let error):
            state.text = "FAIL"
            state.textColor = .systemRed
            append("FAIL: \(error.localizedDescription)")
        }
    }
}
