import UIKit

@main
final class DemoAppDelegate: UIResponder, UIApplicationDelegate {}

final class DemoSceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene)
        window.rootViewController = DemoViewController()
        window.makeKeyAndVisible()
        self.window = window
    }
}

final class DemoViewController: UIViewController {
    private let endpoint = UITextField()
    private let token = UITextField()
    private let payload = UITextField()
    private let expected = UITextField()
    private let state = UILabel()
    private let output = UITextView()
    private let runButton = UIButton(type: .system)
    private var activeRun: EchoRun?
    private var started = false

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
                  accessibility: "WebSocket endpoint")
        endpoint.keyboardType = .URL
        configure(token, text: ProcessInfo.processInfo.environment["BLE2WIFI_DEMO_TOKEN"] ?? "", accessibility: "Bearer token")
        token.placeholder = "Bearer token (LAN only)"
        token.isSecureTextEntry = true
        configure(payload, text: ProcessInfo.processInfo.environment["BLE2WIFI_DEMO_PAYLOAD"] ?? "BLE2WiFi", accessibility: "UTF-8 payload")
        configure(expected, text: ProcessInfo.processInfo.environment["BLE2WIFI_DEMO_EXPECTED"] ?? "", accessibility: "Expected UTF-8 response")
        expected.placeholder = "Expected response (optional)"
        runButton.setTitle("Run BLE test", for: .normal)
        runButton.titleLabel?.font = .preferredFont(forTextStyle: .headline)
        runButton.addTarget(self, action: #selector(runEcho), for: .touchUpInside)
        state.text = "Ready"
        state.font = .preferredFont(forTextStyle: .headline)
        state.textColor = .secondaryLabel
        output.isEditable = false
        output.backgroundColor = .secondarySystemBackground
        output.font = .monospacedSystemFont(ofSize: 13, weight: .regular)
        output.textContainerInset = UIEdgeInsets(top: 12, left: 10, bottom: 12, right: 10)
        output.textColor = .label
        output.accessibilityLabel = "Test trace"
        output.layer.cornerRadius = 8

        let stack = UIStackView(arrangedSubviews: [title, subtitle, label("WS endpoint"), endpoint,
                                                  label("UTF-8 payload"), payload, expected, runButton,
                                                  state, output])
        stack.axis = .vertical
        stack.spacing = 8
        stack.setCustomSpacing(22, after: subtitle)
        stack.setCustomSpacing(16, after: expected)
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
        if !started, CommandLine.arguments.contains("--smoke") {
            started = true
            runEcho()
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

    @objc private func runEcho() {
        guard activeRun == nil else { return }
        view.endEditing(true)
        output.text = ""
        let bytes = Data((payload.text ?? "").utf8)
        guard (1...512).contains(bytes.count) else { report(.failure(DemoError("Payload must be 1–512 UTF-8 bytes"))); return }
        let expectedBytes = Data((expected.text ?? "").utf8)
        guard expectedBytes.count <= 512 else { report(.failure(DemoError("Expected response must be at most 512 UTF-8 bytes"))); return }
        let customResponse = !expectedBytes.isEmpty
        let address = (endpoint.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        state.text = "Running"
        state.textColor = .label
        runButton.isEnabled = false
        let run = EchoRun(payload: bytes, expected: customResponse ? expectedBytes : bytes,
                          trace: { [weak self] in self?.append($0) },
                          finished: { [weak self] in self?.report($0, customResponse: customResponse) })
        activeRun = run
        let bearer = (token.text ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        run.start(endpoint: address, bearerToken: bearer.isEmpty ? nil : bearer)
    }

    private func append(_ line: String) {
        output.text.append(line + "\n")
        output.scrollRangeToVisible(NSRange(location: (output.text as NSString).length, length: 0))
        NSLog("BLE2WiFiDemo: %@", line)
    }

    private func report(_ result: Result<Void, Error>, customResponse: Bool = false) {
        activeRun = nil
        runButton.isEnabled = true
        switch result {
        case .success:
            state.text = "PASS"
            state.textColor = .systemGreen
            append(customResponse ? "PASS: BLE response matched" : "PASS: BLE echo matched")
        case .failure(let error):
            state.text = "FAIL"
            state.textColor = .systemRed
            append("FAIL: \(error.localizedDescription)")
        }
    }
}
